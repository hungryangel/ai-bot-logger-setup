# 변경 이력

[English changelog](CHANGELOG.md)

## v1.0.0 · 2026-12-27

- Studio와 오프라인 데모에 오늘의 브리핑을 추가했습니다. 일별 아크, 접근 규칙과 유입 경로, 공식 대역 일치 분포, 날짜별 상세에서 같은 장부를 확인할 수 있습니다. 다른 사이트의 진단에 샘플 방문을 붙이지 않습니다.
- 한 파일 모니터는 아크와 선 그래프를 전환할 수 있습니다. 실제 0건과 미측정을 구분하며 오늘과 설치 전 날짜를 마감 분모에서 제외합니다.
- 두 URL의 초기 HTML과 공개 파일을 비교하는 한·영 Studio와 진단 CLI를 추가했습니다. 가격, 영업시간, 예약, 장비, 상호 불일치와 국내 검색 연결을 검사하고 선언 파일 초안을 만듭니다.
- 학습·실시간 비서·검색 색인을 분리하고 기존 공통 제한을 해제할 수 있는 정책 복사를 막습니다.
- Node.js 24와 별도 SQLite 장부 두 개로 수신기를 실행할 수 있습니다. Docker 구성, Nginx 수신 경로, 서버리스 전달 예시를 제공합니다.
- 아래 v0.8.0의 일 마감·복귀 보호와 v0.9.0의 선택형 유입 장부를 함께 포함합니다. 수신기는 1.2.0, 읽기 스키마는 1.0을 유지합니다. v0.8과 v0.9는 별도 태그 없이 통합한 개발 단계입니다.
- Nginx → Vector → 인증 프록시 경로를 로컬에서 시험합니다. 파일에는 봇 이름표만 남기도록 제한하고, 비밀값을 별도 보관하며 요청마다 JSON 한 건을 전달합니다.
- [로컬 시험과 공개 전 확인 사항](docs/release/v1.0.0.md) · [라이선스 고지](scripts/vendor/NOTICE.md)

## v0.9.0 · 로컬 후보

선택형 [AI 유입 계측](templates/referral/README.md)은 AI 출처 헤더, 캠페인 주장, 에이전트 공유 링크 도착을 별도 DB에서 구분합니다. 표식 없는 직접 유입은 미식별로 남깁니다.

## v0.8.0 · 로컬 후보 · 2026-12-24

v0.7.0 → v0.8.0 · 새 의존성 없음. 이 릴리스의 어떤 것도 실행·시험에 비밀 값이 필요 없습니다.

### 수신기 1.2.0 — 사이트별 한도 (v0.7.1 패치)

- 하루 한도를 사이트·차선(봇 · IP 없는 줄 · 신호만 온 요청)별로 셉니다. 사이트별 계수는 분리하고 차선별 계정 상한과 공급자 한도는 공유합니다. 새 선택 변수: `RATE_SITE_PER_DAY`(기본 5000)·`RATE_ACCOUNT_PER_LANE`(10000)·`RATE_MISSING_PER_DAY`(기본 `RATE_LIMIT_PER_DAY`).
- 손실은 이벤트가 속한 날에 적습니다. 마이그레이션 전 손실은 `account_unassigned`로 남고 사이트별로 나누지 않습니다. 수집 중 D1 장애로 관측을 모르는 날은 `complete`가 아니라 `partial_missing`입니다.
- `schema.sql`이 `rate_migrations`·`rate_scoped`·트리거를 더합니다(두 번 적용해도 안전). 사이트 단위 손실이 있는 날은 v0.7.0으로 되돌린 크론이 `complete`로 마감하지 못하게 트리거가 막습니다.
- `reconcile` 날짜별 새 키: `rate_scope`·`legacy_account_unassigned`·`legacy_mixed_raw`·`ip_missing_rejected`·`signal_losses`·`ip_missing_ratio`. `schema_version`은 `1.0` 그대로이고 기존 키는 모두 유지합니다.

### 배포 전 게이트 — robots.txt · llms.txt · poppy.json

