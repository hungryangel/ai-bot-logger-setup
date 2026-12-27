#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ci_gate.mjs — 배포 전 AI 접근 게이트. PR·push 때 GitHub Actions(action.yml)가 부른다.
//
// 보는 것 (기본: 빌드 산출 디렉터리, 네트워크 없음)
//   ① robots.txt — AI 봇 오차단. 실시간 AI 읽기·AI 검색 색인·전통 검색 봇이 지정 경로에서 막히면 error.
//      학습용 차단은 운영자의 선택일 수 있어 warning(설정으로 바꿀 수 있다). 의도한 차단은 intentionally_blocked.
//      /llms.txt·/.well-known/poppy.json 자체를 AI 봇에게 막아 두면 error.
//   ② llms.txt — 문법(H1·구역·링크 목록). 있으면 검사, require.llms 가 true 면 없을 때 error.
//   ③ poppy.json — scripts/lib/poppy_check.mjs 의 문서 판정(MUST 실패 → error). require.poppy 동일.
//   --url 을 주면 미리보기·운영 주소에서 같은 세 파일을 HTTPS로 받아 상태 코드·Content-Type까지 본다
//   (SSRF 가드 통과한 공개 주소만, 리다이렉트는 한 홉씩 검사).
//
// 하지 않는 것: 순위·트래픽·AI 인용 예측. 방화벽/WAF 차단 판정(로봇 규칙만 본다). 사이트 수정.
//
// 사용
//   node scripts/ci_gate.mjs --dir public
//   node scripts/ci_gate.mjs --robots public/robots.txt --llms public/llms.txt --poppy public/.well-known/poppy.json
//   node scripts/ci_gate.mjs --url https://preview.example.com --host example.com
//   옵션: --config .ai-access-gate.json · --paths /,/blog · --strict(warning도 실패) · --json · --host DOMAIN
//
// 종료 코드: 0 통과 · 1 차단(error, --strict면 warning 포함) · 2 사용법 오류

import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRobots, evaluate } from './lib/robots_eval.mjs';
import { checkLlms } from './lib/llms_check.mjs';
import { checkDocument } from './lib/poppy_check.mjs';
import { loadBots } from './lib/bot_list.mjs';
import { safeFetch } from './lib/safe_fetch.mjs';

export const SCHEMA = 'velnoc.ci_gate.v1';

export const DEFAULT_CONFIG = {
  paths: ['/'],
  intentionally_blocked: [],
  // 단(tier)별로 '막혔을 때' 몇 등급으로 올릴지. off 는 보지 않는다.
  on_block: {
    ai_live: 'error',
    ai_index: 'error',
    search_engine: 'error',
    ai_training: 'warning',
    excluded: 'notice',
    robots_token: 'notice',
    watchlist: 'notice',
  },
  require: { robots: false, llms: false, poppy: false },
};

const LEVELS = ['notice', 'warning', 'error'];

export function mergeConfig(user = {}) {
  return {
    paths: Array.isArray(user.paths) && user.paths.length ? user.paths : DEFAULT_CONFIG.paths,
    intentionally_blocked: (user.intentionally_blocked || []).map((s) => String(s).toLowerCase()),
    on_block: { ...DEFAULT_CONFIG.on_block, ...(user.on_block || {}) },
    require: { ...DEFAULT_CONFIG.require, ...(user.require || {}) },
  };
}

/**
 * 순수 판정. inputs: { robots:{text,status,contentType,file}|null, llms:{...}|null, poppy:{...}|null, host }
 * → { schema, verdict:'pass'|'fail', counts, findings, bots }
 */
