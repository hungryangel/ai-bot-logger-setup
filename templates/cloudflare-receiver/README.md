# Cloudflare 수신기 — 무료 24시간 봇 출입 기록소 (Worker + D1 + 6시간 크론)

AI 봇 출입 감지기의 **수신기·DB·정리 크론**을 통째로 담은 템플릿이다.
맥북이나 상시 켜 둔 서버 없이, Cloudflare 무료 플랜에서 24시간 돈다. 설치비 0원.

```text
   수집기(Worker·Drain·nginx)                이 템플릿(Cloudflare)
   ──────────────────────  POST /api/ingest  ───────────────────────────
   x-bot-logger-secret  ───────────────────▶ ① 시크릿 검증(틀리면 401)
   velnoc.bot_event.v1  ───────────────────▶ ② 16KB 상한·스키마 검증
                                              ③ IP를 공식 대역과 대조
                                              ④ 하루 단위로만 집계 저장(D1)
                                              ⑤ 6시간마다 피드 갱신·마감 대사·92일 정리
   대시보드·리포트      ◀── GET /v1/sites/:slug/bot-activity (Bearer)
```

## 1분 배포

```sh
cd templates/cloudflare-receiver
npx wrangler login                                   # 브라우저에서 1회
npx wrangler d1 create velnoc-bot-logger             # 출력된 database_id를 wrangler.toml에 붙여 넣는다
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
openssl rand -hex 32                                 # 수집 시크릿 (화면에 남기지 않는다)
npx wrangler secret put INGEST_SECRET                # 위에서 만든 값
npx wrangler secret put READ_API_TOKEN               # 조회 토큰 (openssl rand -hex 32 하나 더)
npx wrangler deploy
```

배포 주소가 `https://velnoc-bot-logger.<계정>.workers.dev`로 나온다. 바로 네 줄로 확인한다.

```sh
BASE=https://velnoc-bot-logger.<계정>.workers.dev
curl -sS $BASE/health                                             # {"ok":true,...} 200
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' -d '{}' $BASE/api/ingest    # 401  ← 문이 잠겼는가
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' -H "x-bot-logger-secret: $INGEST_SECRET" \
  -d '{"schema":"velnoc.bot_event.v1","ts":"2026-12-10T00:00:00Z","host":"example.com","ua":"GPTBot/1.2","ip":"20.171.206.14","self_test":true}' \
  $BASE/api/ingest                                                # 200 qa_test (집계 제외)
curl -sS -H "authorization: Bearer $READ_API_TOKEN" \
  "$BASE/v1/sites/example-com/bot-activity?days=1" | head -c 400   # 200 / schema_version 1.0
```

**401이 첫 줄에서 나오지 않으면 설치를 멈춘다.** 인증 없는 수집 엔드포인트는 누구나 로그를 심고 저장소를 채울 수 있는 문이다.

### 첫 6시간은 `not_checked`가 정상이다

IP 피드는 **크론이 처음 돌 때** 채워진다(최대 6시간). 그 전까지 방문은 **세지만 검증은 못 한 상태(`not_checked`)** 로 남는다 — 없는 대역을 추정해서 `verified_bot`이라고 말하지 않는다.
바로 채우고 싶으면 로컬에서 같은 로직을 즉시 돌려볼 수 있다(로컬 D1에만 쓰인다).

```sh
npx wrangler d1 execute velnoc-bot-logger --local --file=./schema.sql
npx wrangler dev --test-scheduled --local --ip 127.0.0.1
# 다른 창에서
curl "http://127.0.0.1:8787/__scheduled?cron=0+*/6+*+*+*"
```

## 엔드포인트

