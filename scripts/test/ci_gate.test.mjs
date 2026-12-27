// SPDX-License-Identifier: MIT
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRobots, decide, evaluate } from '../lib/robots_eval.mjs';
import { checkLlms } from '../lib/llms_check.mjs';
import { guardUrl, isBlockedAddress, safeFetch } from '../lib/safe_fetch.mjs';
import { loadBots } from '../lib/bot_list.mjs';
import { runGate, main, annotation, markdownSummary } from '../ci_gate.mjs';
import { ROOT, tmpDir, cleanup, sink, publicLookup } from './helpers/tmp.mjs';

const FIX = join(ROOT, 'scripts', 'fixtures');
const read = (p) => readFileSync(p, 'utf8');
const bots = loadBots();

// ── robots 판정: awk(check_access.sh)와 같은 결과 ─────────────────
function awkVerdicts(robotsFile, paths) {
  const out = execFileSync('sh', [join(ROOT, 'scripts', 'check_access.sh'), 'example.com', '--robots-file', robotsFile, '--sitemap-file', join(FIX, 'sitemap-small.xml'), '--paths', paths, '--json'], { encoding: 'utf8' });
  return Object.fromEntries(JSON.parse(out).bots.map((b) => [b.name, b.verdict]));
}

for (const [fixture, paths] of [
  ['robots-gptbot-block.txt', '/'],
  ['robots-gptbot-block.txt', '/,/private/x,/private/public/y'],
  ['robots-longest-match.txt', '/shop/free/a'],
  ['robots-longest-match.txt', '/shop/x'],
  ['robots-longest-match.txt', '/manual.pdf,/manual.pdf?x=1'],
  ['robots-specific-group.txt', '/'],
  ['robots-specific-nomatch.txt', '/blog,/admin/x'],
  ['robots-ssrf-sitemap.txt', '/'],
  ['robots-comment-gap.txt', '/,/blog'],
]) {
  test(`robots 판정 패리티(awk ↔ Node): ${fixture} ${paths}`, () => {
    const file = join(FIX, fixture);
    const node = Object.fromEntries(evaluate(parseRobots(read(file)), bots, paths.split(',')).map((r) => [r.name, r.verdict]));
    assert.deepEqual(node, awkVerdicts(file, paths));
  });
}

test('RFC 9309: 이름 맞는 그룹에 일치 규칙이 없으면 허용(* 로 넘어가지 않는다)', () => {
  const p = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /admin\n');
  assert.equal(decide(p, 'OAI-SearchBot', '/blog').allowed, true);
  assert.equal(decide(p, 'OAI-SearchBot', '/admin/x').allowed, false);
  assert.equal(decide(p, 'GPTBot', '/blog').allowed, false);
});

test('RFC 9309 §2.2: 주석·빈 줄은 연속 user-agent 그룹을 끊지 않는다(awk·Node 모두)', () => {
  for (const text of [
    'User-agent: GPTBot\n# comment\nUser-agent: ClaudeBot\nDisallow: /\n',
    'User-agent: GPTBot\n\nUser-agent: ClaudeBot\nDisallow: /\n',
  ]) {
    const p = parseRobots(text);
    assert.equal(p.groups.length, 1);
    assert.equal(decide(p, 'GPTBot', '/').allowed, false);
    assert.equal(decide(p, 'ClaudeBot', '/').allowed, false);
  }
  const awk = awkVerdicts(join(FIX, 'robots-comment-gap.txt'), '/');
  assert.equal(awk.GPTBot, 'blocked');
  assert.equal(awk.ClaudeBot, 'blocked');
  assert.equal(awk.PerplexityBot, 'allowed');
});

test('robots: 같은 길이면 Allow, 줄 번호를 돌려준다, 대소문자 무시, 같은 이름 그룹 합침', () => {
  const p = parseRobots('User-agent: gptbot\nDisallow: /a\n\nUser-agent: GPTBot\nAllow: /a\n');
  const d = decide(p, 'GPTBot', '/a/b');
  assert.equal(d.allowed, true);
  assert.equal(d.rule.line, 5);
  const [r] = evaluate(parseRobots('User-agent: *\n\nDisallow: /x\n'), [{ name: 'X', tokens: ['x'] }], ['/x/1']);
  assert.equal(r.verdict, 'blocked');
  assert.equal(r.line, 3);
});