export function runGate(inputs, userConfig = {}, { strict = false, bots = loadBots() } = {}) {
  const cfg = mergeConfig(userConfig);
  const findings = [];
  const add = (level, id, file, message, line = null) => findings.push({ level, id, file, line, message });

  // ── ① robots.txt ────────────────────────────────────────────
  let botResults = [];
  const r = inputs.robots;
  const robotsFile = r?.file || 'robots.txt';
  if (r?.unreachable) {
    add('error', 'robots.unreachable', r.file, `robots.txt를 받지 못했습니다(${r.reason}). 판정하지 못한 것은 통과로 세지 않습니다.`);
  } else if (!r || r.missing) {
    add(cfg.require.robots ? 'error' : 'warning', 'robots.missing', robotsFile,
      'robots.txt가 없습니다. 대부분의 크롤러는 "제한 없음"으로 읽지만, 의도를 적어 두는 편이 안전합니다.');
  } else if (r.status >= 500) {
    add('error', 'robots.server_error', robotsFile, `robots.txt가 ${r.status}를 돌려줍니다. RFC 9309는 이 경우 크롤러가 사이트 전체를 막힌 것으로 볼 수 있다고 정합니다.`);
  } else if (r.status >= 400) {
    add(cfg.require.robots ? 'error' : 'warning', 'robots.missing', robotsFile, `robots.txt가 ${r.status}입니다(없음으로 해석됩니다).`);
  } else if (/^\s*<(!doctype|html)\b/i.test(r.text)) {
    add('error', 'robots.html', robotsFile, 'robots.txt 자리에 HTML이 옵니다(SPA 폴백·오류 페이지). 크롤러는 규칙을 읽지 못합니다.');
  } else {
    const parsed = parseRobots(r.text);
    const paths = [...new Set([...cfg.paths, ...(inputs.llms && !inputs.llms.missing ? ['/llms.txt'] : []), ...(inputs.poppy && !inputs.poppy.missing ? ['/.well-known/poppy.json'] : [])])];
    botResults = evaluate(parsed, bots, paths).map((res, i) => ({ ...res, tier: bots[i].tier }));
    for (const res of botResults) {
      if (res.verdict === 'allowed') continue;
      const intentional = cfg.intentionally_blocked.includes(res.name.toLowerCase());
      let level = cfg.on_block[res.tier] || 'warning';
      if (level === 'off') continue;
      if (intentional) level = 'notice';
      const manifest = res.blocked_paths.filter((p) => p === '/llms.txt' || p === '/.well-known/poppy.json');
      if (manifest.length && !intentional && ['ai_live', 'ai_index'].includes(res.tier)) level = 'error';
      add(level, intentional ? 'robots.intentional_block' : 'robots.ai_block', robotsFile,
        `${res.name} (${res.tier}) ${res.verdict === 'partial' ? '일부 경로' : '전체 지정 경로'} 차단: ${res.blocked_paths.join(', ')}${intentional ? ' — intentionally_blocked에 적힌 의도한 차단' : ''}`,
        res.line);
    }
  }

  // ── ② llms.txt ──────────────────────────────────────────────
  const l = inputs.llms;
  const llmsFile = l?.file || 'llms.txt';
  if (l?.unreachable) {
    add('error', 'llms.unreachable', l.file, `llms.txt를 받지 못했습니다(${l.reason}). 판정하지 못한 것은 통과로 세지 않습니다.`);
  } else if (!l || l.missing || (l.status >= 400 && l.status < 500)) {
    add(cfg.require.llms ? 'error' : 'notice', 'llms.missing', llmsFile, 'llms.txt가 없습니다(선택 사항 — require.llms가 true일 때만 실패).');
  } else if (l.status >= 500) {
    add('error', 'llms.server_error', llmsFile, `llms.txt가 ${l.status}를 돌려줍니다.`);
  } else {
    for (const f of checkLlms(l.text, { contentType: l.contentType || '' }).findings) add(f.level, f.id, llmsFile, f.message, f.line);
  }

  // ── ③ poppy.json ────────────────────────────────────────────
  const p = inputs.poppy;
  const poppyFile = p?.file || '.well-known/poppy.json';
  if (p?.unreachable) {
    add('error', 'poppy.unreachable', p.file, `poppy.json을 받지 못했습니다(${p.reason}). 판정하지 못한 것은 통과로 세지 않습니다.`);
  } else if (!p || p.missing || (p.status >= 400 && p.status < 500)) {
    add(cfg.require.poppy ? 'error' : 'notice', 'poppy.missing', poppyFile, 'poppy.json이 없습니다(선택 사항 — require.poppy가 true일 때만 실패).');
  } else if (p.status >= 500) {
    add('error', 'poppy.server_error', poppyFile, `poppy.json이 ${p.status}를 돌려줍니다.`);
  } else {
    if (p.contentType && !/^application\/(.+\+)?json\b/i.test(p.contentType)) {
      add('warning', 'poppy.content_type', poppyFile, `Content-Type이 ${p.contentType}입니다. application/json을 권장합니다.`);
    }
    const { checks } = checkDocument(p.text, { servedHost: inputs.host || '' });
    for (const c of checks) {
      if (c.status === 'fail') add(c.level === 'must' ? 'error' : 'warning', `poppy.${c.id}`, poppyFile, c.detail);
      else if (c.status === 'warn') add('warning', `poppy.${c.id}`, poppyFile, c.detail);
    }
  }

  const counts = Object.fromEntries(LEVELS.map((lv) => [lv, findings.filter((f) => f.level === lv).length]));
  const failed = counts.error > 0 || (strict && counts.warning > 0);
  return {
    schema: SCHEMA,
    verdict: failed ? 'fail' : 'pass',
    strict,
    counts,
    findings,
    bots: botResults,
    note: '로봇 규칙·파일 문법만 봅니다. 순위·트래픽·AI 인용을 예측하거나 보장하지 않습니다.',
  };
}

// ── 입력 모으기 ────────────────────────────────────────────────
function readLocal(path) {
  if (!path || !existsSync(path)) return { missing: true, file: path };
  return { text: readFileSync(path, 'utf8'), status: 200, contentType: '', file: path };
}

export async function collectFromUrl(base, opts = {}) {
  const origin = new URL(base).origin;
  const get = async (path) => {
    const res = await safeFetch(origin + path, opts);
    if (!res.ok) return { unreachable: true, reason: res.reason, file: origin + path };
    if (res.status === 404 || res.status === 410) return { missing: true, status: res.status, file: origin + path };
    return { text: res.text, status: res.status, contentType: res.contentType, file: origin + path };
  };
  return { robots: await get('/robots.txt'), llms: await get('/llms.txt'), poppy: await get('/.well-known/poppy.json'), host: new URL(base).hostname };
}

