// SPDX-License-Identifier: MIT
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { botLoggerDays, parseGscExport, parseGa4Csv, buildComparison, toHtml, toMarkdown, main as compareMain } from '../compare_ai_search.mjs';
import { lintText, main as lintMain } from '../evidence_lint.mjs';
import { build, listZip, scanSecrets, collectFiles, readFrontmatter } from '../build_agensi_zip.mjs';
import { ROOT, tmpDir, cleanup, sink } from './helpers/tmp.mjs';

const DAILY = join(ROOT, 'examples/alerts/daily');
const payloads = readdirSync(DAILY).sort().map((f) => JSON.parse(readFileSync(join(DAILY, f), 'utf8')));
const gsc = parseGscExport(JSON.parse(readFileSync(join(ROOT, 'examples/ai-search-compare/gsc-generative-ai.sample.json'), 'utf8')));
const ga4 = parseGa4Csv(readFileSync(join(ROOT, 'examples/ai-search-compare/ga4-generative-ai.sample.csv'), 'utf8'));
const NOW = new Date('2026-12-23T00:00:00Z');

// ── 비교표 ──────────────────────────────────────────────────────
test('비교: 두 출처를 더하거나 나누지 않는다 — 합계·비율 키가 어디에도 없다', () => {
  const doc = buildComparison({ bot: botLoggerDays(payloads), google: gsc, ga4, now: NOW });
  assert.equal(doc.sum_across_sources, false);
  assert.equal(doc.derived_metrics, false);
  const keys = new Set();
  const walk = (o) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { keys.add(k); walk(v); } };
  walk(doc.rows);
  for (const k of keys) assert.ok(!/total|sum|per_visit|ratio|score|combined/i.test(k), k);
  assert.ok(doc.notes.some((n) => /Pacific Time/.test(n)));
});

test('비교: 미측정 상태 — not_provided · pending(48시간) · before_available · 수신기 마감 상태', () => {
  const doc = buildComparison({ bot: botLoggerDays(payloads), google: gsc, ga4, now: NOW, availableSince: '2026-12-15' });
  const row = (d) => doc.rows.find((r) => r.date === d);
  assert.equal(row('2026-12-14').google_ai_search_console.state, 'before_available');
  assert.equal(row('2026-12-15').google_ai_search_console.state, 'measured');
  assert.equal(row('2026-12-19').google_ai_search_console.state, 'not_provided');
  assert.equal(row('2026-12-19').google_ai_search_console.impressions, null);
  assert.equal(row('2026-12-19').google_ai_ga4.state, 'not_provided');
  assert.equal(row('2026-12-21').google_ai_search_console.state, 'pending');
  assert.equal(row('2026-12-21').google_ai_search_console.impressions, 120);
  assert.equal(row('2026-12-21').bot_logger.final, true);
  assert.equal(row('2026-12-22').bot_logger.status, 'partial_missing');
  assert.equal(row('2026-12-22').bot_logger.final, false);
  assert.equal(row('2026-12-23').bot_logger.status, 'not_closed');
  assert.equal(doc.sources.google_ai_search_console.scope, 'generativeAi');
  assert.equal(doc.sources.google_ai_search_console.delay_hours, 48);
});

test('비교: GA4 CSV — YYYYMMDD, 백분율, 한글 열 이름, 따옴표·쉼표, 빈 줄은 0이 아님', () => {
  const r = parseGa4Csv('﻿날짜,노출수,클릭수,클릭률\n"20261201","1,234",12,"0.97%"\n20261202,,,\n');
  assert.deepEqual(r.rows.get('2026-12-01'), { impressions: 1234, clicks: 12, ctr: 0.0097 });
  assert.equal(r.rows.has('2026-12-02'), false);
  assert.throws(() => parseGa4Csv('a,b\n1,2\n'), /날짜 열이 없습니다/);
  assert.deepEqual([...parseGa4Csv('Date,Clicks\n20261201,3\nGrand total,3\n').rows.keys()], ['2026-12-01']);
});

