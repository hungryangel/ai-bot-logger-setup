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
  verification_status TEXT    NOT NULL,          -- verified_bot | unverified | not_checked | not_verifiable
  count               INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date_ymd, site_slug, bot_id, purpose, verification_status)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_bot_daily_site_date
  ON bot_daily_counts (site_slug, date_ymd);

-- 날짜별 마감 대사. 그날 수집이 온전했는지(complete) 부분 누락인지(partial_missing)를 남긴다.
CREATE TABLE IF NOT EXISTS reconcile_daily (
  date_ymd             TEXT    NOT NULL,
  site_slug            TEXT    NOT NULL,
  status               TEXT    NOT NULL CHECK (status IN ('complete', 'partial_missing')),
  stale_rejected_lines INTEGER NOT NULL DEFAULT 0,  -- 오래된 타임스탬프로 버린 줄 수
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (date_ymd, site_slug)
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
