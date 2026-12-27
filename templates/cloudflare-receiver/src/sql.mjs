// SPDX-License-Identifier: MIT
// D1(SQLite) 문장은 여기 한 곳에 이름을 붙여 모은다.
//  - 앱 코드는 문장을 직접 쓰지 않는다(오타·주입 여지·중복 방지).
//  - 모든 값은 바인딩(?)으로만 넘긴다. 문자열 보간으로 SQL을 만들지 않는다.
//  - 테스트용 메모리 D1은 이 상수와 같은 문장을 키로 삼아 같은 동작을 흉내 낸다.

export const SQL = {
  ping: `SELECT 1 AS ok FROM rate_migrations WHERE version='0.7.1'`,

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

  // 마감: 기존 stale·한도초과 카운트는 덮어쓰지 않는다(status는 계산된 값을 넣는다).
  upsertReconcile: `
    INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, rate_limited_lines, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (date_ymd, site_slug)
    DO UPDATE SET status = excluded.status,
                  rate_limited_lines = MAX(reconcile_daily.rate_limited_lines, excluded.rate_limited_lines),
                  updated_at = excluded.updated_at`,

  // Freeze all three budgets before changing any of them. A refusal writes
  // one site loss, never charges a parent and never stores the refused actor.
  reserve: `
    WITH input(d,e,s,lane,k,a,cap,site_cap,global_cap) AS (VALUES(?,?,?,?,?,?,?,?,?)),
    decision AS MATERIALIZED (
      SELECT *, CASE
        WHEN EXISTS (SELECT 1 FROM rate_scoped WHERE (date_ymd,site_slug,kind,actor)=(d,s,k,a) AND hits>=cap) THEN 'actor'
        WHEN EXISTS (SELECT 1 FROM rate_scoped WHERE (date_ymd,site_slug,kind,actor)=(d,s,'site:'||lane,'') AND hits>=site_cap) THEN 'site'
        WHEN EXISTS (SELECT 1 FROM rate_scoped WHERE (date_ymd,site_slug,kind,actor)=(d,'',lane,'') AND hits>=global_cap) THEN 'account'
        ELSE '' END AS blocked FROM input
    )
    INSERT INTO rate_scoped(date_ymd,site_slug,kind,actor,hits,denied)
      SELECT d,s,k,a,1,0 FROM decision WHERE blocked=''
      UNION ALL SELECT d,s,'site:'||lane,'',1,0 FROM decision WHERE blocked=''
      UNION ALL SELECT d,'',lane,'',1,0 FROM decision WHERE blocked=''
      UNION ALL SELECT e,s,k||'/'||blocked,'',0,1 FROM decision WHERE blocked<>''
    ON CONFLICT(date_ymd,site_slug,kind,actor) DO UPDATE SET
      hits=hits+excluded.hits, denied=denied+excluded.denied
    RETURNING kind,denied`,

  markLoss: `
    INSERT INTO rate_scoped(date_ymd,site_slug,kind,actor,hits,denied)
    VALUES (?,?,?,'',0,1)
    ON CONFLICT(date_ymd,site_slug,kind,actor) DO UPDATE SET denied=denied+1`,

  getReconcile: `
    SELECT date_ymd,status,stale_rejected_lines,rate_limited_lines,updated_at,
           NULL kind,0 hits,0 denied,
           EXISTS(SELECT 1 FROM rate_actors a WHERE a.date_ymd=r.date_ymd) old_writer
    FROM reconcile_daily r WHERE site_slug=? AND date_ymd BETWEEN ? AND ?
    UNION ALL
    SELECT date_ymd,NULL,0,0,NULL,kind,SUM(hits),SUM(denied),0
    FROM rate_scoped WHERE site_slug=? AND date_ymd BETWEEN ? AND ?
    GROUP BY date_ymd,kind ORDER BY date_ymd`,

  // 수신기 생존 기록 — 크론이 돌 때마다 그날(KST) 한 칸.
  // beats는 '원시 호출 수'다(진단용). 마감 판정에 쓰는 값은 아래 슬롯 표의 고유 칸 수다.
  bumpHeartbeat: `
    INSERT INTO receiver_heartbeats (date_ymd, first_seen_at, last_seen_at, beats)
    VALUES (?, ?, ?, 1)
    ON CONFLICT (date_ymd)
    DO UPDATE SET last_seen_at = excluded.last_seen_at,
                  beats = receiver_heartbeats.beats + 1`,

  // 크론 칸(UTC 0·6·12·18시 = 0~3) 하나. 같은 칸이 두 번 돌아도 1회로 센다.
  // (하루에 네 번 찍힌 '시각'이 아니라 네 '칸'이 차야 온전한 날로 본다 — 4회를 같은 시각에
  //  몰아 찍은 기록으로 complete가 되지 않게.)
  bumpHeartbeatSlot: `
    INSERT INTO receiver_heartbeat_slots (date_ymd, slot, seen_at)
    VALUES (?, ?, ?)
    ON CONFLICT (date_ymd, slot) DO UPDATE SET seen_at = excluded.seen_at`,

  // beats = 그날 채워진 고유 크론 칸 수. 마감 판정(coverageOf)이 보는 값이다.
  getHeartbeats: `
    SELECT h.date_ymd, h.first_seen_at, h.last_seen_at,
           (SELECT COUNT(*) FROM receiver_heartbeat_slots s WHERE s.date_ymd = h.date_ymd) AS beats
    FROM receiver_heartbeats h
    WHERE h.date_ymd BETWEEN ? AND ?
    ORDER BY h.date_ymd ASC`,

  // 수신기가 처음 살아난 날 — 이 날 이전은 '설치 전'이라 마감하지 않는다.
  firstHeartbeat: `SELECT MIN(date_ymd) AS first_seen FROM receiver_heartbeats`,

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

  // 하루 한도(429)로 받지 못한 줄 수 — 행위자별 (hits - limit)의 합. 한 번의 질의로 기간 전체.
  // rate_actors에는 site 열이 없어 사이트별로 가를 수 없다(계정 단위 손실로 표시한다).
  sumActorExcess: `
    SELECT date_ymd, SUM(CASE WHEN hits > ? THEN hits - ? ELSE 0 END) AS excess
    FROM rate_actors
    WHERE date_ymd BETWEEN ? AND ?
    GROUP BY date_ymd`,

  // 기간 집계와 일별 수집 증거를 **한 번의 조회**로 만든다 — (날짜·봇·목적·검증상태) 한 행.
  // 읽기 응답의 summary 총계와 evidenceDates(그날 그 사이트로 들어온 수집 건수)는 이 한 조회의
  // 같은 행 집합에서 파생된다. 두 조회로 나누면 그 사이에 저장된 첫 이벤트가 '총계 0 + complete'라는
  // 모순(confirmed_zero=true)을 만들 수 있었다 — 2026-12-11 교차 레드팀 P0(rc3).
  sumCountsByDateAndGroup: `
    SELECT date_ymd, bot_id, purpose, verification_status, SUM(count) AS count
    FROM bot_daily_counts
    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?
    GROUP BY date_ymd, bot_id, purpose, verification_status`,

  // 날짜별 수집 건수 — '이 사이트의 수집 경로가 그날 실제로 돌았다'는 사이트별 증거.
  // 하트비트(수신기 생존)만으로 그날을 complete로 올리지 않기 위해 쓴다.
  sumCountsByDate: `
    SELECT date_ymd, SUM(count) AS count
    FROM bot_daily_counts
    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?
    GROUP BY date_ymd`,

  // 마감 대상: 그날 집계가 있는 사이트 + 그날 stale 기록만 있는 사이트(둘 다 마감해야 한다).
  distinctSitesOnDate: `
    SELECT site_slug FROM bot_daily_counts WHERE date_ymd = ?
    UNION
    SELECT site_slug FROM reconcile_daily WHERE date_ymd = ?
    UNION SELECT site_slug FROM rate_scoped WHERE date_ymd=? AND site_slug<>''
      AND denied>0 AND kind NOT LIKE 'signal%' AND kind<>'legacy'`,

  deleteCountsBefore: `DELETE FROM bot_daily_counts WHERE date_ymd < ?`,
  deleteReconcileBefore: `DELETE FROM reconcile_daily WHERE date_ymd < ?`,
  deleteScopedBefore: `DELETE FROM rate_scoped WHERE date_ymd < ?`,
  deleteActorsBefore: `DELETE FROM rate_actors WHERE date_ymd < ?`,
  deleteHeartbeatsBefore: `DELETE FROM receiver_heartbeats WHERE date_ymd < ?`,
  deleteHeartbeatSlotsBefore: `DELETE FROM receiver_heartbeat_slots WHERE date_ymd < ?`,
  deleteExpiredFeedsBefore: `DELETE FROM ip_feeds WHERE expires_at IS NOT NULL AND expires_at < ?`,

  // ── 신호 장부(v0.7) — 봇 집계·마감과 섞지 않는 곁장부. 표가 없으면 이 문장들만 실패한다. ──
  pingSignals: `SELECT 1 AS ok FROM signal_daily_counts LIMIT 1`,

  bumpSignal: `
    INSERT INTO signal_daily_counts (date_ymd, site_slug, signal, count)
    VALUES (?, ?, ?, 1)
    ON CONFLICT (date_ymd, site_slug, signal)
    DO UPDATE SET count = count + 1`,

  sumSignals: `
    SELECT signal, SUM(count) AS count
    FROM signal_daily_counts
    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?
    GROUP BY signal`,

  deleteSignalsBefore: `DELETE FROM signal_daily_counts WHERE date_ymd < ?`,
};