| 경로 | 인증 | 하는 일 |
| --- | --- | --- |
| `POST /api/ingest` (`/ingest` 별칭) | `x-bot-logger-secret` | 이벤트 1건 수집. 틀리면 **401**, 16KB 초과 **413**, 스키마 불일치 **400**, 오래된 타임스탬프 **202 + stale 기록** |
| `GET /v1/sites/:slug/bot-activity?days=7&date=YYYY-MM-DD` | `Authorization: Bearer` (또는 `PUBLIC_READ_SITES`에 적은 slug) | 목적별 집계. 토큰 없으면 **401**, 틀리면 **403**. 공개 목록에 적힌 slug만 토큰 없이 200 이고, 그 문은 **최근 7일 고정 창**만 돌려주고(쿼리 무시), IP당 분당 `PUBLIC_READ_RATE_LIMIT`(기본 20, IPv6는 /64)를 넘으면 **429 + `Retry-After`** |
| `OPTIONS /v1/sites/:slug/bot-activity` | 없음(CORS preflight) | `READ_CORS_ORIGINS`에 있는 출처만 **204**. 허용 밖은 403 |
| `GET /health` | 없음 | `{ok, version, db}` — 시크릿·데이터 없음 |
| 크론 `0 */6 * * *` | — | 피드 갱신 → 어제 마감 대사 → 92일 정리 |

### 수집 요청 (수집기가 보내는 것)

```json
{
  "schema": "velnoc.bot_event.v1",
  "ts": "2026-12-10T01:20:00.000Z",
  "source": "cloudflare-worker",
  "host": "www.example.com",
  "path": "/pricing?utm=blog",
  "method": "GET",
  "status": 200,
  "ua": "OAI-SearchBot/1.0 (+https://openai.com/searchbot)",
  "ip": "104.210.140.130",
  "self_test": false
}
```

보내는 쪽 스니펫은 `../../references/guides.md` §3-2(Worker)·§3-3(인증). `path`는 **보내도 저장되지 않는다**(아래 개인정보).

### 조회 응답 (요지)

```json
{
  "schema_version": "1.0",
  "site": "example-com",
  "window": { "days": 7, "start": "2026-12-04", "end": "2026-12-10", "timezone": "Asia/Seoul", "fixed": false, "closed_until": "2026-12-09", "closed_days": 6, "includes_open_day": true },
  "purpose_separation": { "sum_across_purposes": false, "headline": "ai_citation" },
  "summary": {
    "ai_citation":  { "total": 4, "verified_bot": 3, "unverified": 1, "not_checked": 0, "not_verifiable": 0, "by_bot": { "oai_searchbot": 3, "perplexitybot": 1 } },
    "training":     { "total": 9, "verified_bot": 7, "unverified": 2, "not_checked": 0, "not_verifiable": 0, "by_bot": { "gptbot": 9 } },
    "search_engine": { "total": 2, "...": "..." },
    "excluded":     { "total": 0, "...": "..." },
    "unknown":      { "total": 0, "...": "..." }
  },
  "feed_status": "fresh",
  "feeds": [ { "provider": "openai-gptbot", "state": "fresh", "source": "remote", "as_of": null, "prefixes": 18, "expires_at": "2026-12-10T07:00:00.000Z" } ],
  "reconcile_status": "complete",
  "window_closed": true,
  "confirmed_zero": false,
  "confirmed_zero_reason": "counts_present",
  "reconcile_days": { "complete": 6, "receiver_alive": 0, "partial_missing": 0, "not_closed": 1, "target": 6 },
  "reconcile": [ { "date": "2026-12-09", "status": "complete", "reason": "closed", "coverage": "full", "beats": 4, "site_collection_evidence": true, "stale_rejected_lines": 0, "rate_limited_lines": 0 }, { "date": "2026-12-10", "status": "not_closed", "reason": "day_open", "coverage": "none", "beats": 0, "site_collection_evidence": false, "stale_rejected_lines": 0, "rate_limited_lines": 0 } ],
  "stale_rejected_attempt_lines": 0,
  "rate_limited_lines": 0
}
```

