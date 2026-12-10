// SPDX-License-Identifier: MIT
// 수신기 회귀 시험 — node --test test/receiver.test.mjs
// 네트워크를 쓰지 않는다: 공식 피드는 test/fixtures에 받아 둔 실제 응답을 fetch 스텁으로 넣는다.
// (픽스처 출처: 2026-12-10 내려받은 openai.com/*.json, perplexity.ai/*.json,
//  developers.google.com/static/crawling/ipranges/common-crawlers.json, bing.com/toolbox/bingbot.json)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createApp,
  MAX_BODY_BYTES,
  judgeVerification,
  siteSlugFromHost,
  hostnameOf,
} from '../src/app.mjs';
import { createMemoryD1 } from './helpers/memory-d1.mjs';
import { kstDate, addDaysYmd, addHours, isoString } from '../src/time.mjs';
import { parseIp, parseCidr, cidrContains, parseCidrList } from '../src/ip.mjs';
import { actorHmac } from '../src/crypto.mjs';
import { parseFeedJson, NAVER_YETI_CIDRS, REMOTE_FEEDS } from '../src/feeds.mjs';
import { classifyBot } from '../src/bots.mjs';
import { createRateLimiter, clientKeyOf } from '../src/ratelimit.mjs';
import * as bots from '../src/bots.mjs';
import * as store from '../src/store.mjs';

const NOW = new Date('2026-12-10T03:00:00.000Z'); // 2026-12-10 12:00 KST
const TODAY = kstDate(NOW); // 2026-12-10
const YESTERDAY = addDaysYmd(TODAY, -1); // 2026-12-09
const SECRET = 'ingest-secret-for-tests';
const TOKEN = 'read-token-for-tests';
const SALT = 'rate-salt-for-tests';

const FIXTURE_FILES = {
  'openai.com/gptbot.json': 'openai-gptbot.json',
  'openai.com/searchbot.json': 'openai-searchbot.json',
  'openai.com/chatgpt-user.json': 'openai-chatgpt-user.json',
  'perplexity.ai/perplexitybot.json': 'perplexity-perplexitybot.json',
  'perplexity.ai/perplexity-user.json': 'perplexity-perplexity-user.json',
  'common-crawlers.json': 'google-common-crawlers.json',
  'bingbot.json': 'bing-bingbot.json',
};

