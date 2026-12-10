// SPDX-License-Identifier: MIT
// D1(SQLite) 문장은 여기 한 곳에 이름을 붙여 모은다.
//  - 앱 코드는 문장을 직접 쓰지 않는다(오타·주입 여지·중복 방지).
//  - 모든 값은 바인딩(?)으로만 넘긴다. 문자열 보간으로 SQL을 만들지 않는다.
//  - 테스트용 메모리 D1은 이 상수와 같은 문장을 키로 삼아 같은 동작을 흉내 낸다.

export const SQL = {
  ping: `SELECT 1 AS ok`,

  // 하루 × 사이트 × 봇 × 목적 × 검증상태별 카운터. 원문 IP·UA·경로는 들어가지 않는다.
  upsertCount: `
    INSERT INTO bot_daily_counts (date_ymd, site_slug, bot_id, purpose, verification_status, count)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT (date_ymd, site_slug, bot_id, purpose, verification_status)
    DO UPDATE SET count = count + 1`,

  // 만료(오래된) 타임스탬프로 버린 줄은 그 날짜의 대사 기록에 남긴다 → 부분 누락의 근거.
  bumpStale: `
    INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, updated_at)
    VALUES (?, ?, 'partial_missing', 1, ?)
    ON CONFLICT (date_ymd, site_slug)
    DO UPDATE SET stale_rejected_lines = stale_rejected_lines + 1,
                  status = 'partial_missing',
                  updated_at = excluded.updated_at`,

  // 마감: 기존 stale 카운트는 덮어쓰지 않는다(status는 계산된 값을 넣는다).
  upsertReconcile: `
    INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date_ymd, site_slug)
    DO UPDATE SET status = excluded.status,
                  updated_at = excluded.updated_at`,

  getReconcile: `
    SELECT date_ymd, status, stale_rejected_lines, updated_at
    FROM reconcile_daily
    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?
    ORDER BY date_ymd ASC`,

  getFeeds: `
    SELECT provider, cidrs_json, fetched_at, expires_at, source
    FROM ip_feeds`,

  putFeed: `
    INSERT INTO ip_feeds (provider, cidrs_json, fetched_at, expires_at, source)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (provider)
    DO UPDATE SET cidrs_json = excluded.cidrs_json,
                  fetched_at = excluded.fetched_at,
                  expires_at = excluded.expires_at,
                  source = excluded.source`,

  // date_ymd가 HMAC 키 입력에 들어가므로 날짜가 바뀌면 다른 행위자가 된다.
  bumpActor: `
    INSERT INTO rate_actors (date_ymd, actor_hmac, hits)
    VALUES (?, ?, 1)
    ON CONFLICT (date_ymd, actor_hmac)
    DO UPDATE SET hits = hits + 1`,

  getActor: `
    SELECT hits FROM rate_actors WHERE date_ymd = ? AND actor_hmac = ?`,

  sumCounts: `
    SELECT bot_id, purpose, verification_status, SUM(count) AS count
    FROM bot_daily_counts
    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?
    GROUP BY bot_id, purpose, verification_status`,

  // 마감 대상: 그날 집계가 있는 사이트 + 그날 stale 기록만 있는 사이트(둘 다 마감해야 한다).
  distinctSitesOnDate: `
    SELECT site_slug FROM bot_daily_counts WHERE date_ymd = ?
    UNION
    SELECT site_slug FROM reconcile_daily WHERE date_ymd = ?`,

  deleteCountsBefore: `DELETE FROM bot_daily_counts WHERE date_ymd < ?`,
  deleteReconcileBefore: `DELETE FROM reconcile_daily WHERE date_ymd < ?`,
  deleteActorsBefore: `DELETE FROM rate_actors WHERE date_ymd < ?`,
  deleteExpiredFeedsBefore: `DELETE FROM ip_feeds WHERE expires_at IS NOT NULL AND expires_at < ?`,
};
