# Cloudflare 수신기 1.2.0 · Worker + D1 + 6시간 크론

AI 봇 출입 감지기의 **수신기·DB·정리 크론**을 통째로 담은 템플릿이다.
v1.0.0에서 선택 가능한 관리형 경로다. 계정과 사용량 한도를 먼저 확인한다. 호스팅 계정 없이 쓰려면 [Node·SQLite 또는 Docker](../node/README.md)를 참고한다.

```text
   수집기(단건 이벤트)                이 템플릿(Cloudflare)
   ──────────────────────  POST /api/ingest  ───────────────────────────
   x-bot-logger-secret  ───────────────────▶ ① 시크릿 검증(틀리면 401)
   velnoc.bot_event.v1  ───────────────────▶ ② 16KB 상한·스키마 검증
                                              ③ IP를 공식 대역과 대조
                                              ④ 하루 단위로만 집계 저장(D1)
                                              ⑤ 6시간마다 피드 갱신·마감 대사·92일 정리
   대시보드·리포트      ◀── GET /v1/sites/:slug/bot-activity (Bearer)
```

## 승인된 별도 환경에 새로 설치

**기존 DB에 아래 신규 설치 순서를 적용하지 않는다.** 업그레이드에는 [격리 및 복구 목록](../../docs/release/v0.8.0-remote-checklist.md)을 사용한다. 예시는 Wrangler를 미리 확인한 경우다. 배포·DB 작업은 계정과 대상 이름을 다시 보고 승인받은 범위에서만 진행한다.

```sh
cd templates/cloudflare-receiver
npx wrangler login                                   # 브라우저에서 1회
npx wrangler d1 create velnoc-bot-logger             # 출력된 database_id를 wrangler.toml에 붙여 넣는다
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
# 안전한 비밀 관리 도구에서 서로 다른 두 값을 생성하고 입력한다.
npx wrangler secret put INGEST_SECRET
npx wrangler secret put READ_API_TOKEN
npx wrangler deploy
```

배포 주소가 `https://velnoc-bot-logger.<계정>.workers.dev`로 나온다. 바로 네 줄로 확인한다.