// ── llms.txt ─────────────────────────────────────────────────────
test('llms.txt: 정상 예시는 error 없음', () => {
  const r = checkLlms(read(join(ROOT, 'examples/ci-gate-site/pass/llms.txt')));
  assert.equal(r.findings.filter((f) => f.level === 'error').length, 0);
  assert.equal(r.stats.title, 'Example Clinic');
  assert.equal(r.stats.links, 4);
});

test('llms.txt: H1 없음·여러 개·늦은 H1·깨진 링크·HTML·위험 스킴', () => {
  const ids = (t) => checkLlms(t).findings.map((f) => f.id);
  assert.ok(ids('no title\n## A\n- [x](https://a)').includes('llms.h1_missing'));
  assert.ok(ids('# A\n# B\n').includes('llms.h1_multiple'));
  assert.ok(ids('intro\n# A\n').includes('llms.h1_first'));
  assert.ok(ids('# A\n## S\n- x: https://a\n').includes('llms.link_item'));
  assert.ok(ids('<!doctype html><html></html>').includes('llms.html'));
  assert.ok(ids('# A\n## S\n- [x](javascript:void0)\n').includes('llms.unsafe_link'));
  assert.ok(ids('').includes('llms.empty'));
  // 코드 블록 안의 '#'는 제목이 아니다
  assert.ok(!ids('# A\n```\n# not a title\n```\n').includes('llms.h1_multiple'));
});

test('llms.txt: http·상대 링크 warning, 중복 notice, Content-Type 경고', () => {
  const r = checkLlms('# A\n## S\n- [x](http://a.example/x)\n- [y](docs/y)\n- [z](https://a.example/z)\n- [z2](https://a.example/z)\n', { contentType: 'text/html' });
  const ids = r.findings.map((f) => `${f.level}:${f.id}`);
  assert.ok(ids.includes('warning:llms.http_link'));
  assert.ok(ids.includes('warning:llms.relative_link'));
  assert.ok(ids.includes('notice:llms.duplicate_link'));
  assert.ok(ids.includes('warning:llms.content_type'));
});

// ── 게이트 판정 ─────────────────────────────────────────────────
const local = (dir) => ({
  robots: { text: read(join(dir, 'robots.txt')), status: 200, file: 'robots.txt' },
  llms: { text: read(join(dir, 'llms.txt')), status: 200, file: 'llms.txt' },
  poppy: { text: read(join(dir, '.well-known/poppy.json')), status: 200, file: '.well-known/poppy.json' },
  host: 'example.com',
});

test('게이트: 정상 사이트 통과, 의도한 GPTBot 차단은 notice', () => {
  const cfg = JSON.parse(read(join(ROOT, 'examples/ci-gate-site/pass/.ai-access-gate.json')));
  const r = runGate(local(join(ROOT, 'examples/ci-gate-site/pass')), cfg);
  assert.equal(r.verdict, 'pass');
  assert.equal(r.counts.error, 0);
  assert.ok(r.findings.some((f) => f.id === 'robots.intentional_block' && f.level === 'notice' && f.line === 8));
});

test('게이트: 스테이징 robots·깨진 llms·깨진 poppy는 실패, Googlebot만 허용된 것은 정확히 판정', () => {
  const r = runGate(local(join(ROOT, 'examples/ci-gate-site/fail')));
  assert.equal(r.verdict, 'fail');
  const blocked = new Set(r.bots.filter((b) => b.verdict !== 'allowed').map((b) => b.name));
  assert.ok(!blocked.has('Googlebot'));
  for (const name of ['ChatGPT-User', 'OAI-SearchBot', 'Claude-User', 'PerplexityBot', 'bingbot', 'Yeti']) assert.ok(blocked.has(name), name);
  const err = (id) => r.findings.some((f) => f.level === 'error' && f.id === id);
  assert.ok(err('robots.ai_block'));
  assert.ok(err('llms.h1_missing'));
  assert.ok(err('poppy.document.json'));
  // 학습용 차단은 warning
  assert.ok(r.findings.some((f) => f.level === 'warning' && f.message.startsWith('ClaudeBot (ai_training)')));
});