function parseArgs(argv) {
  const a = { strict: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Error(`${k} 값이 없습니다`); i += 1; return argv[i]; };
    if (k === '--dir') a.dir = v();
    else if (k === '--robots') a.robots = v();
    else if (k === '--llms') a.llms = v();
    else if (k === '--poppy') a.poppy = v();
    else if (k === '--url') a.url = v();
    else if (k === '--host') a.host = v();
    else if (k === '--config') a.config = v();
    else if (k === '--paths') a.paths = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--strict') a.strict = true;
    else if (k === '--json') a.json = true;
    else if (k === '-h' || k === '--help') a.help = true;
    else throw new Error(`모르는 옵션: ${k}`);
  }
  return a;
}

export function annotation(f) {
  const kind = f.level === 'error' ? 'error' : f.level === 'warning' ? 'warning' : 'notice';
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const props = [f.file && !/^https?:/.test(f.file) ? `file=${esc(f.file).replace(/,/g, '%2C').replace(/:/g, '%3A')}` : null, f.line ? `line=${f.line}` : null, `title=${esc(f.id)}`].filter(Boolean).join(',');
  return `::${kind} ${props}::${esc(f.message)}`;
}

export function markdownSummary(report) {
  const icon = report.verdict === 'pass' ? '✅' : '❌';
  const out = [`## ${icon} AI access gate — ${report.verdict}`, '',
    `error ${report.counts.error} · warning ${report.counts.warning} · notice ${report.counts.notice}${report.strict ? ' · strict' : ''}`, ''];
  if (report.findings.length) {
    out.push('| level | check | file | line | message |', '|---|---|---|---|---|');
    for (const f of report.findings) out.push(`| ${f.level} | ${f.id} | ${f.file || ''} | ${f.line ?? ''} | ${String(f.message).replace(/\|/g, '\\|')} |`);
    out.push('');
  }
  out.push(`> ${report.note}`);
  return out.join('\n');
}

export async function main(argv = process.argv.slice(2), { env = process.env, stdout = process.stdout, fetchOpts = {} } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (err) { stdout.write(`${err.message}\n`); return 2; }
  if (args.help || (!args.dir && !args.url && !args.robots && !args.llms && !args.poppy)) {
    stdout.write('사용: ci_gate.mjs --dir public | --url https://preview.example.com | --robots F --llms F --poppy F [--config F] [--paths /,/blog] [--strict] [--json]\n');
    return 2;
  }
  let userConfig = {};
  const configPath = args.config || (args.dir && existsSync(join(args.dir, '.ai-access-gate.json')) ? join(args.dir, '.ai-access-gate.json') : null)
    || (existsSync('.ai-access-gate.json') ? '.ai-access-gate.json' : null);
  if (configPath) {
    try { userConfig = JSON.parse(readFileSync(configPath, 'utf8')); } catch (err) { stdout.write(`설정 파일을 읽지 못했습니다(${configPath}): ${err.message}\n`); return 2; }
  }
  if (args.paths) userConfig.paths = args.paths;

  let inputs;
  if (args.url) {
    try { new URL(args.url); } catch { stdout.write('--url 이 올바른 주소가 아닙니다\n'); return 2; }
    inputs = await collectFromUrl(args.url, fetchOpts);
    if (args.host) inputs.host = args.host;
  } else {
    const dir = args.dir ? resolve(args.dir) : null;
    inputs = {
      robots: readLocal(args.robots || (dir && join(dir, 'robots.txt'))),
      llms: readLocal(args.llms || (dir && join(dir, 'llms.txt'))),
      poppy: readLocal(args.poppy || (dir && join(dir, '.well-known', 'poppy.json'))),
      host: args.host || '',
    };
    // 주석이 저장소 기준 경로를 가리키도록 상대 경로로 돌린다
    for (const key of ['robots', 'llms', 'poppy']) {
      if (inputs[key].file) inputs[key].file = inputs[key].file.startsWith(process.cwd() + '/') ? inputs[key].file.slice(process.cwd().length + 1) : inputs[key].file;
    }
  }
  const report = runGate(inputs, userConfig, { strict: args.strict });
  if (args.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    if (env.GITHUB_ACTIONS === 'true') for (const f of report.findings) stdout.write(`${annotation(f)}\n`);
    stdout.write(`ai_access_gate ${report.verdict}  error=${report.counts.error} warning=${report.counts.warning} notice=${report.counts.notice}\n`);
    for (const f of report.findings) stdout.write(`  [${f.level}] ${f.id}  ${f.file || ''}${f.line ? `:${f.line}` : ''}  ${f.message}\n`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    try { appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdownSummary(report)}\n`); } catch { /* 요약은 보조 출력이다 */ }
  }
  return report.verdict === 'pass' ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
