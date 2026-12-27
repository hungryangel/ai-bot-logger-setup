// SPDX-License-Identifier: MIT
// 실제 SQLite 파리티 시험 — schema.sql과 src/sql.mjs를 진짜 엔진에 그대로 먹인다.
//
// 메모리 D1(test/helpers/memory-d1.mjs)이 통과해도 SQL 문장이 진짜 SQLite에서 틀릴 수 있다.
// 이 파일은 node:sqlite로 같은 시나리오를 돌려 그 틈을 막는다.
// node:sqlite가 없는 Node(<22.5)에서는 skip으로 표시하고 넘어간다(실패로 만들지 않는다).

import test from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../src/app.mjs';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';
import { kstDate, addDaysYmd, addHours, isoString } from '../src/time.mjs';
import * as store from '../src/store.mjs';
import { readFileSync } from 'node:fs';

const NOW = new Date('2026-12-10T03:00:00.000Z');
const TODAY = kstDate(NOW);
const YESTERDAY = addDaysYmd(TODAY, -1);

let available = true;
try {
  await import('node:sqlite');
} catch {
  available = false;
}
const skip = available ? false : 'node:sqlite 없음(Node < 22.5) — 메모리 D1 시험으로 대체';

const SCHEMA = new URL('../schema.sql', import.meta.url);

function makeEnv(overrides = {}) {
  return {
    // 각 시험이 자기 DB를 갖는다
    DB: null,
    INGEST_SECRET: 'ingest-secret-for-tests',
    READ_API_TOKEN: 'read-token-for-tests',
    RATE_SALT: 'rate-salt-for-tests',
    ...overrides,
  };
}

async function sqliteEnv(overrides = {}) {
  const DB = await createSqliteD1(SCHEMA);
  return makeEnv({ DB, ...overrides });
}

function makeEvent(overrides = {}) {
  return {
    schema: 'velnoc.bot_event.v1',
    ts: new Date(NOW.getTime() - 60000).toISOString(),
    source: 'cloudflare-worker',
    host: 'www.example.com',
    path: '/pricing',
    method: 'GET',
    status: 200,
    ua: 'GPTBot/1.2 (+https://openai.com/gptbot)',
    ip: '20.171.206.14',
    self_test: false,
    bot: { claimed: 'GPTBot' },
    ...overrides,
  };
}

function feedFetch() {
  const map = {
    'gptbot.json': 'openai-gptbot.json',
    'searchbot.json': 'openai-searchbot.json',
    'chatgpt-user.json': 'openai-chatgpt-user.json',
    'perplexitybot.json': 'perplexity-perplexitybot.json',
    'perplexity-user.json': 'perplexity-perplexity-user.json',
    'common-crawlers.json': 'google-common-crawlers.json',
    'bingbot.json': 'bing-bingbot.json',
    'naverbot.json': 'naver-yeti.json',
  };
  return async (url) => {
    const target = String(url);
    for (const [needle, file] of Object.entries(map)) {
      if (target.includes(needle)) {
        return new Response(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'), { status: 200 });
      }
    }
    return new Response('not found', { status: 404 });
  };
}

function makeApp() {
  return createApp({ now: () => NOW, fetchImpl: feedFetch() });
}

function post(app, env, body) {
  return app.fetch(
    new Request('https://logger.example.com/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': env.INGEST_SECRET },
      body: JSON.stringify(body),
    }),
    env,
  );
}

function read(app, env, query = '') {
  return app.fetch(
    new Request(`https://logger.example.com/v1/sites/example-com/bot-activity${query}`, {
      headers: { authorization: `Bearer ${env.READ_API_TOKEN}` },
    }),
    env,
  );
}

test('sqlite: schema.sql이 그대로 적용되고 아홉 표가 생긴다', { skip }, async () => {
  const env = await sqliteEnv();
  const tables = env.DB._raw()
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of ['bot_daily_counts', 'ip_feeds', 'rate_actors', 'reconcile_daily', 'receiver_heartbeats', 'receiver_heartbeat_slots', 'signal_daily_counts','rate_migrations','rate_scoped']) {
    assert.ok(tables.includes(t), `${t} 표가 없다`);
  }
  assert.equal(tables.length, 9);
});

