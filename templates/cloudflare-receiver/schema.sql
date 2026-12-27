-- SPDX-License-Identifier: MIT
-- velnoc-bot-logger 수신기 D1 스키마 (SQLite)
-- 적용: npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
--
-- 원칙: 원문 IP · UA 원문 · 경로 · 쿼리 문자열은 어느 표에도 들어가지 않는다.
--       저장되는 것은 '하루 × 사이트 × 봇 × 목적 × 검증상태' 집계와, 그 집계가 온전했는지의 기록뿐이다.

PRAGMA foreign_keys = ON;

-- 하루 단위 봇 방문 집계.
CREATE TABLE IF NOT EXISTS bot_daily_counts (
  date_ymd            TEXT    NOT NULL,          -- KST 기준 YYYY-MM-DD
  site_slug           TEXT    NOT NULL,          -- host에서 만든 슬러그(www 제거)
  bot_id              TEXT    NOT NULL,          -- gptbot, oai_searchbot, … 'unknown'
  purpose             TEXT    NOT NULL,          -- ai_citation | training | search_engine | excluded | unknown
  verification_status TEXT    NOT NULL,          -- verified_bot | unverified | spoofed_bot | not_checked | not_verifiable
  count               INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date_ymd, site_slug, bot_id, purpose, verification_status)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_bot_daily_site_date
  ON bot_daily_counts (site_slug, date_ymd);

-- 날짜별 마감 대사. 그날 수집이 온전했는지(status)와, 0을 확정해도 되는 근거를 남긴다.
--   complete       : 수신기가 온전히 살아 있었고(6시간 크론 4칸 = 하트비트 4) 이 사이트의 수집 경로가
--                    그날 실제로 돌았다는 증거(수집 건수 > 0)가 있으며 거절·한도초과 손실이 0
--   receiver_alive : 수신기는 온전히 살아 있었지만 이 사이트의 수집 증거가 없는 날 — 0이 아니라 '미확인'
--   partial_missing: 일부 시간 수신이 없었거나(하트비트 부족) 오래된 줄·한도 초과로 버린 줄이 있음
--   not_closed     : 그날을 닫을 근거가 없음(설치 전·수신 무음·아직 안 끝난 오늘)
-- 0을 '확정 0'으로 말하려면 complete여야 한다. not_closed·receiver_alive는 0이 아니라 '모름'이다.
-- (하트비트만으로 complete가 되지 않는다 — 2026-12-11 교차 레드팀 P0. 사이트별 주기 증거는 v1.0.)
CREATE TABLE IF NOT EXISTS reconcile_daily (
  date_ymd             TEXT    NOT NULL,
  site_slug            TEXT    NOT NULL,
  status               TEXT    NOT NULL CHECK (status IN ('complete', 'receiver_alive', 'partial_missing', 'not_closed')),
  stale_rejected_lines INTEGER NOT NULL DEFAULT 0,  -- 오래된 타임스탬프로 버린 줄 수
  rate_limited_lines   INTEGER NOT NULL DEFAULT 0,  -- 행위자 하루 한도(429)로 받지 못한 줄 수. 기존 계정 손실은 별도 표시
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (date_ymd, site_slug)
) WITHOUT ROWID;

-- 수신기 생존 기록. 크론이 돌 때마다 그날(KST) 한 칸을 올린다.
-- "그날 봇이 0건"과 "그날 수신기가 꺼져 있었다"는 다른 사건이다 — 이 표가 그 둘을 가른다.
-- 첫 하트비트 날짜 이전은 설치 전이라 닫지 않는다.
-- beats는 원시 호출 수(진단용)다. 마감 판정은 아래 슬롯 표의 고유 칸 수를 쓴다.
CREATE TABLE IF NOT EXISTS receiver_heartbeats (
  date_ymd      TEXT    PRIMARY KEY,
  first_seen_at TEXT    NOT NULL,
  last_seen_at  TEXT    NOT NULL,
  beats         INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- 크론 칸 하나 = 한 행. 6시간 크론이면 UTC 0·6·12·18시가 칸 0·1·2·3이다.
-- 같은 칸에서 크론이 두 번 돌아도(수동 실행·재시도) 1회로 센다 — 같은 시각에 몰아 찍은
-- 하트비트 4개가 '온전한 하루'로 승격되지 않게 하려는 것이다(2026-12-11 교차 레드팀 P0).
CREATE TABLE IF NOT EXISTS receiver_heartbeat_slots (
  date_ymd TEXT    NOT NULL,
  slot     INTEGER NOT NULL,
  seen_at  TEXT    NOT NULL,
  PRIMARY KEY (date_ymd, slot)
) WITHOUT ROWID;

-- 공식 IP 피드. 24시간마다 크론이 갱신한다(expires_at이 NULL이면 정적 스냅샷 = 만료 없음).
CREATE TABLE IF NOT EXISTS ip_feeds (
  provider    TEXT PRIMARY KEY,   -- openai-gptbot, google-common-crawlers, naver-yeti …
  cidrs_json  TEXT NOT NULL,      -- ["20.171.206.0/24", …]
  fetched_at  TEXT NOT NULL,
  expires_at  TEXT,               -- ISO8601. NULL = 정적
  source      TEXT NOT NULL DEFAULT 'remote'  -- remote | static
) WITHOUT ROWID;

-- 행위자별 하루 요청 수. actor_hmac은 '일별 솔트 + IP'의 HMAC이라 날짜가 바뀌면 다른 값이 된다.
-- 92일 보관 후 삭제하면 그날의 IP 연결고리는 복원할 수 없다.
CREATE TABLE IF NOT EXISTS rate_actors (
  date_ymd   TEXT    NOT NULL,
  actor_hmac TEXT    NOT NULL,
  hits       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date_ymd, actor_hmac)
) WITHOUT ROWID;