function fixture(name) {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

function feedFetch({ fail = [] } = {}) {
  return async (url) => {
    const target = String(url);
    for (const needle of fail) {
      if (target.includes(needle)) return new Response('upstream down', { status: 503 });
    }
    for (const [needle, file] of Object.entries(FIXTURE_FILES)) {
      if (target.includes(needle)) return new Response(fixture(file), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

function makeEnv(overrides = {}) {
  return {
    DB: createMemoryD1(),
    INGEST_SECRET: SECRET,
    READ_API_TOKEN: TOKEN,
    RATE_SALT: SALT,
    ...overrides,
  };
}

function makeApp({ now = () => NOW, fetchImpl = feedFetch() } = {}) {
  return createApp({ now, fetchImpl });
}

function makeEvent(overrides = {}) {
  return {
    schema: 'velnoc.bot_event.v1',
    ts: new Date(NOW.getTime() - 60000).toISOString(),
    source: 'cloudflare-worker',
    host: 'www.example.com',
    path: '/pricing?patient=kim',
    method: 'GET',
    status: 200,
    ua: 'GPTBot/1.2 (+https://openai.com/gptbot)',
    ip: '20.171.206.14',
    asn: 8075,
    country: 'US',
    self_test: false,
    bot: { claimed: 'GPTBot', category: 'training', verification: 'ip_list_match', verified: true },
    ...overrides,
  };
}

function post(app, env, body, { headers = {}, path = '/api/ingest', method = 'POST' } = {}) {
  return app.fetch(
    new Request(`https://logger.example.com${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': SECRET, ...headers },
      body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
  );
}

function get(app, env, path, { headers = {} } = {}) {
  return app.fetch(new Request(`https://logger.example.com${path}`, { headers }), env);
}

function readActivity(app, env, { slug = 'example-com', query = '', token = TOKEN } = {}) {
  const headers = token === null ? {} : { authorization: `Bearer ${token}` };
  return get(app, env, `/v1/sites/${slug}/bot-activity${query}`, { headers });
}

async function jsonOf(response) {
  return JSON.parse(await response.text());
}

// ─────────────────────────────────────────────────────────────
// 1. /health
// ─────────────────────────────────────────────────────────────
test('health: 인증 없이 200, 버전만 있고 시크릿은 없다', async () => {
  const env = makeEnv();
  const res = await get(makeApp(), env, '/health');
  assert.equal(res.status, 200);
  const body = await jsonOf(res);
  assert.equal(body.ok, true);
  assert.equal(body.version, '1.0.0');
  assert.equal(body.db, 'ok');
  const text = JSON.stringify(body);
  assert.ok(!text.includes(SECRET), 'health 응답에 수집 시크릿이 있으면 안 된다');
  assert.ok(!text.includes(TOKEN), 'health 응답에 조회 토큰이 있으면 안 된다');
});

test('health: DB가 없으면 503과 db=unavailable (거짓 ok를 내지 않는다)', async () => {
  const res = await get(makeApp(), {}, '/health');
  assert.equal(res.status, 503);
  const body = await jsonOf(res);
  assert.equal(body.ok, false);
  assert.equal(body.db, 'unavailable');
});

// ─────────────────────────────────────────────────────────────
// 2. 수집 인증 (401/503) — 파싱·DB 전에 끊는가
// ─────────────────────────────────────────────────────────────
test('ingest: 시크릿 헤더가 없으면 401', async () => {
  const env = makeEnv();
  const res = await post(makeApp(), env, makeEvent(), { headers: { 'x-bot-logger-secret': '' } });
  assert.equal(res.status, 401);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

test('ingest: 틀린 시크릿이면 401', async () => {
  const env = makeEnv();
  const res = await post(makeApp(), env, makeEvent(), { headers: { 'x-bot-logger-secret': 'wrong-secret' } });
  assert.equal(res.status, 401);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

test('ingest: 인증 실패는 DB·파싱에 닿기 전에 끝난다', async () => {
  const explodingDb = {
    prepare() {
      throw new Error('DB가 호출되면 안 된다');
    },
  };
  const env = makeEnv({ DB: explodingDb });
  const res = await post(makeApp(), env, 'not-json-at-all', { headers: { 'x-bot-logger-secret': 'wrong' } });
  assert.equal(res.status, 401);
});

test('ingest: INGEST_SECRET이 설정되지 않았으면 503 (열린 문으로 두지 않는다)', async () => {
  const env = makeEnv({ INGEST_SECRET: '' });
  const res = await post(makeApp(), env, makeEvent(), { headers: { 'x-bot-logger-secret': 'anything' } });
  assert.equal(res.status, 503);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

// ─────────────────────────────────────────────────────────────
// 3. 본문 상한·스키마
// ─────────────────────────────────────────────────────────────
test(`ingest: ${MAX_BODY_BYTES}바이트 초과 본문은 413`, async () => {
  const env = makeEnv();
  const big = makeEvent({ path: '/' + 'a'.repeat(MAX_BODY_BYTES + 2048) });
  const res = await post(makeApp(), env, big);
  assert.equal(res.status, 413);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

test('ingest: Content-Length가 없어도 실제 바이트가 넘으면 413', async () => {
  const env = makeEnv();
  const payload = JSON.stringify(makeEvent({ path: '/' + 'b'.repeat(MAX_BODY_BYTES + 1024) }));
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  const res = await makeApp().fetch(
    new Request('https://logger.example.com/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': SECRET },
      body: stream,
      duplex: 'half',
    }),
    env,
  );
  assert.equal(res.status, 413);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

test('ingest: JSON이 아니면 400', async () => {
  const res = await post(makeApp(), makeEnv(), '{oops');
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).error, 'invalid_json');
});

test('ingest: schema가 다르면 400', async () => {
  const res = await post(makeApp(), makeEnv(), makeEvent({ schema: 'other.v9' }));
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).error, 'unsupported_schema');
});

test('ingest: 호스트가 없으면 400', async () => {
  const res = await post(makeApp(), makeEnv(), makeEvent({ host: '' }));
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).error, 'invalid_host');
});

test('ingest: GET은 405', async () => {
  const res = await get(makeApp(), makeEnv(), '/api/ingest');
  assert.equal(res.status, 405);
});

// ─────────────────────────────────────────────────────────────
// 4. 정상 수집 + 개인정보 미저장
// ─────────────────────────────────────────────────────────────
test('ingest: 정상 이벤트는 202로 집계되고 www.는 슬러그에서 빠진다', async () => {
  const env = makeEnv();
  const res = await post(makeApp(), env, makeEvent());
  assert.equal(res.status, 202);
  const body = await jsonOf(res);
  assert.equal(body.stored, true);
  assert.equal(body.site, 'example-com');
  assert.equal(body.date, TODAY);
  assert.equal(body.bot_id, 'gptbot');
  assert.equal(body.purpose, 'training');
  const rows = env.DB._rows('bot_daily_counts');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 1);
  assert.equal(rows[0].site_slug, 'example-com');
});

test('ingest: 원문 IP·UA·경로·쿼리 문자열은 어느 표에도 저장되지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env); // 피드까지 채운 뒤
  await post(app, env, makeEvent());
  const dump = env.DB._stringDump();
  for (const secret of ['20.171.206.14', 'GPTBot/1.2 (+https://openai.com/gptbot)', '/pricing', 'patient=kim']) {
    assert.ok(!dump.includes(secret), `저장소에 '${secret}'가 남았다`);
  }
});

test('ingest: self_test는 운영 집계에 섞이지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const res = await post(app, env, makeEvent({ self_test: true, path: '/self-test' }));
  assert.equal(res.status, 200);
  const body = await jsonOf(res);
  assert.equal(body.mode, 'qa_test');
  assert.equal(body.stored, false);
  assert.equal(body.counted, false);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
});

test('ingest: /ingest 별칭도 같은 수집기로 들어온다(가이드 스니펫 호환)', async () => {
  const env = makeEnv();
  const res = await post(makeApp(), env, makeEvent(), { path: '/ingest' });
  assert.equal(res.status, 202);
  assert.equal(env.DB._rows('bot_daily_counts')[0].count, 1);
});

// ─────────────────────────────────────────────────────────────
// 5. 검증 상태 (verified_bot / unverified / not_checked / not_verifiable)
// ─────────────────────────────────────────────────────────────
test('검증: 피드가 없으면 not_checked (추측으로 verified라고 하지 않는다)', async () => {
  const env = makeEnv();
  const res = await post(makeApp(), env, makeEvent());
  assert.equal((await jsonOf(res)).verification_status, 'not_checked');
});

test('검증: 크론이 받은 공식 대역 안이면 verified_bot', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const res = await post(app, env, makeEvent());
  const body = await jsonOf(res);
  assert.equal(body.purpose, 'training');
  assert.equal(body.verification_status, 'verified_bot');
});

test('검증: 같은 봇이라도 대역 밖 IP는 unverified', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const res = await post(app, env, makeEvent({ ip: '8.8.8.8' }));
  assert.equal((await jsonOf(res)).verification_status, 'unverified');
});

test('검증: 피드가 24시간을 넘기면 not_checked로 내려간다', async () => {
  const env = makeEnv();
  const first = makeApp();
  await first.scheduled({}, env); // NOW에 피드 채움 (+24h 만료)

  const later = new Date(NOW.getTime() + 25 * 3600000);
  const app = makeApp({ now: () => later });
  const res = await post(
    app,
    env,
    makeEvent({ ts: new Date(later.getTime() - 60000).toISOString() }),
  );
  const body = await jsonOf(res);
  assert.equal(body.verification_status, 'not_checked');

  const read = await readActivity(app, env);
  const readBody = await jsonOf(read);
  assert.equal(readBody.feed_status, 'stale_not_checked');
  assert.ok(readBody.feeds.every((f) => f.state === 'expired' || f.state === 'fresh'));
  assert.ok(readBody.feeds.filter((f) => f.source === 'remote').every((f) => f.state === 'expired'));
});

test('검증: 공개 정본이 없는 봇(ClaudeBot)은 not_verifiable', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const res = await post(
    app,
    env,
    makeEvent({ ua: 'Mozilla/5.0 ClaudeBot/1.0', bot: { claimed: 'ClaudeBot' }, ip: '20.171.206.14' }),
  );
  const body = await jsonOf(res);
  assert.equal(body.bot_id, 'claude_bot');
  assert.equal(body.purpose, 'training');
  assert.equal(body.verification_status, 'not_verifiable');
});

test('검증: 인용용 봇은 인용용 그룹으로 분류된다(OAI-SearchBot)', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const res = await post(
    app,
    env,
    makeEvent({
      ua: 'OAI-SearchBot/1.0 (+https://openai.com/searchbot)',
      bot: { claimed: 'OAI-SearchBot' },
      ip: '104.210.140.130',
    }),
  );
  const body = await jsonOf(res);
  assert.equal(body.bot_id, 'oai_searchbot');
  assert.equal(body.purpose, 'ai_citation');
  assert.equal(body.verification_status, 'verified_bot');
});

// ─────────────────────────────────────────────────────────────
// 6. 만료 타임스탬프·레이트 리밋
// ─────────────────────────────────────────────────────────────
test('stale: 오래된 타임스탬프 줄은 집계 대신 stale_rejected_lines로 남는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const staleTs = new Date(NOW.getTime() - 16 * 3600000).toISOString(); // 전날 20:00 KST
  const res = await post(app, env, makeEvent({ ts: staleTs }));
  assert.equal(res.status, 202);
  const body = await jsonOf(res);
  assert.equal(body.stored, false);
  assert.equal(body.reason, 'stale_rejected');
  assert.equal(env.DB._count('bot_daily_counts'), 0);
  const rec = env.DB._rows('reconcile_daily');
  assert.equal(rec.length, 1);
  assert.equal(rec[0].date_ymd, YESTERDAY);
  assert.equal(rec[0].stale_rejected_lines, 1);
  assert.equal(rec[0].status, 'partial_missing');

  const readBody = await jsonOf(await readActivity(app, env, { query: '?days=7' }));
  assert.equal(readBody.stale_rejected_attempt_lines, 1);
  assert.equal(readBody.reconcile_status, 'partial_missing');
});

test('stale: 미래 타임스탬프는 400', async () => {
  const app = makeApp();
  const res = await post(app, makeEnv(), makeEvent({ ts: new Date(NOW.getTime() + 3600000).toISOString() }));
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).error, 'ts_in_future');
});