test('sqlite: 신호 장부가 실제 엔진에서 누적·합산·정리된다', { skip }, async () => {
  const env = await sqliteEnv();
  const app = createApp({ now: () => NOW, fetchImpl: feedFetch() });
  const chrome = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  await post(app, env, makeEvent({ path: '/llms.txt', signals: { v: 1 } }));
  await post(app, env, makeEvent({ path: '/llms.txt?x=1', signals: { v: 1 } }));
  const only = await post(app, env, makeEvent({ ua: chrome, bot: { claimed: '' }, path: '/', signals: { v: 1, web_bot_auth: true, signature_agent: 'https://chatgpt.com' } }));
  assert.equal((await only.json()).signal_only, true);
  const rows = env.DB._raw().prepare('SELECT signal, count FROM signal_daily_counts ORDER BY signal').all();
  assert.deepEqual(rows.map((r) => [r.signal, Number(r.count)]), [
    ['ai_manifest_fetch:llms_txt:declared_bot', 2],
    ['collector_signals:v1', 1],
    ['verification_incomplete:feed_unavailable', 2],
    ['web_bot_auth_seen:undeclared_ua:chatgpt', 1],
  ]);
  assert.equal(Number(env.DB._raw().prepare('SELECT COUNT(*) AS n FROM bot_daily_counts').get().n), 1, '신호만 온 요청은 봇 집계에 행을 만들지 않는다');
  const body = await (await read(app, env)).json();
  assert.equal(body.signals.ledger, 'ok');
  assert.equal(body.signals.ai_manifest_fetch.total, 2);
  assert.equal(body.signals.web_bot_auth_seen.total, 1);
  assert.equal(body.verification_incomplete.by_reason.feed_unavailable, 2);

  await store.bumpSignal(env.DB, { dateYmd: addDaysYmd(TODAY, -93), siteSlug: 'example-com', signal: 'ai_manifest_fetch:llms_txt:declared_bot' });
  const pruned = await store.pruneBefore(env.DB, addDaysYmd(TODAY, -92), isoString(addHours(NOW, -168)));
  assert.equal(pruned.signals, 1);
});

test('sqlite: 신호 장부 표가 없는 DB에서도 수집 202·조회 200이고 health가 missing을 알린다', { skip }, async () => {
  const env = await sqliteEnv();
  env.DB._raw().exec('DROP TABLE signal_daily_counts'); // v0.6 스키마로 만든 DB
  const app = createApp({ now: () => NOW, fetchImpl: feedFetch() });
  const res = await post(app, env, makeEvent({ path: '/llms.txt', signals: { v: 1 } }));
  assert.equal(res.status, 202);
  const ingest = await res.json();
  assert.equal(ingest.counted, true);
  assert.equal(ingest.signals.ledger, 'unavailable');
  const readRes = await read(app, env);
  assert.equal(readRes.status, 200);
  const body = await readRes.json();
  assert.equal(body.summary.training.total, 1);
  assert.equal(body.signals.ledger, 'unavailable');
  assert.equal(body.signals.ai_manifest_fetch.enabled, false);
  const health = await (await app.fetch(new Request('https://logger.example.com/health'), env)).json();
  assert.equal(health.ok, true);
  assert.equal(health.schema.signal_ledger, 'missing');
  const cron = await app.scheduled({}, env);
  assert.equal(cron.ok, true);
  assert.equal(cron.pruned.signals, null);

  // schema.sql을 다시 적용하면(IF NOT EXISTS) 장부가 생기고 기존 집계는 그대로다.
  env.DB._raw().exec(readFileSync(SCHEMA, 'utf8'));
  const again = await (await post(app, env, makeEvent({ path: '/llms.txt', signals: { v: 1 } }))).json();
  assert.equal(again.signals.ledger, 'ok');
  assert.equal(Number(env.DB._raw().prepare('SELECT SUM(count) AS n FROM bot_daily_counts').get().n), 2);
});

test('sqlite: 같은 봇·같은 상태는 한 행으로 누적된다(ON CONFLICT … DO UPDATE)', { skip }, async () => {
  const env = await sqliteEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  for (let i = 0; i < 3; i++) assert.equal((await post(app, env, makeEvent())).status, 202);
  const rows = env.DB._raw().prepare('SELECT * FROM bot_daily_counts').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].verification_status, 'verified_bot');
  assert.equal(rows[0].purpose, 'training');
});

