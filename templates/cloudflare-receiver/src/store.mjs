// SPDX-License-Identifier: MIT
// D1 저장 함수 — 앱은 이 함수들만 부르고 SQL 문자열을 직접 만지지 않는다.

import { SQL } from './sql.mjs';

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

export async function upsertReconcile(db, { dateYmd, siteSlug, status, staleRejectedLines, updatedAt }) {
  await db
    .prepare(SQL.upsertReconcile)
    .bind(dateYmd, siteSlug, status, Number(staleRejectedLines) || 0, updatedAt)
    .run();
}

export async function getReconcile(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.getReconcile).bind(siteSlug, fromYmd, toYmd).all();
  return results;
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

export async function sumCounts(db, siteSlug, fromYmd, toYmd) {
  const { results = [] } = await db.prepare(SQL.sumCounts).bind(siteSlug, fromYmd, toYmd).all();
  return results;
}

export async function distinctSitesOnDate(db, dateYmd) {
  const { results = [] } = await db.prepare(SQL.distinctSitesOnDate).bind(dateYmd, dateYmd).all();
  return results.map((r) => r.site_slug);
}

export async function pruneBefore(db, cutoffYmd, expiredFeedBeforeIso) {
  const out = { counts: 0, reconcile: 0, actors: 0, feeds: 0 };
  const res = [];
  res.push(await db.prepare(SQL.deleteCountsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteReconcileBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteActorsBefore).bind(cutoffYmd).run());
  res.push(await db.prepare(SQL.deleteExpiredFeedsBefore).bind(expiredFeedBeforeIso).run());
  out.counts = res[0]?.meta?.changes ?? 0;
  out.reconcile = res[1]?.meta?.changes ?? 0;
  out.actors = res[2]?.meta?.changes ?? 0;
  out.feeds = res[3]?.meta?.changes ?? 0;
  return out;
}
