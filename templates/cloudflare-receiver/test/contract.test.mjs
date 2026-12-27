// SPDX-License-Identifier: MIT
// 계약 시험 — 문서·레지스트리·수집기 예제가 서로 어긋나지 않는지 본다.
//
// 왜 필요한가(2026-12-11 교차 레드팀 P0-1·P0-2): 문서의 수집기 정규식이 판정 25종 중 8종만
// 잡고 있었고, 트랙 A 예제는 템플릿 수신기가 받지 않는 인증(Bearer만)을 보냈다. 그 상태로
// 설치하면 나머지 봇은 영원히 0으로 보이고, 트랙 A는 전부 401로 사라진다.
// 그래서 정규식을 손으로 관리하지 않고, 레지스트리와 대조해 어긋나면 이 시험이 먼저 깨진다.
//
//   node --test test/contract.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { BOT_REGISTRY, registryStats, uaTokens, feedProviders } from '../src/bots.mjs';
import { createApp } from '../src/app.mjs';
import { createMemoryD1 } from './helpers/memory-d1.mjs';

const ROOT = new URL('../../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

const GUIDES = read('references/guides.md');
const SKILL = read('SKILL.md');
const TSV = read('references/bot-tokens.tsv');
const PURPOSES = JSON.parse(read('references/bot-purposes.json'));

/** 마커로 감싼 블록을 전부 뽑는다. */
function markedBlocks(text, startRe, endRe) {
  const out = [];
  const re = new RegExp(`${startRe.source}[\\s\\S]*?${endRe.source}`, 'g');
  for (const m of text.matchAll(re)) out.push(m[0]);
  return out;
}

function regexFromWorkerBlock(block) {
  const line = /const BOT = \/([\s\S]+?)\/[a-z]*;/.exec(block);
  assert.ok(line, 'Worker 블록에 `const BOT = /…/i;` 가 있어야 한다');
  return line[1];
}

function regexFromVectorBlock(block) {
  const line = /r'\(\?i\)\(([\s\S]+?)\)'/.exec(block);
  assert.ok(line, 'vector 블록에 r’(?i)(…)’ 가 있어야 한다');
  return line[1];
}

const WORKER_BLOCKS = markedBlocks(GUIDES, /\/\/ BOT-TOKENS-START/, /\/\/ BOT-TOKENS-END/);
const VECTOR_BLOCKS = markedBlocks(GUIDES, /# BOT-TOKENS-START/, /# BOT-TOKENS-END/);

test('contract: 수집기 정규식은 판정 25종의 UA 토큰을 전부 잡는다 (좁은 정규식 금지)', () => {
  assert.equal(WORKER_BLOCKS.length >= 1, true, 'guides.md에 BOT-TOKENS 마커 블록이 필요하다');
  assert.equal(VECTOR_BLOCKS.length >= 1, true, 'guides.md의 vector 예제에도 마커가 필요하다');

  const tokens = uaTokens();
  assert.equal(tokens.length, 30, 'UA 토큰 30개(25종 — Meta·DeepSeek·Qwen·Grok은 토큰이 둘 이상)');

  const sources = [
    ['worker', regexFromWorkerBlock(WORKER_BLOCKS[0])],
    ['vector', regexFromVectorBlock(VECTOR_BLOCKS[0])],
  ];
  for (const [name, source] of sources) {
    const re = new RegExp(source, 'i');
    for (const token of tokens) {
      assert.equal(re.test(token.toUpperCase()), true, `${name} 정규식이 ${token} 를 놓친다`);
      assert.equal(re.test(`Mozilla/5.0 (compatible; ${token}/1.0)`), true, `${name} 정규식이 실제 UA 형태를 놓친다: ${token}`);
    }
    // 봇이 아닌 UA를 통과시키지 않는다
    assert.equal(re.test('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15'), false);
    assert.equal(re.test('SomeNewBot/0.1'), false);
  }
});

test('contract: 정규식 토큰 집합 = 레지스트리 ua 토큰 집합 = bot-tokens.tsv', () => {
  const fromRegistry = new Set(uaTokens());
  const source = regexFromWorkerBlock(WORKER_BLOCKS[0]).replace(/^\(/, '').replace(/\)$/, '');
  const fromDoc = new Set(source.split('|').map((t) => t.trim().toLowerCase()));
  assert.deepEqual([...fromDoc].sort(), [...fromRegistry].sort(), '문서 정규식과 레지스트리가 어긋났다');

  const rows = TSV.trim().split('\n').map((line) => line.split('\t'));
  const classified = rows.filter((r) => r[4] === '0');
  assert.equal(classified.length, 25, 'bot-tokens.tsv의 판정 봇은 25종');
  for (const row of classified) {
    const [name, tokens, group] = row;
    const bot = BOT_REGISTRY.find((b) => b.name.toLowerCase() === name.toLowerCase());
    assert.ok(bot, `${name} 가 레지스트리에 없다`);
    assert.equal(bot.group, group, `${name} 목적이 TSV와 레지스트리에서 다르다`);
    for (const token of tokens.split(',')) {
      assert.equal(fromRegistry.has(token.trim().toLowerCase()), true, `${token} 토큰이 수집기 정규식에 없다`);
    }
  }
});

test('contract: references/bot-purposes.json 의 목적이 레지스트리와 같다', () => {
  for (const entry of PURPOSES.bots) {
    const bot = BOT_REGISTRY.find((b) => b.id === entry.id);
    assert.ok(bot, `${entry.id} 가 레지스트리에 없다`);
    assert.equal(bot.group, entry.group, `${entry.id} 목적 불일치 — 데이터 파일과 코드가 갈라졌다`);
    assert.equal(bot.name.toLowerCase(), entry.name.toLowerCase(), `${entry.id} 이름 불일치`);
  }
  // 레지스트리의 판정 봇(25종)이 데이터 파일에도 있어야 한다. 참고(CCBot)는 데이터 파일에 없어도 된다.
  for (const bot of BOT_REGISTRY.filter((b) => !b.watchlist)) {
    assert.ok(PURPOSES.bots.some((e) => e.id === bot.id), `${bot.id} 가 bot-purposes.json 에 없다`);
  }
});

test('contract: 문서에 없는 npm 패키지를 import하지 않는다', () => {
  for (const [name, text] of [['guides.md', GUIDES], ['SKILL.md', SKILL]]) {
    assert.equal(/from\s+['"]@velnoc\/bot-logger/.test(text), false, `${name}에 저장소에 없는 패키지 import가 남아 있다`);
  }
});

test('contract: 최소 구현 예제는 템플릿 수신기가 검증하는 시크릿 헤더를 보낸다', () => {
  const minimal = /패키지 없이 최소 구현[\s\S]*?```/.exec(GUIDES);
  assert.ok(minimal, '최소 구현 예제가 있어야 한다');
  assert.match(minimal[0], /x-bot-logger-secret/, '시크릿 헤더가 없으면 템플릿 수신기는 401로 끊는다');
  assert.equal(/authorization:\s*`Bearer/.test(minimal[0]), false, 'Bearer만 보내면 템플릿 수신기에서 전부 401이다');
});

test('contract: SKILL.md Step 0에 수집기 × 수신기 지원 조합표와 중단 규칙이 있다', () => {
  assert.match(SKILL, /수집기 × 수신기 지원 조합/);
  assert.match(SKILL, /x-vercel-signature/);
  assert.match(SKILL, /미지원/);
  assert.match(SKILL, /not_supported/);
});

test('contract: 레지스트리 숫자(25·11·14·8)가 문서에 같은 값으로 적혀 있다', () => {
  const stats = registryStats();
  assert.equal(stats.total, 25);
  assert.equal(stats.verifiable, 11);
  assert.equal(stats.unlinked, 14);
  assert.equal(stats.feeds, feedProviders().length);
  assert.match(SKILL, /판정 25종/, 'SKILL.md의 판정 수');
  assert.match(GUIDES, /판정 25종/, 'guides.md의 판정 수');
});

// ─────────────────────────────────────────────────────────────
// v0.5.2-rc2 계약 — 지원표 ↔ 예제, 트랙 A www 범위, 마감 상태
// ─────────────────────────────────────────────────────────────

/** guides.md §4의 vector.toml 블록 */
function vectorConfigBlock() {
  const start = GUIDES.indexOf('# vector.toml');
  assert.ok(start > 0, 'guides.md에 vector.toml 예제가 있어야 한다');
  const open = GUIDES.lastIndexOf('```toml', start);
  assert.ok(open > 0, 'vector.toml 펜스가 있어야 한다');
  const close = GUIDES.indexOf('```', open + 7);
  assert.ok(open > 0 && close > open, 'vector.toml 코드 블록이 닫혀 있어야 한다');
  return GUIDES.slice(open + 7, close);
}

test('contract: nginx/Vector 예제는 Bearer가 아니라 수신기가 검증하는 시크릿 헤더로 계약 형식을 보낸다', () => {
  const block = vectorConfigBlock();
  // 수신기는 x-bot-logger-secret만 받는다 — Bearer만 실으면 전부 401이다(P0 재검증 3).
  assert.match(block, /request\.headers\."x-bot-logger-secret"\s*=/, '시크릿 헤더가 없으면 템플릿 수신기는 401로 끊는다');
  assert.equal(/authorization\s*=\s*"Bearer/i.test(block), false, 'Bearer만 보내면 템플릿 수신기에서 전부 401이다');
  // nginx 원시 로그를 그대로 보내면 400(schema) — 표준 단건으로 바꾸는 remap이 있어야 한다.
  assert.match(block, /type\s*=\s*"remap"/, '수신기 계약으로 바꾸는 remap이 필요하다');
  assert.match(block, /"schema"\s*:\s*"velnoc\.bot_event\.v1"/, '본문은 velnoc.bot_event.v1 단건이어야 한다');
  for (const field of ['"ts"', '"host"', '"ua"', '"ip"']) {
    assert.ok(block.includes(field), `remap이 ${field}를 옮겨야 한다`);
  }
  assert.match(block, /inputs\s*=\s*\["bot_event"\]/, 'sink는 remap 결과를 받아야 한다');
});

test('contract: 지원표가 Next middleware의 www_only와 Vector 미검증을 숨기지 않는다', () => {
  for (const [name, text] of [['SKILL.md', SKILL], ['guides.md', GUIDES]]) {
    assert.match(text, /www만/, `${name}: middleware가 www만 본다는 표기가 필요하다`);
    assert.match(text, /www_only/, `${name}: 영수증 커버리지 표기가 필요하다`);
    assert.match(text, /미검증|검증하지 않았다/, `${name}: Vector 예시의 검증 상태를 적어야 한다`);
  }
  // 예전 문구(apex는 Drain 몫)가 남아 표와 예제가 갈라지면 안 된다
  assert.equal(/apex는 Drain 몫/.test(SKILL), false, 'apex를 Drain 몫으로만 적으면 middleware의 www 한계가 숨는다');
  assert.equal(/Next middleware \| ✅ \|/.test(GUIDES), false, '§5 표가 middleware로 apex를 본다고 적으면 안 된다');
});

test('contract: 문서의 수집 예제 몸통이 로컬 수신기에 202로 집계된다 (조합 증명)', async () => {
  // guides.md §0-1의 예제 몸통을 그대로 꺼내 수신기에 보낸다.
  const m = /\{\s*"schema":\s*"velnoc\.bot_event\.v1"[\s\S]*?\n\}/.exec(GUIDES);
  assert.ok(m, 'guides.md에 수집 예제 JSON이 있어야 한다');
  const body = JSON.parse(m[0]);
  assert.equal(body.schema, 'velnoc.bot_event.v1');

  const now = new Date('2026-12-09T15:30:00.000Z'); // 예제 ts(15:22Z)보다 8분 뒤 — stale이 아니게
  const env = { DB: createMemoryD1(), INGEST_SECRET: 'contract-secret', READ_API_TOKEN: 'contract-token', RATE_SALT: 'contract-salt' };
  const app = createApp({ now: () => now, fetchImpl: async () => new Response('not found', { status: 404 }) });
  const res = await app.fetch(
    new Request('https://logger.example.com/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': 'contract-secret' },
      body: JSON.stringify(body),
    }),
    env,
  );
  assert.equal(res.status, 202);
  const out = await res.json();
  assert.equal(out.stored, true);
  assert.equal(out.counted, true);
  assert.equal(out.site, 'example-com', 'www.는 슬러그에서 빠진다');
});

// ─────────────────────────────────────────────────────────────
// v0.7 계약 — 수집기 예제가 쿼리·헤더 값을 내보내지 않고, 신호가 수신기 장부에 들어간다
// ─────────────────────────────────────────────────────────────
import vm from 'node:vm';
import { AI_MANIFESTS } from '../src/signals.mjs';

/** guides.md §3-2의 worker.js 블록 */
function workerExampleSource() {
  const start = GUIDES.indexOf('// worker.js — 봇이거나 AI 신호가 있으면 기록하고');
  assert.ok(start > 0, 'guides.md에 Worker 수집기 예제가 있어야 한다');
  const end = GUIDES.indexOf('```', start);
  assert.ok(end > start);
  return GUIDES.slice(start, end);
}

/** 문서의 Worker 예제를 그대로 돌린다 — 수신기로 가는 본문을 붙잡아 돌려준다. */
async function runWorkerExample({ url, headers, poppyObserve = false }) {
  let source = workerExampleSource().replace('export default {', 'globalThis.__worker = {');
  if (poppyObserve) source = source.replace('const POPPY_OBSERVE = false;', 'const POPPY_OBSERVE = true;');
  const sent = [];
  const sandbox = {
    URL,
    fetch: async (target, init) => {
      if (init && init.method === 'POST') sent.push({ target, init });
      return new Response('origin');
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  const pending = [];
  await sandbox.__worker.fetch(
    new Request(url, { headers }),
    { LOG_URL: 'https://logger.example.com/api/ingest', BOT_LOGGER_SECRET: 'contract-secret' },
    { waitUntil: (p) => pending.push(p) },
  );
  await Promise.all(pending);
  return sent;
}

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

test('contract: Worker 예제의 선언 파일 정규식은 수신기 AI_MANIFESTS와 같은 6개 경로만 잡는다', () => {
  const blocks = markedBlocks(GUIDES, /\/\/ AI-MANIFESTS-START/, /\/\/ AI-MANIFESTS-END/);
  assert.equal(blocks.length, 1, 'guides.md에 AI-MANIFESTS 마커 블록이 하나 있어야 한다');
  const line = /const MANIFEST = \/([\s\S]+?)\/i;/.exec(blocks[0]);
  assert.ok(line, 'Worker 블록에 `const MANIFEST = /…/i;` 가 있어야 한다');
  const re = new RegExp(line[1], 'i');
  assert.equal(AI_MANIFESTS.length, 6);
  for (const m of AI_MANIFESTS) assert.equal(re.test(m.path), true, `수집기 정규식이 ${m.path} 를 놓친다`);
  for (const path of ['/', '/robots.txt', '/docs/llms.txt', '/llms.txt.bak', '/.well-known/security.txt', '/llms.txt/']) {
    assert.equal(re.test(path), false, `${path} 는 선언 파일이 아니다`);
  }
});

test('contract: Worker 예제는 쿼리 문자열·헤더 값·토큰을 수신기로 보내지 않는다', async () => {
  const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl';
  const sent = await runWorkerExample({
    url: 'https://www.example.com/llms.txt?email=kim%40example.com&token=s3cr3t',
    headers: {
      'user-agent': CHROME,
      'cf-connecting-ip': '8.8.8.8',
      'signature-agent': '"https://chatgpt.com/.well-known/keys?kid=abc"',
      'signature-input': 'sig1=("@authority");keyid="zzz";tag="web-bot-auth"',
      signature: 'sig1=:AAAA:',
      'poppy-session': jwt,
      'poppy-version': '1.0',
      referer: 'https://search.example/?q=private-query',
    },
    poppyObserve: true,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.headers['x-bot-logger-secret'], 'contract-secret');
  const raw = sent[0].init.body;
  for (const leak of ['email', 'kim', 's3cr3t', '?', 'eyJ', 'kid=abc', 'keyid', 'AAAA', 'private-query', '/.well-known/keys']) {
    assert.equal(raw.includes(leak), false, `수집기가 '${leak}' 를 내보냈다`);
  }
  const body = JSON.parse(raw);
  assert.equal(body.path, '/llms.txt');
  assert.deepEqual(body.signals, {
    v: 1,
    web_bot_auth: true,
    signature_agent: 'chatgpt.com',
    poppy_observe: true,
    poppy: { session: true, version: '1.0', extensions: false, channel: 'web' },
  });
  // 문서 어디에도 쿼리를 붙여 보내는 예제가 남아 있지 않다.
  for (const [name, text] of [['guides.md', GUIDES], ['SKILL.md', SKILL]]) {
    assert.equal(/pathname\s*\+\s*url\.search/.test(text), false, `${name}: path에 쿼리를 붙이는 예제`);
  }
});

test('contract: Worker 예제는 사람의 일반 페이지뷰를 보내지 않고, Poppy 관측은 기본 꺼짐이다', async () => {
  const plain = await runWorkerExample({ url: 'https://example.com/pricing?utm=x', headers: { 'user-agent': CHROME } });
  assert.equal(plain.length, 0, '봇도 신호도 아닌 요청은 보내지 않는다');
  const poppyOnly = await runWorkerExample({
    url: 'https://example.com/', headers: { 'user-agent': CHROME, 'poppy-session': 'x.y.z', 'poppy-version': '1.0' },
  });
  assert.equal(poppyOnly.length, 0, 'POPPY_OBSERVE=false면 Poppy 헤더만으로는 보내지 않는다');
  const bot = await runWorkerExample({ url: 'https://example.com/pricing?utm=x', headers: { 'user-agent': 'GPTBot/1.2' } });
  assert.equal(bot.length, 1);
  const body = JSON.parse(bot[0].init.body);
  assert.equal(body.path, '/pricing');
  assert.deepEqual(body.signals, { v: 1 }, '관측을 끄면 poppy_observe도 알리지 않는다');
});

test('contract: Worker 예제가 보낸 신호가 로컬 수신기 장부에 들어가고 봇 집계와 섞이지 않는다 (조합 증명)', async () => {
  const now = new Date();
  const env = { DB: createMemoryD1(), INGEST_SECRET: 'contract-secret', READ_API_TOKEN: 'contract-token', RATE_SALT: 'contract-salt' };
  const app = createApp({ now: () => now, fetchImpl: async () => new Response('not found', { status: 404 }) });
  const forward = async (sent) => {
    const out = [];
    for (const { target, init } of sent) out.push(await (await app.fetch(new Request(target, init), env)).json());
    return out;
  };
  const [agent] = await forward(await runWorkerExample({
    url: 'https://example.com/.well-known/poppy.json',
    headers: { 'user-agent': CHROME, 'cf-connecting-ip': '8.8.8.8', 'signature-agent': '"https://chatgpt.com"', 'signature-input': 'sig1=()' },
  }));
  assert.equal(agent.signal_only, true);
  assert.equal(agent.counted, false);
  assert.deepEqual(agent.signals.recorded, ['ai_manifest_fetch', 'web_bot_auth_seen']);
  const [bot] = await forward(await runWorkerExample({
    url: 'https://example.com/llms.txt', headers: { 'user-agent': 'Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)', 'cf-connecting-ip': '8.8.8.8' },
  }));
  assert.equal(bot.counted, true);
  assert.equal(bot.bot_id, 'chatgpt_user');

  const read = await (await app.fetch(
    new Request('https://logger.example.com/v1/sites/example-com/bot-activity', { headers: { authorization: 'Bearer contract-token' } }),
    env,
  )).json();
  assert.equal(read.summary.ai_citation.total, 1);
  assert.equal(read.summary.unknown.total, 0);
  assert.equal(read.tiers.groups.ai_live.total, 1);
  assert.equal(read.signals.collector_reports_signals, true);
  assert.equal(read.signals.ai_manifest_fetch.total, 2);
  assert.deepEqual(read.signals.ai_manifest_fetch.by_requester, { declared_bot: 1, undeclared_ua: 1 });
  assert.equal(read.signals.web_bot_auth_seen.total, 1);
  assert.equal(read.signals.web_bot_auth_seen.by_signature_agent.chatgpt, 1);
});

test('contract: nginx 예제는 쿼리 문자열과 referer를 로그에 남기지 않는다', () => {
  const start = GUIDES.indexOf('log_format botlog');
  assert.ok(start > 0);
  const block = GUIDES.slice(GUIDES.lastIndexOf('```nginx', start), GUIDES.indexOf('```', start));
  assert.match(block, /"path":"\$bot_path"/, '쿼리를 잘라 낸 변수를 써야 한다');
  assert.match(block, /map \$request_uri \$bot_path/);
  assert.equal(/"path":"\$request_uri"/.test(block), false, '$request_uri에는 쿼리 문자열이 들어 있다');
  assert.equal(/http_referer/.test(block), false, 'referer를 남기지 않는다');
  assert.equal(/\$args|\$query_string/.test(block), false);
});

test('contract: the public Worker example drops our probes and strips IP and UA on signal-only events',async()=>{
  const url='https://example.com/llms.txt?private=x';
  const run=ua=>runWorkerExample({url,headers:{'user-agent':ua,'cf-connecting-ip':'192.0.2.2'}});
  for (const probe of ['AI-Bot-Logger-Diagnose/1.0','velnoc-access-check/0.1','GPTBot/1.0 self-test']) {
    assert.deepEqual(await run(probe),[]);
  }
  const sent=await run(CHROME);
  assert.equal(sent.length,1);
  const body=JSON.parse(sent[0].init.body);
  assert.equal(body.ip,'');assert.equal(body.ua,'');assert.equal(body.path,'/llms.txt');
  assert.doesNotMatch(sent[0].init.body,/192\.0\.2\.2|private=x|Mozilla/);
  const claimed=JSON.parse((await run('GPTBot/1.0 my-private-label'))[0].init.body);
  assert.equal(claimed.ua,'GPTBot');
});

test('contract: nginx disk format excludes raw values and Vector posts one authenticated JSON object',()=>{
  const format=GUIDES.slice(GUIDES.indexOf('log_format botlog')).split(';',1)[0];
  assert.match(format,/\$bot_label/);
  assert.doesNotMatch(format,/\$(?:remote_addr|http_user_agent|request_uri|args|http_cookie|http_referer)/);
  for (const line of ['batch.max_events = 1','framing.method = "newline_delimited"',
    'request.headers."Content-Type" = "application/json"',
    'request.headers."x-bot-logger-secret" = "SECRET[writer.ingest]"']) assert(GUIDES.includes(line),line);
});