test('sqlite: 목적이 다른 봇은 행이 갈라지고 읽기 API가 합산하지 않는다', { skip }, async () => {
  const env = await sqliteEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  await post(app, env, makeEvent());
  await post(app, env, makeEvent({ ua: 'OAI-SearchBot/1.0', bot: { claimed: 'OAI-SearchBot' }, ip: '104.210.140.130' }));
  const rows = env.DB._raw().prepare('SELECT bot_id, purpose, count FROM bot_daily_counts ORDER BY bot_id').all();
  assert.deepEqual(rows.map((r) => [r.bot_id, r.purpose, r.count]), [
    ['gptbot', 'training', 1],
    ['oai_searchbot', 'ai_citation', 1],
  ]);
  const body = JSON.parse(await (await read(app, env)).text());
  assert.equal(body.summary.ai_citation.total, 1);
  assert.equal(body.summary.training.total, 1);
  assert.equal(body.purpose_separation.sum_across_purposes, false);
});

test('sqlite: CHECK 제약이 잘못된 대사 상태를 막는다', { skip }, async () => {
  const env = await sqliteEnv();
  assert.throws(() => {
    env.DB._raw()
      .prepare("INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, updated_at) VALUES ('2026-12-09','x','broken',0,'now')")
      .run();
  });
});

test('sqlite: 크론의 마감 대사가 stale을 보존하고 상태를 계산한다', { skip }, async () => {
  const env = await sqliteEnv();
  const app = makeApp();
  // 어제 날짜 stale 1건 → 그날 마감은 partial_missing
  await post(app, env, makeEvent({ ts: new Date(NOW.getTime() - 16 * 3600000).toISOString() }));
  const result = await app.scheduled({}, env);
  const closed = result.reconcile.find((r) => r.date === YESTERDAY && r.site === 'example-com');
  assert.equal(closed.status, 'partial_missing');
  // 오늘 데이터가 있는 사이트도 마감 목록에 들어오는지(UNION SELECT)
  await post(app, env, makeEvent());
  const second = await app.scheduled({}, env);
  assert.ok(second.reconcile.some((r) => r.date === YESTERDAY && r.site === 'example-com'));
  const row = env.DB._raw().prepare('SELECT * FROM reconcile_daily WHERE site_slug = ? AND date_ymd = ?').get('example-com', YESTERDAY);
  assert.equal(row.stale_rejected_lines, 1);
  assert.equal(row.status, 'partial_missing');
  assert.equal(row.rate_limited_lines, 0);
});

test('sqlite: 하트비트 4칸이 있어도 사이트 수집 증거가 없으면 complete가 아니다 (거짓 마감 방지)', { skip }, async () => {
  const env = await sqliteEnv({ SITES: 'example-com' });
  const app = makeApp();
  for (const hour of ['00', '06', '12', '18']) {
    await store.bumpHeartbeat(env.DB, { dateYmd: YESTERDAY, at: `${YESTERDAY}T${hour}:00:00.000Z` });
  }
  const first = await app.scheduled({}, env);
  const closed = first.reconcile.find((r) => r.date === YESTERDAY && r.site === 'example-com');
  assert.ok(closed, 'SITES에 적힌 사이트는 그날 트래픽이 없어도 마감 대상에 들어간다');
  // 수신기 생존 만으로는 '그 사이트의 수집이 돌았다'는 증거가 아니다 → receiver_alive(미확인).
  assert.equal(closed.status, 'receiver_alive');
  assert.equal(closed.reason, 'no_site_collection_evidence');
  let row = env.DB._raw().prepare('SELECT * FROM reconcile_daily WHERE site_slug = ? AND date_ymd = ?').get('example-com', YESTERDAY);
  assert.equal(row.status, 'receiver_alive');
  // 하트비트 표는 원시 호출 수 4, 판정은 고유 칸 4다.
  assert.equal(env.DB._raw().prepare('SELECT beats FROM receiver_heartbeats WHERE date_ymd = ?').get(YESTERDAY).beats, 4);
  assert.equal(env.DB._raw().prepare('SELECT COUNT(*) AS n FROM receiver_heartbeat_slots WHERE date_ymd = ?').get(YESTERDAY).n, 4);
  // 근거가 없는 날(그 이전)은 not_closed로 남는다
  const gap = first.reconcile.find((r) => r.date === addDaysYmd(YESTERDAY, -1) && r.site === 'example-com');
  assert.equal(gap.status, 'not_closed');

  // 그 사이트의 수집 증거가 있는 날은 complete다.
  await store.bumpCount(env.DB, {
    dateYmd: YESTERDAY, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
  });
  const second = await makeApp().scheduled({}, env);
  const withEvidence = second.reconcile.find((r) => r.date === YESTERDAY && r.site === 'example-com');
  assert.equal(withEvidence.status, 'complete');
  row = env.DB._raw().prepare('SELECT * FROM reconcile_daily WHERE site_slug = ? AND date_ymd = ?').get('example-com', YESTERDAY);
  assert.equal(row.status, 'complete');
});

