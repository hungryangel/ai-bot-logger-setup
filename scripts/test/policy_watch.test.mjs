// SPDX-License-Identifier: MIT
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWatch, checkLocalRules, judgeSource, tokenCandidates, htmlToText, knownTokens, main } from '../policy_watch.mjs';
import { readTokenTsv } from '../lib/bot_list.mjs';
import { ROOT, tmpDir, cleanup, sink, publicLookup } from './helpers/tmp.mjs';

const PF = join(ROOT, 'scripts/fixtures/policy');
const sources = JSON.parse(readFileSync(join(ROOT, 'references/policy-sources.json'), 'utf8'));
const strip = (r) => r.findings.map(({ measured_at, ...f }) => f);

test('정책 감시: 저장소의 세 목록(bots.mjs · tsv · purposes)은 지금 서로 맞다 — P0·P1 없음', () => {
  const f = checkLocalRules({ now: new Date('2026-12-24T00:00:00Z'), sources });
  assert.deepEqual(f.filter((x) => x.severity === 'P0' || x.severity === 'P1'), []);
});

test('정책 감시: 목록이 어긋나면 P0(tsv 분류 다름·tsv 누락·tsv에만 있음)', () => {
  const rows = readTokenTsv().map((r) => (r.name === 'OAI-SearchBot' ? { ...r, group: 'training' } : r)).filter((r) => r.name !== 'YouBot');
  rows.push({ name: 'GhostBot', tokens: ['GhostBot'], group: 'training', kind: 'ua', watchlist: false });
  const keys = checkLocalRules({ now: new Date('2026-12-24T00:00:00Z'), sources, tsvRows: rows }).filter((x) => x.severity === 'P0').map((x) => x.key);
  assert.ok(keys.includes('local.tsv_group.oai_searchbot'));
  assert.ok(keys.includes('local.tsv_missing.youbot'));
  assert.ok(keys.includes('local.tsv_extra.GhostBot'));
});

test('정책 감시: 대체 스냅샷 만료 단계(P3 → P2 3일 안 → P1 만료)', () => {
  const sev = (iso) => checkLocalRules({ now: new Date(iso), sources }).find((x) => x.key.includes('naver-yeti')).severity;
  assert.equal(sev('2026-12-24T00:00:00Z'), 'P3');
  assert.equal(sev('2026-12-31T00:00:00Z'), 'P2');
  assert.equal(sev('2027-01-03T00:00:00Z'), 'P1');
  assert.equal(checkLocalRules({ now: new Date('2027-04-01T00:00:00Z'), sources }).some((x) => x.key === 'local.sources_stale'), true);
});

test('정책 감시: 세 번 재생 — 기준선 → 변경 감지 → 연속 실패 승격, 같은 입력 재실행은 같은 결과', async () => {
  const r1 = await runWatch({ now: new Date('2026-12-24T00:00:00Z'), offlineDir: join(PF, 'run1') });
  assert.equal(r1.report.first_run, true);
  assert.equal(r1.report.counts.P0 + r1.report.counts.P1 + r1.report.counts.P2, 0);

  const r2 = await runWatch({ now: new Date('2026-12-31T00:00:00Z'), offlineDir: join(PF, 'run2'), state: r1.state });
  const k2 = Object.fromEntries(r2.report.findings.map((f) => [f.key, f.severity]));
  assert.equal(k2['feed-perplexity-perplexitybot.unparseable'], 'P0');
  assert.equal(k2['doc-openai-bots.new_token.ExampleAI-User'], 'P1');
  assert.equal(k2['doc-perplexity-bots.token_missing.Perplexity-User'], 'P1');
  assert.equal(k2['doc-commoncrawl-ccbot.unreachable'], 'P2');
  assert.equal(k2['feed-openai-gptbot.changed'], 'P2');
  assert.equal(k2['doc-openai-bots.changed'], 'P2');
  // 스크립트 태그 안의 낱말은 후보가 아니다
  assert.ok(!Object.keys(k2).some((k) => k.includes('IgnoredBot')));
  // 근거 표기: 모든 발견에 출처와 측정 시각
  for (const f of r2.report.findings) { assert.ok(f.source); assert.equal(f.measured_at, '2026-12-31T00:00:00.000Z'); }
  // 제안은 사람이 반영할 줄을 준다(규칙 파일은 건드리지 않는다)
  assert.match(r2.report.findings.find((f) => f.key.endsWith('ExampleAI-User')).detail, /bot-tokens\.tsv/);

  const r3 = await runWatch({ now: new Date('2027-01-07T00:00:00Z'), offlineDir: join(PF, 'run3'), state: r2.state });
  const k3 = Object.fromEntries(r3.report.findings.map((f) => [f.key, f.severity]));
  assert.equal(k3['doc-commoncrawl-ccbot.unreachable'], 'P1');
  assert.equal(k3['feed-openai-gptbot.unchanged'], 'P3');
  assert.equal(k3['doc-openai-bots.unchanged'], 'P3');
  // 파손된 응답이 기준선을 덮지 않았다 — 정상본으로 돌아오면 run1 대역과 비교해 '변화 없음'
  assert.equal(r3.state.sources['feed-perplexity-perplexitybot'].prefixes.length, r1.state.sources['feed-perplexity-perplexitybot'].prefixes.length);
  const back = await runWatch({ now: new Date('2027-01-14T00:00:00Z'), offlineDir: join(PF, 'run1'), state: r3.state });
  assert.equal(back.report.findings.find((f) => f.key.startsWith('feed-perplexity-perplexitybot')).key, 'feed-perplexity-perplexitybot.unchanged');

  const again = await runWatch({ now: new Date('2027-01-07T00:00:00Z'), offlineDir: join(PF, 'run3'), state: r2.state });
  assert.deepEqual(strip(again.report), strip(r3.report));
});