test('rate: 하루 허용량을 넘으면 429이고 집계되지 않는다', async () => {
  const env = makeEnv({ RATE_LIMIT_PER_DAY: '2' });
  const app = makeApp();
  assert.equal((await post(app, env, makeEvent())).status, 202);
  assert.equal((await post(app, env, makeEvent({ path: '/b' }))).status, 202);
  const third = await post(app, env, makeEvent({ path: '/c' }));
  assert.equal(third.status, 429);
  const total = env.DB._rows('bot_daily_counts').reduce((sum, r) => sum + r.count, 0);
  assert.equal(total, 2);
});

test('rate: 행위자 식별자는 날짜가 바뀌면 달라진다(일별 솔트)', async () => {
  const a = await actorHmac(SALT, '20.171.206.14', '2026-12-09');
  const b = await actorHmac(SALT, '20.171.206.14', '2026-12-10');
  assert.notEqual(a, b);
  assert.equal(a.length, 32);
  assert.ok(!a.includes('20.171.206'), 'HMAC에 IP 원문이 남으면 안 된다');
});

// ─────────────────────────────────────────────────────────────
// 7. 읽기 API
// ─────────────────────────────────────────────────────────────
test('read: 토큰이 없으면 401, 틀리면 403', async () => {
  const env = makeEnv();
  const app = makeApp();
  const noAuth = await readActivity(app, env, { token: null });
  assert.equal(noAuth.status, 401);
  const bad = await readActivity(app, env, { token: 'wrong-token' });
  assert.equal(bad.status, 403);
});

test('read: READ_API_TOKEN이 없으면 503', async () => {
  const env = makeEnv({ READ_API_TOKEN: '' });
  const res = await readActivity(makeApp(), env);
  assert.equal(res.status, 503);
});