test('sqlite: CHECK 제약이 receiver_alive를 허용하고 모르는 상태는 막는다', { skip }, async () => {
  const env = await sqliteEnv();
  env.DB._raw()
    .prepare("INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, rate_limited_lines, updated_at) VALUES ('2026-12-09','x','receiver_alive',0,0,'now')")
    .run();
  assert.equal(env.DB._raw().prepare('SELECT status FROM reconcile_daily').get().status, 'receiver_alive');
  assert.throws(() => {
    env.DB._raw()
      .prepare("INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, updated_at) VALUES ('2026-12-08','x','alive',0,'now')")
      .run();
  });
});

test('sqlite: 92일 정리와 피드 만료 정리가 실제 엔진에서 동작한다', { skip }, async () => {
  const env = await sqliteEnv();
  const cutoff = addDaysYmd(TODAY, -92);
  const tooOld = addDaysYmd(TODAY, -93);
  for (const dateYmd of [tooOld, cutoff, TODAY]) {
    await store.bumpCount(env.DB, { dateYmd, siteSlug: 'example-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'unverified' });
    await store.bumpActor(env.DB, { dateYmd, actorHmac: 'b'.repeat(32) });
  }
  await store.putFeed(env.DB, { provider: 'expired-feed', cidrs: ['1.1.1.0/24'], fetchedAt: isoString(NOW), expiresAt: isoString(addHours(NOW, -24 * 30)), source: 'remote' });
  await store.putFeed(env.DB, { provider: 'fresh-feed', cidrs: ['1.1.1.0/24'], fetchedAt: isoString(NOW), expiresAt: isoString(addHours(NOW, 24)), source: 'remote' });

  const result = await makeApp().scheduled({}, env);
  const dates = env.DB._raw().prepare('SELECT date_ymd FROM bot_daily_counts ORDER BY date_ymd').all().map((r) => r.date_ymd);
  assert.deepEqual(dates, [cutoff, TODAY]);
  const actors = env.DB._raw().prepare('SELECT date_ymd FROM rate_actors ORDER BY date_ymd').all().map((r) => r.date_ymd);
  assert.deepEqual(actors, [cutoff, TODAY]);
  const feeds = env.DB._raw().prepare('SELECT provider FROM ip_feeds ORDER BY provider').all().map((r) => r.provider);
  assert.ok(!feeds.includes('expired-feed'));
  assert.ok(feeds.includes('fresh-feed'));
  assert.equal(result.pruned.cutoff_date, cutoff);
});

test('sqlite: 원문 IP·UA·경로가 DB 어디에도 남지 않는다', { skip }, async () => {
  const env = await sqliteEnv();
  const app = makeApp();
  await app.scheduled({}, env);
  await post(app, env, makeEvent({ path: '/pricing?patient=kim' }));
  const dump = JSON.stringify([
    env.DB._raw().prepare('SELECT * FROM bot_daily_counts').all(),
    env.DB._raw().prepare('SELECT * FROM reconcile_daily').all(),
    env.DB._raw().prepare('SELECT * FROM rate_actors').all(),
    env.DB._raw().prepare('SELECT * FROM ip_feeds').all(),
  ]);
  for (const secret of ['20.171.206.14', 'GPTBot/1.2 (+https://openai.com/gptbot)', '/pricing', 'patient=kim']) {
    assert.ok(!dump.includes(secret), `DB에 '${secret}'가 남았다`);
  }
});
