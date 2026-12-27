// SPDX-License-Identifier: MIT
// 수신기 회귀 시험 — node --test test/receiver.test.mjs
// 네트워크를 쓰지 않는다: 공식 피드는 test/fixtures에 받아 둔 실제 응답을 fetch 스텁으로 넣는다.
// (픽스처 출처: 2026-12-10 내려받은 openai.com/*.json, perplexity.ai/*.json,
//  developers.google.com/static/crawling/ipranges/common-crawlers.json, bing.com/toolbox/bingbot.json.
//  naver-yeti.json은 2026-12-19 내려받은 searchadvisor.naver.com/doc/naverbot.json)

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createApp,
  MAX_BODY_BYTES,
  judgeVerification,
  siteSlugFromHost,
  hostnameOf,
  reconcileStatusOf,
  buildTiers,
  aggregateReconcile,
  confirmedZeroReasonOf,
} from '../src/app.mjs';
import { createMemoryD1 } from './helpers/memory-d1.mjs';
import { kstDate, addDaysYmd, addHours, isoString } from '../src/time.mjs';
import { parseIp, parseCidr, cidrContains, parseCidrList } from '../src/ip.mjs';
import { actorHmac } from '../src/crypto.mjs';
import { parseFeedJson, NAVER_YETI_CIDRS, REMOTE_FEEDS, STATIC_FEEDS, staticFeedExpiresAt } from '../src/feeds.mjs';
import { classifyBot } from '../src/bots.mjs';
import { judgeVerificationDetail, strictUaClaim, isNonClientIp, verificationPolicy, VERIFICATION_STATUSES, NOT_CHECKED_REASONS, NEGATIVE_FRESH_HOURS } from '../src/verify.mjs';
import { createRateLimiter, clientKeyOf, groupClientKey } from '../src/ratelimit.mjs';
import * as bots from '../src/bots.mjs';
import * as store from '../src/store.mjs';
import { SQL } from '../src/sql.mjs';
import { manifestOf, poppyVersionState, deriveSignals, shapeSignals, AI_MANIFESTS } from '../src/signals.mjs';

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
  'naverbot.json': 'naver-yeti.json',
};

const YETI_STATIC = STATIC_FEEDS.find((f) => f.provider === 'naver-yeti');
const YETI_STATIC_EXPIRES = staticFeedExpiresAt(YETI_STATIC.as_of);
const YETI_IP = '110.93.150.21';
const yetiEvent = (at) => makeEvent({
  ts: new Date(at.getTime() - 60000).toISOString(),
  ua: 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)',
  bot: { claimed: 'Yeti' },
  ip: YETI_IP,
});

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

/** 그날 수신기가 6시간 크론 4회를 돌았다고 기록한다 — '온전히 살아 있던 날'의 근거.
 *  칸은 UTC 0·6·12·18시다. 같은 시각에 몰아 찍은 호출은 한 칸으로 세진다(회귀 시험 D). */
async function seedHeartbeats(env, dates, beats = 4) {
  for (const date of dates) {
    for (let i = 0; i < beats; i += 1) {
      const hour = String((i * 24) / Math.max(1, beats)).padStart(2, '0');
      await store.bumpHeartbeat(env.DB, { dateYmd: date, at: `${date}T${hour}:00:00.000Z` });
    }
  }
}

/** 메모리 D1의 prepare 호출 수 — 캐시가 D1 읽기를 실제로 아꼈는지 세는 데 쓴다. */
function dbCalls(env) {
  return env.DB._calls().length;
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
  assert.equal(body.version, '1.2.0');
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
  assert.equal(rec[0].status, 'partial_missing', '버린 줄이 있으면 그날은 부분 누락이다');

  // 창 전체로는 아직 닫힌 날이 하나도 없으므로 not_closed — 그 안에 partial이 섞여 있다고 말한다.
  const readBody = await jsonOf(await readActivity(app, env, { query: '?days=7' }));
  assert.equal(readBody.stale_rejected_attempt_lines, 1);
  assert.equal(readBody.reconcile_status, 'not_closed');
  const day = readBody.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(day.status, 'partial_missing');
  assert.equal(day.reason, 'stale_rejected');
  assert.equal(readBody.reconcile_days.partial_missing, 1);
  assert.equal(readBody.window_closed, false);
  assert.equal(readBody.confirmed_zero, false, '닫히지 않은 창의 0은 확정 0이 아니다');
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
  // 창의 지난 6일은 수신기가 온전히 살아 있었다고 기록한다(오늘은 아직 열린 날).
  await seedHeartbeats(env, Array.from({ length: 6 }, (_, i) => addDaysYmd(TODAY, -(i + 1))));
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
  // 방문은 오늘뿐이다 — 지난 6일은 하트비트만 있고 이 사이트의 수집 증거가 없으므로 complete가 아니다.
  assert.equal(body.reconcile_status, 'receiver_alive');
  assert.equal(body.window_closed, false);
  assert.equal(body.confirmed_zero, false, '수집 증거 없는 날의 0은 확정 0이 아니다');
  assert.equal(body.confirmed_zero_reason, 'counts_present', '오늘 방문 2건이 있으므로 0이 아니다');
  assert.deepEqual(body.reconcile_days, { complete: 0, receiver_alive: 6, partial_missing: 0, not_closed: 1, target: 6 });
  assert.equal(body.window.closed_until, YESTERDAY, '마감 판정이 본 마지막 날은 어제다(오늘은 열린 날)');
  assert.equal(body.window.closed_days, 6);
  assert.equal(body.window.includes_open_day, true);
  assert.equal(body.reconcile.length, 7, '창의 날짜가 빈칸 없이 전부 나온다');
  assert.equal(body.stale_rejected_attempt_lines, 0);
  assert.equal(body.rate_limited_lines, 0);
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
test('cron: 8개 원격 피드(네이버 Yeti 포함)를 받아 24시간 만료로 저장한다', async () => {
  const env = makeEnv();
  const result = await makeApp().scheduled({ cron: '0 */6 * * *' }, env);
  assert.equal(result.ok, true);
  assert.equal(REMOTE_FEEDS.length, 8);
  assert.equal(result.feeds.refreshed.length, REMOTE_FEEDS.length);
  assert.equal(result.feeds.failed.length, 0);
  const feeds = env.DB._rows('ip_feeds');
  const remote = feeds.filter((f) => f.source === 'remote');
  assert.equal(remote.length, REMOTE_FEEDS.length);
  for (const f of remote) {
    assert.equal(f.expires_at, isoString(addHours(NOW, 24)));
    assert.ok(JSON.parse(f.cidrs_json).length > 0);
  }
  // Yeti도 원격 정본이다 — 코드에 박힌 스냅샷은 원격이 성공하면 쓰지 않는다.
  const yeti = feeds.find((f) => f.provider === 'naver-yeti');
  assert.ok(yeti);
  assert.equal(yeti.source, 'remote');
  assert.equal(yeti.expires_at, isoString(addHours(NOW, 24)));
  assert.equal(JSON.parse(yeti.cidrs_json).length, 36);
  assert.equal(NAVER_YETI_CIDRS.length, 36);
  assert.deepEqual(result.feeds.static.map((f) => f.state), ['not_needed']);
  // 대체 스냅샷은 2026-12-19 받은 원격 정본(픽스처)과 순서까지 같다.
  assert.deepEqual(parseFeedJson(fixture('naver-yeti.json')), NAVER_YETI_CIDRS);
});

test('cron: Yeti 원격이 실패하면 정적 스냅샷으로 대체하고, 원격이 돌아오면 다시 원격본을 쓴다', async () => {
  const env = makeEnv();
  const down = makeApp({ fetchImpl: feedFetch({ fail: ['naverbot.json'] }) });
  const first = await down.scheduled({}, env);
  const failed = first.feeds.failed.find((f) => f.provider === 'naver-yeti');
  assert.ok(failed, '원격 실패는 숨기지 않는다');
  assert.equal(failed.kept_existing, false);
  assert.deepEqual(first.feeds.static.map((f) => f.state), ['written']);
  let yeti = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  assert.equal(yeti.source, 'static');
  // 정적 스냅샷의 만료는 대조한 날(as_of) + 14일. 크론이 다시 돌아도 늘어나지 않는다.
  assert.equal(yeti.expires_at, YETI_STATIC_EXPIRES);
  assert.equal(JSON.parse(yeti.cidrs_json).length, 36);
  const again = await down.scheduled({}, env);
  assert.deepEqual(again.feeds.static.map((f) => f.state), ['kept']);
  assert.equal(env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti').expires_at, YETI_STATIC_EXPIRES);
  assert.equal((await jsonOf(await post(down, env, yetiEvent(NOW)))).verification_status, 'verified_bot');

  // 원격이 돌아오면 원격본이 정본이 된다.
  const later = addHours(NOW, 6);
  const up = makeApp({ now: () => later });
  const second = await up.scheduled({}, env);
  assert.equal(second.feeds.failed.length, 0);
  yeti = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  assert.equal(yeti.source, 'remote');
  assert.equal(yeti.expires_at, isoString(addHours(later, 24)));
});

test('cron: 원격이 한 번 실패해도 24시간 안의 원격본은 스냅샷으로 덮지 않는다', async () => {
  const env = makeEnv();
  await makeApp().scheduled({}, env);
  const before = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  const later = addHours(NOW, 6);
  const result = await makeApp({ now: () => later, fetchImpl: feedFetch({ fail: ['naverbot.json'] }) }).scheduled({}, env);
  const after = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  assert.equal(after.source, 'remote');
  assert.equal(after.fetched_at, before.fetched_at);
  assert.deepEqual(result.feeds.static.map((f) => f.state), ['kept_remote']);
  assert.equal(result.feeds.failed.find((f) => f.provider === 'naver-yeti').kept_existing, true);
});

test('cron: 원격본이 만료되고 원격도 계속 실패하면 유효한 스냅샷으로 내려앉는다', async () => {
  const env = makeEnv();
  await makeApp().scheduled({}, env);
  const later = addHours(NOW, 30); // 원격본 24시간 만료 뒤, 스냅샷 신뢰기한 안
  assert.ok(later.getTime() < Date.parse(YETI_STATIC_EXPIRES));
  const app = makeApp({ now: () => later, fetchImpl: feedFetch({ fail: ['naverbot.json'] }) });
  const result = await app.scheduled({}, env);
  assert.deepEqual(result.feeds.static.map((f) => f.state), ['written']);
  const yeti = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  assert.equal(yeti.source, 'static');
  assert.equal((await jsonOf(await post(app, env, yetiEvent(later)))).verification_status, 'verified_bot');
});

test('cron: 코드의 as_of가 바뀌면 저장된 정적 행의 만료도 따라 바뀐다 (만료 연장이 실제로 반영된다)', async () => {
  // v0.6.1이 넣어 둔 행: 목록은 같고 만료만 구 as_of(2026-12-10) 기준이다.
  const env = makeEnv();
  await store.putFeed(env.DB, {
    provider: 'naver-yeti',
    cidrs: NAVER_YETI_CIDRS,
    fetchedAt: '2026-12-10T00:00:00.000Z',
    expiresAt: '2026-12-24T00:00:00.000Z',
    source: 'static',
  });
  const result = await makeApp({ fetchImpl: feedFetch({ fail: ['naverbot.json'] }) }).scheduled({}, env);
  assert.deepEqual(result.feeds.static.map((f) => f.state), ['written']);
  const yeti = env.DB._rows('ip_feeds').find((f) => f.provider === 'naver-yeti');
  assert.equal(yeti.expires_at, YETI_STATIC_EXPIRES);
  assert.notEqual(yeti.expires_at, '2026-12-24T00:00:00.000Z');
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

test('cron: 어제 날짜를 complete로 마감한다 (수신기 생존 기록이 온전할 때만)', async () => {
  const env = makeEnv();
  // 6시간 크론 4회가 그날 다 돌았다는 기록이 있어야 '닫힌 날'이다.
  await seedHeartbeats(env, [YESTERDAY], 4);
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'oai_searchbot', purpose: 'ai_citation', verificationStatus: 'verified_bot',
  });
  const result = await makeApp().scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === YESTERDAY);
  assert.equal(closed.status, 'complete');
  assert.equal(closed.coverage, 'full');
  const row = env.DB._rows('reconcile_daily').find((r) => r.site_slug === 'example-com' && r.date_ymd === YESTERDAY);
  assert.equal(row.status, 'complete');
  assert.equal(row.stale_rejected_lines, 0);
});

test('cron: 생존 기록이 없는 날은 complete가 아니라 not_closed로 남는다 (거짓 0 금지)', async () => {
  const env = makeEnv();
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'not_checked',
  });
  const result = await makeApp().scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === YESTERDAY);
  assert.equal(closed.status, 'not_closed');
  assert.equal(closed.reason, 'no_receiver_evidence');
  const row = env.DB._rows('reconcile_daily').find((r) => r.site_slug === 'example-com' && r.date_ymd === YESTERDAY);
  assert.equal(row.status, 'not_closed', '빈 대사행을 complete로 저장하지 않는다');
});