test('read: 200에 schema_version·보안 헤더·목적 분리가 있다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  await post(app, env, makeEvent()); // 학습용 GPTBot
  await post(app, env, makeEvent({
    ua: 'OAI-SearchBot/1.0', bot: { claimed: 'OAI-SearchBot' }, ip: '104.210.140.130',
  })); // 인용용

  const res = await readActivity(app, env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const body = await jsonOf(res);
  assert.equal(body.schema_version, '1.0');
  assert.equal(body.site, 'example-com');
  assert.equal(body.feed_status, 'fresh');
  assert.equal(body.reconcile_status, 'complete');
  assert.equal(body.stale_rejected_attempt_lines, 0);
  assert.equal(body.purpose_separation.sum_across_purposes, false);
  assert.equal(body.summary.ai_citation.total, 1);
  assert.equal(body.summary.training.total, 1);
  assert.equal(body.summary.ai_citation.verified_bot, 1);
  assert.equal(body.summary.training.verified_bot, 1);
  assert.equal(body.summary.ai_citation.by_bot.oai_searchbot, 1);
  assert.equal(body.summary.training.by_bot.gptbot, 1);
  // 합산해서 하나의 'AI 방문'으로 만드는 필드가 없어야 한다
  assert.equal(body.total, undefined);
  assert.equal(body.ai_total, undefined);
  assert.equal(body.window.days, 7);
  assert.equal(body.window.end, TODAY);
  assert.equal(body.window.timezone, 'Asia/Seoul');
});

test('read: 데이터가 없는 사이트는 0으로 답한다(에러로 숨기지 않는다)', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const body = await jsonOf(await readActivity(app, env, { slug: 'never-seen-site' }));
  assert.equal(body.site, 'never-seen-site');
  assert.equal(body.summary.ai_citation.total, 0);
  assert.equal(body.summary.training.total, 0);
});

test('read: days·date 창을 받아 그 구간만 센다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await store.bumpCount(env.DB, {
    dateYmd: addDaysYmd(TODAY, -10), siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
  });
  await store.bumpCount(env.DB, {
    dateYmd: TODAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
  });
  const week = await jsonOf(await readActivity(app, env, { query: '?days=7' }));
  assert.equal(week.summary.training.total, 1);
  const wide = await jsonOf(await readActivity(app, env, { query: '?days=14' }));
  assert.equal(wide.summary.training.total, 2);
});