- `action.yml`(`uses: ./`)과 `scripts/ci_gate.mjs`가 PR·push를 실패시키는 경우: robots.txt가 실시간 AI 읽기·AI 검색 색인·검색 크롤러를 지정 경로에서 막을 때, AI 읽기 봇에게 `/llms.txt`나 `poppy.json`을 막을 때, robots가 HTML이거나 5xx일 때, llms.txt 구조가 깨졌을 때, poppy.json이 MUST 항목에 실패할 때. 학습용 차단은 warning이고, `intentionally_blocked`에 적으면 notice입니다.
- 주석이 robots.txt의 해당 줄을 가리킵니다. `--url`은 배포된 미리보기를 HTTPS로 받아 보며, 셸 스크립트와 같은 SSRF 가드를 거칩니다.
- **수정:** 봇 이름이 맞는 그룹에 그 경로의 규칙이 없으면 이제 허용입니다(`*` 그룹으로 넘어가지 않습니다, RFC 9309). `check_access.sh`와 새 Node 판정기가 같은 규칙을 쓰고, 시험이 같은 픽스처로 둘을 대조합니다.
- **수정:** 빈 줄·주석 줄이 연속 `User-agent` 줄을 끊지 않습니다(RFC 9309 §2.2). `User-agent: GPTBot`, `# 주석`, `User-agent: ClaudeBot`, `Disallow: /`는 두 판정기 모두에서 두 봇을 차단합니다.
- **보안:** `safe_fetch.mjs`는 자격 증명 헤더(Authorization·Cookie·토큰·API 키)가 있으면 리다이렉트를 따라가지 않고, 본문을 스트림으로 읽다가 바이트 한도에서 끊습니다. `bot_alert.mjs --receiver`는 리다이렉트를 끈 채 읽습니다.

### 정책 감시 · 4단계 심각도 · 쿨다운 알림

- `scripts/policy_watch.mjs`가 공식 IP 피드 8개와 크롤러 문서 9곳을 다시 읽어 지난 실행과 비교하고 P0~P3로 보고합니다. 코드·TSV·JSON 봇 목록이 서로 맞는지, Yeti 대체 스냅샷이 만료되지 않았는지도 봅니다. 규칙은 고치지 않고 사람이 검토할 변경안만 냅니다. 수동으로 실행하는 워크플로가 상태를 Actions 캐시에 둡니다.
- `scripts/bot_alert.mjs`는 급증·위장(`spoofed_bot`)·급감·수신기 한도 손실·robots 차단·403/429 계수를 판정합니다. 마지막 마감일을 앞선 마감일 최대 7일의 중앙값과 비교하고, 마감되지 않은 날은 미측정으로 적습니다. 수신기 한도 손실은 `partial_missing`·`not_closed`를 포함해 받은 모든 날에서 알립니다.
- 키별 쿨다운은 P0 60분 · P1 6시간 · P2 24시간 · P3 72시간이고, 상태 파일로 재실행에도 유지됩니다. 등급이 오르면 바로 보내고, P0·P1이 해소되면 한 번 알립니다. 수신기 키는 이번 실행이 다시 읽은 것만 해소하고, fetch 실패·빈 입력·다른 사이트 실행에서는 상태를 남깁니다. 웹훅 전송이 실패하면 기록하지 않아 다음 실행에서 다시 시도합니다. Slack·Discord 웹훅은 선택이며 멘션을 막습니다. 웹훅이 없으면 표준 출력으로 알립니다.

### GA4 · Search Console '생성형 AI'와 나란히

- `docs/ga4-search-console.md`가 역할을 나눕니다. 봇 로거의 AI 크롤러 방문은 선행 지표, 구글 생성형 AI 검색 노출·클릭은 후행 성과입니다. API 예시는 POST body에 `type: "web"`·`scope: "generativeAi"`·`dimensions: ["date"]`를 보냅니다. `scope`를 빼면 기본값은 전체 웹 검색(overall)이고 AI가 아닙니다. position은 제공되지 않고, 데이터는 2026-05-18부터, GA4 보고서는 연결된 Search Console 데이터이며, 48시간 지연은 보수적 가정입니다. 2026-12-24 구글 API 문서·GA4 도움말로 확인했고 실제 속성으로는 시험하지 않았습니다.
- `scripts/compare_ai_search.mjs`는 사용자가 내보낸 파일로 옵트인 로컬 비교표를 만듭니다(스키마 `references/ai-search-compare.schema.json`). 출처끼리 더하기·나누기·점수화를 하지 않고, 구글에 접속하지 않습니다. 미측정은 0이 아니라 `pending`·`before_available`·`not_provided`이고, 두 시간대 차이를 함께 적습니다. 그 요청 body가 적힌 증빙 래퍼만 받고, 원본 응답·scope 없음/다른 scope·date 외 차원·날짜 중복·빈 GA4 CSV·날짜 없는 GA4 CSV는 오류로 멈춥니다. 기간 합계(`window.days` > 1 또는 `start` ≠ `end`)·사이트 혼합·날짜 중복인 수신기 파일은 여기와 `bot_alert.mjs` 모두 거부합니다.