test('비교: GA4 빈 CSV·일자 없는 내보내기·날짜 중복은 오류, GSC API 대안을 안내', () => {
  for (const [csv, re] of [
    ['', /데이터 행이 없습니다/],
    ['# only comments\nDate,Clicks\n', /데이터 행이 없습니다/],
    ['Page,Impressions,Clicks\n/a,10,1\n', /날짜 열이 없습니다/],
    ['Date,Clicks\n20261201,1\n20261201,2\n', /날짜가 중복됩니다/],
    ['Date,Clicks\nDec 1 – Dec 21,9\n', /날짜를 읽지 못했습니다/],
    ['Date,Clicks\n20261201,\n', /일별 행이 없습니다/],
  ]) {
    assert.throws(() => parseGa4Csv(csv), (e) => re.test(e.message) && (/데이터 행|날짜 열|날짜를 읽지|일별 행/.test(e.message) ? /--gsc/.test(e.message) : true), csv);
  }
});

const wrap = (body, rows = [{ keys: ['2026-12-01'], clicks: 1, impressions: 10, ctr: 0.1 }]) => ({
  schema: 'velnoc.google_ai_export.v1', property: 'sc-domain:a.example', fetched_at: '2026-12-23T00:00:00Z', request: { method: 'POST', body }, response: { rows },
});
const AI_BODY = { startDate: '2026-12-01', endDate: '2026-12-21', type: 'web', scope: 'generativeAi', dimensions: ['date'] };

test('비교: GSC는 request.body에 type:web·scope:generativeAi·dimensions:[date]가 명시된 래퍼만 AI로 받는다', () => {
  const ok = parseGscExport(wrap(AI_BODY));
  assert.equal(ok.rows.get('2026-12-01').impressions, 10);
  assert.deepEqual([ok.meta.type, ok.meta.scope, ok.meta.dimensions], ['web', 'generativeAi', ['date']]);
  // 원본 응답(래퍼 없음)은 AI인지 알 수 없다 → 거부
  assert.throws(() => parseGscExport({ rows: [{ keys: ['2026-12-01'], clicks: 1 }] }), /래퍼여야 합니다.*overall/);
  // scope 미지정(기본값 overall)·다른 scope·옛 위치(request.scope)는 AI가 아니다
  const { scope, ...noScope } = AI_BODY;
  assert.throws(() => parseGscExport(wrap(noScope)), /미지정 → 기본값 overall/);
  assert.throws(() => parseGscExport({ ...wrap(noScope), request: { body: noScope, scope: 'generativeAi' } }), /scope/);
  assert.throws(() => parseGscExport(wrap({ ...AI_BODY, scope: 'overall' })), /"overall"/);
  assert.throws(() => parseGscExport({ ...wrap(AI_BODY), request: {} }), /request\.body/);
  assert.throws(() => parseGscExport(wrap({ ...AI_BODY, type: 'news' })), /type/);
  for (const dimensions of [undefined, [], ['query'], ['date', 'page'], ['page', 'date']]) {
    assert.throws(() => parseGscExport(wrap({ ...AI_BODY, dimensions })), /dimensions/, JSON.stringify(dimensions));
  }
  assert.throws(() => parseGscExport(wrap(AI_BODY, [{ keys: ['2026-12-01', '/a'], clicks: 1 }])), /keys/);
  assert.throws(() => parseGscExport(wrap(AI_BODY, [{ keys: ['not-a-date'], clicks: 1 }])), /날짜를 읽지/);
  assert.throws(() => parseGscExport(wrap(AI_BODY, [{ keys: ['2026-12-01'], clicks: 1 }, { keys: ['2026-12-01'], clicks: 2 }])), /중복/);
  // position 은 이 스코프에서 제공되지 않는다 — 있어도 읽지 않는다
  const withPos = parseGscExport(wrap(AI_BODY, [{ keys: ['2026-12-01'], clicks: 1, impressions: 10, position: 3 }]));
  assert.ok(!('position' in withPos.rows.get('2026-12-01')));
  const sample = JSON.parse(readFileSync(join(ROOT, 'examples/ai-search-compare/gsc-generative-ai.sample.json'), 'utf8'));
  assert.deepEqual({ type: sample.request.body.type, scope: sample.request.body.scope, dimensions: sample.request.body.dimensions }, { type: 'web', scope: 'generativeAi', dimensions: ['date'] });
  assert.ok(sample.response.rows.every((r) => !('position' in r)));
});

