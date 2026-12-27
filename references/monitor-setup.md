# Private readers · 비공개 방문 기록 화면

The [one-file monitor](../templates/mini-app/README.md) reads the managed receiver through exact-origin HTTPS. Studio reads its **own** private Node instance. The portable reader serves both a protected seven-day overview at `/api/overview` and the underlying `/v1/sites/{slug}/bot-activity` contract locally. Its loopback-only HTTP address is not a public mini-app endpoint. The two static examples contain only labeled sample data.

## Response checks

Verify the actual response before wiring another receiver. Keep the structure and each field's meaning. Never map absent values to zero.

| Field | Use |
| --- | --- |
| `schema_version`, `site` | Expect `"1.0"` and the intended slug. A schema number alone is insufficient. |
| `window` | Dates follow `start`, `end` and `timezone`. If `fixed` is true, do not request arbitrary dates or draw a fabricated daily series. |
| `summary` | `ai_citation`, `training`, `search_engine`, `excluded` and `unknown` each have `total` and `by_bot`. Keep the original purposes separate. |
| Verification | `verified_bot`, `unverified`, `spoofed_bot`, `not_checked` and `not_verifiable` are different. A network match, an unchecked claim and a range conflict are different results. |
| `tiers.groups` | Compare `ai_live`, `ai_index`, `ai_training` and `search_engine`. These re-group the same data. Do not sum with `summary`. |
| `feeds`, `verification_incomplete` | Report feed state and reason for missing verification. Availability does not establish a visit. |
| `signals` | Includes separate manifest/header observations when available. A missing capability, disabled ledger or withheld detail has no numeric interpretation. |
| `reconcile[]` | Each day carries its own status, reason, site evidence, heartbeat slots and loss data. Read `rate_scope` and `legacy_account_unassigned` before comparing losses. An unknown marker is never a quantity. |
| `confirmed_zero` | Honor the flag. Under the current contract a closed site day requires actual site evidence. An empty ledger alone cannot confirm a zero. |

For the receipt, exclude today and known pre-install days. Retain unanswered past days in the expected period. Count only days with site evidence in the numerator. Use the same formula for cards, charts, counters and exported text. A partial day can have received records and incomplete coverage. A service error has no count. Keep every sample marked.

## Connection and token handling

1. Host a private copy of `templates/mini-app/bot-monitor.html` at a trusted HTTPS origin. Follow the [configuration guide](guides.md#8-monitoring) for the three nonsecret values. Allow only that exact origin in `READ_CORS_ORIGINS`. Never embed a read token. Never put it in a link or terminal history.
2. Choose **Connection**, or **Tools → Connection** on mobile. Private reads use a password field, session storage scoped to an exact HTTPS origin and optional per-device local persistence (default off). Clear storage on shared devices. Demo files are sample-only. Public mode must omit the Authorization header.
3. Keep `PUBLIC_READ_SITES` off unless the owner accepts disclosure and has budgeted for the read workload. A shared provider account can run out of request or database limits even with per-client throttling. Prefer a static sample. Only the permitted, anonymous 200 path is cacheable on the managed receiver.
4. Confirm the site slug, window, connection badge, actual events and coverage. A live badge only means a response was read. A 401/403 requires an authorization check. Stop on incompatible fields. Review the [receiver guide](../templates/cloudflare-receiver/README.md) before rotating managed secrets.

## Restricted webviews · 3-2-b

When a host cannot call the receiver, use the standalone sample or a private browser. A proxy is an optional separate integration. The shipped HTML does not provide an authenticated proxy. If an administrator approves one, configure one exact HTTPS destination and site on the server, authenticate the reader, reject redirects, cap response sizes and deadlines, and require the same read schema. Enforce no-store and same-origin access. Never accept arbitrary destination headers, log credentials, expose the proxy anonymously, persist visitor tokens or pass a token on public reads. Timeouts remain unmeasured.

## 한국어

- Node는 로컬 Studio, 관리형 수신기는 정확한 HTTPS 출처가 등록된 단일 HTML에서 봅니다. 브라우저가 읽은 응답의 `schema_version`, 사이트, 기간, 목적별 합계와 날짜별 대사를 확인합니다. 다른 수신기의 같은 버전 번호만으로 필드를 추측하지 않습니다.
- 모바일은 도구 → 연결을 이용합니다. 토큰을 HTML·주소·영수증·대화에 넣지 않습니다. 개인 기기 기억은 기본 꺼짐입니다. 공용 기기에서 사용한 뒤 토큰과 주소를 삭제합니다. 공개 조회를 켜기 전 정보 공개 범위와 한도를 따로 승인받으세요.
- 오늘과 설치 전은 분모에서 제외합니다. 응답이 없는 지난날은 분모에 남기고 수집 증거가 있는 날만 분자에 셉니다. 수신과 마감은 별개입니다. 날짜별 미측정, 부분 누락, 수신기만 동작, 마감 상태를 나누고 `confirmed_zero`를 추정하지 않습니다.
- 외부 접속이 막힌 앱에서는 미연결로 안내하거나 비공개 브라우저를 씁니다. 중계가 꼭 필요할 때는 운영자가 정한 고정 HTTPS 수신기와 사이트만 허용하고 사용자 인증·리다이렉트 거부·크기와 시간 제한·로그 마스킹을 적용합니다. 연결 실패를 숫자로 채우지 않습니다.
