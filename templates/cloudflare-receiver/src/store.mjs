// SPDX-License-Identifier: MIT
// D1 저장 함수 — 앱은 이 함수들만 부르고 SQL 문자열을 직접 만지지 않는다.

import { SQL } from './sql.mjs';
import { cronSlotOf } from './time.mjs';

export async function ping(db) {
  const row = await db.prepare(SQL.ping).first();
  return Boolean(row);
}

export async function bumpCount(db, { dateYmd, siteSlug, botId, purpose, verificationStatus }) {
  await db
    .prepare(SQL.upsertCount)
    .bind(dateYmd, siteSlug, botId, purpose, verificationStatus)
    .run();
}

export async function bumpStale(db, { dateYmd, siteSlug, updatedAt }) {
  await db.prepare(SQL.bumpStale).bind(dateYmd, siteSlug, updatedAt).run();
}

export async function upsertReconcile(db, { dateYmd, siteSlug, status, staleRejectedLines, rateLimitedLines, updatedAt }) {
  await db
    .prepare(SQL.upsertReconcile)
    .bind(
      dateYmd,
      siteSlug,
      status,
      Number(staleRejectedLines) || 0,
      Number(rateLimitedLines) || 0,
      updatedAt,
    )
    .run();
}

export async function getReconcile(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.getReconcile).bind(siteSlug, fromYmd, toYmd).all();
  return results;
}

export async function bumpHeartbeat(db, { dateYmd, at, slot, slotsPerDay }) {
  await db.prepare(SQL.bumpHeartbeat).bind(dateYmd, at, at).run();
  // 같은 크론 칸은 한 번만 센다. 칸을 안 넘기면 찍힌 시각에서 계산한다(시간대별 6시간 칸).
  const safeSlot = Number.isInteger(slot) && slot >= 0 ? slot : cronSlotOf(at, slotsPerDay);
  await db.prepare(SQL.bumpHeartbeatSlot).bind(dateYmd, safeSlot, at).run();
}

export async function getHeartbeats(db, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.getHeartbeats).bind(fromYmd, toYmd).all();
  return results;
}

export async function firstHeartbeatDate(db) {
  const row = await db.prepare(SQL.firstHeartbeat).first();
  return row && row.first_seen ? String(row.first_seen) : null;
}

export async function getFeeds(db) {
  const { results = [] } = await db.prepare(SQL.getFeeds).all();
  return results;
}

export async function putFeed(db, { provider, cidrs, fetchedAt, expiresAt, source }) {
  const json = JSON.stringify(cidrs);
  await db.prepare(SQL.putFeed).bind(provider, json, fetchedAt, expiresAt ?? null, source || 'remote').run();
}

export async function bumpActor(db, { dateYmd, actorHmac }) {
  await db.prepare(SQL.bumpActor).bind(dateYmd, actorHmac).run();
  const row = await db.prepare(SQL.getActor).bind(dateYmd, actorHmac).first();
  return row ? Number(row.hits) || 0 : 0;
}

/** 기간 안 날짜별 (hits - limit) 합 — 한도(429)로 받지 못한 줄 수. */
export async function actorExcessByDate(db, fromYmd, toYmd, limit) {
  const capped = Number(limit) > 0 ? Number(limit) : 0;
  const { results = [] } = await db
    .prepare(SQL.sumActorExcess)
    .bind(capped, capped, fromYmd, toYmd)
    .all();
  const map = new Map();
  for (const row of results) map.set(String(row.date_ymd), Number(row.excess) || 0);
  return map;
}

/**
 * 기간의 (날짜·봇·목적·검증상태)별 카운터 — 한 번의 조회로 summary와 일별 수집 증거를 함께 만든다.
 * 두 값을 같은 행 집합에서 파생해야 '총계 0인데 그날 수집 증거는 있음(= complete + 확정 0)'이 나오지 않는다.
 */
export async function sumCountsByDateAndGroup(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.sumCountsByDateAndGroup).bind(siteSlug, fromYmd, toYmd).all();
  return results.map((r) => ({
    date_ymd: String(r.date_ymd),
    bot_id: r.bot_id,
    purpose: r.purpose,
    verification_status: r.verification_status,
    count: Number(r.count) || 0,
  }));
}

/** 날짜별 사이트 수집 건수 — 자료가 있는 날짜만 나온다(0인 날은 행이 없다). */
export async function sumCountsByDate(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.sumCountsByDate).bind(siteSlug, fromYmd, toYmd).all();
  return results.map((r) => ({ date_ymd: String(r.date_ymd), count: Number(r.count) || 0 }));
}

export async function distinctSitesOnDate(db, dateYmd) {
  const { results = [] } = await db.prepare(SQL.distinctSitesOnDate).bind(dateYmd, dateYmd).all();
  return results.map((r) => r.site_slug);
}

/** 신호 장부 표가 있는가 — 없으면 false(던지지 않는다). */
export async function signalLedgerOk(db) {
  try {
    await db.prepare(SQL.pingSignals).first();
    return true;
  } catch {
    return false;
  }
}

/** 신호 이름표 하나에 +1. 표가 없으면 던진다 — 부르는 쪽이 삼킨다(수집을 막지 않는다). */
export async function bumpSignal(db, { dateYmd, siteSlug, signal }) {
  await db.prepare(SQL.bumpSignal).bind(dateYmd, siteSlug, signal).run();
}

/** 기간의 신호별 합계. */
export async function sumSignals(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.sumSignals).bind(siteSlug, fromYmd, toYmd).all();
  return results.map((r) => ({ signal: String(r.signal), count: Number(r.count) || 0 }));
}

export async function pruneBefore(db, cutoffYmd, expiredFeedBeforeIso) {
  const out = { counts: 0, reconcile: 0, actors: 0, heartbeats: 0, heartbeat_slots: 0, feeds: 0, signals: 0 };
  const res = [];
  res.push(await db.prepare(SQL.deleteCountsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteReconcileBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteActorsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteHeartbeatsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteHeartbeatSlotsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteExpiredFeedsBefore).bind(expiredFeedBeforeIso).run());
  out.counts = res[0]?.meta?.changes ?? 0;
  out.reconcile = res[1]?.meta?.changes ?? 0;
  out.actors = res[2]?.meta?.changes ?? 0;
  out.heartbeats = res[3]?.meta?.changes ?? 0;
  out.heartbeat_slots = res[4]?.meta?.changes ?? 0;
  out.feeds = res[5]?.meta?.changes ?? 0;
  // 신호 장부는 곁장부다 — 표가 없는 DB에서도 위 정리는 끝까지 돈다.
  try {
    const signals = await db.prepare(SQL.deleteSignalsBefore).bind(cutoffYmd).run();
    out.signals = signals?.meta?.changes ?? 0;
  } catch {
    out.signals = null;
  }
  return out;
}
