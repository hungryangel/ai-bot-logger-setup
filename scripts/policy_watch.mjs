#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// policy_watch.mjs — AI 크롤러 정책 감시 루프. 몇 번을 다시 돌려도 같은 입력이면 같은 결과다.
//
// 한 번 돌 때 하는 일
//   ① 로컬 규칙 일관성(네트워크 없음): 수신기 정본(bots.mjs) · references/bot-tokens.tsv ·
//      references/bot-purposes.json 이 같은 봇·같은 분류를 말하는가. 대체 스냅샷 만료일. 감시 목록의 나이
//   ② 공식 IP 피드(수신기와 같은 8개): 받아지는가 · 파싱되는가 · 대역이 늘었나 줄었나
//   ③ 공식 문서 페이지: 기대한 UA 토큰이 아직 있는가 · 정본에 없는 새 UA 후보가 보이는가 · 내용이 바뀌었나
//   → P0~P3 발견 목록 + '사람이 검토할 규칙 변경 제안'. 규칙 파일을 스스로 고치지 않는다.
//
// 상태 파일(--state)에 지난 실행의 지문을 남겨 다음 실행과 비교한다. 상태가 없으면 첫 실행이다
// (변경 판정은 하지 않고 기준선만 남긴다).
//
// 사용
//   node scripts/policy_watch.mjs --state .policy-watch/state.json                 # 온라인
//   node scripts/policy_watch.mjs --offline scripts/fixtures/policy/run1 --state s.json --now 2026-12-24T00:00:00Z
//   옵션: --sources F · --json · --md FILE · --fail-on P0|P1|P2|P3|none (기본 P0) · --local-only
//
// 오프라인 디렉터리: <source id>.body (+ 선택 <id>.status, 숫자 한 줄). 파일이 없으면 '받지 못함'.
// 종료 코드: 0 · 1(--fail-on 이상 발견) · 2 사용법 오류

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOT_REGISTRY } from '../templates/cloudflare-receiver/src/bots.mjs';
import { REMOTE_FEEDS, STATIC_FEEDS, STATIC_FEED_TRUST_HOURS, parseFeedJson } from '../templates/cloudflare-receiver/src/feeds.mjs';
import { readTokenTsv, PURPOSES_JSON } from './lib/bot_list.mjs';
import { safeFetch } from './lib/safe_fetch.mjs';
import { SEVERITIES, atLeast, rank } from './lib/severity.mjs';

export const SCHEMA = 'velnoc.policy_watch.v1';
export const SOURCES_JSON = fileURLToPath(new URL('../references/policy-sources.json', import.meta.url));
const FEED_SHRINK_RATIO = 0.5;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// UA 토큰처럼 생긴 낱말 — 끝이 Bot/bot/-User/-Agent/Crawler/Spider/-Extended
const TOKEN_LIKE = /\b[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?:Bot|bot|-User|-Agent|Agent|Crawler|crawler|Spider|spider|-Extended)\b/g;

export function tokenCandidates(text) {
  return [...new Set(String(text).match(TOKEN_LIKE) || [])];
}

export function knownTokens(tsvRows = readTokenTsv(), purposes = JSON.parse(readFileSync(PURPOSES_JSON, 'utf8'))) {
  const set = new Set();
  for (const r of tsvRows) { set.add(r.name.toLowerCase()); for (const t of r.tokens) set.add(t.toLowerCase()); }
  for (const b of [...(purposes.bots || []), ...(purposes.watchlist || [])]) {
    set.add(String(b.name).toLowerCase());
    for (const t of b.ua_tokens || []) set.add(String(t).toLowerCase());
  }
  for (const b of BOT_REGISTRY) { set.add(b.name.toLowerCase()); for (const t of b.ua) set.add(t); }
  return set;
}