test('cron: 하트비트가 모자란 날은 partial_missing (수신이 끊긴 시간대를 숨기지 않는다)', async () => {
  const env = makeEnv({ SITES: 'example-com' });
  await seedHeartbeats(env, [YESTERDAY], 2);
  const result = await makeApp().scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === YESTERDAY);
  assert.equal(closed.status, 'partial_missing');
  assert.equal(closed.reason, 'heartbeat_gap');
});

test('cron: 행위자 하루 한도로 받지 못한 줄(429)은 마감에 손실 계수로 적힌다', async () => {
  const env = makeEnv({ RATE_LIMIT_PER_DAY: '2' });
  const app = makeApp();
  await seedHeartbeats(env, [TODAY], 4);
  // 같은 행위자(같은 IP·같은 날)로 5건 — 앞 2건만 저장되고 3건은 429
  for (let i = 0; i < 5; i += 1) await post(app, env, makeEvent({ path: `/p${i}` }));
  const attempts = env.DB._rows('rate_scoped').filter(r => r.site_slug === 'example-com' && r.kind.startsWith('bot'));
  assert.equal(attempts.reduce((sum,r) => sum + r.hits + r.denied, 0), 5);
  // 다음 날 크론이 오늘을 닫는다
  const nextDay = new Date(NOW.getTime() + 24 * 3600000);
  const result = await makeApp({ now: () => nextDay }).scheduled({}, env);
  const closed = result.reconcile.find((r) => r.site === 'example-com' && r.date === TODAY);
  assert.equal(closed.rate_limited_lines, 3);
  assert.equal(closed.status, 'partial_missing');
  assert.equal(closed.reason, 'rate_limited');
  const readBody = await jsonOf(await readActivity(makeApp({ now: () => nextDay }), env, { query: '?days=2' }));
  assert.equal(readBody.rate_limited_lines, 3);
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
  // Yeti(네이버 검색 수집)는 AI 인용이 아니라 전통 검색이다 — 인용 헤드라인에 넣지 않는다.
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; Yeti/1.1)').group, 'search_engine');
  assert.equal(classifyBot({ claimed: '' }, 'Mozilla/5.0 (compatible; bingbot/2.0)').group, 'search_engine');
  const unknown = classifyBot({ claimed: 'SomeNewBot' }, 'SomeNewBot/0.1');
  assert.equal(unknown.id, 'unknown');
  assert.equal(unknown.group, 'unknown');
  assert.equal(judgeVerification(unknown, '1.2.3.4', new Map()), 'not_verifiable');
});

