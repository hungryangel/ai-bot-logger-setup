#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// build_agensi_zip.mjs — Agensi 제출용 스킬 ZIP을 다시 만든다. 의존성 없음(node:zlib 만), 결정적 출력.
//
//   node scripts/build_agensi_zip.mjs                 # → dist/agensi/ai-bot-logger-setup-v<버전>.zip (+ .sha256, manifest.json)
//   node scripts/build_agensi_zip.mjs --out DIR --check
//
// 담는 것: agensi/package.json 의 include 목록(SKILL.md·README·LICENSE·CHANGELOG·references·scripts·templates 소스·
//          examples·docs 안내서·action.yml). 시험·픽스처·데모 동기화 도구는 개발용이라 뺀다.
// 막는 것: .env·.dev.vars·*.local.*·node_modules·.wrangler·.git·dist·.DS_Store·*.log, 그리고 비밀처럼 보이는 문자열
//          (개인 키·Slack/Discord 웹훅 주소·GitHub/OpenAI/AWS 키 모양). 하나라도 걸리면 ZIP을 쓰지 않는다.
// 같은 파일이면 같은 바이트가 나온다(정렬된 항목, 고정 시각 2026-12-25 00:00, 고정 권한).
// 종료 코드: 0 · 1(검사 실패) · 2 사용법 오류

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SPEC_PATH = join(ROOT, 'agensi', 'package.json');

export const FORBIDDEN_PATH = [
  /(^|\/)\.env(\.|$)/, /(^|\/)\.dev\.vars$/, /\.local\./, /(^|\/)node_modules\//, /(^|\/)\.wrangler\//, /(^|\/)\.git\//,
  /(^|\/)dist\//, /(^|\/)\.tmp\//, /(^|\/)\.DS_Store$/, /\.log$/, /(^|\/)\.policy-watch\//, /(^|\/)\.bot-alert\//,
  /(^|\/)\.bot-logger(\/|$)/, /\.sqlite(?:3)?(?:[-.].*)?$/i, /(^|\/)config\.json$/, /\.(?:pem|key|p12|pfx|db)$/i,
  /(^|\/)test\//, /(^|\/)fixtures\//, /(^|\/)test_[^/]+\.sh$/,
];
export const SECRET_PATTERNS = [
  { id: 'private_key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'slack_webhook', re: /hooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{12,}/ },
  { id: 'discord_webhook', re: /discord(app)?\.com\/api\/webhooks\/\d{10,}\/[A-Za-z0-9_-]{30,}/ },
  { id: 'github_token', re: /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{30,}/ },
  { id: 'openai_key', re: /\bsk-(proj-)?[A-Za-z0-9]{32,}/ },
  { id: 'aws_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'local_config', re: /"(?:INGEST_SECRET|READ_API_TOKEN|RATE_SALT|SLOT_SECRET)"\s*:\s*"[a-fA-F0-9]{64}"/ },
  { id: 'assigned_secret', re: /\b(INGEST_SECRET|READ_API_TOKEN)\s*=\s*"(?!REPLACE|\{\{)[^"\s]{8,}"/ },
];

// DOS 시각 2026-12-25 00:00:00
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 25;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const info=lstatSync(p);
    if (!info.isFile() && !info.isDirectory()) throw Error('Refusing symlink or special file in package');
    if (info.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function collectFiles(spec, root = ROOT) {
  const files = new Set();
  for (const item of spec.include) {
    if (!item || item.startsWith('/') || item.includes('\\') || item.split('/').includes('..')) throw Error('Out-of-tree package path');
    const abs = join(root, item);
    if (!existsSync(abs)) throw new Error(`include 항목이 없습니다: ${item}`);
    const info=lstatSync(abs);
    if (!info.isFile() && !info.isDirectory()) throw Error('Refusing symlink or special file in package');
    if (info.isDirectory()) for (const f of walk(abs)) files.add(relative(root, f).split(sep).join('/'));
    else files.add(item);
  }
  const excluded = [];
  const kept = [];
  for (const f of [...files].sort()) {
    if (FORBIDDEN_PATH.some((re) => re.test(f)) || (spec.exclude || []).some((x) => f === x || f.startsWith(`${x.replace(/\/$/, '')}/`))) excluded.push(f);
    else kept.push(f);
  }
  return { kept, excluded };
}

export function scanSecrets(rel, buf) {
  if (buf.includes(0)) return []; // 이진 파일(GIF 등)
  const text = buf.toString('utf8');
  return SECRET_PATTERNS.filter((p) => p.re.test(text)).map((p) => ({ file: rel, pattern: p.id }));
}

export function readFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return fm;
}

export function zipEntries(entries) {
  // entries: [{ name, data:Buffer, mode }] — 이름 순서 그대로 쓴다
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data) >>> 0;
    const deflated = deflateRawSync(e.data, { level: 9 });
    const useDeflate = deflated.length < e.data.length;
    const body = useDeflate ? deflated : e.data;
    const method = useDeflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10); central.writeUInt16LE(DOS_TIME, 12); central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32); central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((0o100000 | e.mode) << 16) >>> 0, 38); central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** ZIP 중앙 디렉터리 읽기(시험·--check 용) → [{ name, size, mode }] */