- **`summary`에 합계 필드는 없다.** 인용용과 학습용을 더한 `total`을 응답에 넣지 않는 것이 이 템플릿의 규칙이다(합산은 뜻이 없다).
- `feed_status`가 `stale_not_checked`이면 검증을 못 한 상태다. `unverified`(대역 밖)와 다른 뜻이다.
- **`reconcile_status`는 네 값이다** — `complete`(수신기가 온전히 살아 있었고 **그 사이트의 수집 증거가 그날 있고** 버린 줄이 0) / `receiver_alive`(수신기는 살았지만 그 사이트의 수집 증거가 없는 날 — 0이 아니라 **미확인**) / `partial_missing`(일부 시간 무음이거나 버린 줄이 있음) / `not_closed`(닫을 근거가 없음: 설치 전·크론 누락·아직 안 끝난 오늘). **`complete`인 날의 0만 확정 0**이다. `reconcile_days`가 날짜별 집계, `reconcile[]`가 날짜별 근거(`reason`·`coverage`·`beats`·`site_collection_evidence`)다.
- **하트비트만으로는 complete가 아니다**(2026-12-11 교차 레드팀 P0). `beats`는 그날 채워진 6시간 크론 **칸**(UTC 0·6·12·18시 — 같은 칸에 몰아 찍은 호출은 1회) 수이고, 그 위에 **그 사이트로 들어온 수집 건수**가 있어야 `complete`다. 사이트별 주기 증거(수집기 하트비트 표)는 v1.0 과제이며, 그 전까지 수집이 0건인 날은 `receiver_alive`로 남는다.
- `window_closed`는 **창의 지난 날이 전부 `complete`**인지다(partial·receiver_alive는 닫힘이 아니다). `confirmed_zero`는 그 기간 총계가 0인지, `confirmed_zero_reason`은 왜 아닌지(`counts_present`·`day_not_closed`·`partial_missing`·`no_site_collection_evidence`·`no_closed_day`·`verified`)다. 오늘은 아직 끝나지 않은 날이라 창 판정에서 빼고 `reconcile[]`에만 `day_open`으로 남긴다(`window.closed_until`이 판정이 본 마지막 날). **`window.closed_days`는 판정 대상 지난 날 수**이고 `reconcile_days.target`과 같은 값이다 — 창 `days`와 다르다(위 예: `days` 7, 오늘 제외 `closed_days` 6, `reconcile_days.not_closed` 1).
- `rate_limited_lines`는 행위자 하루 한도(429)로 받지 못한 줄 수다. `rate_actors`에 사이트 열이 없어 **사이트별로 가르지 못한다**(계정 단위 손실).

## 검증 상태 네 가지

| 상태 | 뜻 | 이렇게 판정한다 |
| --- | --- | --- |
| `verified_bot` | 신고한 봇의 공식 대역 안에 있다 | 24시간 안에 갱신된 피드에 IP가 포함 |
| `unverified` | 대역 밖이다 | 피드는 있는데 IP가 없다 |
| `not_checked` | 검증하지 못했다 | 피드가 없거나 신뢰기한(원격 24시간·정적 14일)을 넘겼거나 IP가 없다 |
| `not_verifiable` | 공개 정본이 없어 검증할 수 없다 | ClaudeBot·Meta·cohere·AI2Bot·Mistral 등 |

`not_checked`·`not_verifiable`을 `unverified`로 뭉개지 않는다. 셋은 다른 사실이고, 뭉개면 "막혔다"는 잘못된 결론이 나온다.

## 피드 (6시간마다 갱신, 24시간 유효)

