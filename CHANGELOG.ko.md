# 변경 이력

[English changelog](CHANGELOG.md)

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