test('레지스트리: 화면·문서가 쓰는 숫자는 코드에서 계산한다 (25·11·14·8)', () => {
  const stats = bots.registryStats();
  assert.equal(stats.total, 25);
  assert.equal(stats.verifiable, 11);
  assert.equal(stats.unlinked, 14);
  assert.equal(stats.feeds, 8);
  assert.equal(stats.watchlist, 1);
  assert.equal(stats.core, 18);
  assert.equal(stats.extended, 7);
  // 피드가 있는 봇에서 계산한 고유 피드 수와 ip_feeds provider 목록이 같다
  assert.deepEqual(bots.feedProviders(), [
    'bing-bingbot',
    'google-common-crawlers',
    'naver-yeti',
    'openai-chatgpt-user',
    'openai-gptbot',
    'openai-searchbot',
    'perplexity-perplexity-user',
    'perplexity-perplexitybot',
  ]);
  // Yeti는 인용용이 아니다
  assert.equal(bots.BOT_REGISTRY.filter((b) => b.group === 'ai_citation').some((b) => b.id === 'naver_yeti'), false);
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
  // 픽스처의 구글 공통 크롤러 목록은 IPv6 12개다.
  const vertex = (ip) => makeEvent({ ua: 'Google-CloudVertexBot/1.0', bot: { claimed: 'Google-CloudVertexBot' }, ip });
  const inside = await jsonOf(await post(app, env, vertex('2001:4860:4801:10::5')));
  assert.equal(inside.bot_id, 'google_cloudvertexbot');
  assert.equal(inside.verification_status, 'verified_bot');
  const outside = await jsonOf(await post(app, env, vertex('2001:db8::77')));
  assert.equal(outside.verification_status, 'unverified', '대역 밖 IP 는 verified 가 아니다');
  // 피드가 다루지 않는 주소 체계(IPv4)로는 '대역 밖'이라고 말하지 않는다.
  const otherFamily = await jsonOf(await post(app, env, vertex('203.0.113.77')));
  assert.equal(otherFamily.verification_status, 'not_checked');
  assert.equal(otherFamily.verification_reason, 'negative_not_safe');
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

test('public read: 기본 한도는 분당 20회다 (D1 읽기 보호)', async () => {
  const app = makeApp();
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com' });
  const path = '/v1/sites/example-com/bot-activity';
  const headers = { 'cf-connecting-ip': '203.0.113.55' };

  for (let i = 0; i < 20; i += 1) {
    const res = await get(app, env, path, { headers });
    assert.equal(res.status, 200, `${i + 1}번째 공개 요청은 통과해야 한다`);
  }
  const blocked = await get(app, env, path, { headers });
  assert.equal(blocked.status, 429);
  assert.equal((await jsonOf(blocked)).limit_per_minute, 20);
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

// ─────────────────────────────────────────────────────────────
// 11. 거짓 0·거짓 마감 방지 — 파라미터 검증·확정 0·중간 날짜 구멍
// ─────────────────────────────────────────────────────────────
test('window: days는 1~31의 정수만 받는다 (소수·0·32·문자는 400)', async () => {
  const env = makeEnv();
  const app = makeApp();
  for (const days of ['1.5', '0', '32', 'abc', '-1', '7.0', '']) {
    const res = await readActivity(app, env, { query: `?days=${encodeURIComponent(days)}` });
    assert.equal(res.status, 400, `days=${days} 는 400이어야 한다`);
    assert.equal((await jsonOf(res)).error, 'invalid_days');
  }
  assert.equal((await readActivity(app, env, { query: '?days=1' })).status, 200);
  assert.equal((await readActivity(app, env, { query: '?days=31' })).status, 200);
});

test('window: date는 실제 달력 날짜여야 하고 미래는 400 (공개 경로 포함)', async () => {
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com' });
  const app = makeApp();
  const bad = await readActivity(app, env, { query: '?date=2026-02-31' });
  assert.equal(bad.status, 400);
  assert.equal((await jsonOf(bad)).error, 'invalid_date');
  const future = await readActivity(app, env, { query: '?date=2026-12-11' });
  assert.equal(future.status, 400);
  assert.equal((await jsonOf(future)).error, 'date_in_future');

  // 공개 읽기도 같은 검증을 한다(값은 무시하지만 잘못된 입력을 조용히 넘기지 않는다).
  const pubFuture = await get(app, env, '/v1/sites/example-com/bot-activity?date=2026-12-11', {
    headers: { 'cf-connecting-ip': '203.0.113.31' },
  });
  assert.equal(pubFuture.status, 400);
  assert.equal((await jsonOf(pubFuture)).error, 'date_in_future');
  const pubBadDays = await get(app, env, '/v1/sites/example-com/bot-activity?days=1.5', {
    headers: { 'cf-connecting-ip': '203.0.113.32' },
  });
  assert.equal(pubBadDays.status, 400);
});

test('공개 읽기: days·date를 무시하고 최근 7일 고정 창만 돌려준다', async () => {
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com' });
  const app = makeApp();
  const headers = { 'cf-connecting-ip': '203.0.113.40' };
  const wide = await get(app, env, '/v1/sites/example-com/bot-activity?days=31', { headers });
  assert.equal(wide.status, 200);
  const body = await jsonOf(wide);
  assert.equal(body.window.days, 7, '공개 읽기는 days를 받지 않는다');
  assert.equal(body.window.fixed, true);
  assert.equal(body.window.end, TODAY);
  const past = await get(app, env, '/v1/sites/example-com/bot-activity?days=1&date=2026-11-01', { headers });
  const pastBody = await jsonOf(past);
  assert.equal(pastBody.window.days, 7);
  assert.equal(pastBody.window.end, TODAY, '공개 읽기는 date도 받지 않는다');
  assert.equal(pastBody.reconcile.length, 7);
});

test('공개 읽기: 허용된 무인증 200만 캐시하고, Bearer 조회·429는 캐시하지 않는다', async () => {
  const cacheStore = new Map();
  const cache = {
    async match(url) {
      const hit = cacheStore.get(String(url));
      return hit === undefined ? undefined : new Response(hit, { status: 200 });
    },
    async put(url, res) {
      cacheStore.set(String(url), await res.text());
    },
  };
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com', PUBLIC_READ_RATE_LIMIT: '2' });
  const app = createApp({ now: () => NOW, fetchImpl: feedFetch(), cache });
  const headers = { 'cf-connecting-ip': '203.0.113.41' };
  const path = '/v1/sites/example-com/bot-activity';

  const first = await get(app, env, path, { headers });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-bot-logger-cache'), 'miss');
  assert.equal(first.headers.get('cache-control'), 'private, no-store', '브라우저에는 저장 금지');
  const callsAfterFirst = dbCalls(env);

  const second = await get(app, env, path, { headers });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-bot-logger-cache'), 'hit');
  assert.equal(second.headers.get('cache-control'), 'private, no-store');
  assert.equal(second.headers.get('x-ratelimit-limit'), '2', '한도 헤더는 요청마다 새로 만든다');
  assert.equal(dbCalls(env), callsAfterFirst, '캐시 적중은 D1을 읽지 않는다');

  // 세 번째는 한도(2)를 넘어 429 — 캐시에 담긴 200을 돌려주지 않는다.
  const third = await get(app, env, path, { headers });
  assert.equal(third.status, 429);

  // Bearer 조회는 공개 캐시에 담기지도, 읽히지도 않는다.
  const authed = await readActivity(app, env, { slug: 'example-com' });
  assert.equal(authed.status, 200);
  assert.equal(authed.headers.get('x-bot-logger-cache'), 'bypass');
});

test('공개 읽기: 응답은 참여 데이터센터별 캐시라 전역 한도가 아니다 (문서가 아니라 동작 확인)', async () => {
  // 캐시가 없는 런타임(테스트·비 Workers)에서도 그대로 동작해야 한다.
  const env = makeEnv({ PUBLIC_READ_SITES: 'example-com' });
  const res = await get(makeApp(), env, '/v1/sites/example-com/bot-activity', {
    headers: { 'cf-connecting-ip': '203.0.113.42' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-bot-logger-cache'), 'miss', '캐시가 없으면 매번 D1을 읽는다');
});

test('reconcile: 창 안의 빈 날짜도 not_closed로 채운다 (중간 날짜 구멍을 complete로 읽지 않는다)', async () => {
  const env = makeEnv();
  const app = makeApp();
  // 12-04·12-06은 수신기가 온전히 살아 있었지만 이 사이트의 수집 증거는 없다 → receiver_alive(미확인).
  // 12-05는 기록 자체가 없다 → not_closed.
  await seedHeartbeats(env, ['2026-12-04', '2026-12-06'], 4);
  const body = await jsonOf(await readActivity(app, env, { query: '?days=7' }));
  const byDate = Object.fromEntries(body.reconcile.map((r) => [r.date, r]));
  assert.equal(byDate['2026-12-04'].status, 'receiver_alive');
  assert.equal(byDate['2026-12-04'].reason, 'no_site_collection_evidence');
  assert.equal(byDate['2026-12-04'].site_collection_evidence, false);
  assert.equal(byDate['2026-12-05'].status, 'not_closed');
  assert.equal(byDate['2026-12-05'].reason, 'no_receiver_evidence');
  assert.equal(byDate['2026-12-06'].status, 'receiver_alive');
  assert.equal(body.reconcile_status, 'not_closed');
  assert.equal(body.window_closed, false);
  assert.equal(body.confirmed_zero, false, '구멍이 있는 창의 0은 확정 0이 아니다');
});

test('reconcile: 수신기 생존(하트비트)만으로는 확정 0이 되지 않는다 (P0 재검증 A·B)', async () => {
  // P0-1 재현: 지난 하루, 하트비트 1, 수집 0 → 예전에는 partial_missing인데 confirmed_zero=true였다.
  const env = makeEnv();
  const app = makeApp();
  await seedHeartbeats(env, [YESTERDAY], 1);
  const one = await jsonOf(await readActivity(app, env, { query: '?days=2' }));
  assert.equal(one.reconcile_status, 'partial_missing');
  assert.equal(one.window_closed, false, 'partial_missing은 닫힘이 아니다');
  assert.equal(one.confirmed_zero, false, '부분 누락인데 확정 0을 찍으면 안 된다');
  assert.equal(one.confirmed_zero_reason, 'partial_missing');

  // P0-2 재현: 수집기를 붙인 적 없는 slug, 지난 6일 하트비트 4 → 예전에는 complete + confirmed_zero=true였다.
  const env2 = makeEnv();
  const app2 = makeApp();
  await seedHeartbeats(env2, Array.from({ length: 6 }, (_, i) => addDaysYmd(TODAY, -(i + 1))), 4);
  const never = await jsonOf(await readActivity(app2, env2, { query: '?days=7', slug: 'never-seen-site' }));
  assert.equal(never.reconcile_status, 'receiver_alive');
  assert.equal(never.confirmed_zero, false, '수집 증거 없는 사이트의 0은 확정 0이 아니다');
  assert.equal(never.confirmed_zero_reason, 'no_site_collection_evidence');
});

test('reconcile: 같은 시각에 몰아 찍은 하트비트 4개는 한 칸이다 (P0 재검증 D)', async () => {
  const env = makeEnv();
  const app = makeApp();
  for (let i = 0; i < 4; i += 1) {
    await store.bumpHeartbeat(env.DB, { dateYmd: YESTERDAY, at: `${YESTERDAY}T03:00:00.000Z` });
  }
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
  });
  const body = await jsonOf(await readActivity(app, env, { query: '?days=2' }));
  const day = body.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(day.beats, 1, '같은 시각의 4회는 1칸이다');
  assert.equal(day.status, 'partial_missing');
  assert.equal(day.reason, 'heartbeat_gap');
});

test('reconcile: 사이트 A만 연결하고 B는 미연결이면 A만 complete·B는 미확인이다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await seedHeartbeats(env, [YESTERDAY], 4);
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
  });
  const a = await jsonOf(await readActivity(app, env, { query: '?days=2', slug: 'example-com' }));
  const aDay = a.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(aDay.status, 'complete');
  assert.equal(aDay.site_collection_evidence, true);
  assert.equal(a.confirmed_zero, false, 'A는 그날 1건이 있다');
  assert.equal(a.confirmed_zero_reason, 'counts_present');

  const b = await jsonOf(await readActivity(app, env, { query: '?days=2', slug: 'other-site' }));
  const bDay = b.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(bDay.status, 'receiver_alive', 'B는 수집 증거가 없다 — A의 수집을 B의 것으로 옮기지 않는다');
  assert.equal(b.confirmed_zero, false);
});

test('reconcile: 조회 중 첫 수집이 끼어들어도 complete와 확정 0이 함께 나오지 않는다 (P0 재검증 E·rc3)', async () => {
  // 사례 E — '전날 4칸, 수집 0'에서 조회하는 순간 첫 이벤트 1건이 저장되는 경합.
  // 예전에는 summary(0건)와 일별 수집 증거(그날 1건)를 두 번의 조회로 따로 읽어,
  // complete + confirmed_zero=true라는 모순이 가능했다. 이제 둘은 한 조회의 같은 행에서 나온다.
  const env = makeEnv();
  const app = makeApp();
  await seedHeartbeats(env, [YESTERDAY], 4);
  env.DB._hookOnce(SQL.sumCountsByDateAndGroup, 'after', () =>
    store.bumpCount(env.DB, {
      dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
    }),
  );

  // ① 집계 조회가 만들어진 직후에 저장된 경합 — 응답은 '수집 전' 스냅샷이어야 한다.
  const before = await jsonOf(await readActivity(app, env, { query: '?days=2' }));
  assert.equal(before.summary.training.total, 0, 'summary는 조회 시점 그대로다');
  assert.equal(before.reconcile_status, 'receiver_alive', '수집 전에는 complete가 아니다');
  assert.equal(before.window_closed, false);
  assert.equal(before.confirmed_zero, false, '경합 중에도 확정 0은 나올 수 없다');
  assert.equal(before.confirmed_zero_reason, 'no_site_collection_evidence');
  const beforeDay = before.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(beforeDay.status, 'receiver_alive');
  assert.equal(beforeDay.site_collection_evidence, false, '총계 0과 같은 스냅샷이라 그날 증거도 false다');

  // ② 다음 조회 — 이제 1건이 있으니 complete + 총계 1이고, 여전히 확정 0이 아니다.
  const after = await jsonOf(await readActivity(app, env, { query: '?days=2' }));
  assert.equal(after.reconcile_status, 'complete');
  assert.equal(after.window_closed, true);
  const total = Object.values(after.summary).reduce((sum, g) => sum + g.total, 0);
  assert.equal(total, 1, 'summary 총계는 1건이다');
  assert.equal(after.confirmed_zero, false);
  assert.equal(after.confirmed_zero_reason, 'counts_present');
  const afterDay = after.reconcile.find((r) => r.date === YESTERDAY);
  assert.equal(afterDay.site_collection_evidence, true);
  // summary 총계와 reconcile[]의 수집 증거 날짜가 같은 행 집합에서 나왔다.
  assert.deepEqual(after.reconcile.filter((r) => r.site_collection_evidence).map((r) => r.date), [YESTERDAY]);

  // 어느 응답도 'complete + 확정 0'이 아니다.
  for (const body of [before, after]) {
    assert.equal(body.window_closed && body.confirmed_zero, false, 'complete와 확정 0은 같은 응답에 올 수 없다');
  }
});

test('read: 읽기 1회는 D1 5질의다 (집계·대사·하트비트·피드·신호 — 집계는 한 번)', async () => {
  // 집계를 summary용과 일별 증거용으로 나누면 질의가 하나 늘고, 그 사이에 경합이 생긴다.
  // 질의 수 자체를 고정해 두 번째 집계 조회가 다시 들어오지 못하게 한다(rc3 P0).
  // v0.7: 신호 장부 조회 1회가 더해졌다(곁장부 — 집계·마감과 섞이지 않는다).
  const env = makeEnv();
  const app = makeApp();
  const callsBefore = dbCalls(env);
  const res = await readActivity(app, env, { query: '?days=7' });
  assert.equal(res.status, 200);
  const made = env.DB._calls().slice(callsBefore);
  assert.equal(made.length, 5, 'Bearer 읽기(캐시 없음)는 집계·대사·하트비트·피드·신호 5질의');
  assert.equal(made.filter((sql) => sql === SQL.sumCountsByDateAndGroup).length, 1, '집계 조회는 한 번');
  assert.equal(made.filter((sql) => sql === SQL.sumSignals).length, 1);

  // 신호 장부를 끄면 예전과 같은 4질의다.
  const offEnv = makeEnv({ SIGNAL_LEDGER: 'off' });
  const offBefore = dbCalls(offEnv);
  const off = await jsonOf(await readActivity(makeApp(), offEnv, { query: '?days=7' }));
  assert.equal(dbCalls(offEnv) - offBefore, 4);
  assert.equal(off.signals.ledger, 'off');
  assert.deepEqual(off.signals.ai_manifest_fetch, { enabled: false, reason: 'ledger_off' });
});

test('reconcile: 같은 이벤트를 두 번 보내면 지금은 2건으로 센다 (이벤트 ID는 v1.0 과제)', async () => {
  const env = makeEnv();
  const app = makeApp();
  const body = makeEvent();
  await post(app, env, body);
  await post(app, env, body);
  const read = await jsonOf(await readActivity(app, env, { query: '?days=1' }));
  assert.equal(read.summary.training.total, 2, '안정적인 이벤트 ID가 없어 재전송은 중복으로 집계된다(문서화된 한계)');
});

test('reconcile: 판정 함수 — 하트비트 없음/부족/수집 증거 없음/완전 마감을 가른다 (회귀 규칙표)', () => {
  const base = { date: YESTERDAY, todayYmd: TODAY, stale: 0, rateLimited: 0 };
  // 오늘·미래
  assert.equal(reconcileStatusOf({ ...base, date: TODAY, coverage: { coverage: 'full' } }).status, 'not_closed');
  // 버린 줄 → 부분 누락
  assert.deepEqual(reconcileStatusOf({ ...base, coverage: { coverage: 'full' }, stale: 1 }), { status: 'partial_missing', reason: 'stale_rejected' });
  // 수신기 기록 자체가 없음 → 모름
  assert.deepEqual(reconcileStatusOf({ ...base, coverage: { coverage: 'none' } }), { status: 'not_closed', reason: 'no_receiver_evidence' });
  // 하트비트 칸 부족
  assert.deepEqual(reconcileStatusOf({ ...base, coverage: { coverage: 'partial' } }), { status: 'partial_missing', reason: 'heartbeat_gap' });
  // 수신기는 살았지만 사이트 수집 증거 없음 → 미확인(확정 0 금지)
  assert.deepEqual(reconcileStatusOf({ ...base, coverage: { coverage: 'full' } }), { status: 'receiver_alive', reason: 'no_site_collection_evidence' });
  // 수집 증거까지 있어야 완전 마감
  assert.deepEqual(reconcileStatusOf({ ...base, coverage: { coverage: 'full' }, siteEvidence: true }), { status: 'complete', reason: 'closed' });

  // 창 판정은 보수적인 것이 위다
  assert.equal(aggregateReconcile(['complete', 'complete']), 'complete');
  assert.equal(aggregateReconcile(['complete', 'receiver_alive']), 'receiver_alive');
  assert.equal(aggregateReconcile(['receiver_alive', 'partial_missing']), 'partial_missing');
  assert.equal(aggregateReconcile(['partial_missing', 'not_closed']), 'not_closed');
  assert.equal(aggregateReconcile([]), 'not_closed');

  // 확정 0은 '완전히 마감된 기간'에서만 — 그 판정 자체를 여기서 고정한다.
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'complete', closedDays: 6, totalCount: 0 }), 'verified');
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'complete', closedDays: 6, totalCount: 3 }), 'counts_present');
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'receiver_alive', closedDays: 6, totalCount: 0 }), 'no_site_collection_evidence');
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'partial_missing', closedDays: 6, totalCount: 0 }), 'partial_missing');
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'not_closed', closedDays: 6, totalCount: 0 }), 'day_not_closed');
  assert.equal(confirmedZeroReasonOf({ reconcileStatus: 'complete', closedDays: 0, totalCount: 0 }), 'no_closed_day');
});