test('게이트: AI 읽기 봇에게 /llms.txt 를 막으면 error(일부 경로만이어도)', () => {
  const r = runGate({ robots: { text: 'User-agent: *\nDisallow: /llms.txt\n', status: 200 }, llms: { text: '# A\n', status: 200 }, poppy: { missing: true } });
  const f = r.findings.find((x) => x.message.startsWith('ChatGPT-User'));
  assert.equal(f.level, 'error');
  assert.match(f.message, /\/llms\.txt/);
  // 학습용도 매니페스트 차단이면? → 학습용은 운영자 선택이라 warning 유지
  assert.equal(r.findings.find((x) => x.message.startsWith('GPTBot')).level, 'warning');
});

test('게이트: robots HTML·5xx·없음, require, strict, on_block off', () => {
  assert.equal(runGate({ robots: { text: '<!doctype html><html>', status: 200 } }).findings[0].id, 'robots.html');
  assert.equal(runGate({ robots: { text: '', status: 503 } }).findings[0].level, 'error');
  const missing = runGate({ robots: { missing: true } });
  assert.equal(missing.verdict, 'pass');
  assert.equal(missing.findings[0].level, 'warning');
  assert.equal(runGate({ robots: { missing: true } }, {}, { strict: true }).verdict, 'fail');
  assert.equal(runGate({ robots: { missing: true }, llms: { missing: true } }, { require: { llms: true } }).verdict, 'fail');
  const off = runGate({ robots: { text: 'User-agent: GPTBot\nDisallow: /\n', status: 200 } }, { on_block: { ai_training: 'off' } });
  assert.ok(!off.findings.some((f) => f.message.startsWith('GPTBot')));
  assert.equal(runGate({ robots: { unreachable: true, reason: 'timeout', file: 'x' } }).findings[0].id, 'robots.unreachable');
});

test('게이트: poppy organization.domain 이 운영 호스트와 다르면 error', () => {
  const r = runGate({ robots: { text: '', status: 200 }, poppy: { text: '{"protocol_version":"1.0","organization":{"name":"A","domain":"other.example"},"web":{}}', status: 200, contentType: 'text/html' }, host: 'example.com' });
  assert.ok(r.findings.some((f) => f.id === 'poppy.document.domain-matches-host' && f.level === 'error'));
  assert.ok(r.findings.some((f) => f.id === 'poppy.content_type'));
});

test('주석·요약: 특수 문자 이스케이프, 표 파이프 이스케이프, 보장 문구 없음', () => {
  const a = annotation({ level: 'error', id: 'x', file: 'a,b:c.txt', line: 3, message: 'line1\nline2 100%' });
  assert.equal(a, '::error file=a%2Cb%3Ac.txt,line=3,title=x::line1%0Aline2 100%25');
  const md = markdownSummary({ verdict: 'fail', counts: { error: 1, warning: 0, notice: 0 }, findings: [{ level: 'error', id: 'x', file: 'f', line: 1, message: 'a|b' }], note: 'n', strict: false });
  assert.match(md, /a\\\|b/);
});

test('CLI: --dir 통과 0, 실패 1, 사용법 2, GitHub 요약 파일에 기록', async () => {
  const dir = tmpDir('gate-');
  try {
    const summary = join(dir, 'summary.md');
    const out = sink();
    assert.equal(await main(['--dir', join(ROOT, 'examples/ci-gate-site/pass')], { env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary }, stdout: out }), 0);
    assert.match(out.text(), /::notice /);
    assert.match(read(summary), /AI access gate — pass/);
    assert.equal(await main(['--dir', join(ROOT, 'examples/ci-gate-site/fail')], { env: {}, stdout: sink() }), 1);
    assert.equal(await main([], { env: {}, stdout: sink() }), 2);
    assert.equal(await main(['--bogus'], { env: {}, stdout: sink() }), 2);
    const j = sink();
    await main(['--dir', join(ROOT, 'examples/ci-gate-site/fail'), '--json'], { env: {}, stdout: j });
    assert.equal(JSON.parse(j.text()).schema, 'velnoc.ci_gate.v1');
  } finally { cleanup(dir); }
});