test('정책 감시: 이벤트 출력은 P3를 빼고 bot_alert 입력 모양이다', async () => {
  const r1 = await runWatch({ now: new Date('2026-12-24T00:00:00Z'), offlineDir: join(PF, 'run1') });
  const r2 = await runWatch({ now: new Date('2026-12-31T00:00:00Z'), offlineDir: join(PF, 'run2'), state: r1.state });
  assert.ok(r2.report.events.length > 0);
  for (const e of r2.report.events) {
    assert.notEqual(e.severity, 'P3');
    assert.ok(e.key.startsWith('policy.'));
    assert.ok(e.source && e.measured_at && e.title);
  }
});

test('정책 감시: 후보 토큰 추출과 HTML 정리', () => {
  assert.deepEqual(tokenCandidates('Use NewBot and Foo-User or Bar-Agent; not botany'), ['NewBot', 'Foo-User', 'Bar-Agent']);
  assert.equal(htmlToText('<p>a&amp;b</p><style>x{}</style><script>EvilBot</script>'), 'a&b');
  const known = knownTokens();
  assert.ok(known.has('gptbot') && known.has('ccbot') && known.has('google-extended'));
});

test('정책 감시: 피드 대역이 절반 아래로 줄면 P1, 첫 실패는 P1·두 번째는 P0', () => {
  const src = { id: 'feed-x', kind: 'ip_feed', url: 'https://x.example/f.json', operator: 'X' };
  const opts = { now: new Date('2026-12-24T00:00:00Z'), known: new Set(), ignore: new Set() };
  const prev = { prefixes: ['1.0.0.0/24', '1.0.1.0/24', '1.0.2.0/24', '1.0.3.0/24', '1.0.4.0/24'], hash: 'h' };
  const shrunk = judgeSource(src, { ok: true, status: 200, text: JSON.stringify({ prefixes: [{ ipv4Prefix: '1.0.0.0/24' }] }) }, prev, opts);
  assert.equal(shrunk.findings[0].severity, 'P1');
  const f1 = judgeSource(src, { ok: false, reason: 'timeout' }, prev, opts);
  assert.equal(f1.findings[0].severity, 'P1');
  const f2 = judgeSource(src, { ok: false, reason: 'timeout' }, f1.next, opts);
  assert.equal(f2.findings[0].severity, 'P0');
  assert.deepEqual(f2.next.prefixes, prev.prefixes);
});

test('정책 감시 CLI: 상태 파일 재사용, --fail-on, 보고서·마크다운 파일, 온라인 모드는 가드된 fetch만', async () => {
  const dir = tmpDir('pw-');
  try {
    const state = join(dir, 'state.json');
    assert.equal(await main(['--offline', join(PF, 'run1'), '--state', state, '--now', '2026-12-24T00:00:00Z'], { stdout: sink() }), 0);
    assert.ok(existsSync(state));
    const out = join(dir, 'report.json');
    const md = join(dir, 'report.md');
    assert.equal(await main(['--offline', join(PF, 'run2'), '--state', state, '--now', '2026-12-31T00:00:00Z', '--out', out, '--md', md], { stdout: sink() }), 1);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).runs, undefined);
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).runs, 2);
    assert.match(readFileSync(md, 'utf8'), /\| P0 \|/);
    assert.equal(await main(['--fail-on', 'P9'], { stdout: sink() }), 2);
    // 온라인 모드 — 가짜 fetch로 네트워크 없이. 모든 소스가 503이면 피드는 P1(첫 실패)
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return new Response('', { status: 503 }); };
    const s = sink();
    const code = await main(['--now', '2026-12-24T00:00:00Z', '--json', '--fail-on', 'P1'], { stdout: s, fetchOpts: { fetchImpl, lookup: publicLookup } });
    assert.equal(code, 1);
    assert.ok(calls.every((u) => u.startsWith('https://')));
    assert.equal(JSON.parse(s.text()).mode, 'online');
  } finally { cleanup(dir); }
});