// ─────────────────────────────────────────────────────────────
// 12. 잘못된 입력·정적 피드 신뢰기한
// ─────────────────────────────────────────────────────────────
test('slug: 깨진 퍼센트 인코딩(%E0)은 500이 아니라 400', async () => {
  const env = makeEnv();
  const res = await get(makeApp(), env, '/v1/sites/%E0/bot-activity', { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 400);
  assert.equal((await jsonOf(res)).error, 'invalid_site_slug');
});

test('feed: 정적 스냅샷도 신뢰기한이 지나면 만료되고 검증이 not_checked로 내려간다', async () => {
  const env = makeEnv();
  const down = { fetchImpl: feedFetch({ fail: ['naverbot.json'] }) }; // 원격이 계속 실패하는 상황
  const app = makeApp(down);
  await app.scheduled({}, env); // 대체 스냅샷 적재 (as_of + 14일)
  const before = await jsonOf(await readActivity(app, env));
  const yeti = before.feeds.find((f) => f.provider === 'naver-yeti');
  assert.equal(yeti.source, 'static');
  assert.equal(yeti.as_of, YETI_STATIC.as_of, '정적 피드는 대조한 날짜를 숨기지 않는다');
  assert.equal(yeti.state, 'fresh');

  // 신뢰기한(14일)을 넘긴 시점 — 크론이 돌아도 스냅샷 만료는 늘어나지 않는다.
  const later = new Date(Date.parse(YETI_STATIC_EXPIRES) + 27 * 3600000);
  const laterApp = makeApp({ now: () => later, ...down });
  await laterApp.scheduled({}, env);
  const after = await jsonOf(await readActivity(laterApp, env, { query: '?days=1' }));
  const yetiLater = after.feeds.find((f) => f.provider === 'naver-yeti');
  assert.equal(yetiLater.state, 'expired');
  assert.equal(after.feed_status, 'stale_not_checked');

  const body = await jsonOf(await post(laterApp, env, yetiEvent(later)));
  assert.equal(body.bot_id, 'naver_yeti');
  assert.equal(body.purpose, 'search_engine');
  assert.equal(body.verification_status, 'not_checked', '만료된 스냅샷으로 verified라고 하지 않는다');
});

test('feed: 구 스냅샷 만료일(2026-12-24)을 지나도 원격 갱신이 살아 있으면 Yeti 검증이 유지된다 (시간 이동)', async () => {
  // v0.6.1은 Yeti를 정적 스냅샷으로만 대조해 2026-12-24 00:00Z에 Yeti 전체가 not_checked로 내려갔다.
  const env = makeEnv();
  await makeApp().scheduled({}, env);
  for (const at of ['2026-12-24T03:00:00.000Z', '2026-12-31T03:00:00.000Z', '2027-02-01T03:00:00.000Z']) {
    const later = new Date(Date.parse(at));
    const app = makeApp({ now: () => later });
    const result = await app.scheduled({}, env);
    assert.equal(result.feeds.failed.length, 0);
    const read = await jsonOf(await readActivity(app, env, { query: '?days=1' }));
    const yeti = read.feeds.find((f) => f.provider === 'naver-yeti');
    assert.equal(yeti.state, 'fresh', `${at}에도 Yeti 피드는 fresh`);
    assert.equal(yeti.source, 'remote');
    assert.equal(yeti.as_of, null, '원격본에는 스냅샷 날짜를 붙이지 않는다');
    assert.equal(read.feed_status, 'fresh');
    const body = await jsonOf(await post(app, env, yetiEvent(later)));
    assert.equal(body.verification_status, 'verified_bot', `${at}에도 Yeti 공식 대역은 verified_bot`);
  }
});

test('ipv6: 한도 키는 /64로 묶는다 (주소만 바꿔 한도를 우회하지 못한다)', () => {
  assert.equal(groupClientKey('2001:4860:4801:10::5'), '2001:4860:4801:10:0:0:0:0/64');
  assert.equal(groupClientKey('2001:4860:4801:10::99'), '2001:4860:4801:10:0:0:0:0/64');
  assert.notEqual(groupClientKey('2001:4860:4801:11::5'), groupClientKey('2001:4860:4801:10::5'));
  assert.equal(groupClientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(groupClientKey('unknown'), 'unknown');
});

// ─────────────────────────────────────────────────────────────
// 14. v0.7 신원 판정 — 다섯 상태, 양성은 너그럽게·음성은 엄격하게
// ─────────────────────────────────────────────────────────────
const GPT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const BING_IP = '157.55.39.10'; // bing-bingbot 픽스처 157.55.39.0/24
const OPENAI_SEARCH_IP = '104.210.140.130'; // openai-searchbot 픽스처 — 같은 회사의 다른 봇 대역

async function judged(app, env, overrides) {
  return jsonOf(await post(app, env, makeEvent(overrides)));
}

test('spoofed_bot: UA가 GPTBot을 분명히 주장하는데 IP가 다른 회사(Bing) 공식 대역이면 spoofed_bot', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const body = await judged(app, env, { ua: GPT_UA, ip: BING_IP });
  assert.equal(body.bot_id, 'gptbot');
  assert.equal(body.verification_status, 'spoofed_bot');
  assert.equal(body.verification_reason, 'in_other_vendor_range');

  const row = env.DB._rows('bot_daily_counts')[0];
  assert.equal(row.verification_status, 'spoofed_bot');
  assert.equal(row.purpose, 'training', '저장 분류(purpose)는 그대로다');

  const read = await jsonOf(await readActivity(app, env));
  const g = read.summary.training;
  assert.equal(g.spoofed_bot, 1);
  assert.equal(g.unverified, 0, 'spoofed_bot은 unverified와 겹치지 않는다');
  assert.equal(g.total, 1, 'spoofed_bot도 총계에 한 번만 들어간다');
  assert.equal(g.verified_bot + g.unverified + g.spoofed_bot + g.not_checked + g.not_verifiable, g.total);
});

test('spoofed_bot: 같은 회사의 다른 봇 대역은 다른 네트워크가 아니다 → unverified', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const body = await judged(app, env, { ua: GPT_UA, ip: OPENAI_SEARCH_IP });
  assert.equal(body.verification_status, 'unverified');
  assert.equal(body.verification_reason, 'outside_official_range');
});