test('비교: 수신기 응답 — 기간 합계(days>1·start≠end)·사이트 혼합·날짜 중복은 하루치로 쓰지 않고 거부', () => {
  const base = payloads[0];
  const clone = (patch) => ({ ...structuredClone(base), ...patch });
  assert.throws(() => botLoggerDays([clone({ window: { ...base.window, days: 7, start: '2026-12-08' } })]), /window\.days=7/);
  assert.throws(() => botLoggerDays([clone({ window: { ...base.window, start: '2026-12-01' } })]), /start=2026-12-01/);
  assert.throws(() => botLoggerDays([payloads[0], clone({ site: 'beta-example', window: { ...payloads[1].window } })]), /사이트가 섞였습니다/);
  assert.throws(() => botLoggerDays([payloads[0], payloads[0]]), /날짜가 중복됩니다/);
  const dir = tmpDir('cmp-dup-');
  try {
    writeFileSync(join(dir, 'a.json'), JSON.stringify(base));
    writeFileSync(join(dir, 'b.json'), JSON.stringify(base));
    const s = sink();
    assert.equal(compareMain(['--activity-dir', dir, '--gsc', join(ROOT, 'examples/ai-search-compare/gsc-generative-ai.sample.json')], { stdout: s }), 2);
    assert.match(s.text(), /날짜가 중복됩니다/);
  } finally { cleanup(dir); }
});