export function listZip(buf) {
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error('ZIP 끝 레코드가 없습니다');
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('중앙 디렉터리 손상');
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    out.push({ name: buf.slice(p + 46, p + 46 + nameLen).toString('utf8'), size: buf.readUInt32LE(p + 24), mode: (buf.readUInt32LE(p + 38) >>> 16) & 0o777 });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

export function build({ root = ROOT, outDir = join(root, 'dist', 'agensi'), write = true } = {}) {
  const spec = JSON.parse(readFileSync(join(root, 'agensi', 'package.json'), 'utf8'));
  const problems = [];
  const skill = readFileSync(join(root, 'SKILL.md'), 'utf8');
  const fm = readFrontmatter(skill);
  if (!fm) problems.push('SKILL.md 앞머리(frontmatter)가 없습니다');
  else {
    if (fm.name !== spec.skill_name) problems.push(`SKILL.md name(${fm.name}) ≠ agensi/package.json skill_name(${spec.skill_name})`);
    // 스킬 로더는 SKILL.md 의 name 과 그 파일이 든 폴더 이름이 같기를 기대한다 — ZIP 루트 폴더를 name 에 맞춘다
    if (spec.root_dir !== fm.name) problems.push(`ZIP 루트 폴더(${spec.root_dir}) ≠ SKILL.md name(${fm.name})`);
    if (fm.version !== spec.version) problems.push(`SKILL.md version(${fm.version}) ≠ agensi/package.json version(${spec.version})`);
    if (fm.license !== 'MIT') problems.push('SKILL.md license가 MIT가 아닙니다');
    if (!fm.description) problems.push('SKILL.md description이 없습니다');
  }
  const { kept, excluded } = collectFiles(spec, root);
  for (const req of spec.required) if (!kept.includes(req)) problems.push(`필수 파일이 빠졌습니다: ${req}`);
  const entries = [];
  const manifest = [];
  for (const rel of kept) {
    const data = readFileSync(join(root, rel));
    problems.push(...scanSecrets(rel, data).map((s) => `비밀처럼 보이는 문자열(${s.pattern}): ${s.file}`));
    const mode = /\.sh$/.test(rel) || (rel.endsWith('.mjs') && data.subarray(0,2).toString()==='#!') ? 0o755 : 0o644;
    entries.push({ name: `${spec.root_dir}/${rel}`, data, mode });
    manifest.push({ path: rel, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  }
  const zipName = `${spec.zip_basename || spec.root_dir}-v${spec.version}.zip`;
  const result = { zipName, version: spec.version, files: kept.length, excluded, problems, manifest };
  if (problems.length) return { ...result, ok: false };
  const zip = zipEntries(entries);
  const sha = createHash('sha256').update(zip).digest('hex');
  if (write) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, zipName), zip);
    writeFileSync(join(outDir, `${zipName}.sha256`), `${sha}  ${zipName}\n`);
    writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify({ schema: 'velnoc.agensi_manifest.v1', name: spec.skill_name, version: spec.version, zip: zipName, zip_sha256: sha, built_at_fixed: '2026-12-25T00:00:00', files: manifest }, null, 2)}\n`);
  }
  return { ...result, ok: true, bytes: zip.length, sha256: sha, zip, outDir };
}

export function main(argv = process.argv.slice(2), { stdout = process.stdout } = {}) {
  let outDir = join(ROOT, 'dist', 'agensi');
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) { outDir = resolve(argv[i + 1]); i += 1; }
    else if (argv[i] === '--check') check = true;
    else { stdout.write(`모르는 옵션: ${argv[i]}\n`); return 2; }
  }
  const r = build({ outDir, write: !check });
  if (!r.ok) {
    stdout.write(`agensi_zip FAIL\n${r.problems.map((p) => `  - ${p}`).join('\n')}\n`);
    return 1;
  }
  stdout.write(`agensi_zip ok  ${check ? '(check only) ' : `${join(relative(ROOT, outDir), r.zipName)} `}files=${r.files} bytes=${r.bytes} sha256=${r.sha256}\n`);
  stdout.write(`  excluded (dev files): ${r.excluded.length}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