test('spoofed_bot: UA 원문에 토큰이 없고 수집기 신고값(claimed)만 있으면 올리지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const body = await judged(app, env, { ua: 'Mozilla/5.0 (X11; Linux x86_64)', bot: { claimed: 'GPTBot' }, ip: BING_IP });
  assert.equal(body.bot_id, 'gptbot');
  assert.equal(body.verification_status, 'unverified');
});

test('spoofed_bot: 대역을 얹혀 쓰는 봇(Ads-Naver·Blueno·Google-CloudVertexBot)은 올리지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  for (const [ua, id] of [['Ads-Naver/1.0', 'ads_naver'], ['Blueno/1.0', 'blueno']]) {
    const body = await judged(app, env, { ua, bot: { claimed: '' }, ip: BING_IP });
    assert.equal(body.bot_id, id);
    assert.equal(body.verification_status, 'unverified', `${id}는 spoofed_bot이 되지 않는다`);
  }
  // Yeti 본인은 대역의 주인이라 올린다.
  const yeti = await judged(app, env, { ua: 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)', bot: { claimed: 'Yeti' }, ip: BING_IP });
  assert.equal(yeti.verification_status, 'spoofed_bot');
});

test('strictUaClaim: 낱말 경계로만 주장을 인정한다 (ngrok 속 grok은 주장이 아니다)', () => {
  assert.equal(strictUaClaim('gptbot', GPT_UA), true);
  assert.equal(strictUaClaim('gptbot', 'notgptbotx/1.0'), false);
  assert.equal(strictUaClaim('grok', 'ngrok-agent/3.1'), false);
  assert.equal(strictUaClaim('grok', 'GrokBot/1.0'), true);
  assert.equal(strictUaClaim('naver_yeti', 'Mozilla/5.0 (compatible; Yeti/1.1)'), true);
  assert.equal(strictUaClaim('gptbot', ''), false);
  assert.equal(strictUaClaim('nope', GPT_UA), false);
});

test('not_checked 사유: IP 없음·프록시나 내부 주소·피드 없음은 대역 밖이 아니다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const noFeed = await judged(app, env, { ua: GPT_UA, ip: '8.8.8.8' });
  assert.equal(noFeed.verification_status, 'not_checked');
  assert.equal(noFeed.verification_reason, 'feed_unavailable');

  await app.scheduled({}, env);
  const noIp = await judged(app, env, { ua: GPT_UA, ip: undefined });
  assert.equal(noIp.verification_status, 'not_checked');
  assert.equal(noIp.verification_reason, 'ip_missing');
  const broken = await judged(app, env, { ua: GPT_UA, ip: '999.1.1.1' });
  assert.equal(broken.verification_reason, 'ip_missing');

  // 수집기가 방문자 대신 프록시·내부 홉의 주소를 적은 경우 — 봇의 위장으로 읽지 않는다.
  for (const ip of ['10.0.0.5', '192.168.1.20', '172.16.4.4', '100.64.3.3', '127.0.0.1', '::1', 'fd00::5', '104.18.0.1', '2606:4700::6810:1']) {
    const body = await judged(app, env, { ua: GPT_UA, ip });
    assert.equal(body.verification_status, 'not_checked', `${ip}는 방문자 주소가 아니다`);
    assert.equal(body.verification_reason, 'ip_not_client', ip);
  }
  assert.equal(isNonClientIp(parseIp('8.8.8.8')), false);
});

test('비대칭: 받은 지 13시간을 넘긴 원격 피드로는 대역 밖이라고 하지 않지만, 대역 안은 계속 verified_bot', async () => {
  const env = makeEnv();
  await makeApp().scheduled({}, env); // NOW에 받음, 24시간 유효
  const at = (hours) => addHours(NOW, hours);
  const probe = async (hours, ip) => {
    const later = at(hours);
    return judged(makeApp({ now: () => later }), env, { ts: new Date(later.getTime() - 60000).toISOString(), ua: GPT_UA, ip });
  };
  assert.equal(NEGATIVE_FRESH_HOURS, 13);
  assert.equal((await probe(12, '8.8.8.8')).verification_status, 'unverified', '크론이 두 번 연속 실패해도(12시간) 음성 판정은 유지');
  const stale = await probe(14, '8.8.8.8');
  assert.equal(stale.verification_status, 'not_checked');
  assert.equal(stale.verification_reason, 'negative_not_safe');
  assert.equal((await probe(14, BING_IP)).verification_status, 'not_checked', '오래된 피드로는 spoofed_bot도 말하지 않는다');
  assert.equal((await probe(14, '20.171.206.14')).verification_status, 'verified_bot', '양성은 24시간 신뢰기한까지');
  assert.equal((await probe(25, '20.171.206.14')).verification_status, 'not_checked', '24시간이 지나면 양성도 멈춘다');
});

test('비대칭: 대체 스냅샷(정적)으로는 verified_bot만 말하고 대역 밖은 말하지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp({ fetchImpl: feedFetch({ fail: ['naverbot.json'] }) });
  await app.scheduled({}, env);
  const inside = await jsonOf(await post(app, env, yetiEvent(NOW)));
  assert.equal(inside.verification_status, 'verified_bot');
  const outside = await judged(app, env, { ua: 'Mozilla/5.0 (compatible; Yeti/1.1)', bot: { claimed: 'Yeti' }, ip: '8.8.8.8' });
  assert.equal(outside.verification_status, 'not_checked');
  assert.equal(outside.verification_reason, 'negative_not_safe');
});

test('verification_policy: 응답이 다섯 상태·사유·봇별 판정 가능 여부를 싣고, schema_version·기존 키는 그대로다', async () => {
  const env = makeEnv();
  const app = makeApp({ fetchImpl: feedFetch({ fail: ['naverbot.json', 'bingbot.json'] }) });
  await app.scheduled({}, env);
  const read = await jsonOf(await readActivity(app, env));
  assert.equal(read.schema_version, '1.0', '추가 확장이지 판올림이 아니다');
  for (const g of Object.values(read.summary)) {
    for (const key of ['total', 'verified_bot', 'unverified', 'spoofed_bot', 'not_checked', 'not_verifiable', 'by_bot']) {
      assert.ok(key in g, `summary 그룹에 ${key} 키가 있다`);
    }
  }
  const policy = read.verification_policy;
  assert.deepEqual(policy.statuses, ['verified_bot', 'unverified', 'spoofed_bot', 'not_checked', 'not_verifiable']);
  assert.deepEqual(policy.statuses, VERIFICATION_STATUSES);
  assert.deepEqual(policy.not_checked_reasons, NOT_CHECKED_REASONS);
  assert.equal(policy.negative_fresh_hours, 13);
  assert.equal(Object.keys(policy.bots).length, 11, '대역 대조가 가능한 11종만');
  assert.equal(policy.bots.claude_bot, undefined);
  // 피드 하나(bing)가 없어도 다른 봇의 판정은 살아 있다 — 전체 AND(feed_status)와 다르다.
  assert.equal(read.feed_status, 'stale_not_checked');
  assert.deepEqual(policy.bots.gptbot, {
    feed: 'openai-gptbot', feed_state: 'fresh', feed_source: 'remote',
    can_confirm: true, can_rule_out: true, can_flag_other_network: true,
  });
  assert.equal(policy.bots.bingbot.feed_state, 'missing');
  assert.equal(policy.bots.bingbot.can_confirm, false);
  // 대체 스냅샷: 확인은 되지만 배제는 못 한다.
  assert.equal(policy.bots.naver_yeti.feed_source, 'static');
  assert.equal(policy.bots.naver_yeti.can_confirm, true);
  assert.equal(policy.bots.naver_yeti.can_rule_out, false);
  assert.equal(policy.bots.ads_naver.can_flag_other_network, false);
  assert.equal(policy.bots.google_cloudvertexbot.can_flag_other_network, false);
  assert.deepEqual(verificationPolicy(new Map(), NOW.getTime()).bots.gptbot.feed_state, 'missing');
});

test('judgeVerificationDetail: 시계를 주지 않으면 순수 대역 대조만 한다(기존 호출 호환)', () => {
  const bot = classifyBot({ claimed: 'GPTBot' }, GPT_UA);
  const feedState = new Map([[
    'openai-gptbot',
    { provider: 'openai-gptbot', state: 'fresh', source: 'static', fetched_at: '2020-01-01T00:00:00.000Z', prefixes: 1, cidrs: parseCidrList(['20.171.206.0/24']) },
  ]]);
  assert.deepEqual(judgeVerificationDetail(bot, '20.171.206.14', feedState), { status: 'verified_bot', reason: 'in_official_range' });
  assert.deepEqual(judgeVerificationDetail(bot, '8.8.8.8', feedState), { status: 'unverified', reason: 'outside_official_range' });
  assert.equal(judgeVerification(bot, '8.8.8.8', feedState), 'unverified');
  assert.equal(judgeVerificationDetail(bot, '8.8.8.8', feedState, { nowMs: NOW.getTime() }).status, 'not_checked');
});

test('cron: 원격 피드는 한꺼번에 받는다 (차례로 받아 크론이 늘어지지 않는다)', async () => {
  const env = makeEnv();
  let inFlight = 0;
  let peak = 0;
  const base = feedFetch();
  const fetchImpl = async (url, init) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      return await base(url, init);
    } finally {
      inFlight -= 1;
    }
  };
  const result = await makeApp({ fetchImpl }).scheduled({}, env);
  assert.equal(result.feeds.refreshed.length, REMOTE_FEEDS.length);
  assert.equal(peak, REMOTE_FEEDS.length, '여덟 요청이 동시에 떠 있었다');
  assert.deepEqual(result.feeds.refreshed.map((f) => f.provider), REMOTE_FEEDS.map((f) => f.provider), '결과 순서는 정의 순서');
});