### 정직한 근거 표기

- `references/evidence-rules.md`: 숫자마다 출처·측정 시점을 붙이고, 미측정은 0이 아니며, 순위·트래픽·인용을 약속하지 않습니다. `scripts/evidence_lint.mjs`가 CI에서 문구를 검사합니다. 알림·감시의 모든 줄에 `source`와 `measured_at`이 붙습니다.

### 패키지

- `scripts/build_agensi_zip.mjs`가 Agensi 패키지를 결정적으로 다시 만듭니다. 스킬·필수 파일·MIT 라이선스를 담고 시험·픽스처·로컬 파일은 뺍니다. 비밀처럼 보이는 문자열이 있으면 ZIP을 쓰지 않습니다. ZIP 루트 폴더는 `SKILL.md`의 `name`과 같은 `bot-logger-setup/`이고, 둘이 다르면 빌드가 멈춥니다. 파일 이름은 그대로 `ai-bot-logger-setup-v0.8.0.zip`입니다. 등록본은 v0.5.3에서 v0.8.0으로 올라갑니다.

**올리기** — D1을 백업하고 `schema.sql`을 적용한 뒤(두 번 적용해도 됩니다) 수신기를 배포합니다. `/health`가 `version: "1.2.0"`을 보입니다. 원격 점검 목록 전체는 `docs/release/v0.8.0-remote-checklist.md`에 있습니다. 모니터링 화면은 바뀌지 않아 다시 만들 필요가 없습니다.

**검증** — Node.js 24.8.0에서 456/456 통과(2026-12-24): 셸 스크립트 37 + 19 + 65, 새 Node 스크립트 묶음 65(게이트·정책 감시·알림·AI 검색 비교·근거 린트·패키지), 수신기 162, 모니터링 템플릿 108. `sync-demo.mjs --check`도 일치합니다. `test/replay-v070.sh`는 로컬 태그의 v0.7.0을 마이그레이션된 SQLite DB에 대고 돌렸습니다. 알림·비교 시험은 실제 수신기를 가상 데이터로 여러 날 돌립니다. **이번에 확인하지 않은 것:** 원격 D1, 배포된 Worker, 실제 IP 피드·문서 페이지, 실제 웹훅, GitHub 러너에서의 Actions 워크플로.

## [v0.7.0](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.7.0) · 2026-12-19