-- 신호 장부(v0.7) — 봇 집계와 섞지 않는 곁장부.
-- AI 전용 선언 파일 호출(ai_manifest_fetch), 서명 헤더 감지(web_bot_auth_seen), Poppy 헤더 감지
-- (poppy_header_seen, 기본 꺼짐), not_checked 사유(verification_incomplete)의 일별 건수만 담는다.
-- signal은 코드에 박힌 이름표다(예: ai_manifest_fetch:llms_txt:undeclared_ua). 경로·헤더 값은 들어가지 않는다.
-- 이 표는 일 마감·확정 0의 근거가 아니다. 표가 없어도 수집과 조회는 그대로 돈다(신호만 '미측정').
-- 이미 운영 중인 DB에는 이 파일을 한 번 더 적용하면 된다(IF NOT EXISTS라 기존 표는 그대로다).
CREATE TABLE IF NOT EXISTS signal_daily_counts (
  date_ymd  TEXT    NOT NULL,
  site_slug TEXT    NOT NULL,
  signal    TEXT    NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date_ymd, site_slug, signal)
) WITHOUT ROWID;

-- v0.7.1 additive migration. Keep v1 account counters for retention and rollback.
CREATE TABLE IF NOT EXISTS rate_migrations (
  version TEXT PRIMARY KEY, applied_kst TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_scoped (
  date_ymd TEXT NOT NULL, site_slug TEXT NOT NULL, kind TEXT NOT NULL,
  actor TEXT NOT NULL, hits INTEGER NOT NULL, denied INTEGER NOT NULL,
  PRIMARY KEY (date_ymd, site_slug, kind, actor)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rate_site_window ON rate_scoped(site_slug,date_ymd,kind);

-- Freeze the old account-level labels once, without recomputing or distributing them.
INSERT OR IGNORE INTO rate_scoped(date_ymd,site_slug,kind,actor,hits,denied)
SELECT date_ymd,site_slug,'legacy','',0,rate_limited_lines FROM reconcile_daily
WHERE rate_limited_lines>0 AND NOT EXISTS (SELECT 1 FROM rate_migrations WHERE version='0.7.1');
INSERT OR IGNORE INTO rate_migrations VALUES ('0.7.1',datetime('now','+9 hours'));

-- A downgraded cron must not overwrite an indeterminate closed day.
-- Both write paths are guarded: UPDATE (a closing row already exists, incl. ON CONFLICT DO UPDATE)
-- and INSERT (no closing row yet — the new receiver recorded the loss only in rate_scoped).
-- These guard stored rows only. The v0.7.0 read API recomputes status and never reads rate_scoped,
-- so a raw v0.7.0 rollback is forbidden; roll back only via rollback/v070-compat.mjs.
CREATE TRIGGER IF NOT EXISTS guard_incomplete_insert
BEFORE INSERT ON reconcile_daily
WHEN NEW.status='complete' AND EXISTS (
  SELECT 1 FROM rate_scoped WHERE date_ymd=NEW.date_ymd AND site_slug=NEW.site_slug
  AND denied>0 AND kind NOT LIKE 'signal%'
)
BEGIN
  SELECT RAISE(ABORT,'scoped_loss_requires_new_receiver');
END;

CREATE TRIGGER IF NOT EXISTS guard_incomplete_close
BEFORE UPDATE OF status ON reconcile_daily
WHEN NEW.status='complete' AND EXISTS (
  SELECT 1 FROM rate_scoped WHERE date_ymd=NEW.date_ymd AND site_slug=NEW.site_slug
  AND denied>0 AND kind NOT LIKE 'signal%'
)
BEGIN
  SELECT RAISE(ABORT,'scoped_loss_requires_new_receiver');
END;