test('비교 표시: HTML은 값만 이스케이프해 넣고 외부 자원·스크립트가 없다, 마크다운에 상태 표기', () => {
  const evil = { ...gsc, meta: { ...gsc.meta } };
  const bot = botLoggerDays(payloads);
  const doc = buildComparison({ bot, google: evil, now: NOW });
  doc.site = '<img src=x onerror=alert(1)>';
  const html = toHtml(doc);
  assert.ok(!html.includes('<img'));
  assert.ok(!/<script|https?:\/\/[^"]*\.(js|css)/.test(html));
  assert.match(html, /default-src 'none'/);
  const md = toMarkdown(buildComparison({ bot, google: gsc, now: NOW }));
  assert.match(md, /\(pending\)/);
  assert.match(md, /\(not in export\)/);
  assert.match(md, /3 \(partial_missing\)/);
});

test('비교 CLI: 옵트인(구글 파일 없이는 실행하지 않음), 출력 파일 3종', () => {
  assert.equal(compareMain(['--activity-dir', DAILY], { stdout: sink() }), 2);
  const dir = tmpDir('cmp-');
  try {
    const code = compareMain(['--activity-dir', DAILY, '--gsc', join(ROOT, 'examples/ai-search-compare/gsc-generative-ai.sample.json'), '--now', NOW.toISOString(), '--out', join(dir, 'c.local.json'), '--md', join(dir, 'c.md'), '--html', join(dir, 'c.local.html')], { stdout: sink() });
    assert.equal(code, 0);
    const doc = JSON.parse(readFileSync(join(dir, 'c.local.json'), 'utf8'));
    assert.equal(doc.schema, 'velnoc.ai_search_compare.v1');
    assert.equal(doc.sources.google_ai_ga4, null);
    assert.ok(existsSync(join(dir, 'c.md')) && existsSync(join(dir, 'c.local.html')));
  } finally { cleanup(dir); }
});

test('스키마 파일: 비교 문서의 필수 키와 상태 값이 스크립트 출력과 같다', () => {
  const schema = JSON.parse(readFileSync(join(ROOT, 'references/ai-search-compare.schema.json'), 'utf8'));
  const cmp = schema.$defs.comparison;
  const doc = buildComparison({ bot: botLoggerDays(payloads), google: gsc, ga4, now: NOW });
  for (const k of cmp.required) assert.ok(k in doc, k);
  const rowReq = cmp.properties.rows.items.required;
  const states = schema.$defs.google_side.properties.state.enum;
  const statuses = cmp.properties.rows.items.properties.bot_logger.properties.status.enum;
  for (const r of doc.rows) {
    for (const k of rowReq) assert.ok(k in r, k);
    assert.ok(statuses.includes(r.bot_logger.status), r.bot_logger.status);
    for (const side of [r.google_ai_search_console, r.google_ai_ga4]) if (side) assert.ok(states.includes(side.state));
  }
  assert.equal(schema.$defs.google_export.properties.schema.const, 'velnoc.google_ai_export.v1');
});

// ── 근거 표기 린트 ───────────────────────────────────────────────
test('근거 린트: 보장 문구는 잡고, 부정문·허용 표시는 통과', () => {
  const hits = (t) => lintText(t).map((h) => h.rule);
  assert.deepEqual(hits('This guarantees more citations.'), ['guarantee']);
  assert.deepEqual(hits('It will boost your traffic.'), ['promise_outcome']);
  assert.deepEqual(hits('Rank #1 on Google'), ['rank_first']);
  assert.deepEqual(hits('상위 노출을 약속드립니다'), ['ko_top_exposure']);
  assert.deepEqual(hits('트래픽 증가 효과'), ['ko_traffic_up']);
  assert.deepEqual(hits('순위를 보장합니다'), ['ko_guarantee']);
  assert.deepEqual(hits('It does not guarantee rankings.'), []);
  assert.deepEqual(hits('순위·트래픽을 보장하지 않습니다'), []);
  assert.deepEqual(hits('guarantee <!-- evidence-lint: allow -->'), []);
});

test('근거 린트: 저장소 문서 전체가 통과하고, 생성된 알림·비교 출력도 통과', () => {
  assert.equal(lintMain([], { stdout: sink() }), 0);
  const md = toMarkdown(buildComparison({ bot: botLoggerDays(payloads), google: gsc, ga4, now: NOW }));
  assert.deepEqual(lintText(md), []);
});

// ── Agensi ZIP ──────────────────────────────────────────────────
function readEntry(buf, name) {
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 18);
    const nlen = buf.readUInt16LE(p + 26);
    const elen = buf.readUInt16LE(p + 28);
    const n = buf.slice(p + 30, p + 30 + nlen).toString('utf8');
    const data = buf.slice(p + 30 + nlen + elen, p + 30 + nlen + elen + size);
    if (n === name) return method === 8 ? inflateRawSync(data) : data;
    p += 30 + nlen + elen + size;
  }
  return null;
}

test('Agensi ZIP: 필수 파일·라이선스·SKILL.md 포함, 개발 부산물·비밀 제외, 결정적, 압축 해제 내용 일치', () => {
  const dir = tmpDir('zip-');
  try {
    const a = build({ outDir: dir });
    assert.equal(a.ok, true, a.problems.join('\n'));
    assert.equal(a.zipName, 'ai-bot-logger-setup-v1.0.0.zip');
    const zip = readFileSync(join(dir, a.zipName));
    const names = listZip(zip).map((e) => e.name);
    const spec = JSON.parse(readFileSync(join(ROOT, 'agensi/package.json'), 'utf8'));
    for (const req of spec.required) assert.ok(names.includes(`bot-logger-setup/${req}`), req);
    for (const n of names) {
      assert.ok(n.startsWith('bot-logger-setup/'), n); // 루트 폴더 = SKILL.md name
      assert.ok(!/(\/test\/|\/fixtures\/|test_[^/]+\.sh$|\.env|\.dev\.vars|node_modules|\.wrangler|\.DS_Store|\.local\.|\/\.tmp\/|build_agensi_zip)/.test(n), n);
    }
    assert.deepEqual(readEntry(zip, 'bot-logger-setup/LICENSE'), readFileSync(join(ROOT, 'LICENSE')));
    assert.deepEqual(readEntry(zip, 'bot-logger-setup/SKILL.md'), readFileSync(join(ROOT, 'SKILL.md')));
    assert.match(readFileSync(join(ROOT, 'LICENSE'), 'utf8'), /MIT License/);
    assert.equal(listZip(zip).find((e) => e.name.endsWith('scripts/check_access.sh')).mode, 0o755);
    const b = build({ outDir: dir, write: false });
    assert.equal(b.sha256, a.sha256, '같은 입력이면 같은 바이트');
    assert.match(readFileSync(join(dir, `${a.zipName}.sha256`), 'utf8'), new RegExp(`^${a.sha256}  `));
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.files.length, names.length);
    assert.equal(manifest.version, '1.0.0');
  } finally { cleanup(dir); }
});