// ─────────────────────────────────────────────────────────────
// 8. 읽기 API의 CORS (브라우저 대시보드가 읽을 때만, 기본은 꺼짐)
// ─────────────────────────────────────────────────────────────
test('cors: READ_CORS_ORIGINS를 안 넣으면 응답에 CORS 헤더가 없다(기본 꺼짐)', async () => {
  const env = makeEnv();
  const res = await get(makeApp(), env, '/v1/sites/example-com/bot-activity', {
    headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://dash.example.com' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('cors: 허용한 Origin만 되받고, 다른 Origin은 헤더가 없다', async () => {
  const env = makeEnv({ READ_CORS_ORIGINS: 'https://dash.example.com, https://other.example.com' });
  const app = makeApp();
  const allowed = await get(app, env, '/v1/sites/example-com/bot-activity', {
    headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://dash.example.com' },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://dash.example.com');
  assert.equal(allowed.headers.get('vary'), 'Origin');
  assert.equal(allowed.headers.get('cache-control'), 'private, no-store');

  const denied = await get(app, env, '/v1/sites/example-com/bot-activity', {
    headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://evil.example.net' },
  });
  assert.equal(denied.status, 200);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('cors: preflight(OPTIONS)는 토큰 없이 204, 허용 밖 Origin은 403', async () => {
  const env = makeEnv({ READ_CORS_ORIGINS: 'https://dash.example.com' });
  const app = makeApp();
  const ok = await app.fetch(
    new Request('https://logger.example.com/v1/sites/example-com/bot-activity?days=7', {
      method: 'OPTIONS',
      headers: { origin: 'https://dash.example.com', 'access-control-request-headers': 'authorization' },
    }),
    env,
  );
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://dash.example.com');
  assert.equal(ok.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
  assert.equal(ok.headers.get('access-control-allow-headers'), 'authorization, accept');

  const bad = await app.fetch(
    new Request('https://logger.example.com/v1/sites/example-com/bot-activity', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.net' },
    }),
    env,
  );
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
});

test('cors: "*"는 허용하지 않고, 토큰 없는 읽기는 PUBLIC_READ_SITES 밖이면 401이다', async () => {
  const env = makeEnv({ READ_CORS_ORIGINS: '*' });
  const app = makeApp();
  const any = await get(app, env, '/v1/sites/example-com/bot-activity', {
    headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://anywhere.example.org' },
  });
  assert.equal(any.headers.get('access-control-allow-origin'), null);

  const env2 = makeEnv({ READ_CORS_ORIGINS: 'https://dash.example.com' });
  const noToken = await get(app, env2, '/v1/sites/example-com/bot-activity', {
    headers: { origin: 'https://dash.example.com' },
  });
  assert.equal(noToken.status, 401);
  assert.equal(noToken.headers.get('access-control-allow-origin'), 'https://dash.example.com');
  assert.equal(noToken.headers.get('www-authenticate'), 'Bearer');

  // PUBLIC_READ_SITES — 적힌 슬러그만 토큰 없이 열린다(공개 페이지용). 그 밖은 그대로 401,
  // 틀린 토큰을 실어 보내면 403, 수집(POST) 문은 이 설정과 무관하게 잠겨 있다.
  const envPublic = makeEnv({ READ_CORS_ORIGINS: 'https://dash.example.com', PUBLIC_READ_SITES: 'example-com, velnoc-com' });
  const open = await get(app, envPublic, '/v1/sites/example-com/bot-activity', {
    headers: { origin: 'https://dash.example.com' },
  });
  assert.equal(open.status, 200);
  assert.equal(open.headers.get('access-control-allow-origin'), 'https://dash.example.com');
  const openBody = await jsonOf(open);
  assert.equal(openBody.schema_version, '1.0');
  assert.equal(openBody.summary.ai_citation.total, 0);
  assert.equal(openBody.total, undefined, '공개 읽기도 합산 숫자를 만들지 않는다');

  const otherSlug = await get(app, envPublic, '/v1/sites/not-listed/bot-activity', {
    headers: { origin: 'https://dash.example.com' },
  });
  assert.equal(otherSlug.status, 401, '목록에 없는 슬러그는 토큰 없이 열지 않는다');

  const wrongToken = await get(app, envPublic, '/v1/sites/example-com/bot-activity', {
    headers: { authorization: 'Bearer wrong-token', origin: 'https://dash.example.com' },
  });
  assert.equal(wrongToken.status, 403, '틀린 토큰은 공개 슬러그에서도 403으로 알린다');

  const ingestStillClosed = await post(app, envPublic, { schema: 'velnoc.bot_event.v1' }, { headers: { 'x-bot-logger-secret': '' } });
  assert.equal(ingestStillClosed.status, 401, '공개 읽기 설정은 수집 문을 열지 않는다');
});

// ─────────────────────────────────────────────────────────────
// 9. 6시간 크론: 피드 갱신·마감 대사·정리
// ─────────────────────────────────────────────────────────────
test('cron: 7개 원격 피드를 받아 24시간 만료로 저장하고, Yeti 36개는 정적으로 넣는다', async () => {
  const env = makeEnv();
  const result = await makeApp().scheduled({ cron: '0 */6 * * *' }, env);
  assert.equal(result.ok, true);
  assert.equal(result.feeds.refreshed.length, REMOTE_FEEDS.length);
  assert.equal(result.feeds.failed.length, 0);
  const feeds = env.DB._rows('ip_feeds');
  const remote = feeds.filter((f) => f.source === 'remote');
  assert.equal(remote.length, REMOTE_FEEDS.length);
  for (const f of remote) {
    assert.equal(f.expires_at, isoString(addHours(NOW, 24)));
    assert.ok(JSON.parse(f.cidrs_json).length > 0);
  }
  const yeti = feeds.find((f) => f.provider === 'naver-yeti');
  assert.ok(yeti);
  assert.equal(yeti.expires_at, null);
  assert.equal(JSON.parse(yeti.cidrs_json).length, 36);
  assert.equal(NAVER_YETI_CIDRS.length, 36);
});

test('cron: 한 피드가 실패해도 기존 피드를 지우지 않는다', async () => {
  const env = makeEnv();
  await makeApp().scheduled({}, env);
  const before = env.DB._rows('ip_feeds').find((f) => f.provider === 'openai-gptbot');

  const later = new Date(NOW.getTime() + 6 * 3600000);
  const result = await makeApp({ now: () => later, fetchImpl: feedFetch({ fail: ['gptbot.json'] }) }).scheduled({}, env);
  const after = env.DB._rows('ip_feeds').find((f) => f.provider === 'openai-gptbot');
  assert.equal(after.fetched_at, before.fetched_at);
  assert.equal(after.cidrs_json, before.cidrs_json);
  const failed = result.feeds.failed.find((f) => f.provider === 'openai-gptbot');
  assert.ok(failed);
  assert.equal(failed.kept_existing, true);
});

test('cron: 어제 날짜를 complete로 마감한다', async () => {
  const env = makeEnv();
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'oai_searchbot', purpose: 'ai_citation', verificationStatus: 'verified_bot',
  });
  const result = await makeApp().scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === YESTERDAY);
  assert.equal(closed.status, 'complete');
  const row = env.DB._rows('reconcile_daily').find((r) => r.site_slug === 'example-com');
  assert.equal(row.status, 'complete');
  assert.equal(row.stale_rejected_lines, 0);
});

test('cron: stale 줄이 있던 날은 partial_missing으로 마감하고 수를 보존한다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await post(app, env, makeEvent({ ts: new Date(NOW.getTime() - 16 * 3600000).toISOString() }));
  const result = await app.scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === YESTERDAY);
  assert.equal(closed.status, 'partial_missing');
  assert.equal(closed.stale_rejected_lines, 1);
  // 다음 크론이 다시 마감해도 stale 카운트는 사라지지 않는다
  await app.scheduled({}, env);
  const row = env.DB._rows('reconcile_daily').find((r) => r.site_slug === 'example-com');
  assert.equal(row.stale_rejected_lines, 1);
  assert.equal(row.status, 'partial_missing');
});

test('cron: 92일이 지난 행만 지우고 경계일은 남긴다', async () => {
  const env = makeEnv();
  const cutoff = addDaysYmd(TODAY, -92); // 보관 경계
  const tooOld = addDaysYmd(TODAY, -93);
  for (const dateYmd of [tooOld, cutoff, TODAY]) {
    await store.bumpCount(env.DB, { dateYmd, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'unverified' });
    await store.upsertReconcile(env.DB, { dateYmd, siteSlug: 'example-com', status: 'complete', staleRejectedLines: 0, updatedAt: isoString(NOW) });
    await store.bumpActor(env.DB, { dateYmd, actorHmac: 'a'.repeat(32) });
  }
  const result = await makeApp().scheduled({}, env);
  const dates = env.DB._rows('bot_daily_counts').map((r) => r.date_ymd).sort();
  assert.deepEqual(dates, [cutoff, TODAY].sort());
  assert.equal(result.pruned.cutoff_date, cutoff);
  const actorDates = env.DB._rows('rate_actors').map((r) => r.date_ymd).sort();
  assert.deepEqual(actorDates, [cutoff, TODAY].sort());
});

test('cron: SITES 목록에 있는 사이트는 트래픽이 없어도 마감 기록을 남긴다', async () => {
  const env = makeEnv({ SITES: 'velnoc-com, example-com' });
  await makeApp().scheduled({}, env);
  const rows = env.DB._rows('reconcile_daily').filter((r) => r.date_ymd === YESTERDAY).map((r) => r.site_slug).sort();
  assert.deepEqual(rows, ['example-com', 'velnoc-com']);
});

// ─────────────────────────────────────────────────────────────
// 9. 단위: CIDR·슬러그·피드 파서·봇 분류
// ─────────────────────────────────────────────────────────────
test('cidr: IPv4 대역 안/밖과 /32를 가른다', () => {
  const c = parseCidr('20.171.206.0/24');
  assert.equal(cidrContains(c, parseIp('20.171.206.14')), true);
  assert.equal(cidrContains(c, parseIp('20.171.207.14')), false);
  const single = parseCidr('104.210.140.128/28');
  assert.equal(cidrContains(single, parseIp('104.210.140.143')), true);
  assert.equal(cidrContains(single, parseIp('104.210.140.144')), false);
  assert.equal(parseCidr('300.1.1.0/24'), null);
  assert.equal(parseIp('1.2.3'), null);
});

test('cidr: IPv6와 IPv4-mapped 주소를 같은 대역 규칙으로 본다', () => {
  const g = parseCidr('2001:4860:4801:10::/64');
  assert.equal(cidrContains(g, parseIp('2001:4860:4801:10::5')), true);
  assert.equal(cidrContains(g, parseIp('2001:4860:4801:11::5')), false);
  const mapped = parseIp('::ffff:20.171.206.14');
  assert.equal(mapped.bits, 32);
  assert.equal(cidrContains(parseCidr('20.171.206.0/24'), mapped), true);
  assert.equal(parseCidrList(['bad', '10.0.0.0/8']).length, 1);
});

test('slug: www·포트·대문자·명시 매핑을 처리한다', () => {
  assert.equal(siteSlugFromHost('WWW.Example.COM:443'), 'example-com');
  assert.equal(hostnameOf('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(siteSlugFromHost('velnoc.com', { 'velnoc.com': 'velnoc' }), 'velnoc');
  assert.equal(siteSlugFromHost(''), null);
  assert.equal(siteSlugFromHost('...'), null);
});

test('feed parser: 공식 JSON 4가지 모양을 CIDR 배열로 만든다', () => {
  assert.equal(parseFeedJson('{"prefixes":[{"ipv4Prefix":"1.2.3.0/24"},{"ipv6Prefix":"2001::/32"}]}').length, 2);
  assert.equal(parseFeedJson('["1.2.3.0/24","1.2.4.0/24"]').length, 2);
  assert.equal(parseFeedJson('{"cidrs":["9.9.9.9/32"]}').length, 1);
  assert.equal(parseFeedJson('not json').length, 0);
  assert.equal(parseFeedJson('{"prefixes":[]}').length, 0);
});

test('bots: 긴 토큰이 먼저 이기고, 모르는 UA는 unknown으로 남긴다', () => {
  assert.equal(classifyBot({ claimed: 'Claude-SearchBot' }, '').id, 'claude_searchbot');
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; Yeti/1.1)').group, 'ai_citation');
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; bingbot/2.0)').group, 'search_engine');
  const unknown = classifyBot({ claimed: 'SomeNewBot' }, 'SomeNewBot/0.1');
  assert.equal(unknown.id, 'unknown');
  assert.equal(unknown.group, 'unknown');
  assert.equal(judgeVerification(unknown, '1.2.3.4', new Map()), 'not_verifiable');
});

// ─────────────────────────────────────────────────────────────
// 12. 봇 확장 (2026-12) — 중국·글로벌 모델 크롤러와 중계형 에이전트
// ─────────────────────────────────────────────────────────────
test('봇 확장: 정본 18 + 확장 7 = 25종이 판정되고, 피드 없는 봇은 검증 불가로 남는다', async () => {
  const { BOT_REGISTRY, CORE_BOT_COUNT, CLASSIFIED_BOT_COUNT, VERIFIABLE_BOT_COUNT, botById } = bots;
  assert.equal(CORE_BOT_COUNT, 18, '정본 18종은 줄지 않는다');
  assert.equal(CLASSIFIED_BOT_COUNT, 25, '판정하는 봇은 25종(정본 18 + 확장 7)');
  assert.equal(VERIFIABLE_BOT_COUNT, 11, '공개 IP 피드가 있는 봇 11종');
  assert.equal(BOT_REGISTRY.length, 26, '참고(CCBot) 1종을 더해 26행');

  for (const [id, group, feed] of [
    ['deepseek', 'training', null],
    ['bytespider', 'training', null],
    ['qwen', 'training', null],
    ['grok', 'ai_citation', null],
    ['youbot', 'ai_citation', null],
    ['google_cloudvertexbot', 'ai_citation', 'google-common-crawlers'],
    ['shap_user', 'ai_citation', null],
  ]) {
    const b = botById(id);
    assert.ok(b, `${id} 가 registry 에 있어야 한다`);
    assert.equal(b.group, group, `${id} 목적`);
    assert.equal(b.feed, feed, `${id} 피드`);
    assert.equal(b.watchlist, undefined, `${id} 는 참고가 아니라 판정 대상`);
  }
  // 피드가 없는 봇은 검증 불가 — 추측으로 verified 라고 하지 않는다
  for (const id of ['deepseek', 'bytespider', 'qwen', 'grok', 'youbot', 'shap_user']) {
    assert.equal(judgeVerification(bots.classifyBot({ claimed: '' }, id), '20.171.206.14', new Map()), 'not_verifiable');
  }
});

test('봇 확장: Bytespider·DeepSeek·Shap-User·Qwen·Grok·YouBot UA 가 각자 id 로 판정된다', () => {
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)').id, 'bytespider');
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; DeepSeekBot/1.0)').id, 'deepseek');
  assert.equal(classifyBot({ claimed: 'DeepSeek' }, '').id, 'deepseek');
  assert.equal(classifyBot({ claimed: '' }, 'QwenBot/0.1').id, 'qwen');
  assert.equal(classifyBot({ claimed: '' }, 'GrokBot/0.1 (+https://x.ai/grok)').id, 'grok');
  assert.equal(classifyBot({ claimed: '' }, 'YouBot/1.0').id, 'youbot');

  // Google-CloudVertexBot 은 Googlebot 과 별개 id 로 갈린다
  assert.equal(classifyBot({ claimed: '' }, 'Google-CloudVertexBot/1.0').id, 'google_cloudvertexbot');
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; Googlebot/2.1)').id, 'googlebot');

  // 중계형 — AI 에이전트로는 잡되, 어느 모델이 시켰는지는 UA 로 갈리지 않는다
  const relay = classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; Shap-User/0.1.0; via Parallel)');
  assert.equal(relay.id, 'shap_user');
  assert.equal(relay.group, 'ai_citation');
  assert.equal(relay.relay, true, '중계형 표식을 남긴다');
  assert.equal(relay.assumed, true, '목적은 벤더 문서가 아니라 우리 배치(추정)');

  // 모르는 UA 는 여전히 unknown — 확장이 unknown 을 잡아먹지 않는다
  assert.equal(classifyBot({ claimed: 'SomeNewBot/0.1' }, 'SomeNewBot/0.1').id, 'unknown');
});

