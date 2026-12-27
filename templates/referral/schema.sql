-- SPDX-License-Identifier: MIT
-- Separate database per public site. Never apply to the bot D1.
CREATE TABLE IF NOT EXISTS referral_daily (
  day TEXT NOT NULL CHECK(day GLOB '????-??-??'),
  kind TEXT NOT NULL CHECK(kind IN ('referrer','utm_claim','both','offered','arrival','arrival_referrer','arrival_utm_claim','arrival_both')),
  source TEXT NOT NULL CHECK(source IN ('chatgpt','claude','gemini','perplexity','none')),
  slot TEXT NOT NULL CHECK(slot IN ('none','llms','llms_full','poppy','agent','mcp')),
  hint TEXT NOT NULL CHECK(hint IN ('none','poppy','signature','both')),
  n INTEGER NOT NULL CHECK(n>0),
  PRIMARY KEY(day,kind,source,slot,hint)
) WITHOUT ROWID;