| provider | 출처 | 비고 |
| --- | --- | --- |
| `openai-gptbot` · `openai-searchbot` · `openai-chatgpt-user` | openai.com/*.json | 봇별 |
| `perplexity-perplexitybot` · `perplexity-perplexity-user` | perplexity.ai/*.json | 봇별 |
| `google-common-crawlers` | developers.google.com/static/crawling/ipranges/common-crawlers.json | **`goog.json` 대신 이 목록** — goog.json은 GCP 전체 대역이라 아무 클라우드 서버나 'Googlebot 검증됨'이 된다 |
| `bing-bingbot` | bing.com/toolbox/bingbot.json | 봇별 |
| `naver-yeti` | searchadvisor.naver.com/doc/naverbot.json | 봇별. **원격이 정본**이고, 코드 내 스냅샷(36개)은 원격이 실패하고 저장된 원격본도 만료됐을 때만 쓰는 대체본이다 |

- 원격 조회가 실패하면 **기존 피드를 지우지 않는다.** 24시간이 지나면 읽기 쪽이 `not_checked`로 내린다(추측 금지). 네이버 Yeti만 예외로, 원격본이 만료되면 신뢰기한 안의 코드 내 스냅샷으로 내려앉는다.
- 갱신 시각은 `fetched_at`, 만료는 `expires_at`(원격 +24h).
- **대체 스냅샷도 만료가 있다**: `as_of`(원격 정본과 대조한 날) + 14일(`STATIC_FEED_TRUST_HOURS`). 크론이 돌아도 이 기한을 늘리지 않는다 — 늘리면 영원히 `fresh`가 되어 오래된 목록으로 '검증됨'을 만들게 된다. 응답의 `feeds[]`에 `source: "static"`과 `as_of`를 함께 내보내 화면이 그 사실을 표시한다.

## 저장하는 것 / 저장하지 않는 것

| 저장 | 저장하지 않음 |
| --- | --- |
| 하루 × 사이트 × 봇 × 목적 × 검증상태 **건수** | IP 원문 |
| 날짜별 마감 대사(complete/receiver_alive/partial_missing/not_closed, stale·한도초과 수) | UA 원문 |
| 수신기 생존 기록(날짜별 크론 하트비트 **칸** — 같은 시각의 중복 호출은 1칸) | 원문 IP와 연결되는 값 |
| IP 피드 CIDR 목록 | 경로·쿼리 문자열 |
| `일별 솔트 + IP`의 HMAC(레이트 리밋용, 32자) | 리퍼러·쿠키·본문 |

- 92일이 지나면 집계·대사·행위자 HMAC을 지운다. HMAC은 날짜가 키에 들어가므로 그날이 지나면 같은 IP와 다시 연결되지 않는다.
- 원문 IP를 안 남기면 **역DNS(rDNS)·ASN 검증은 못 한다.** 남은 검증 수단은 IP 대역 대조 하나이고, 그게 이 템플릿이 하는 일이다.
- 경로를 저장하지 않으므로 **페이지별 커버리지 갭(`check_access.sh --seen`)** 은 이 수신기만으로는 못 낸다. 필요한 사람은 `bot_daily_counts` 옆에 경로 해시 표를 따로 두고 같은 원칙(원문 대신 해시)으로 확장한다.

## 설정

시크릿(`wrangler secret put`) — `wrangler.toml`에 쓰지 않는다.

| 이름 | 필수 | 쓰임 |
| --- | --- | --- |
| `INGEST_SECRET` | ✅ | 수집기와 공유. 없으면 수집이 **503(닫힘)** |
| `READ_API_TOKEN` | ✅ | 조회 Bearer. 없으면 조회가 **503(닫힘)** |
| `RATE_SALT` | 선택 | 행위자 HMAC 솔트. 없으면 `INGEST_SECRET`에서 파생 |

공개 변수(`[vars]`) — 비밀이 아니다.

| 이름 | 기본값 | 뜻 |
| --- | --- | --- |
| `SITES` | 없음 | `example-com,velnoc-com` — 트래픽이 없어도 매일 마감 기록을 남길 사이트 |
| `RATE_LIMIT_PER_DAY` | `2000` | 같은 행위자(일별 HMAC)의 하루 허용 요청. 넘으면 429(그 초과분은 마감에 `rate_limited_lines`로 적힌다) |
| `MAX_EVENT_AGE_SECONDS` | `3600` | 이보다 오래된 타임스탬프는 집계 대신 stale로 기록 |
| `SITE_SLUG_MAP` | 없음 | `{"velnoc.com":"velnoc"}` — host→slug를 명시로 고정 |
| `READ_CORS_ORIGINS` | 없음(꺼짐) | 모니터링 미니앱을 브라우저에서 열 때 그 페이지의 출처를 콤마로. 정확히 일치하는 출처만 허용하고 `*`는 받지 않는다. 꺼져 있으면 CORS 헤더가 붙지 않아 브라우저는 읽지 못한다(서버끼리는 그대로 동작) |
| `PUBLIC_READ_SITES` | 없음(꺼짐) | `velnoc-com` 처럼 **토큰 없이 집계를 공개할 slug** 목록(콤마). 여기 적힌 사이트의 `/bot-activity`만 토큰 없이 200이고, 다른 slug는 그대로 401, 틀린 토큰은 403. 저장되는 것이 집계뿐이라 원문 IP·UA·경로는 이 문이 열려도 나가지 않는다. 수집(POST) 문과는 무관하다 — 이 설정을 켜도 시크릿 없는 POST는 401이다. `velnoc-com`을 적었을 때 `velnoc`·`com`은 열리지 않는다(정확히 같은 slug만). |
| `PUBLIC_READ_RATE_LIMIT` | `20` | 토큰 없이 열린 공개 읽기의 **분당** 허용 요청 수(클라이언트 IP 기준, IPv6는 /64 단위로 묶는다). 넘으면 **429 + `Retry-After`**. 토큰을 실은 조회는 세지 않는다. `0`·`off`면 끈다 |
| `PUBLIC_READ_CACHE_SECONDS` | `60` | 허용된 무인증 **200만** Cloudflare `caches.default`에 담는 시간. Bearer·오류는 캐시하지 않는다. `0`·`off`면 끈다. **이 캐시는 데이터센터별**이라 전역 상한이 아니다 |
| `EXPECTED_CRON_BEATS_PER_DAY` | `4` | 6시간 크론이 하루에 채우는 **칸** 수(UTC 0·6·12·18시). 그날 칸이 이 수에 못 미치면 `partial_missing(heartbeat_gap)`. 같은 칸에 몰아 찍은 호출은 1칸으로 센다 |

- 공개 읽기는 `days`·`date`를 받지 않고 **최근 7일 고정 창**만 돌려준다(`window.fixed: true`). 요청마다 D1 읽기 양이 달라지면 한 IP가 무료 읽기 한도를 태울 수 있다. 잘못된 값(소수 `days`·미래 `date`·잘못된 달력 날짜)은 무시하지 않고 **400**이다.
- **무료 한도는 계정 단위**다. 사이트 전체 라우트에 수집기를 건 계정에서 공개 읽기를 켜면 수집까지 멈출 수 있다. 같은 무료 계정에서는 켜지 말고, 필요하면 수신기를 **다른 무료 계정**에 두거나 정적 스냅샷을 내주는 화면을 쓴다. 수집기 라우트는 **fail open**으로 두어 한도를 넘어도 사이트는 뜨게 한다(그날은 마감이 `partial_missing`/`not_closed`로 남는다).

## 크론이 하는 일 (6시간마다)

1. **생존 기록** — 오늘(KST) 날짜에 하트비트를 하나 올린다. 6시간 크론 **칸**(UTC 0·6·12·18시)마다 하나씩 세고, 하루 4칸이 다 찬 날만 '온전히 살아 있던 날' 후보다(같은 시각에 몰아 찍은 호출은 1칸).
2. **피드 갱신** — 원격 8개(네이버 Yeti 포함). 실패는 결과에 남기고 기존 피드를 유지한다. Yeti는 원격이 실패하면 코드 내 스냅샷을 대체본으로 쓴다.
3. **마감 대사(최근 8일)** — 오늘을 뺀 날짜들을 사이트마다 다시 계산한다(크론이 놓친 날도 다음 실행에서 메워진다). 상태 규칙:
   - 오늘·미래 → `not_closed(day_open)`
   - 버린 줄(오래된/한도 초과)이 있으면 → `partial_missing(stale_rejected·rate_limited)`
   - 하트비트 칸이 없으면 → `not_closed(no_receiver_evidence)` — **0이 아니라 모름**
   - 하트비트 칸이 4개 미만 → `partial_missing(heartbeat_gap)`
   - 칸은 다 찼는데 그 사이트의 수집 건수가 0 → `receiver_alive(no_site_collection_evidence)` — 수신기 생존은 사이트 수집의 증거가 아니다
   - 그 외(수집 증거 있고 손실 0) → `complete`
4. **92일 정리** — 집계·대사·행위자·하트비트에서 경계일 이전 행 삭제, 만료된 지 7일 넘은 피드 삭제.

## 기존에 배포한 D1을 올리기 (v0.5.2)

`schema.sql`은 `CREATE TABLE IF NOT EXISTS`라 이미 있는 표를 바꾸지 않는다. 아래 표·상태값·열이 필요하다. 한 번만 실행한다(백업 권장: `npx wrangler d1 export velnoc-bot-logger --output=backup.sql --remote`).

```sql
-- 1) 대사 표: status에 'receiver_alive' 추가 + rate_limited_lines 열 없으면 추가 (SQLite는 CHECK를 바꾸려면 표를 다시 만든다)
ALTER TABLE reconcile_daily RENAME TO reconcile_daily_old;
CREATE TABLE reconcile_daily (
  date_ymd             TEXT    NOT NULL,
  site_slug            TEXT    NOT NULL,
  status               TEXT    NOT NULL CHECK (status IN ('complete', 'receiver_alive', 'partial_missing', 'not_closed')),
  stale_rejected_lines INTEGER NOT NULL DEFAULT 0,
  rate_limited_lines   INTEGER NOT NULL DEFAULT 0,
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (date_ymd, site_slug)
) WITHOUT ROWID;
INSERT INTO reconcile_daily (date_ymd, site_slug, status, stale_rejected_lines, rate_limited_lines, updated_at)
  SELECT date_ymd, site_slug,
         CASE WHEN status IN ('complete', 'partial_missing', 'receiver_alive', 'not_closed') THEN status ELSE 'partial_missing' END,
         stale_rejected_lines, 0, updated_at
  FROM reconcile_daily_old;
DROP TABLE reconcile_daily_old;

-- 2) 수신기 생존 기록 (v0.5.1 → v0.5.2 때 이미 만들었다면 건너뛴다)
CREATE TABLE IF NOT EXISTS receiver_heartbeats (
  date_ymd      TEXT    PRIMARY KEY,
  first_seen_at TEXT    NOT NULL,
  last_seen_at  TEXT    NOT NULL,
  beats         INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- 3) 크론 '칸' 표 — 같은 시각에 몰아 찍은 하트비트가 한 칸으로 세지게 하는 근거
CREATE TABLE IF NOT EXISTS receiver_heartbeat_slots (
  date_ymd TEXT    NOT NULL,
  slot     INTEGER NOT NULL,
  seen_at  TEXT    NOT NULL,
  PRIMARY KEY (date_ymd, slot)
) WITHOUT ROWID;
```

올린 뒤 첫 크론부터 칸이 쌓인다. **그 이전 날짜는 칸 기록이 없어 `not_closed`로 남는다** — 그날의 0을 확정 0으로 읽지 않는다. 올린 뒤에는 하트비트만으로 `complete`가 되지 않으므로, 수집이 0건인 날은 `receiver_alive`(미확인)로 표시된다. 이전에 `expires_at = NULL`로 저장된 정적 피드는 다음 크론이 `as_of + 14일` 만료로 다시 쓴다. (열이 `rate_limited_lines`·`receiver_heartbeats` 없는 v0.5.1 DB도 이 한 번으로 올라간다. 한도 초과 손실 수는 버려지고 다음 크론이 `rate_actors`에서 다시 계산한다.)

## 비용 (2026-12-10 문서 확인)

| 항목 | 무료 한도 | 이 템플릿의 사용량 |
| --- | --- | --- |
| Workers 요청 | 100,000/일 | 수집 1건 = 1요청 (+봇이 아닌 요청은 Worker 라우트에 걸리면 계산됨) |
| D1 rows written | 100,000/일 | 수집 1건 ≈ 2행(행위자 + 집계) → **약 5만 건/일** |
| D1 rows read | 5,000,000/일 | 수집 1건 ≈ 9행(피드 8 + 행위자 1) → 5만 건에서 45만 |
| D1 저장 | 5 GB | 하루 18봇 × 5상태 × 사이트 수 행 수준 — 수년치도 MB 단위 |

봇 방문은 하루 수백~수천 건 규모라 한도에 닿지 않는다. 넘기면 Workers Paid($5/월)로 올리거나 `RATE_LIMIT_PER_DAY`를 낮춘다.

**공개 읽기를 켜면 위 표에 항목이 하나 더 붙는다.** 공개 조회 1회는 D1 읽기 4질의(집계·대사·하트비트·피드)를 쓰고, Workers 요청도 1건 센다. 60초 데이터센터 캐시가 같은 곳의 반복 조회를 줄이지만 **전역 상한은 아니다** — 다른 데이터센터에서 들어오면 다시 읽는다. 예산은 `캐시 미스 수 × 조회당 4질의의 실측 rows_read 합 (Workers 요청 수는 별도)`으로 계산하고, 계정 분리·끄기·정적 스냅샷을 먼저 검토한다. 이 항목은 실측 전에는 '가능성'으로만 말한다.

## 시험

```sh
npm test        # node --test (외부 의존 0, 네트워크 0)
```

- 도구 요건: **Node 22.5 이상** (검증: **Node 24.24.0 LTS**). `test/sqlite.parity.test.mjs`는 `node:sqlite`를 쓰므로 22.5 미만에서는 그 파일만 skip된다(95 → 86). `package.json`의 `engines`와 같은 값이다.

| 파일 | 무엇을 보나 | 결과 (2026-12-11, Node 24.24.0) |
| --- | --- | --- |
| `test/receiver.test.mjs` | 인증·413·스키마·개인정보 미저장·self_test 격리·검증 4상태·정적 피드 신뢰기한·stale·한도 손실 계수·`not_closed`/`receiver_alive`/`confirmed_zero` 규칙표·조회 중 수집 경합(확정 0 금지)·읽기 질의 4회 고정·창 파라미터 400·`%E0` 400·공개 읽기 고정 창·캐시·IPv6 /64·CORS·크론 마감/정리·CIDR/슬러그/봇 분류·레지스트리 산출값 | **76/76** |
| `test/sqlite.parity.test.mjs` | **진짜 SQLite**(`node:sqlite`)에 `schema.sql`과 `src/sql.mjs`를 그대로 먹여 같은 시나리오를 재확인 (CHECK 제약·UNION·ON CONFLICT·하트비트 **칸**·사이트 수집 증거·정리) | **9/9** (Node < 22.5에서는 skip) |
| `test/contract.test.mjs` | 문서↔코드 계약 — 수집기 정규식이 판정 25종 UA 토큰을 전부 잡는지, TSV·bot-purposes.json 목적이 레지스트리와 같은지, 최소 구현 예제가 `x-bot-logger-secret`을 보내는지, Vector 예제가 계약 형식인지, 문서의 예제 몸통이 실제로 202로 집계되는지, www_only 표기 | **10/10** |

- `test/helpers/memory-d1.mjs`는 D1 API를 흉내 내는 메모리 DB다. `src/sql.mjs`에 없는 문장이 들어오면 **던진다** — 문장이 바뀌면 시험이 먼저 깨진다.
- 픽스처(`test/fixtures/`)는 2026-12-10에 내려받은 실제 응답을 잘라 둔 것이다. 네트워크 없이 돈다.
- 실제 런타임 확인(2026-12-10, wrangler 4.172.1 / workerd 로컬): `/health` 200 · 시크릿 없는 POST 401 · `self_test` 200 `qa_test` · 20KB 본문 413 · 크론이 8개 피드 적재(Google 317·ChatGPT-User 366·Yeti 36) · 읽기 200 `Cache-Control: private, no-store` · 크론 뒤 같은 IP가 `verified_bot`.

## 모니터링 미니앱이 이 수신기를 읽을 때

`templates/mini-app/bot-monitor.html`(상위 폴더)은 브라우저에서 이 API를 직접 읽는 한 장짜리 화면이다.
브라우저는 `Authorization` 헤더 때문에 preflight를 먼저 보내므로 두 가지가 필요하다.

1. **출처 허용** — `READ_CORS_ORIGINS`에 그 페이지가 열리는 출처를 넣는다(`https://velnoc.com` 처럼 scheme+host, 끝 슬래시 없이). 콤마로 여럿. `*`는 받지 않는다 — 아무 사이트나 토큰을 실어 읽을 수 있게 만들면 토큰의 뜻이 사라진다.
2. **토큰은 페이지에서 입력** — HTML에 `READ_API_TOKEN`을 심지 않는다. 심으면 그 파일을 받은 누구나 읽는다.

```sh
npx wrangler secret put READ_API_TOKEN          # 이미 넣었다면 그대로
# wrangler.toml [vars] 에 추가
# READ_CORS_ORIGINS = "https://velnoc.com"
npx wrangler deploy
```

꺼 두면(기본) 서버·스크립트(`curl`)는 그대로 읽고 브라우저만 막힌다. READ 전용이라 CORS가 열려도 데이터가 바뀌지 않는다.

### 공개 읽기 — 토큰을 채팅·파일에 넘기지 않고 연결하기

공개 페이지(누구나 열 수 있는 데모·랜딩)에 실측 화면을 띄우려면 토큰을 페이지에 심을 수 없다(심으면 파일을 받은 누구나 읽는다). 대신 **읽기만 공개**하는 슬러그를 정한다.

```toml
# wrangler.toml [vars]
PUBLIC_READ_SITES = "velnoc-com"          # 이 슬러그의 집계만 토큰 없이 읽힌다
READ_CORS_ORIGINS = "https://velnoc.com"  # 그 페이지가 열리는 출처
```

```sh
npx wrangler deploy
BASE=https://velnoc-bot-logger.<계정>.workers.dev
curl -sS -o /dev/null -w 'public %{http_code}\n' "$BASE/v1/sites/velnoc-com/bot-activity?days=1"      # 200
curl -sS -o /dev/null -w 'other  %{http_code}\n' "$BASE/v1/sites/other-site/bot-activity?days=1"      # 401
```

- 열리는 것은 **목록에 적은 slug의 집계뿐**이다. 다른 사이트는 그대로 401, 틀린 토큰은 403(조용히 넘기지 않는다). `velnoc-com`을 적었을 때 `velnoc`·`com`은 열리지 않는다 — 목록은 문자열 부분 일치가 아니라 **정확히 같은 slug**만 통과시킨다.
- 공개 문에는 **IP당 분당 20회**(`PUBLIC_READ_RATE_LIMIT`, IPv6는 /64 단위) 제한이 붙는다. 넘으면 `429` + `Retry-After`(초)를 돌려주고 `x-ratelimit-limit`·`x-ratelimit-remaining`·`x-ratelimit-reset` 헤더로 남은 몫을 알려 준다. 토큰을 실은 조회는 이 한도를 쓰지 않는다.
- 이 카운터는 Worker 인스턴스 메모리에 산다. D1에 쓰지 않는 대신(읽기만으로 무료 쓰기 한도를 태우지 않으려고) **전 세계 합산 한도는 아니다** — 인스턴스마다 따로 센다. 한 사람이 한도를 넘겨도 D1이 반복 조회로 긁히지 않게 하는 것이 목적이다.
- 수집 문(`POST /api/ingest`)은 그대로 `x-bot-logger-secret`이 필요하다. 이 설정으로 열리지 않는다.
- 공개 범위는 이미 집계뿐이다(원문 IP·UA·경로는 저장하지 않는다). 그래도 "이 숫자를 공개한다"는 결정이므로 기본값은 꺼 둔다.
- 쓰는 순서: ① 수신기에 위 두 줄을 넣고 배포 → ② 모니터링 화면을 열어 주소·slug를 입력하고 **Public read address**를 체크 → ③ `Live (velnoc.com)`으로 전환. 토큰은 어디에도 남지 않는다.
- 실측 숫자는 수신기가 답한 값만 보여 준다. 공개 전에 `?days=7` 응답을 사람이 한 번 읽어 보는 것이 마지막 확인이다.

## 원복

```sh
npx wrangler delete                        # Worker 삭제 (수집은 즉시 끊긴다)
npx wrangler d1 delete velnoc-bot-logger   # DB 삭제 — 되돌릴 수 없다
```

수집기를 먼저 멈추고(수집기가 401을 받아도 사이트는 정상이다) Worker를 지운다.

## 파일

| 경로 | 무엇 |
| --- | --- |
| `wrangler.toml` | Worker·D1 바인딩·크론(`0 */6 * * *`)·시크릿 안내 |
| `schema.sql` | D1 표 6개(`bot_daily_counts`·`reconcile_daily`·`receiver_heartbeats`·`receiver_heartbeat_slots`·`ip_feeds`·`rate_actors`) |
| `src/index.js` | Worker 엔트리(껍데기) — `fetch`·`scheduled` |
| `src/app.mjs` | 핸들러 본체(순수 모듈). `now`·`fetchImpl` 주입으로 시험 가능 |
| `src/ip.mjs` | IPv4·IPv6 파싱, CIDR 매칭 |
| `src/crypto.mjs` | SHA-256 상수시간 비교, HMAC, 일별 솔트 행위자 ID |
| `src/bots.mjs` | 봇 판정 25종(정본 18 + 확장 7) + 참고 1종, 목적 분류 |
| `src/feeds.mjs` | 피드 정의·파서·Yeti 36개 대체 스냅샷 |
| `src/sql.mjs` · `src/store.mjs` | 이름 붙은 SQL 문장과 D1 저장 함수 |
| `src/ratelimit.mjs` | 공개 읽기 속도 제한 — 아이솔레이트 메모리 고정 윈도 카운터, 클라이언트 키 추출 |
| `test/` | 회귀 시험 76 + SQLite 파리티 9 + 문서↔코드 계약 10, 픽스처, 메모리 D1 |

MIT.