test('cron: 갑자기 절반 아래로 줄어든 피드는 저장본이 유효한 동안 받지 않고, 만료 뒤에는 받아들인다', async () => {
  const env = makeEnv();
  await makeApp().scheduled({}, env);
  const before = env.DB._rows('ip_feeds').find((f) => f.provider === 'openai-gptbot');
  assert.equal(JSON.parse(before.cidrs_json).length, 18);

  const base = feedFetch();
  const shrunk = async (url, init) => {
    if (String(url).includes('gptbot.json')) return new Response(JSON.stringify({ prefixes: [{ ipv4Prefix: '132.196.86.0/24' }] }), { status: 200 });
    return base(url, init);
  };
  const soon = addHours(NOW, 6);
  const held = await makeApp({ now: () => soon, fetchImpl: shrunk }).scheduled({}, env);
  const failed = held.feeds.failed.find((f) => f.provider === 'openai-gptbot');
  assert.ok(failed);
  assert.match(failed.error, /^feed_shrunk_18_to_1$/);
  assert.equal(failed.kept_existing, true);
  const kept = env.DB._rows('ip_feeds').find((f) => f.provider === 'openai-gptbot');
  assert.equal(kept.cidrs_json, before.cidrs_json, '잘린 목록으로 덮지 않는다');
  assert.equal(kept.expires_at, before.expires_at, '만료도 늘리지 않는다');

  // 저장본이 만료될 때까지 계속 작으면 벤더가 정말 줄인 것이다.
  const later = addHours(NOW, 30);
  const accepted = await makeApp({ now: () => later, fetchImpl: shrunk }).scheduled({}, env);
  assert.equal(accepted.feeds.failed.length, 0);
  const after = env.DB._rows('ip_feeds').find((f) => f.provider === 'openai-gptbot');
  assert.equal(JSON.parse(after.cidrs_json).length, 1);
});

// ─────────────────────────────────────────────────────────────
// 15. v0.7 조회용 3단 보기(tiers) — 저장 분류는 그대로, 읽을 때 mode로 나눈다
// ─────────────────────────────────────────────────────────────
test('tiers: 레지스트리의 mode가 실시간 5·색인 6·학습 8·전통 검색 4·제외 2로 25종을 빠짐없이 나눈다', () => {
  const byMode = {};
  for (const b of bots.BOT_REGISTRY.filter((x) => !x.watchlist)) (byMode[b.mode] ||= []).push(b.id);
  assert.deepEqual(byMode.live.sort(), ['chatgpt_user', 'claude_user', 'mistralai_user', 'perplexity_user', 'shap_user']);
  assert.deepEqual(byMode.index.sort(), ['claude_searchbot', 'google_cloudvertexbot', 'grok', 'oai_searchbot', 'perplexitybot', 'youbot']);
  assert.deepEqual(byMode.training.sort(), ['ai2bot', 'bytespider', 'claude_bot', 'cohere_ai', 'deepseek', 'gptbot', 'meta_external_agent', 'qwen']);
  assert.deepEqual(byMode.search.sort(), ['applebot', 'bingbot', 'googlebot', 'naver_yeti']);
  assert.deepEqual(byMode.excluded.sort(), ['ads_naver', 'blueno']);
  assert.equal(Object.values(byMode).flat().length, 25);
  // mode는 저장 분류와 모순되지 않는다: live·index는 인용용, training은 학습용, search는 전통 검색.
  const purposeOf = { live: 'ai_citation', index: 'ai_citation', training: 'training', search: 'search_engine', excluded: 'excluded' };
  for (const b of bots.BOT_REGISTRY) assert.equal(b.group, purposeOf[b.mode], `${b.id}의 mode와 group`);
  const stats = bots.tierStats();
  assert.deepEqual(stats.ai_live.verifiable, ['chatgpt_user', 'perplexity_user'], '실시간 단에서 대역 대조가 되는 봇은 둘');
  assert.equal(bots.tierOfBot('ads_naver'), null);
  assert.equal(bots.tierOfBot('ccbot'), null, '참고 목록은 단에 넣지 않는다');
  assert.equal(bots.tierOfBot('unknown'), null);
});

test('tiers: 인용용 한 묶음이 실시간 읽기와 검색 색인으로 갈라지고, 저장 행과 summary는 그대로다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  const send = (ua, ip, claimed) => post(app, env, makeEvent({ ua, ip, bot: { claimed: claimed || '' } }));
  await send('Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)', '104.208.184.200'); // 공식 대역 안
  await send('Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)', '104.208.184.201');
  await send('Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)', '8.8.8.8'); // 대역 밖
  await send('Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)', BING_IP); // 다른 회사 대역
  await send('Claude-User/1.0', '8.8.8.8'); // 정본 없음
  await send('OAI-SearchBot/1.0', OPENAI_SEARCH_IP);
  await send('PerplexityBot/1.0', '8.8.8.8');
  await send(GPT_UA, '20.171.206.14');
  await send('Mozilla/5.0 (compatible; Yeti/1.1)', YETI_IP, 'Yeti');
  await send('Ads-Naver/1.0', YETI_IP);
  await send('something-else/1.0', '8.8.8.8');

  // 저장 행의 purpose는 v0.6과 같은 값이다(기본키가 바뀌지 않는다).
  const stored = env.DB._rows('bot_daily_counts');
  assert.deepEqual([...new Set(stored.map((r) => r.purpose))].sort(), ['ai_citation', 'excluded', 'search_engine', 'training', 'unknown']);
  assert.ok(stored.every((r) => !('mode' in r) && !('tier' in r)), 'mode·tier는 저장하지 않는다');

  const read = await jsonOf(await readActivity(app, env));
  assert.equal(read.schema_version, '1.0');
  assert.equal(read.purpose_separation.headline, 'ai_citation', '기존 키는 그대로');
  assert.equal(read.summary.ai_citation.total, 7);

  const t = read.tiers;
  assert.equal(t.basis, 'mode');
  assert.equal(t.sum_across_tiers, false);
  assert.equal(t.headline, 'ai_live');
  assert.deepEqual(t.order, ['ai_live', 'ai_index', 'ai_training', 'search_engine']);
  assert.deepEqual(Object.keys(t.groups), t.order);
  const live = t.groups.ai_live;
  assert.equal(live.label, '실시간 AI 읽기');
  assert.equal(live.bots, 5);
  assert.equal(live.total, 5);
  assert.equal(live.verified_bot, 2);
  assert.equal(live.unverified, 1);
  assert.equal(live.spoofed_bot, 1);
  assert.equal(live.not_verifiable, 1);
  assert.deepEqual(live.by_bot, { chatgpt_user: 4, claude_user: 1 });
  // 킬러 시그널 ② — 봇별 주장 vs 공식 대역
  assert.deepEqual(live.by_bot_status.chatgpt_user, {
    feed: 'openai-chatgpt-user', claimed: 4, verified_bot: 2, unverified: 1, spoofed_bot: 1, not_checked: 0, not_verifiable: 0,
  });
  assert.deepEqual(live.by_bot_status.claude_user, {
    feed: null, claimed: 1, verified_bot: 0, unverified: 0, spoofed_bot: 0, not_checked: 0, not_verifiable: 1,
  });
  // 킬러 시그널 ① — 공식 IP로 확인된 실시간 AI 읽기
  assert.deepEqual(t.headline_metric.id, 'verified_live_ai_reads');
  assert.equal(t.headline_metric.value, 2);
  assert.equal(t.headline_metric.claimed, 5);
  assert.deepEqual(t.headline_metric.verifiable_bots, ['chatgpt_user', 'perplexity_user']);

  const index = t.groups.ai_index;
  assert.equal(index.total, 2);
  assert.equal(index.verified_bot, 1);
  assert.equal(index.unverified, 1);
  assert.equal(live.total + index.total, read.summary.ai_citation.total, '두 단의 합 = 저장된 인용용 총계');
  assert.equal(t.groups.ai_training.total, read.summary.training.total);
  assert.equal(t.groups.search_engine.total, read.summary.search_engine.total);
  assert.equal(t.outside_tiers.total, read.summary.excluded.total + read.summary.unknown.total);
  for (const g of Object.values(t.groups)) {
    assert.equal(g.verified_bot + g.unverified + g.spoofed_bot + g.not_checked + g.not_verifiable, g.total, `${g.label} 상태 합 = 총계`);
    const claimed = Object.values(g.by_bot_status).reduce((n, b) => n + b.claimed, 0);
    assert.equal(claimed, g.total);
  }
});

test('tiers: 예전에 다른 purpose로 저장된 행도 bot_id의 mode로 읽는다 (이력 재분류 없이)', () => {
  // Yeti는 2026-12-11 이전에 ai_citation으로 저장됐다. 저장 행은 그대로 두고 보기에서만 전통 검색으로 읽는다.
  const tiers = buildTiers([
    { date_ymd: '2026-12-05', bot_id: 'naver_yeti', purpose: 'ai_citation', verification_status: 'verified_bot', count: 3 },
    { date_ymd: '2026-12-12', bot_id: 'naver_yeti', purpose: 'search_engine', verification_status: 'verified_bot', count: 2 },
    { date_ymd: '2026-12-12', bot_id: 'ccbot', purpose: 'training', verification_status: 'not_verifiable', count: 4 },
    { date_ymd: '2026-12-12', bot_id: 'gptbot', purpose: 'training', verification_status: 'mystery', count: 1 },
    { date_ymd: '2026-12-12', bot_id: 'gptbot', purpose: 'training', verification_status: 'verified_bot', count: 0 },
  ]);
  assert.equal(tiers.groups.search_engine.total, 5);
  assert.equal(tiers.groups.ai_index.total, 0);
  assert.equal(tiers.outside_tiers.total, 4);
  assert.equal(tiers.groups.ai_training.total, 1, '모르는 상태도 총계에는 들어간다');
  assert.equal(tiers.groups.ai_training.by_bot_status.gptbot.claimed, 1);
  assert.equal(tiers.headline_metric.value, 0);
});

test('tiers: 읽기 질의 수는 늘지 않는다 (summary와 같은 행에서 만든다)', async () => {
  const env = makeEnv();
  const app = makeApp();
  const before = dbCalls(env);
  const read = await jsonOf(await readActivity(app, env, { query: '?days=7' }));
  assert.ok(read.tiers);
  assert.equal(env.DB._calls().slice(before).filter((sql) => sql === SQL.sumCountsByDateAndGroup).length, 1);
});

// ─────────────────────────────────────────────────────────────
// 16. v0.7 신호 장부 — 봇 합계·일 마감과 분리된 곁장부
// ─────────────────────────────────────────────────────────────
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const signalRows = (env) => Object.fromEntries(env.DB._rows('signal_daily_counts').map((r) => [r.signal, r.count]));