// ── SSRF 가드와 --url 모드(가짜 fetch, 네트워크 없음) ─────────────
test('SSRF 가드: https만, 사설·메타데이터·루프백·자격 증명 거부, DNS 결과도 검사', async () => {
  for (const [url, reason] of [
    ['http://example.com/', 'https_only'],
    ['https://127.0.0.1/', 'private_address'],
    ['https://169.254.169.254/latest', 'private_address'],
    ['https://[::1]/', 'private_address'],
    ['https://10.0.0.5/', 'private_address'],
    ['https://localhost/', 'private_host'],
    ['https://user:pw@example.com/', 'credentials_in_url'],
    ['file:///etc/passwd', 'https_only'],
  ]) assert.equal((await guardUrl(url, { lookup: publicLookup })).reason, reason, url);
  assert.equal((await guardUrl('https://rebind.example/', { lookup: async () => [{ address: '192.168.1.2' }] })).reason, 'private_address');
  assert.ok((await guardUrl('https://example.com/', { lookup: publicLookup })).ok);
  assert.ok(isBlockedAddress('::ffff:10.0.0.1'));
  assert.ok(isBlockedAddress('100.64.0.1'));
  assert.ok(!isBlockedAddress('8.8.8.8'));
});

test('safeFetch: 리다이렉트 홉마다 다시 검사(사설로 넘기면 거부), 크기 상한', async () => {
  const fetchImpl = async (url) => (url.endsWith('/robots.txt')
    ? new Response('', { status: 302, headers: { location: 'https://10.1.2.3/robots.txt' } })
    : new Response('x'.repeat(100), { status: 200 }));
  const r = await safeFetch('https://example.com/robots.txt', { fetchImpl, lookup: publicLookup });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'private_address');
  const big = await safeFetch('https://example.com/a', { fetchImpl, lookup: publicLookup, maxBytes: 10 });
  assert.equal(big.reason, 'too_large');
});

test('safeFetch: 민감 헤더가 있으면 리다이렉트를 따라가지 않는다(공개 주소로 넘겨도)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response('', { status: 302, headers: { location: 'https://other.example/steal' } }); };
  for (const headers of [{ authorization: 'Bearer t' }, { Cookie: 'a=b' }, { 'x-api-key': 'k' }, new Headers({ 'X-Auth-Token': 't' })]) {
    calls.length = 0;
    const r = await safeFetch('https://example.com/a', { fetchImpl, lookup: publicLookup, headers });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'redirect_with_credentials');
    assert.equal(calls.length, 1, '두 번째 홉 요청이 없어야 한다');
    assert.equal(calls[0].init.redirect, 'manual');
  }
  const plain = await safeFetch('https://example.com/a', { fetchImpl, lookup: publicLookup, headers: { accept: 'text/plain' }, followRedirects: false });
  assert.equal(plain.reason, 'redirect_not_followed');
});

test('safeFetch: 본문은 스트림으로 읽다가 상한을 넘는 즉시 끊는다', async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(c) { pulled += 1; if (pulled > 1000) { c.close(); return; } c.enqueue(new Uint8Array(1024)); },
    cancel() { cancelled = true; },
  });
  const fetchImpl = async () => new Response(stream, { status: 200 });
  const r = await safeFetch('https://example.com/big', { fetchImpl, lookup: publicLookup, maxBytes: 4096 });
  assert.equal(r.reason, 'too_large');
  assert.ok(pulled < 20, `pulled=${pulled}`);
  assert.ok(cancelled);
  const declared = await safeFetch('https://example.com/big', { lookup: publicLookup, maxBytes: 10, fetchImpl: async () => new Response('small', { status: 200, headers: { 'content-length': '999999' } }) });
  assert.equal(declared.reason, 'too_large');
  const ok = await safeFetch('https://example.com/ok', { lookup: publicLookup, maxBytes: 10, fetchImpl: async () => new Response('hello', { status: 200 }) });
  assert.equal(ok.text, 'hello');
});

test('CLI --url: 가짜 사이트에서 세 파일을 받아 상태 코드·Content-Type까지 판정', async () => {
  const site = {
    '/robots.txt': [200, 'text/plain', 'User-agent: *\nAllow: /\n'],
    '/llms.txt': [200, 'text/markdown', '# Site\n## Docs\n- [A](https://example.com/a)\n'],
    '/.well-known/poppy.json': [404, 'text/html', 'nope'],
  };
  const fetchImpl = async (url) => {
    const [status, type, body] = site[new URL(url).pathname] || [404, 'text/plain', ''];
    return new Response(body, { status, headers: { 'content-type': type } });
  };
  const out = sink();
  const code = await main(['--url', 'https://example.com', '--json'], { env: {}, stdout: out, fetchOpts: { fetchImpl, lookup: publicLookup } });
  const r = JSON.parse(out.text());
  assert.equal(code, 0);
  assert.equal(r.verdict, 'pass');
  assert.ok(r.findings.some((f) => f.id === 'poppy.missing' && f.level === 'notice'));
});