```sh
BASE=https://collector.example  # 직접 관리하는 시험 수신기와 승인된 테스트 사이트로 바꾼다.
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

**무인증 POST가 401을 반환하지 않으면 설치를 멈춘다.** 자체 시험의 200은 저장과 집계를 하지 않았다는 뜻이다. 사이트에서 실제로 전송되는지는 따로 확인한다. 인증 없는 수집 엔드포인트는 누구나 로그를 심고 저장소를 채울 수 있는 문이다.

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
| `GET /health` | 없음 | `{ok, version, db, schema, signals}` — 시크릿·데이터 없음. `schema.signal_ledger`가 `missing`이면 `schema.sql`을 한 번 더 적용하라는 뜻이다 |
| 크론 `0 */6 * * *` | — | 피드 갱신 → 어제 마감 대사 → 92일 정리(집계·대사·행위자·하트비트·신호) |

### 수집 요청 (수집기가 보내는 것)

```json
{
  "schema": "velnoc.bot_event.v1",
  "ts": "2026-12-10T01:20:00.000Z",
  "source": "cloudflare-worker",
  "host": "www.example.com",
  "path": "/pricing",
  "method": "GET",
  "status": 200,
  "ua": "OAI-SearchBot/1.0 (+https://openai.com/searchbot)",
  "ip": "104.210.140.130",
  "self_test": false
}
```

보내는 쪽 스니펫은 `../../references/guides.md` §3-2(Worker)·§3-3(인증). `path`는 **보내도 저장되지 않는다**(아래 개인정보). 수집기는 `path`에 경로만 넣고 쿼리 문자열을 보내지 않는다.

v0.7 수집기는 선택 필드 `signals`를 더 보낼 수 있다(`../../references/guides.md` §0-1). 값은 참·거짓과 서명 주체 호스트뿐이고, 헤더 값·토큰은 받지 않는다.

```json
"signals": { "v": 1, "web_bot_auth": true, "signature_agent": "chatgpt.com" }
```

- `signals.v`가 있으면 "이 수집기는 신호를 본다"는 뜻이다. 없으면 수신기는 서명 헤더를 0이 아니라 **관측 불가**로 답한다.
- 봇 UA가 아닌 요청이 신호만 실어 오면 `202 {signal_only: true}`로 받고, **봇으로 세지 않는다**.

### 조회 응답 (요지)

```json
{
  "schema_version": "1.0",
  "site": "example-com",
  "window": { "days": 7, "start": "2026-12-04", "end": "2026-12-10", "timezone": "Asia/Seoul", "fixed": false, "closed_until": "2026-12-09", "closed_days": 6, "includes_open_day": true },
  "purpose_separation": { "sum_across_purposes": false, "headline": "ai_citation" },
  "summary": {
    "ai_citation":  { "total": 4, "verified_bot": 3, "unverified": 1, "spoofed_bot": 0, "not_checked": 0, "not_verifiable": 0, "by_bot": { "oai_searchbot": 3, "perplexitybot": 1 } },
    "training":     { "total": 9, "verified_bot": 7, "unverified": 2, "spoofed_bot": 0, "not_checked": 0, "not_verifiable": 0, "by_bot": { "gptbot": 9 } },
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
- `rate_limited_lines`는 봇 한도 손실이다. 수신기 1.2.0에서는 날짜별 `rate_scope`를 먼저 본다. `site`는 사이트별, `account_unassigned`는 전환 전 계정 공통 손실이다. `mixed_unknown`은 분리 불가능하므로 원인이나 수량을 추정하지 않는다. 신호 손실은 별도다.

### v0.7에서 더한 응답 키 (수신기 1.1.0 · `schema_version`은 `1.0` 그대로)

기존 키는 이름도 뜻도 바꾸지 않았다. 아래 네 키와 `summary.<그룹>.spoofed_bot`이 **추가**됐고, 예전 화면은 모르는 키를 무시하면 된다.

```json
{
  "tiers": {
    "basis": "mode", "stored_purpose_unchanged": true, "sum_across_tiers": false, "headline": "ai_live",
    "order": ["ai_live", "ai_index", "ai_training", "search_engine"],
    "groups": {
      "ai_live": {
        "label": "실시간 AI 읽기", "purpose": "ai_citation", "bots": 5, "verifiable_bots": ["chatgpt_user", "perplexity_user"],
        "total": 6, "verified_bot": 3, "unverified": 1, "spoofed_bot": 1, "not_checked": 0, "not_verifiable": 1,
        "by_bot": { "chatgpt_user": 5, "claude_user": 1 },
        "by_bot_status": {
          "chatgpt_user": { "feed": "openai-chatgpt-user", "claimed": 5, "verified_bot": 3, "unverified": 1, "spoofed_bot": 1, "not_checked": 0, "not_verifiable": 0 },
          "claude_user":  { "feed": null, "claimed": 1, "verified_bot": 0, "unverified": 0, "spoofed_bot": 0, "not_checked": 0, "not_verifiable": 1 }
        }
      },
      "ai_index": { "...": "..." }, "ai_training": { "...": "..." }, "search_engine": { "...": "..." }
    },
    "outside_tiers": { "total": 1 },
    "headline_metric": { "id": "verified_live_ai_reads", "value": 3, "claimed": 6, "verifiable_bots": ["chatgpt_user", "perplexity_user"] }
  },
  "signals": {
    "ledger": "ok", "separate_from_bot_totals": true, "collector_reports_signals": true,
    "ai_manifest_fetch": { "enabled": true, "total": 2, "scope": "all_requests", "by_manifest": { "llms_txt": 1, "poppy_json": 1, "...": 0 }, "by_requester": { "declared_bot": 1, "undeclared_ua": 1 } },
    "web_bot_auth_seen": { "enabled": true, "observable": true, "total": 2, "by_signature_agent": { "chatgpt": 1, "other": 1, "none": 0 }, "verified": false },
    "poppy_header_seen": { "enabled": false, "reason": "poppy_signals_off" }
  },
  "verification_incomplete": { "total": 0, "by_reason": { "ip_missing": 0, "ip_not_client": 0, "feed_unavailable": 0, "negative_not_safe": 0 }, "ledger": "ok" },
  "verification_policy": { "statuses": ["verified_bot", "unverified", "spoofed_bot", "not_checked", "not_verifiable"], "negative_fresh_hours": 13, "bots": { "chatgpt_user": { "feed": "openai-chatgpt-user", "feed_state": "fresh", "can_confirm": true, "can_rule_out": true, "can_flag_other_network": true } } }
}
```

- **`tiers`는 조회할 때 만드는 보기다.** 저장된 `purpose`는 그대로이고(92일 이력 보존), 봇의 동작 방식(`mode`)으로 다시 나눈다: 실시간 AI 읽기 5종 · AI 검색 색인 6종 · AI 학습 8종 · 전통 검색 4종. 단끼리는 더하지 않는다. 집계 제외·미등록 봇은 `outside_tiers`에 건수만 남는다. `summary`와 같은 행에서 만들므로 읽기 질의는 늘지 않는다.
- **`headline_metric`은 공식 IP로 확인된 실시간 AI 읽기**다. 이 단에서 대역을 공개한 봇만 확인할 수 있어 하한이다. `claimed`(그 봇이라고 주장한 방문)와 함께 읽는다.
- **`by_bot_status`가 봇별 '주장 vs 공식 대역'이다.** `claimed`는 UA가 그 봇이라고 밝힌 건수이고, 다섯 상태의 합과 같다.
- **`signals`는 곁장부(`signal_daily_counts`)에서 온다.** 봇 합계·일 마감·확정 0에는 들어가지 않는다. `ledger`가 `unavailable`(표 없음)·`off`(스위치 끔)이면 각 신호는 `enabled: false`이고, 화면은 0이 아니라 미측정으로 보여야 한다.
- `web_bot_auth_seen.observable`이 `false`이면 수집기가 신호를 보내지 않는다는 뜻이고 `total`은 `null`이다. `verified`는 항상 `false`다(v0.7은 서명을 검증하지 않는다).
- `poppy_header_seen`은 **기본 꺼짐**이다. 수신기 `POPPY_SIGNALS`와 수집기 관측 스위치가 둘 다 켜져야 세고, 공개 읽기에는 내보내지 않는다(`{enabled: true, exposed: false}`). 켜져 있어도 `denominator`·`rate`는 `null`이다. 분모가 없어 채택률을 말할 수 없다.
- `verification_incomplete.by_reason`은 `not_checked`로 남은 사유다. 사유는 v0.7부터 세므로 그 전에 쌓인 `not_checked`와 합이 다를 수 있다.

## 검증 상태 다섯 가지

| 상태 | 뜻 | 이렇게 판정한다 |
| --- | --- | --- |
| `verified_bot` | 신고한 봇의 공식 대역 안에 있다 | 신뢰기한(원격 24시간·대체 스냅샷 14일) 안의 피드에 IP가 포함 |
| `unverified` | 공식 대역 밖이다 | 원격 정본을 받은 지 **13시간 안**이고, 기록된 IP가 프록시·사설 주소가 아닌 방문자의 것일 때만 말한다 |
| `spoofed_bot` | 다른 운영사의 공식 대역에서 왔다 | UA 원문이 그 봇을 분명히 주장하고, IP가 **다른 회사**의 반증 가능한 피드 안에 있을 때만. 같은 회사의 다른 봇 대역이나, 대역을 얹혀 쓰는 봇(Ads-Naver·Blueno·Google-CloudVertexBot)에는 쓰지 않는다 |
| `not_checked` | 판정하지 못했다 | IP 없음(`ip_missing`) · 프록시나 사설 주소(`ip_not_client`) · 피드 없음이나 만료(`feed_unavailable`) · 대역 밖이라고 말하기엔 피드가 낡음(`negative_not_safe`) |
| `not_verifiable` | 공개 정본이 없어 검증할 수 없다 | ClaudeBot·Meta·cohere·AI2Bot·Mistral 등 |

**확인은 너그럽게, 반증은 엄격하게.** 낡은 피드로도 "대역 안"은 말할 수 있지만 "대역 밖"은 말할 수 없다. 운영사가 대역을 늘린 직후의 정상 방문을 사칭으로 몰지 않기 위해서다. 대체 스냅샷(정적)으로는 `verified_bot`만 말한다.

`not_checked`·`not_verifiable`을 `unverified`로 뭉개지 않는다. 셋은 다른 사실이고, 뭉개면 "막혔다"는 잘못된 결론이 나온다. `spoofed_bot`도 "차단됐다"는 뜻이 아니다. 요청이 온 네트워크가 주장과 달랐다는 사실만 말한다.

`spoofed_bot`의 원칙은 수집 경로가 달라도 같다: **다른 운영사의 망이라는 증거가 있을 때만** 쓰고, 증거가 없으면 `unverified`다. 이 템플릿은 공식 IP 대역만 증거로 쓴다. IP를 받는 자리에서 역방향 DNS를 조회하는 수신기(VELNOC 운영 수신기의 Vercel Drain 경로)는 이름이 다른 운영사의 것으로 정방향 재확인된 경우도 같은 증거로 쓰고, 그 사실을 조회 응답의 `verification_policy.spoofed_bot_when`에 적는다.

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
| 신호 건수(`signal_daily_counts` — 코드에 박힌 이름표별 하루 건수) | 헤더 값·서명·Poppy 토큰·선언 파일의 쿼리 |

- 92일이 지나면 집계·대사·행위자 HMAC·신호 건수를 지운다. HMAC은 날짜가 키에 들어가므로 그날이 지나면 같은 IP와 다시 연결되지 않는다.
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
| `SIGNAL_LEDGER` | `on` | 신호 장부(AI 선언 파일 요청·서명 헤더 감지·`not_checked` 사유). `off`면 쓰지도 읽지도 않는다(조회 4질의). 봇 집계·마감과는 무관하다 |
| `POPPY_SIGNALS` | `off` | `Poppy-Session` 헤더 감지 집계. 수집기 쪽 스위치와 **둘 다** 켜야 센다. 헤더가 있었다는 사실만 세고 서명·위임·세션은 검증하지 않는다. 공개 읽기에는 내보내지 않는다 |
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
4. **92일 정리** — 집계·대사·행위자·하트비트·신호에서 경계일 이전 행 삭제, 만료된 지 7일 넘은 피드 삭제.

## v0.7 수신기(1.1.0)를 v0.8.0(수신기 1.2.0)으로 올리기 — 사이트별 한도

- 하루 한도를 사이트·차선(봇 · IP 없는 줄 · 신호만 온 요청)별로 센다. 새 선택 변수: `RATE_SITE_PER_DAY`(기본 5000) · `RATE_ACCOUNT_PER_LANE`(10000) · `RATE_MISSING_PER_DAY`(기본 `RATE_LIMIT_PER_DAY`).
- `schema.sql`을 다시 적용하면 `rate_migrations`·`rate_scoped`·`rate_site_window`·`guard_incomplete_close`·`guard_incomplete_insert`가 생긴다. 기존 표와 행은 그대로이고 두 번 적용해도 같다. 마이그레이션 전 계정 단위 손실은 `legacy`로 한 번 얼려 두고 사이트별로 나누지 않는다(`rate_scope: "account_unassigned"`).
- 수집 중 D1 장애로 관측을 모르는 날은 `partial_missing`(`observation_unknown`)이다. 사이트 단위 손실이 있는 날은 v0.7.0 크론으로 되돌려도 트리거가 거짓 `complete` 마감을 막는다.
- 원래 v0.7.0 단독 재배포는 금지한다. 복귀할 때는 `rollback/v070-compat.mjs`로 호환판을 만들고 INSERT·UPDATE 보호와 읽기 응답을 확인한다. `unknown`을 한도 손실에 더하지 않는다.
- 로컬 재생: `sh test/replay-v070.sh`(로컬 `v0.7.0` 태그 필요) — 구 수신기 → 마이그레이션 2회 → 1.2.0 → 다시 구 수신기 순서로 같은 SQLite DB에서 돌린다.
- 원격 D1·배포 점검 목록: [`docs/release/v0.8.0-remote-checklist.md`](../../docs/release/v0.8.0-remote-checklist.md). 이 버전은 Cloudflare 계정에 배포해 확인하지 않았다.

## v0.6.x 수신기를 v0.7(수신기 1.1.0)로 올리기

기존 표는 고치지 않는다. 새 표 하나(`signal_daily_counts`)만 더한다.

```sh
npx wrangler d1 export velnoc-bot-logger --output=backup.sql --remote    # 백업
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote   # IF NOT EXISTS — 기존 표·행은 그대로
npx wrangler deploy
curl -s https://<수신기 주소>/health                                       # schema.signal_ledger 가 "ok" 인지
```

- **순서가 바뀌어도 수집은 멈추지 않는다.** 표를 만들기 전에 새 Worker가 먼저 배포되면 수집은 202, 조회는 200으로 그대로 돌고, 신호만 `ledger: "unavailable"`(미측정)로 답한다.
- `bot_daily_counts`에는 상태 CHECK 제약이 없어 `spoofed_bot` 행이 그대로 들어간다. 이전 행은 다시 분류하지 않는다. `tiers`는 저장된 행을 읽을 때 `bot_id`로 나눈다.
- 수집기를 바꾸지 않아도 3단 보기와 선언한 봇의 선언 파일 요청은 나온다. 서명 헤더 감지와 봇 UA가 아닌 선언 파일 요청은 수집기를 `guides.md` §3-2의 v0.7 예시로 바꿔야 센다. 그 전의 빈칸은 0이 아니라 관측 불가다.
- 네이버 Yeti는 다음 크론부터 원격 피드로 갱신된다. 따로 할 일은 없다.
- 원복은 이전 버전(v0.6.1) 코드를 다시 `npx wrangler deploy` 하면 된다. 새 표는 남겨 둬도 예전 코드가 읽지 않는다. 그 사이 `spoofed_bot`으로 저장된 행은 예전 코드에서 합계(`total`·`by_bot`)에는 남고 상태 칸에서만 빠진다.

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

## 운영 한도 확인

수신기 1.2.0에서는 건당 고정 행 수로 일일 허용량을 추정하지 않는다. 먼저 격리 DB에서 대표 요청과 한도 초과, 크론을 실행한다. 실제 사용량을 현재 계정 한도 및 다른 사이트의 부하와 대조한다.

- Workers는 라우트에 들어오는 일반 요청, 수신 요청, 공개 읽기와 예약 작업을 구분해 본다.
- D1은 조회·변경한 행 수를 본다. 한도 예약, 인덱스 갱신, 신호 수, 피드, 마감, 오래된 행 삭제로 요청마다 비용이 다르다.
- 하루 한도는 사이트·차선별 계수와 계정별 상한을 함께 적용한다. 한 사이트가 자신의 한도 안에 있더라도 공유 자원을 소진할 수 있다.
- 공개 읽기는 기본 꺼짐이다. 데이터센터 캐시와 인스턴스별 속도 제한으로 계정 전체 상한을 강제할 수 없다. 읽기 부하를 격리할 수 없으면 정적 예시를 쓴다.
- 한도와 가격은 계정에서 재확인한다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/)와 [D1 요금 및 행 계산](https://developers.cloudflare.com/d1/platform/pricing/)을 참고한다.

## 시험

```sh
npm test        # node --test (외부 의존 0, 네트워크 0)
```

- v1 전체 시험은 Git 이력과 `v0.7.0` 태그가 있는 소스 저장소에서 Node.js 24로 수행한다. `test/isolation.test.mjs`와 `test/rollback-v070.test.mjs`는 한도 격리와 구버전 복귀를 확인한다. 아래 표는 당시 수신기 1.1.0의 부분 기록이다.

| 파일 | 무엇을 보나 | 결과 (2026-12-19, Node 24.8.0) |
| --- | --- | --- |
| `test/receiver.test.mjs` | 인증·413·스키마·개인정보 미저장·self_test 격리·검증 5상태·`spoofed_bot`(다른 회사 대역일 때만, 얹혀 쓰는 봇 제외)·반증 13시간 비대칭·정적 피드 신뢰기한과 시간 이동 만료·Yeti 원격 피드와 스냅샷 대체·급감한 피드 거부·조회 시 3단 보기(`tiers`)·신호 장부(`ai_manifest_fetch`·`web_bot_auth_seen`·`poppy_header_seen` 기본 꺼짐)와 봇 합계·일 마감의 분리·장부 표가 없는 DB·stale·한도 손실 계수·`not_closed`/`receiver_alive`/`confirmed_zero` 규칙표·조회 중 수집 경합(확정 0 금지)·읽기 질의 5회 고정·창 파라미터 400·`%E0` 400·공개 읽기 고정 창·캐시·IPv6 /64·CORS·크론 마감/정리·CIDR/슬러그/봇 분류·레지스트리 산출값 | **112/112** |
| `test/sqlite.parity.test.mjs` | **진짜 SQLite**(`node:sqlite`)에 `schema.sql`과 `src/sql.mjs`를 그대로 먹여 같은 시나리오를 재확인 (일곱 표 생성·CHECK 제약·UNION·ON CONFLICT·하트비트 **칸**·사이트 수집 증거·정리·신호 장부의 누적과 정리·장부 표가 없는 DB) | **11/11** (Node < 22.5에서는 skip) |
| `test/contract.test.mjs` | 문서↔코드 계약 — 수집기 정규식이 판정 25종 UA 토큰을 전부 잡는지, TSV·bot-purposes.json 목적이 레지스트리와 같은지, 최소 구현 예제가 `x-bot-logger-secret`을 보내는지, Vector 예제가 계약 형식인지, 문서의 예제 몸통이 실제로 202로 집계되는지, www_only 표기, 문서의 Worker 예시를 실제로 실행해 쿼리 문자열·헤더 값·토큰이 나가지 않는지와 그 출력이 수신기 장부에 봇 합계와 섞이지 않고 들어가는지, 선언 파일 정규식이 수신기 목록 6종과 같은지, nginx 예시에 `$request_uri`·리퍼러가 없는지 | **15/15** |

- `test/helpers/memory-d1.mjs`는 D1 API를 흉내 내는 메모리 DB다. `src/sql.mjs`에 없는 문장이 들어오면 **던진다** — 문장이 바뀌면 시험이 먼저 깨진다.
- 픽스처(`test/fixtures/`)는 2026-12-10에 내려받은 실제 응답을 잘라 둔 것이다. 네트워크 없이 돈다.
- 실제 런타임 확인(2026-12-19, 수신기 1.1.0, wrangler 4.176.0 / workerd 로컬, 배포본의 `compatibility_date = "2026-12-01"` 그대로): `/health` 200과 `schema.signal_ledger: "ok"` · 시크릿 없는 POST 401 · `self_test`는 `qa_test`로 집계 제외 · 20KB 본문 413 · 크론이 원격 피드 8개 적재(Google 317·ChatGPT-User 364·Yeti 36) · 크론 뒤 OpenAI 대역의 GPTBot UA가 `verified_bot`, Bing 대역의 GPTBot UA가 `spoofed_bot` · 봇 UA 없이 서명 헤더만 단 요청은 `signal_only`로 받고 봇 집계에 넣지 않음 · 토큰 없는 읽기 401 · 읽기 200 `Cache-Control: private, no-store`. wrangler 4.94.0은 이 날짜를 지원하지 않는다(그 판에서는 임시 사본의 날짜를 `2026-05-28`로 낮춰 같은 결과를 봤다). Cloudflare 계정에 실제로 배포해 보지는 않았다.
- 이전 런타임 확인(2026-12-10, v0.6 계열, wrangler 4.172.1 / workerd 로컬): `/health` 200 · 시크릿 없는 POST 401 · `self_test` 200 `qa_test` · 20KB 본문 413 · 크론이 8개 피드 적재(Google 317·ChatGPT-User 366·Yeti 36) · 읽기 200 `Cache-Control: private, no-store` · 크론 뒤 같은 IP가 `verified_bot`.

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
BASE=https://collector.example  # 직접 관리하는 시험 수신기와 승인된 테스트 사이트로 바꾼다.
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
| `schema.sql` | D1 표 7개(`bot_daily_counts`·`reconcile_daily`·`receiver_heartbeats`·`receiver_heartbeat_slots`·`ip_feeds`·`rate_actors`·`signal_daily_counts`) |
| `src/index.js` | Worker 엔트리(껍데기) — `fetch`·`scheduled` |
| `src/app.mjs` | 핸들러 본체(순수 모듈). `now`·`fetchImpl` 주입으로 시험 가능 |
| `src/ip.mjs` | IPv4·IPv6 파싱, CIDR 매칭 |
| `src/crypto.mjs` | SHA-256 상수시간 비교, HMAC, 일별 솔트 행위자 ID |
| `src/bots.mjs` | 봇 판정 25종(정본 18 + 확장 7) + 참고 1종, 목적 분류, 동작 방식(`mode`)과 3단 정의 |
| `src/verify.mjs` | 검증 5상태 판정 — 확인은 너그럽게·반증은 엄격하게, `spoofed_bot` 조건, `verification_policy` |
| `src/signals.mjs` | 신호 장부 — 선언 파일 6종, 서명 헤더·Poppy 헤더 감지의 이름표와 응답 모양 |
| `src/feeds.mjs` | 피드 정의·파서·Yeti 36개 대체 스냅샷 |
| `src/sql.mjs` · `src/store.mjs` | 이름 붙은 SQL 문장과 D1 저장 함수 |
| `src/ratelimit.mjs` | 공개 읽기 속도 제한 — 아이솔레이트 메모리 고정 윈도 카운터, 클라이언트 키 추출 |
| `test/` | 회귀 시험 112 + SQLite 파리티 11 + 문서↔코드 계약 15, 픽스처, 메모리 D1 |

MIT.