test('manifestOf: 사이트 루트의 AI 선언 파일만 인정하고 쿼리는 잘라 낸다', () => {
  assert.equal(manifestOf('/llms.txt'), 'llms_txt');
  assert.equal(manifestOf('/LLMS.txt'), 'llms_txt');
  assert.equal(manifestOf('/llms.txt?utm_source=chat&token=abc'), 'llms_txt');
  assert.equal(manifestOf('/llms-full.txt#top'), 'llms_full_txt');
  assert.equal(manifestOf('/.well-known/poppy.json'), 'poppy_json');
  assert.equal(manifestOf('/.well-known/agent-card.json'), 'agent_card_json');
  assert.equal(manifestOf('/docs/llms.txt'), null, '하위 경로는 보지 않는다');
  assert.equal(manifestOf('/llms.txt/'), null);
  assert.equal(manifestOf('/robots.txt'), null);
  assert.equal(manifestOf(undefined), null);
  assert.equal(manifestOf(`/${'a'.repeat(200)}`), null);
  assert.equal(AI_MANIFESTS.length, 6);
});

test('ai_manifest_fetch: 봇이 llms.txt를 읽으면 봇 집계는 그대로 1건, 신호 장부에 따로 1건', async () => {
  const env = makeEnv();
  const app = makeApp();
  const body = await judged(app, env, { path: '/llms.txt' });
  assert.equal(body.counted, true);
  assert.equal(body.bot_id, 'gptbot');
  assert.deepEqual(body.signals.recorded, ['ai_manifest_fetch']);
  assert.equal(env.DB._rows('bot_daily_counts').length, 1);
  assert.equal(signalRows(env)['ai_manifest_fetch:llms_txt:declared_bot'], 1);
});

test('ai_manifest_fetch: 봇 UA가 아닌 요청이 선언 파일을 읽으면 신호만 세고 봇으로 세지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const res = await post(app, env, makeEvent({
    ua: CHROME_UA, bot: { claimed: '' }, path: '/.well-known/poppy.json?session=secret-value', signals: { v: 1 },
  }));
  assert.equal(res.status, 202);
  const body = await jsonOf(res);
  assert.equal(body.signal_only, true);
  assert.equal(body.counted, false);
  assert.equal(body.stored, false);
  assert.equal(body.bot_id, undefined);
  assert.equal(env.DB._count('bot_daily_counts'), 0, '미등록 봇으로 세지 않는다');
  assert.equal(signalRows(env)['ai_manifest_fetch:poppy_json:undeclared_ua'], 1);
  const dump = env.DB._stringDump();
  for (const raw of ['secret-value', 'poppy.json', 'Chrome/131', '20.171.206.14']) {
    assert.ok(!dump.includes(raw), `저장소에 '${raw}'가 남았다`);
  }

  const read = await jsonOf(await readActivity(app, env));
  assert.equal(read.summary.unknown.total, 0);
  assert.ok(read.reconcile.every((r) => r.site_collection_evidence === false), '신호는 그날의 수집 증거가 아니다');
  const m = read.signals.ai_manifest_fetch;
  assert.equal(m.enabled, true);
  assert.equal(m.total, 1);
  assert.equal(m.scope, 'all_requests');
  assert.equal(m.by_manifest.poppy_json, 1);
  assert.deepEqual(m.by_requester, { declared_bot: 0, undeclared_ua: 1 });
  assert.equal(read.signals.separate_from_bot_totals, true);
});

test('web_bot_auth_seen: 서명 헤더가 있었다는 사실만 세고, 헤더 값은 저장하지 않는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const send = (signals, ua = CHROME_UA) => post(app, env, makeEvent({ ua, bot: { claimed: '' }, path: '/', signals }));
  const first = await jsonOf(await send({ v: 1, web_bot_auth: true, signature_agent: '"https://chatgpt.com"' }));
  assert.equal(first.signal_only, true);
  assert.deepEqual(first.signals.recorded, ['web_bot_auth_seen']);
  await send({ v: 1, web_bot_auth: true, signature_agent: 'https://agent.evil.example/keys' });
  await send({ v: 1, web_bot_auth: true });
  await send({ v: 1, web_bot_auth: 'yes' }); // true가 아니면 세지 않는다
  // 봇 UA + 서명 헤더: 봇 집계에도 1건, 신호에도 1건
  const bot = await jsonOf(await send({ v: 1, web_bot_auth: true, signature_agent: 'chatgpt.com' }, 'Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)'));
  assert.equal(bot.counted, true);

  const rows = signalRows(env);
  assert.equal(rows['web_bot_auth_seen:undeclared_ua:chatgpt'], 1);
  assert.equal(rows['web_bot_auth_seen:undeclared_ua:other'], 1);
  assert.equal(rows['web_bot_auth_seen:undeclared_ua:none'], 1);
  assert.equal(rows['web_bot_auth_seen:declared_bot:chatgpt'], 1);
  const dump = env.DB._stringDump();
  for (const raw of ['chatgpt.com', 'evil.example', 'https://', '/keys']) {
    assert.ok(!dump.includes(raw), `저장소에 헤더 값 '${raw}'가 남았다`);
  }
  // 봇 UA가 아닌 네 번째 요청(web_bot_auth: 'yes')은 신호가 없으므로 예전처럼 미등록으로 센다.
  assert.equal(env.DB._rows('bot_daily_counts').filter((r) => r.bot_id === 'unknown').length, 1);

  const read = await jsonOf(await readActivity(app, env));
  const w = read.signals.web_bot_auth_seen;
  assert.equal(w.enabled, true);
  assert.equal(w.observable, true);
  assert.equal(w.total, 4);
  assert.deepEqual(w.by_requester, { declared_bot: 1, undeclared_ua: 3 });
  assert.deepEqual(w.by_signature_agent, { chatgpt: 2, other: 1, none: 1 });
  assert.equal(w.verified, false, '서명 검증은 하지 않는다');
});

test('signals: 예전 수집기(신호를 보내지 않음)에서는 0이 아니라 관측 불가로 답한다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await post(app, env, makeEvent({ path: '/llms.txt' })); // signals 객체 없음 = v0.6 수집기
  const read = await jsonOf(await readActivity(app, env));
  assert.equal(read.signals.collector_reports_signals, false);
  const m = read.signals.ai_manifest_fetch;
  assert.equal(m.scope, 'declared_bots_only');
  assert.equal(m.total, 1);
  assert.deepEqual(m.by_requester, { declared_bot: 1, undeclared_ua: null });
  const w = read.signals.web_bot_auth_seen;
  assert.equal(w.observable, false);
  assert.equal(w.total, null);
  assert.equal(w.by_requester, null);
});

test('signals: 수집기 능력 표시는 아이솔레이트마다 하루·사이트에 한 번만 적는다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await app.scheduled({}, env); // 피드를 채워 verified_bot이 되게 한다(사유 기록이 섞이지 않게)
  for (let i = 0; i < 4; i += 1) await post(app, env, makeEvent({ signals: { v: 1 } }));
  assert.equal(signalRows(env)['collector_signals:v1'], 1);
  assert.equal(env.DB._calls().filter((sql) => sql === SQL.bumpSignal).length, 1, '쓰기도 한 번');
  assert.equal(env.DB._rows('bot_daily_counts')[0].count, 4);
});

test('poppy_header_seen: 기본은 꺼짐 — 세지 않고, 0이 아니라 enabled:false로 답한다', async () => {
  const env = makeEnv();
  const app = makeApp();
  const body = await jsonOf(await post(app, env, makeEvent({
    ua: CHROME_UA, bot: { claimed: '' }, path: '/',
    signals: { v: 1, poppy_observe: true, poppy: { session: true, version: '1.0', channel: 'web' } },
  })));
  assert.equal(body.signal_only, true, 'Poppy 헤더만 실어 온 요청도 미등록 봇으로 세지 않는다');
  assert.deepEqual(body.signals.recorded, []);
  assert.equal(env.DB._count('bot_daily_counts'), 0);
  assert.equal(Object.keys(signalRows(env)).some((k) => k.startsWith('poppy')), false);
  assert.equal(signalRows(env)['collector_signals:poppy'], undefined);
  const read = await jsonOf(await readActivity(app, env));
  assert.deepEqual(read.signals.poppy_header_seen, { enabled: false, reason: 'poppy_signals_off' });
  const health = await jsonOf(await get(app, env, '/health'));
  assert.equal(health.signals.poppy_header_seen, 'off');
});

test('poppy_header_seen: 수신기와 수집기가 둘 다 켰을 때만 세고, 헤더 감지·미검증까지만 말한다', async () => {
  const env = makeEnv({ POPPY_SIGNALS: 'on', PUBLIC_READ_SITES: 'example-com' });
  const app = makeApp();
  const send = (poppy, extra = {}) => post(app, env, makeEvent({
    ua: CHROME_UA, bot: { claimed: '' }, path: '/', signals: { v: 1, ...extra, poppy },
  }));

  // 수집기가 관측을 켰다고 알리기 전 — 0이 아니라 미측정
  let read = await jsonOf(await readActivity(app, env));
  assert.equal(read.signals.poppy_header_seen.enabled, true);
  assert.equal(read.signals.poppy_header_seen.collector_opted_in, false);
  assert.equal(read.signals.poppy_header_seen.session_seen, null);

  const on = { poppy_observe: true };
  await send({ session: true, version: '1.0', channel: 'web' }, on);
  await send({ session: true, version: '1.4', channel: 'api', extensions: true }, on);
  await send({ session: true, version: '2.0', channel: 'mcp' }, on);
  await send({ session: true, channel: 'web' }, on); // 버전 누락
  await send({ session: true, version: 'one', channel: 'nope' }, on); // 형식 오류·모르는 채널은 web
  await send({ session: false, version: '1.0' }, on); // 버전 단독(진단용)
  await send({ session: 'eyJhbGciOiJFUzI1NiJ9.payload.sig', version: '1.0' }, on); // 토큰 원문을 보낸 잘못된 수집기

  const rows = signalRows(env);
  assert.equal(rows['poppy_header_seen:web:session:v_compatible:no_ext'], 1);
  assert.equal(rows['poppy_header_seen:api:session:v_compatible:ext'], 1);
  assert.equal(rows['poppy_header_seen:mcp:session:v_incompatible:no_ext'], 1);
  assert.equal(rows['poppy_header_seen:web:session:v_missing:no_ext'], 1);
  assert.equal(rows['poppy_header_seen:web:session:v_malformed:no_ext'], 1);
  assert.equal(rows['poppy_header_seen:web:no_session:v_compatible:no_ext'], 2, '토큰 원문은 session으로 세지 않는다');
  assert.ok(!env.DB._stringDump().includes('eyJ'), 'JWT 원문을 저장하지 않는다');
  assert.equal(env.DB._count('bot_daily_counts'), 0);

  read = await jsonOf(await readActivity(app, env));
  const p = read.signals.poppy_header_seen;
  assert.equal(p.collector_opted_in, true);
  assert.equal(p.state, 'poppy_unverified');
  assert.equal(p.session_seen, 5);
  assert.equal(p.version_only, 2);
  assert.deepEqual(p.by_channel, { web: 5, api: 1, mcp: 1 });
  assert.deepEqual(p.version, { compatible: 4, missing: 1, incompatible: 1, malformed: 1 });
  assert.equal(p.extensions_seen, 1);
  assert.equal(p.denominator, null);
  assert.equal(p.rate, null, '관측 대상 수를 세지 않으므로 비율은 내지 않는다');
  assert.ok(!JSON.stringify(read).includes('poppy_signed'));

  // 공개 읽기에는 Poppy 관측값을 내보내지 않는다.
  const pub = await jsonOf(await readActivity(app, env, { token: null }));
  assert.deepEqual(pub.signals.poppy_header_seen, { enabled: true, exposed: false });
  assert.equal(pub.signals.ai_manifest_fetch.enabled, true);

  assert.equal(poppyVersionState('1.0'), 'v_compatible');
  assert.equal(poppyVersionState('0.9'), 'v_incompatible');
  assert.equal(poppyVersionState(' 1.2 '), 'v_compatible');
  assert.equal(poppyVersionState('1'), 'v_malformed');
  assert.equal(poppyVersionState(1.0), 'v_malformed');
  assert.equal(poppyVersionState(null), 'v_missing');
});