// ── ① 로컬 규칙 일관성 ───────────────────────────────────────────
export function checkLocalRules({ now, sources, tsvRows = readTokenTsv(), purposes = JSON.parse(readFileSync(PURPOSES_JSON, 'utf8')) }) {
  const out = [];
  const add = (severity, key, title, detail) => out.push({ severity, key, title, detail, source: 'local', measured_at: now.toISOString() });
  const tsvByName = new Map(tsvRows.map((r) => [r.name.toLowerCase(), r]));
  const purByName = new Map((purposes.bots || []).map((b) => [String(b.name).toLowerCase(), b]));
  for (const bot of BOT_REGISTRY) {
    if (bot.watchlist) continue;
    const name = bot.name.toLowerCase();
    const row = tsvByName.get(name);
    if (!row) add('P0', `local.tsv_missing.${bot.id}`, `${bot.name}: references/bot-tokens.tsv에 없습니다`, '수신기 정본에는 있는데 robots 판정 목록에 없습니다. check_access.sh·CI 게이트가 이 봇을 보지 못합니다.');
    else if (row.group !== bot.group) add('P0', `local.tsv_group.${bot.id}`, `${bot.name}: 분류 불일치(tsv ${row.group} ≠ 정본 ${bot.group})`, '같은 봇이 두 목록에서 다른 목적에 있습니다. 합산 금지 규칙이 깨집니다.');
    const p = purByName.get(name);
    if (!p) add('P0', `local.purposes_missing.${bot.id}`, `${bot.name}: references/bot-purposes.json에 없습니다`, '문서용 분류표에 이 봇이 빠졌습니다.');
    else {
      if (p.group !== bot.group) add('P0', `local.purposes_group.${bot.id}`, `${bot.name}: 분류 불일치(purposes ${p.group} ≠ 정본 ${bot.group})`, '문서와 수신기가 다른 목적을 말합니다.');
      // ip_list 가 .json 이면 기계가 읽는 대역 목록이다(문서 링크는 대역 목록이 아니다)
      const listsJson = typeof p.ip_list === 'string' && /\.json(\?|$)/i.test(p.ip_list);
      if (((listsJson && !bot.feed) || (!p.ip_list && bot.feed)) && !bot.feedShared) add('P2', `local.purposes_feed.${bot.id}`, `${bot.name}: IP 목록 표기 차이`, `bot-purposes.json ip_list=${p.ip_list || '없음'}, 정본 feed=${bot.feed || '없음'}. 문서 표기를 확인하세요.`);
    }
  }
  const regNames = new Set(BOT_REGISTRY.map((b) => b.name.toLowerCase()));
  for (const row of tsvRows) {
    if (row.kind === 'token' || row.watchlist) continue;
    if (!regNames.has(row.name.toLowerCase())) add('P0', `local.tsv_extra.${row.name}`, `${row.name}: tsv에만 있습니다`, 'robots 판정 목록에는 있는데 수신기 정본에 없습니다. 수집되면 미등록으로 떨어집니다.');
  }
  // 대체 스냅샷 만료 — 크론이 늘려 주지 않는 날짜다
  for (const feed of STATIC_FEEDS) {
    const expires = Date.parse(`${feed.as_of}T00:00:00Z`) + STATIC_FEED_TRUST_HOURS * 3600000;
    const days = (expires - now.getTime()) / 86400000;
    const detail = `${feed.provider} 스냅샷 as_of ${feed.as_of}, 신뢰기한 ${new Date(expires).toISOString().slice(0, 10)}. 원격 피드가 살아 있으면 영향이 없고, 원격이 실패하면 이 날 뒤로는 not_checked로 내려갑니다.`;
    if (days <= 0) add('P1', `local.static_expired.${feed.provider}`, `${feed.provider}: 대체 스냅샷 만료`, `${detail} 원본과 다시 대조해 as_of를 갱신하세요.`);
    else if (days <= 3) add('P2', `local.static_expiring.${feed.provider}`, `${feed.provider}: 대체 스냅샷 ${Math.ceil(days)}일 안에 만료`, detail);
    else add('P3', `local.static_ok.${feed.provider}`, `${feed.provider}: 대체 스냅샷 유효(${Math.floor(days)}일 남음)`, detail);
  }
  const age = (now.getTime() - Date.parse(`${sources.as_of}T00:00:00Z`)) / 86400000;
  if (age > (sources.review_after_days || 90)) add('P2', 'local.sources_stale', `감시 목록이 ${Math.floor(age)}일 지났습니다`, 'references/policy-sources.json의 URL·기대 토큰을 다시 검토하세요.');
  return out;
}