[Demo · 샘플 체험](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [v0.6.1 → v0.7.0](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.6.1...v0.7.0)

### 공식 IP로 확인된 실시간 AI 읽기

- 화면 맨 앞에 **공식 IP로 확인된 실시간 AI 읽기** 건수를, 그 봇이라고 주장한 방문 수와 함께 보여 줍니다. 이 단에서 IP 대역을 공개한 봇은 ChatGPT-User와 Perplexity-User뿐이라 확인 건수는 하한입니다.
- 방문을 조회할 때 봇의 동작 방식에 따라 네 단으로 다시 나눕니다: 실시간 AI 읽기(5종), AI 검색 색인(6종), AI 학습(8종), 전통 검색(4종). 저장된 목적은 바꾸지 않아 92일 이력을 계속 비교할 수 있습니다. 단끼리는 더하지 않습니다.
- 단을 열면 봇마다 주장 건수와 확인됨·대역 밖·신원 다름·신원 미확인·확인 불가를 볼 수 있습니다.
- 수신기에 다섯 번째 검증 상태 `spoofed_bot`을 더했습니다. UA가 그 봇을 분명히 주장하는데 IP가 다른 운영사의 공식 대역 안에 있을 때만 씁니다. `unverified`는 원격 피드를 받은 지 13시간 안이고 기록된 IP가 방문자의 것일 때만 보고합니다. 판정하지 못한 방문은 `not_checked`로 남기고 사유를 셉니다.
- 네이버 Yeti 검증은 네이버가 공개한 목록을 6시간마다 받아 씁니다. 코드 안의 스냅샷은 14일 기한이 있는 대체본으로 남겼습니다. 이 변경이 없었다면 기존 스냅샷이 만료되는 2026-12-24에 Yeti 검증이 멈췄습니다.

### 봇 방문과 따로 세는 AI 에이전트 신호

- `ai_manifest_fetch`는 `/llms.txt`, `/llms-full.txt`와 `poppy.json`을 포함한 `/.well-known/` 선언 파일 4종의 요청 수를 셉니다. 읽어 갔다는 사실이지 인용했다는 뜻이 아닙니다.
- `web_bot_auth_seen`은 `Signature-Agent` 또는 `Signature-Input` 헤더(RFC 9421)가 달린 요청 수를 셉니다. 헤더가 있었다는 사실만 셉니다. 서명 검증은 이번 버전에 들어 있지 않습니다.
- `poppy_header_seen`은 `Poppy-Session` 헤더가 달린 요청 수를 셉니다. 수집기와 수신기 모두 기본으로 꺼져 있고, 공개 읽기에는 내보내지 않으며, 아무것도 검증하지 않습니다.
- 신호는 곁장부에 따로 쌓습니다. 봇 합계·일 마감·확정 0에는 넣지 않습니다. 꺼져 있거나 수집기가 보내지 않는 신호는 0이 아니라 대시(—)로 표시합니다.
- 수집기는 이제 경로만 보냅니다. 쿼리 문자열·리퍼러·헤더 값·토큰은 사이트 밖으로 나가지 않습니다. 문서의 Worker 예시는 신호를 참·거짓 값과 서명 주체 호스트로만 전달합니다.

### Poppy 1.0 준비 상태 점검

- `scripts/check_poppy.sh example.com`은 내 사이트의 `/.well-known/poppy.json`을 읽고 `ready`, 걸린 검사 이름이 붙은 `not_ready`, 판정 불가 중 하나를 알려 줍니다. HTTPS 리다이렉트를 한 단계씩 따라가며 매번 SSRF 검사를 거치고, `--file`과 `--replay`는 오프라인으로 동작합니다. 공식 검증기가 아닙니다.

**업데이트 방법** — D1을 백업하고 `schema.sql`을 한 번 더 적용한 뒤(표 `signal_daily_counts` 하나만 더하고 기존 표와 행은 그대로 둡니다) 수신기를 배포하세요. 표가 생기면 `/health`가 `schema.signal_ledger: "ok"`를 돌려줍니다. 기존 사이트명·식별자·수신기 주소를 새 `templates/mini-app/bot-monitor.html`에 적용해 화면을 다시 만드세요. 응답의 `schema_version`은 `"1.0"` 그대로이고 기존 키도 모두 유지됩니다. 새 키는 추가분입니다. 서명 헤더와 봇 UA가 아닌 선언 파일 요청까지 세려면 수집기를 `references/guides.md` §3-2의 v0.7 Worker 예시로 바꾸세요. 예전 수집기도 그대로 동작하며, 그때 화면은 해당 신호를 미측정으로 표시합니다.

**검증** — Node.js 24.8.0에서 365/365건이 통과했습니다: 스크립트 37 + 17 + 65, 수신기 138, 모니터링 템플릿 108. `sync-demo.mjs --check`로 공개 데모가 템플릿과 같은지 확인했습니다. 2026-12-19에 `check_poppy.sh`가 velnoc.com을 `ready`로 판정했습니다. 수신기(1.1.0)는 wrangler 4.176.0의 로컬 workerd에서 배포본의 `compatibility_date` 2026-12-01 그대로 실행해 봤습니다. 상태 확인, 인증, 본문 크기 제한, 크론의 원격 피드 8종 적재, `verified_bot`, `spoofed_bot`, 신호만 있는 요청, 조회 API가 문서대로 동작했습니다. wrangler 4.94.0은 이 날짜를 지원하지 않으니 최신 wrangler를 쓰세요. 이 버전을 Cloudflare 계정에 실제로 배포하지는 않았습니다. 데모 화면은 Chrome에서 1280px 화면과 768px·390px 프레임, 두 언어로 확인했습니다.

## [v0.6.1](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.6.1) · 2026-12-13

[Demo · 샘플 체험](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [v0.6.0 → v0.6.1](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.6.0...v0.6.1)

### 모바일 대시보드

- 650px 이하 실측 화면에서 사이트명, 실측 상태, 새로고침, 도구가 한 줄에 들어갑니다. **도구**에서 수신 호스트를 확인하고 연결 설정, 샘플, 언어를 바꾸거나 영수증을 열 수 있습니다. 패널을 닫으면 포커스가 돌아옵니다.
- 신원 미확인 안내를 한 줄로 통합했습니다. 이 수치는 ‘집계 제외’를 뺀 모든 목적에서 수신 당시 신원을 확인하지 못한 방문 건수입니다. 안내를 펼치면 집계 범위를 확인할 수 있습니다.
- 다크모드에서 미측정 날짜마다 차트 높이만큼 그리던 빗금을 없앴습니다. 차트는 날짜 옆 작은 표식으로, 달력은 단색 셀과 대시(—)로 미측정을 표시합니다. 차트·달력·범례·상세가 같은 상태를 사용합니다. 마감한 날에만 0건을 확정합니다.
- 390px 화면에서 조회 기간 합계, 추이 차트, 일별 출입 기록이 이어집니다. 날짜를 누르면 그날의 관측값과 마감 여부를 확인할 수 있습니다. 봇 판정 범위는 순위 아래로 옮겼습니다.

**업데이트 방법** — 새 `templates/mini-app/bot-monitor.html`에 기존 사이트명·식별자·수신기 주소를 적용하고 연결 화면에서 조회 토큰을 입력하세요. 수신기 재배포나 D1 마이그레이션은 필요하지 않습니다.

**검증** — Node.js 24.8.0에서 모바일·일별 판정 회귀 시험 6건을 포함해 245/245건이 통과했습니다.

## [v0.6.0](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.6.0) · 2026-12-12

[Interactive demo · 체험하기](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [Compare with v0.5.4 · 변경 내용](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.5.4...v0.6.0)

- 목적 탭을 선택하면 일별 곡선 차트와 봇 순위, 4주 출입 기록, 신원 검증 도넛이 함께 바뀝니다. 넓은 화면에서는 탭별 스파크라인으로 추이를 미리 볼 수 있습니다. 파란색은 AI 인용 목적의 방문에만 사용합니다. 방문만으로 답변에 실제 인용됐는지는 알 수 없습니다.
- 7일·14일·28일을 전환하고, 날짜에 마우스나 키보드 포커스를 두면 봇별 당일 건수를 확인할 수 있습니다. 날짜와 봇, 증감률을 누르면 상세 근거가 열립니다. 한국어와 영어 모두 390px 모바일 화면에 맞췄습니다.
- 방문이 활발한 기간, 수집 공백, 인용 봇 0건을 오프라인 샘플로 체험할 수 있습니다. 일별 응답이 없으면 선을 끊고 마감된 날의 0건과 구분합니다. 증감률은 일수가 같은 연속 마감 기간끼리 비교하고 반올림하면 0%가 되는 변화는 숨깁니다.
- 분류 대상 25종을 검색할 수 있습니다. 이 중 11종은 서로 다른 공식 IP 피드 8개로 검증할 수 있습니다. 도넛은 선택한 목적의 검증 결과를 보여 줍니다.
- 공개 데모는 `node templates/mini-app/sync-demo.mjs`로 생성합니다. 같은 명령에 `--check`를 붙이면 동기화 상태를 확인합니다. 샘플 정합성, 기간 비교, UI 동작과 데모 동기화 시험 10개를 추가했습니다.

**업데이트 방법** — 기존 사이트 이름·식별자·수신기 주소를 새 `templates/mini-app/bot-monitor.html`에 적용하고 연결 화면에서 토큰을 입력하세요. 토큰 기억은 기본으로 꺼져 있습니다. 인증 조회에서 기간별 일일 기록을 불러옵니다. 공개 조회는 고정 기간 집계만 제공합니다. 수신기 API와 D1 스키마는 그대로입니다.