test('Agensi ZIP: 비밀 모양 검사와 버전 불일치는 ZIP을 쓰지 않게 막는다', () => {
  assert.deepEqual(scanSecrets('a', Buffer.from('url https://hooks.slack.com/services/' + ['T00000000','B00000000','x'.repeat(24)].join('/'))).map((s) => s.pattern), ['slack_webhook']);
  assert.deepEqual(scanSecrets('a', Buffer.from('INGEST_SECRET = "' + 'x'.repeat(16) + '"')).map((s) => s.pattern), ['assigned_secret']);
  assert.deepEqual(scanSecrets('a', Buffer.from('INGEST_SECRET = "REPLACE_ME"')), []);
  assert.deepEqual(scanSecrets('a', Buffer.from('-----BEGIN ' + 'RSA PRIVATE KEY-----')).map((s) => s.pattern), ['private_key']);
  // 가짜 저장소 — SKILL.md 버전이 다르고 .env 가 섞여 있다
  const dir = tmpDir('zipbad-');
  try {
    mkdirSync(join(dir, 'agensi'));
    mkdirSync(join(dir, 'refs'));
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: bot-logger-setup\ndescription: x\nversion: 0.7.0\nlicense: MIT\n---\n');
    writeFileSync(join(dir, 'LICENSE'), 'MIT License');
    writeFileSync(join(dir, 'refs', '.env'), 'A=1');
    writeFileSync(join(dir, 'refs', 'ok.md'), 'token ghp_' + 'x'.repeat(36));
    writeFileSync(join(dir, 'agensi', 'package.json'), JSON.stringify({ skill_name: 'bot-logger-setup', root_dir: 'ai-bot-logger-setup', version: '0.8.0', required: ['SKILL.md', 'LICENSE', 'README.md'], include: ['SKILL.md', 'LICENSE', 'refs'] }));
    const r = build({ root: dir, outDir: join(dir, 'out') });
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => /version\(0\.7\.0\)/.test(p)));
    assert.ok(r.problems.some((p) => /README\.md/.test(p)));
    assert.ok(r.problems.some((p) => /ZIP 루트 폴더\(ai-bot-logger-setup\) ≠ SKILL\.md name\(bot-logger-setup\)/.test(p)));
    assert.ok(r.problems.some((p) => /github_token/.test(p)));
    assert.ok(r.excluded.includes('refs/.env'));
    assert.equal(existsSync(join(dir, 'out')), false);
  } finally { cleanup(dir); }
  assert.equal(readFrontmatter('---\nname: a\nversion: 1\n---\n').version, '1');
  assert.ok(collectFiles(JSON.parse(readFileSync(join(ROOT, 'agensi/package.json'), 'utf8'))).excluded.some((f) => f.startsWith('scripts/test/')));
});

test('published changelogs keep historical section links outside inline code',()=>{
  for (const name of ['CHANGELOG.md','CHANGELOG.ko.md']) {
    const text=readFileSync(new URL('../../'+name,import.meta.url),'utf8');
    assert.ok(text.includes('RFC 9309 \u00a72.2'), name);
    assert.ok(text.includes('guides.md` \u00a73-2'), name);
  }
});