test('verification_incomplete: not_checked의 사유를 따로 세고, 응답 키 not_checked는 그대로다', async () => {
  const env = makeEnv();
  const app = makeApp();
  await judged(app, env, { ua: GPT_UA, ip: '8.8.8.8' }); // 피드 없음
  await app.scheduled({}, env);
  await judged(app, env, { ua: GPT_UA, ip: undefined }); // IP 없음
  await judged(app, env, { ua: GPT_UA, ip: '10.0.0.5' }); // 내부 주소
  await judged(app, env, { ua: GPT_UA, ip: '104.18.0.1' }); // 프록시 주소
  await judged(app, env, { ua: GPT_UA, ip: '2001:db8::1' }); // 피드가 다루지 않는 주소 체계
  await judged(app, env, { ua: GPT_UA, ip: '8.8.8.8' }); // 대역 밖 — not_checked가 아니다
  await judged(app, env, { ua: 'ClaudeBot/1.0', bot: { claimed: '' }, ip: '8.8.8.8' }); // 검증 불가 — not_checked가 아니다

  const read = await jsonOf(await readActivity(app, env));
  assert.equal(read.summary.training.not_checked, 5, '기존 응답 키는 그대로');
  assert.equal(read.summary.training.unverified, 1);
  const vi = read.verification_incomplete;
  assert.equal(vi.total, 5);
  assert.deepEqual(vi.by_reason, { ip_missing: 1, ip_not_client: 2, feed_unavailable: 1, negative_not_safe: 1 });
  assert.equal(vi.reasons_recorded, 5);
  assert.equal(vi.ledger, 'ok');
});

test('signals: 봇 합계·일 마감·확정 0은 신호가 있든 없든 같다', async () => {
  const scenario = async (withSignals) => {
    const env = makeEnv();
    const app = makeApp();
    await app.scheduled({}, env);
    await post(app, env, makeEvent({ path: withSignals ? '/llms.txt' : '/pricing' }));
    await post(app, env, makeEvent({ ua: 'OAI-SearchBot/1.0', bot: { claimed: '' }, ip: OPENAI_SEARCH_IP }));
    if (withSignals) {
      await post(app, env, makeEvent({ ua: CHROME_UA, bot: { claimed: '' }, path: '/llms-full.txt', signals: { v: 1 } }));
      await post(app, env, makeEvent({ ua: CHROME_UA, bot: { claimed: '' }, signals: { v: 1, web_bot_auth: true } }));
    }
    const read = await jsonOf(await readActivity(app, env));
    const cron = await app.scheduled({}, env);
    return { read, cron, counts: env.DB._rows('bot_daily_counts'), reconcile: env.DB._rows('reconcile_daily') };
  };
  const plain = await scenario(false);
  const loud = await scenario(true);
  for (const key of ['summary', 'tiers', 'reconcile', 'reconcile_status', 'window_closed', 'confirmed_zero', 'confirmed_zero_reason', 'reconcile_days']) {
    assert.deepEqual(loud.read[key], plain.read[key], `${key}는 신호의 영향을 받지 않는다`);
  }
  assert.deepEqual(loud.counts, plain.counts);
  assert.deepEqual(loud.reconcile, plain.reconcile);
  assert.deepEqual(loud.cron.reconcile, plain.cron.reconcile);
  assert.equal(loud.read.signals.ai_manifest_fetch.total, 2);
  assert.equal(plain.read.signals.ai_manifest_fetch.total, 0);
});

test('signals: 신호 장부 표가 없는 DB(v0.6에서 올림)에서도 수집은 202, 조회는 200이다', async () => {
  const env = makeEnv({ DB: createMemoryD1({ withoutSignalLedger: true }) });
  const app = makeApp();
  await app.scheduled({}, env);
  const res = await post(app, env, makeEvent({ path: '/llms.txt', signals: { v: 1, web_bot_auth: true } }));
  assert.equal(res.status, 202, '장부 쓰기 실패가 503이 되면 안 된다');
  const body = await jsonOf(res);
  assert.equal(body.counted, true);
  assert.equal(body.verification_status, 'verified_bot');
  assert.deepEqual(body.signals, { ledger: 'unavailable', recorded: [] });
  // 판정 못 한 건(사유 기록이 실패하는 경로)도 집계는 된다.
  const nc = await post(app, env, makeEvent({ ip: '10.0.0.5' }));
  assert.equal(nc.status, 202);
  assert.equal((await jsonOf(nc)).verification_status, 'not_checked');
  // 신호만 실어 온 요청도 202다(세지 못했을 뿐).
  const only = await post(app, env, makeEvent({ ua: CHROME_UA, bot: { claimed: '' }, path: '/llms.txt' }));
  assert.equal(only.status, 202);
  assert.equal((await jsonOf(only)).signal_only, true);

  const readRes = await readActivity(app, env);
  assert.equal(readRes.status, 200);
  const read = await jsonOf(readRes);
  assert.equal(read.summary.training.total, 2);
  assert.equal(read.signals.ledger, 'unavailable');
  assert.deepEqual(read.signals.ai_manifest_fetch, { enabled: false, reason: 'ledger_unavailable' });
  assert.deepEqual(read.signals.web_bot_auth_seen, { enabled: false, reason: 'ledger_unavailable' });
  assert.equal(read.signals.collector_reports_signals, null);
  assert.equal(read.verification_incomplete.total, 1);
  assert.equal(read.verification_incomplete.by_reason, null, '사유는 0이 아니라 모름');

  const health = await get(app, env, '/health');
  assert.equal(health.status, 200, '곁장부가 없어도 수신기는 정상이다');
  const h = await jsonOf(health);
  assert.equal(h.ok, true);
  assert.equal(h.schema.signal_ledger, 'missing');
  assert.match(h.schema.hint, /schema\.sql/);

  const cron = await app.scheduled({}, env);
  assert.equal(cron.ok, true);
  assert.equal(cron.pruned.signals, null);
  assert.equal(typeof cron.pruned.counts, 'number', '다른 표의 정리는 끝까지 돈다');
});

test('health: 스키마 상태(신호 장부)와 신호 스위치를 알려 준다', async () => {
  const h = await jsonOf(await get(makeApp(), makeEnv(), '/health'));
  assert.equal(h.schema.signal_ledger, 'ok');
  assert.equal(h.schema.hint, undefined);
  assert.deepEqual(h.signals, { ledger: 'ok', poppy_header_seen: 'off' });
  const off = await jsonOf(await get(makeApp(), makeEnv({ SIGNAL_LEDGER: 'off', POPPY_SIGNALS: 'on' }), '/health'));
  assert.deepEqual(off.signals, { ledger: 'off', poppy_header_seen: 'on' });
});

test('signals: SIGNAL_LEDGER=off면 쓰지 않는다 (D1 쓰기 절약)', async () => {
  const env = makeEnv({ SIGNAL_LEDGER: 'off' });
  const app = makeApp();
  const body = await judged(app, env, { path: '/llms.txt', signals: { v: 1, web_bot_auth: true } });
  assert.equal(body.counted, true);
  assert.deepEqual(body.signals, { ledger: 'off', recorded: [] });
  assert.equal(env.DB._count('signal_daily_counts'), 0);
  assert.equal(env.DB._calls().filter((sql) => sql === SQL.bumpSignal).length, 0);
});

test('cron: 92일이 지난 신호 행도 지운다', async () => {
  const env = makeEnv();
  const cutoff = addDaysYmd(TODAY, -92);
  for (const dateYmd of [addDaysYmd(cutoff, -1), cutoff, TODAY]) {
    await store.bumpSignal(env.DB, { dateYmd, siteSlug: 'example-com', signal: 'ai_manifest_fetch:llms_txt:declared_bot' });
  }
  const result = await makeApp().scheduled({}, env);
  assert.equal(result.pruned.signals, 1);
  assert.deepEqual(env.DB._rows('signal_daily_counts').map((r) => r.date_ymd).sort(), [cutoff, TODAY].sort());
});

test('deriveSignals·shapeSignals: 모르는 이름표·깨진 입력은 조용히 버린다', () => {
  const bot = { matched: false };
  assert.deepEqual(deriveSignals({ path: 7, signals: 'x' }, bot, {}).keys, []);
  assert.deepEqual(deriveSignals({ signals: ['v'] }, bot, {}).carrier, false);
  assert.deepEqual(deriveSignals({ signals: { poppy: [] } }, bot, { poppySignals: true }).keys, []);
  const shaped = shapeSignals(
    [{ signal: 'ai_manifest_fetch:made_up:declared_bot', count: 3 }, { signal: 'weird', count: 9 }, { signal: 'collector_signals:v1', count: 1 }],
    { ledger: 'ok', cfg: {}, notCheckedTotal: 0 },
  );
  assert.equal(shaped.signals.ai_manifest_fetch.total, 3);
  assert.equal(Object.values(shaped.signals.ai_manifest_fetch.by_manifest).reduce((a, b) => a + b, 0), 0);
  assert.equal(shaped.signals.web_bot_auth_seen.total, 0);
});