test('봇 확장: Shap-User 한 건은 인용용 1건으로 세고, 모델별로 쪼개지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const res = await post(
    app,
    env,
    makeEvent({ ua: 'Mozilla/5.0 (compatible; Shap-User/0.1.0; via Parallel)', bot: { claimed: 'Shap-User' }, ip: '203.0.113.9' }),
  );
  const body = await jsonOf(res);
  assert.equal(body.bot_id, 'shap_user');
  assert.equal(body.purpose, 'ai_citation');
  assert.equal(body.verification_status, 'not_verifiable', '피드가 없으니 검증 불가');

  const read = await jsonOf(await readActivity(app, env, { query: '?days=1' }));
  const cite = read.summary.ai_citation;
  assert.equal(cite.total, 1);
  assert.deepEqual(Object.keys(cite.by_bot), ['shap_user'], 'by_bot 에 모델 이름을 지어내지 않는다');
});

test('봇 확장: 새 봇의 방문도 목적별로만 세고 서로 더하지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await post(app, env, makeEvent({ ua: 'Bytespider/1.0', bot: { claimed: 'Bytespider' } }));
  await post(app, env, makeEvent({ ua: 'DeepSeekBot/1.0', bot: { claimed: 'DeepSeekBot' } }));
  await post(app, env, makeEvent({ ua: 'YouBot/1.0', bot: { claimed: 'YouBot' } }));
  const read = await jsonOf(await readActivity(app, env, { query: '?days=1' }));
  assert.equal(read.summary.training.total, 2);
  assert.equal(read.summary.ai_citation.total, 1);
  assert.deepEqual(Object.keys(read.summary.training.by_bot).sort(), ['bytespider', 'deepseek']);
  assert.equal(read.summary.training.by_bot.youbot, undefined);
  assert.equal(read.summary.ai_citation.by_bot.youbot, 1);
  assert.equal(read.summary.total, undefined, '목적을 가로지르는 합계 필드는 만들지 않는다');
});