// ── ②③ 원격 소스 ────────────────────────────────────────────────
export function allSources(sources) {
  const feeds = REMOTE_FEEDS.map((f) => ({ id: `feed-${f.provider}`, kind: 'ip_feed', provider: f.provider, url: f.url, operator: f.label }));
  return [...feeds, ...(sources.sources || [])];
}

async function readSource(src, { offlineDir, fetchOpts }) {
  if (offlineDir) {
    const body = join(offlineDir, `${src.id}.body`);
    if (!existsSync(body)) return { ok: false, reason: 'offline_missing', status: 0 };
    const statusFile = join(offlineDir, `${src.id}.status`);
    const status = existsSync(statusFile) ? Number(readFileSync(statusFile, 'utf8').trim()) : 200;
    return { ok: true, status, text: readFileSync(body, 'utf8'), contentType: '', finalUrl: src.url };
  }
  return safeFetch(src.url, { headers: { 'user-agent': 'ai-bot-logger-policy-watch/0.8 (+https://github.com/hungryangel/ai-bot-logger-setup)', accept: 'text/html,application/json;q=0.9,*/*;q=0.5' }, ...fetchOpts });
}

export function judgeSource(src, res, prev, { now, known, ignore }) {
  const findings = [];
  const measuredAt = now.toISOString();
  const add = (severity, key, title, detail) => findings.push({ severity, key, title, detail, source: src.url, measured_at: measuredAt });
  const next = { kind: src.kind, url: src.url, failures: prev?.failures || 0, last_ok_at: prev?.last_ok_at || null };
  if (!res.ok || res.status < 200 || res.status >= 300) {
    next.failures += 1;
    const why = res.ok ? `HTTP ${res.status}` : res.reason;
    const sev = src.kind === 'ip_feed' ? (next.failures >= 2 ? 'P0' : 'P1') : (next.failures >= 2 ? 'P1' : 'P2');
    add(sev, `${src.id}.unreachable`, `${src.operator || src.id}: 받지 못함(${why}, 연속 ${next.failures}회)`,
      src.kind === 'ip_feed' ? '수신기 크론도 같은 주소를 씁니다. 계속 실패하면 이 피드를 쓰는 봇은 not_checked로 내려갑니다.' : '문서가 옮겨졌을 수 있습니다. 판정하지 못한 것은 통과로 세지 않습니다.');
    for (const k of ['hash', 'prefixes', 'tokens', 'creation_time', 'candidates']) if (prev && k in prev) next[k] = prev[k];
    return { findings, next };
  }
  next.failures = 0;
  next.last_ok_at = measuredAt;
  if (src.kind === 'ip_feed') {
    const cidrs = parseFeedJson(res.text).sort();
    let creation = null;
    try { creation = JSON.parse(res.text).creationTime || null; } catch { /* parse 실패는 아래 */ }
    next.prefixes = cidrs;
    next.creation_time = creation;
    next.hash = sha256(cidrs.join('\n'));
    if (!cidrs.length) {
      // 파손된 응답으로 기준선을 덮지 않는다 — 다음 정상 응답은 마지막 정상 대역과 비교한다
      next.prefixes = prev?.prefixes || null;
      next.hash = prev?.hash || null;
      next.creation_time = prev?.creation_time || null;
      add('P0', `${src.id}.unparseable`, `${src.operator}: 피드를 읽을 수 없거나 비어 있음`, '형식이 바뀌었을 수 있습니다. 수신기는 이 피드를 실패로 처리하고 이전 대역을 만료까지 씁니다. feeds.mjs parseFeedJson을 확인하세요.');
      return { findings, next };
    }
    if (!prev || !prev.prefixes) {
      add('P3', `${src.id}.baseline`, `${src.operator}: 기준선 기록(${cidrs.length}개 대역)`, '첫 실행이라 비교 대상이 없습니다.');
      return { findings, next };
    }
    const before = new Set(prev.prefixes);
    const after = new Set(cidrs);
    const added = cidrs.filter((c) => !before.has(c));
    const removed = prev.prefixes.filter((c) => !after.has(c));
    if (prev.prefixes.length >= 4 && cidrs.length < prev.prefixes.length * FEED_SHRINK_RATIO) {
      add('P1', `${src.id}.shrunk`, `${src.operator}: 대역이 절반 아래로 줄었음(${prev.prefixes.length}→${cidrs.length})`, '수신기는 이런 급감을 받아들이지 않고 이전 목록을 유지합니다(FEED_SHRINK_RATIO). 공식 공지를 확인하세요.');
    } else if (added.length || removed.length) {
      add('P2', `${src.id}.changed`, `${src.operator}: 대역 변경 +${added.length} −${removed.length}`, `추가 예: ${added.slice(0, 3).join(', ') || '없음'} · 제거 예: ${removed.slice(0, 3).join(', ') || '없음'}. 수신기 크론이 6시간마다 자동 반영합니다.`);
    } else {
      add('P3', `${src.id}.unchanged`, `${src.operator}: 변화 없음(${cidrs.length}개)`, creation && creation !== prev.creation_time ? `creationTime만 ${prev.creation_time} → ${creation}` : '지난 실행과 같습니다.');
    }
    return { findings, next };
  }
  // doc_page
  const text = /<html|<body|<div/i.test(res.text) ? htmlToText(res.text) : String(res.text).replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  next.hash = sha256(text);
  next.tokens = (src.expect_tokens || []).filter((t) => lower.includes(t.toLowerCase()));
  const candidates = tokenCandidates(text).filter((t) => !known.has(t.toLowerCase()) && !ignore.has(t.toLowerCase()));
  next.candidates = candidates;
  for (const t of src.expect_tokens || []) {
    if (!next.tokens.includes(t)) add('P1', `${src.id}.token_missing.${t}`, `${src.operator}: 공식 문서에서 ${t}를 찾지 못함`, '토큰 이름이 바뀌었거나 문서가 옮겨졌을 수 있습니다. 바꾸기 전에 사람이 원문을 확인하세요.');
  }
  for (const c of candidates) {
    add('P1', `${src.id}.new_token.${c}`, `${src.operator}: 정본에 없는 UA 후보 ${c}`, `제안(검토 후 반영): references/bot-tokens.tsv에 "${c}\t${c}\t<목적>\tua\t0", bots.mjs BOT_REGISTRY와 bot-purposes.json에 같은 목적으로 추가. 목적은 벤더 문서로 확인하고, 확인 못 하면 assumed:true.`);
  }
  if (!prev || !prev.hash) add('P3', `${src.id}.baseline`, `${src.operator}: 기준선 기록`, `기대 토큰 ${next.tokens.length}/${(src.expect_tokens || []).length} 확인.`);
  else if (prev.hash !== next.hash) add('P2', `${src.id}.changed`, `${src.operator}: 문서 내용이 바뀜`, '자동 판정은 토큰 유무까지만 합니다. 크롤러 목적·차단 방법 문구가 바뀌었는지 원문을 읽어 보세요.');
  else add('P3', `${src.id}.unchanged`, `${src.operator}: 변화 없음`, '지난 실행과 같은 본문입니다.');
  return { findings, next };
}