test('봇 확장: Google-CloudVertexBot 은 구글 공통 크롤러 대역으로 검증을 시도한다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env); // IP 피드 적재
  const inside = await jsonOf(
    await post(app, env, makeEvent({ ua: 'Google-CloudVertexBot/1.0', bot: { claimed: 'Google-CloudVertexBot' }, ip: '66.249.66.1' })),
  );
  assert.equal(inside.bot_id, 'google_cloudvertexbot');
  assert.ok(['verified_bot', 'unverified'].includes(inside.verification_status), '대역 대조 결과는 둘 중 하나');
  const outside = await jsonOf(
    await post(app, env, makeEvent({ ua: 'Google-CloudVertexBot/1.0', bot: { claimed: 'Google-CloudVertexBot' }, ip: '203.0.113.77' })),
  );
  assert.equal(outside.verification_status, 'unverified', '대역 밖 IP 는 verified 가 아니다');
});

// ─────────────────────────────────────────────────────────────
// 10. 공개 읽기 보안 — 정확 일치 슬러그 + 속도 제한
// ─────────────────────────────────────────────────────────────
test('public read: PUBLIC_READ_SITES는 정확히 일치하는 slug만 연다 (velnoc-com ≠ velnoc·com)', async () => {
  const app = makeApp();
  const env = makeEnv({ PUBLIC_READ_SITES: 'velnoc-com' });

  const open = await get(app, env, '/v1/sites/velnoc-com/bot-activity');
  assert.equal(open.status, 200);
  assert.equal((await jsonOf(open)).site, 'velnoc-com');

  // 한 글자만 달라도, 접두사·접미사만 같아도 열리지 않는다.
  for (const slug of ['velnoc', 'com', 'velnoc-com2', 'velnoc-com-', 'velnoc-com-extra', 'nelnoc-com', 'velnoccom']) {
    const res = await get(app, env, `/v1/sites/${slug}/bot-activity`);
    assert.equal(res.status, 401, `${slug} 는 목록에 없으므로 열리면 안 된다`);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }

  // 설정 문자열을 정리한다 — 공백·대문자는 조용히 죽은 설정이 되지 않게 맞춰 준다.
  const multi = makeEnv({ PUBLIC_READ_SITES: ' VELNOC-COM , example-com ' });
  assert.equal((await get(app, multi, '/v1/sites/velnoc-com/bot-activity')).status, 200);
  assert.equal((await get(app, multi, '/v1/sites/example-com/bot-activity')).status, 200);
  assert.equal((await get(app, multi, '/v1/sites/velnoc/bot-activity')).status, 401, '부분 일치로 열리지 않는다');

  // 목록에 없는데 슬러그 형식도 아니면(인코딩된 공백 등) 401이 아니라 400이다.
  const malformed = await get(app, env, '/v1/sites/velnoc-com%20/bot-activity');
  assert.equal(malformed.status, 400);
});