export async function runWatch({ now = new Date(), sourcesPath = SOURCES_JSON, state = null, offlineDir = null, localOnly = false, fetchOpts = {} } = {}) {
  const sources = JSON.parse(readFileSync(sourcesPath, 'utf8'));
  const findings = checkLocalRules({ now, sources });
  const nextState = { schema: 'velnoc.policy_watch_state.v1', updated_at: now.toISOString(), runs: (state?.runs || 0) + 1, sources: { ...(state?.sources || {}) } };
  if (!localOnly) {
    const known = knownTokens();
    const ignore = new Set((sources.ignore_tokens || []).map((t) => t.toLowerCase()));
    for (const src of allSources(sources)) {
      const res = await readSource(src, { offlineDir, fetchOpts });
      const { findings: f, next } = judgeSource(src, res, state?.sources?.[src.id], { now, known, ignore });
      findings.push(...f);
      nextState.sources[src.id] = next;
    }
  }
  findings.sort((a, b) => rank(a.severity) - rank(b.severity) || a.key.localeCompare(b.key));
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));
  return {
    report: {
      schema: SCHEMA,
      measured_at: now.toISOString(),
      mode: localOnly ? 'local_only' : offlineDir ? 'offline_replay' : 'online',
      first_run: !state,
      counts,
      findings,
      // bot_alert.mjs --events 로 그대로 넘길 수 있는 모양(P3 기록은 알림에서 뺀다)
      events: findings.filter((f) => f.severity !== 'P3').map((f) => ({ key: `policy.${f.key}`, severity: f.severity, title: f.title, detail: f.detail, source: f.source, measured_at: f.measured_at })),
      note: '공식 문서와 IP 피드의 변화를 알려 줄 뿐, 규칙 파일을 스스로 바꾸지 않습니다. 제안은 사람이 원문을 확인한 뒤 반영합니다.',
    },
    state: nextState,
  };
}

export function toMarkdown(report) {
  const lines = [`# AI crawler policy watch — ${report.measured_at}`, '', `mode ${report.mode} · P0 ${report.counts.P0} · P1 ${report.counts.P1} · P2 ${report.counts.P2} · P3 ${report.counts.P3}`, ''];
  lines.push('| severity | finding | source | measured at |', '|---|---|---|---|');
  for (const f of report.findings) lines.push(`| ${f.severity} | ${f.title.replace(/\|/g, '\\|')} | ${f.source} | ${f.measured_at} |`);
  lines.push('', `> ${report.note}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const a = { failOn: 'P0' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Error(`${k} 값이 없습니다`); i += 1; return argv[i]; };
    if (k === '--state') a.state = v();
    else if (k === '--offline') a.offline = v();
    else if (k === '--sources') a.sources = v();
    else if (k === '--now') a.now = v();
    else if (k === '--json') a.json = true;
    else if (k === '--md') a.md = v();
    else if (k === '--out') a.out = v();
    else if (k === '--fail-on') a.failOn = v();
    else if (k === '--local-only') a.localOnly = true;
    else throw new Error(`모르는 옵션: ${k}`);
  }
  if (a.failOn !== 'none' && !SEVERITIES.includes(a.failOn)) throw new Error('--fail-on 은 P0·P1·P2·P3·none');
  return a;
}

export async function main(argv = process.argv.slice(2), { stdout = process.stdout, fetchOpts = {} } = {}) {
  let a;
  try { a = parseArgs(argv); } catch (err) { stdout.write(`${err.message}\n`); return 2; }
  const now = a.now ? new Date(a.now) : new Date();
  if (Number.isNaN(now.getTime())) { stdout.write('--now 가 올바른 시각이 아닙니다\n'); return 2; }
  let state = null;
  if (a.state && existsSync(a.state)) {
    try { state = JSON.parse(readFileSync(a.state, 'utf8')); } catch { stdout.write('상태 파일이 깨졌습니다 — 새 기준선으로 시작합니다\n'); }
  }
  const { report, state: next } = await runWatch({ now, sourcesPath: a.sources || SOURCES_JSON, state, offlineDir: a.offline ? resolve(a.offline) : null, localOnly: a.localOnly, fetchOpts });
  if (a.state) { mkdirSync(dirname(resolve(a.state)), { recursive: true }); writeFileSync(a.state, `${JSON.stringify(next, null, 2)}\n`); }
  if (a.out) { mkdirSync(dirname(resolve(a.out)), { recursive: true }); writeFileSync(a.out, `${JSON.stringify(report, null, 2)}\n`); }
  if (a.md) { mkdirSync(dirname(resolve(a.md)), { recursive: true }); writeFileSync(a.md, `${toMarkdown(report)}\n`); }
  if (a.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    stdout.write(`policy_watch ${report.mode}  P0=${report.counts.P0} P1=${report.counts.P1} P2=${report.counts.P2} P3=${report.counts.P3}  measured_at=${report.measured_at}\n`);
    for (const f of report.findings) if (f.severity !== 'P3') stdout.write(`  [${f.severity}] ${f.title}  (${f.source})\n`);
  }
  if (a.failOn === 'none') return 0;
  return report.findings.some((f) => atLeast(f.severity, a.failOn)) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