test('public read: 한도를 넘으면 429 + Retry-After, IP마다 따로 세고 토큰 조회는 세지 않는다', async () => {
  let clock = NOW;
  const app = makeApp({ now: () => clock });
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com', PUBLIC_READ_RATE_LIMIT: '2' });
  const path = '/v1/sites/example-com/bot-activity';
  const me = { 'cf-connecting-ip': '203.0.113.7' };

  const first = await get(app, env, path, { headers: me });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-ratelimit-limit'), '2');
  assert.equal(first.headers.get('x-ratelimit-remaining'), '1');
  assert.equal(first.headers.get('cache-control'), 'private, no-store');

  const second = await get(app, env, path, { headers: me });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-ratelimit-remaining'), '0');

  const third = await get(app, env, path, { headers: me });
  assert.equal(third.status, 429);
  const retryAfter = Number(third.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `Retry-After는 1~60초여야 한다: ${third.headers.get('retry-after')}`);
  assert.equal(third.headers.get('x-ratelimit-remaining'), '0');
  const body = await jsonOf(third);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'public_read_rate_limited');
  assert.equal(body.limit_per_minute, 2);
  assert.equal(body.retry_after_seconds, retryAfter);
  assert.ok(!JSON.stringify(body).includes(SECRET), '429 응답에 수집 시크릿이 있으면 안 된다');

  // 한 사람이 막혀도 다른 IP는 자기 몫을 쓴다.
  const other = await get(app, env, path, { headers: { 'cf-connecting-ip': '198.51.100.9' } });
  assert.equal(other.status, 200);

  // 토큰을 가진 조회(서버·대시보드)는 공개 문의 한도 밖이다.
  for (let i = 0; i < 5; i += 1) {
    const authed = await readActivity(app, env, { slug: 'example-com' });
    assert.equal(authed.status, 200, '토큰 조회는 공개 한도에 걸리지 않는다');
  }

  // 창(분)이 바뀌면 다시 열린다.
  clock = new Date(NOW.getTime() + 60_000);
  const afterWindow = await get(app, env, path, { headers: me });
  assert.equal(afterWindow.status, 200);
  assert.equal(afterWindow.headers.get('x-ratelimit-remaining'), '1');

  // 새 창에서도 한도(2)가 처음부터 다시 적용된다.
  assert.equal((await get(app, env, path, { headers: me })).status, 200);
  assert.equal((await get(app, env, path, { headers: me })).status, 429);
});

test('public read: 기본 한도는 분당 60회다', async () => {
  const app = makeApp();
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com' });
  const path = '/v1/sites/example-com/bot-activity';
  const headers = { 'cf-connecting-ip': '203.0.113.55' };

  for (let i = 0; i < 60; i += 1) {
    const res = await get(app, env, path, { headers });
    assert.equal(res.status, 200, `${i + 1}번째 공개 요청은 통과해야 한다`);
  }
  const blocked = await get(app, env, path, { headers });
  assert.equal(blocked.status, 429);
  assert.equal((await jsonOf(blocked)).limit_per_minute, 60);
});

test('public read: PUBLIC_READ_RATE_LIMIT=off면 공개 읽기를 세지 않는다', async () => {
  const app = makeApp();
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com', PUBLIC_READ_RATE_LIMIT: 'off' });
  const headers = { 'cf-connecting-ip': '203.0.113.9' };
  for (let i = 0; i < 5; i += 1) {
    const res = await get(app, env, '/v1/sites/example-com/bot-activity', { headers });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-ratelimit-limit'), null, '끈 문에는 한도 헤더도 붙이지 않는다');
  }
});

test('public read: 클라이언트 키는 위조 가능한 x-forwarded-for보다 cf-connecting-ip를 먼저 믿는다', () => {
  const withBoth = new Request('https://logger.example.com/v1/sites/example-com/bot-activity', {
    headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '10.0.0.1, 10.0.0.2' },
  });
  assert.equal(clientKeyOf(withBoth), '203.0.113.7');

  const forwardedOnly = new Request('https://logger.example.com/v1/sites/example-com/bot-activity', {
    headers: { 'x-forwarded-for': '10.0.0.1, 10.0.0.2' },
  });
  assert.equal(clientKeyOf(forwardedOnly), '10.0.0.1', 'x-forwarded-for는 첫 홉만 쓴다');

  const bare = new Request('https://logger.example.com/v1/sites/example-com/bot-activity');
  assert.equal(clientKeyOf(bare), 'unknown', '키가 없으면 전부 같은 버킷으로 센다');

  // 키가 무한정 쌓여도 메모리 상한을 넘지 않는다(위조 헤더로 카운터를 부풀리는 경우).
  const limiter = createRateLimiter({ maxKeys: 3 });
  for (let i = 0; i < 10; i += 1) limiter.check(`key-${i}`, NOW.getTime(), 60);
  assert.equal(limiter.size(), 3);
  assert.equal(limiter.check('fresh-key', NOW.getTime(), 60).allowed, true);
});
