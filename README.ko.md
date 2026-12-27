# AI 봇 로거

[English](README.md) · [MIT](LICENSE) · **v1.0.0** · [변경 이력](CHANGELOG.ko.md)

**AI가 우리 홈페이지에서 무엇을 읽을 수 있을까요? 실제로 어떤 봇이 왔고, 추천 출처가 남은 방문은 몇 건일까요?** 공개 URL부터 확인하세요. 실제 방문을 측정할 때만 수신기를 연결합니다. 봇 요청과 추천 유입은 다른 장부에 기록합니다.

[브리핑 예시 열기](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html) · [사이트 비교](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html#check) · [봇 정책](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html#policy) · [4주 방문 기록 예시](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html)

브리핑에서 목적별 카드를 선택하면 일별 요청과 공식 대역 일치 비중이 바뀝니다. ‘오늘 할 일’에서 진단과 마감 일수를 확인하세요. 공개 데모의 수치는 가상 사이트 예시입니다. 입력한 주소는 브라우저에서 로컬 명령으로만 바뀝니다.

```sh
# 압축을 푼 v1 폴더에서 Node.js 24로 실행합니다. npm install은 필요 없습니다.
node scripts/serve.mjs
```

[내 컴퓨터에서 Studio 열기](http://127.0.0.1:8787/)에서 URL을 입력하거나 AI 안내 페이지와 비교하세요. **예시 보기**도 가능합니다. Node가 없으면 압축을 푼 폴더에서 [Studio 예시](docs/demo/studio.html)를 바로 여세요. 예시 비교와 정책 편집을 사용할 수 있습니다. 실제 외부 URL을 읽으려면 진단 서버가 필요합니다.

[![가상 사이트 orbit.example의 예시 데이터로 오늘의 브리핑 열기](assets/studio-briefing-ko.png)](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html)

### 한 사이트로 보는 세 가지 질문

분석기와 두 SQLite 장부에 **가상 사이트**를 넣어 얻은 예시입니다. 단위는 요청 건수입니다. 봇이 밝힌 이름과 검증 결과가 다를 수 있습니다.

| 질문 | Studio에서 보이는 값 | 다음 행동 |
| --- | --- | --- |
| 스크립트를 실행하지 않아도 읽을 수 있나요? | Orbit Studio의 기본 단서는 4/8, 비교 페이지는 8/8입니다. | 상호 불일치와 누락된 가격·영업시간·예약 링크를 검토합니다. |
| 어떤 봇이 왔나요? | 한국 날짜 7일 동안 실시간 비서 주장 18건 중 공식 대역 일치 14건, AI 검색 색인 7건, 학습용 14건, 전통 검색 7건입니다. | 봇별 신원 근거를 확인합니다. 목적끼리 더하거나 요청을 인용으로 해석하지 않습니다. |
| 추천 유입 근거가 있나요? | 예시 하루의 항목 중 ChatGPT 출처 헤더 2건, Perplexity 캠페인 단독 표식 1건, 공유 링크 도착 1건이 있습니다. | 근거를 따로 읽습니다. 링크는 재공유될 수 있고 표식 없는 직접 유입은 미식별입니다. |

## 1 · 공개 페이지 진단

```sh
node scripts/diagnose.mjs --sample --lang ko
node scripts/diagnose.mjs https://example.org --lang ko
node scripts/diagnose.mjs https://example.org --compare https://www.example.org --json
node scripts/diagnose.mjs https://example.org --drafts drafts.local.new
```

점검 권한이 있는 공개 HTTPS 페이지를 입력하세요. 사이트에 태그를 설치하거나 가입할 필요가 없습니다. 초기 HTML, JSON-LD, 상호·소재지, 가격, 진료·영업 시간, 연락처, 예약 링크, 장비명, 네이버 플레이스·블로그, `robots.txt`, `llms.txt`, Poppy 선언을 확인합니다. 10초 안팎에 결과를 내도록 설계했으며 응답을 읽지 못한 페이지는 미측정입니다. 초안은 실제 정보와 기존 파일을 확인한 뒤 사용하세요. 자동 게시나 외부 동명 업체 검색은 하지 않습니다.

[점수 산식·통신 범위·웹 마법사 호스팅](docs/diagnosis.md#한국어)

## 2 · 크롤러 정책 선택과 실제 계측

**봇 정책** 탭에서 **학습용만 차단** 또는 **AI 검색·비서 허용**을 누르거나 봇별로 선택하세요. 기존 파일과 대조한 뒤 직접 병합하세요. 전용 그룹이 기존 공통 제한을 해제할 수 있습니다. 사용자가 직접 요청한 읽기는 robots.txt를 따르지 않을 수 있습니다.

```sh
node scripts/robots.mjs --list --lang ko
node scripts/robots.mjs --block ai_training --allow ai_live,ai_index
node scripts/robots.mjs --block GPTBot --existing ./robots.txt --lang ko
node scripts/robots.mjs --check ./robots.txt
```

**5분 로컬 시작**을 위해 먼저 예시 마법사를 멈추세요. 아래 가상 주소는 정확한 공개 홈페이지 주소와 유입을 관측할 경로로 바꿉니다.

```sh
node scripts/serve.mjs init https://orbit.example/ai
node scripts/serve.mjs --live
# 다른 터미널에서
node scripts/serve.mjs verify
```

`stored=false · counted=false`는 비공개 수신기의 자체 점검 성공입니다. 여기에 사이트 응답 처리를 연결하고 실제 수신도 확인해야 합니다. 현장 배포 시간은 환경마다 다릅니다.

| 환경 | 시작 경로 | 수집 범위 |
| --- | --- | --- |
| Node.js 또는 Docker | [로컬 수신기와 5분 점검](templates/node/README.md#한국어) | 비공개 SQLite와 유지관리, 선택형 유입 장부. 클라우드 계정이 필요 없습니다. |
| Nginx 또는 Vercel 등 서버리스 | [TLS 수신 경로와 전달 예시](templates/node/README.md#connect-a-server-side-page) | 라우팅 후 선택된 요청만 다룹니다. 원시 Drain, 앞단 리다이렉트와 모든 캐시 응답을 수집할 수 없습니다. |
| Cloudflare Workers + D1 | [수신기 1.2.0](templates/cloudflare-receiver/README.md) · [수집기 안내서](references/guides.md) | 관리형 경로입니다. D1이나 DNS 변경은 별도 승인과 복구 준비가 필요합니다. |
| 정적 파일만 제공 | [Studio 예시](docs/demo/studio.html) · [기존 모니터 예시](docs/demo/bot-monitor.html) | 예시, 로컬 진단 명령 만들기와 정책 편집을 제공합니다. 정적 파일 자체로는 들어오는 요청을 볼 수 없습니다. |

이번 출시 작업에 사용한 Mac에는 Docker 엔진이 없어 이 기기에서 컨테이너 기동을 확인하지 못했습니다. [검증 기록](docs/release/v1.0.0.md#한국어)에서 로컬 시험 범위를 확인할 수 있습니다.

**신원과 관측 범위.** 봇 25종을 분류합니다. 이 중 11종은 최신 피드와 신뢰할 수 있는 원 IP가 있을 때 공식 대역을 대조합니다. 로컬의 원격 피드 갱신은 기본 꺼짐입니다. 실시간 비서라는 분류는 봇의 일반적 용도입니다. 실제 질문이나 사용 모델을 확인할 수 없습니다. `Google-Extended`는 정책 전용 토큰입니다. [등록 목록](references/bot-tokens.tsv)과 [판정 기준](templates/cloudflare-receiver/src/verify.mjs)을 확인하세요.

| 판정 | 의미 |
| --- | --- |
| `verified_bot` | 사용 가능한 공식 대역과 일치합니다. |
| `unverified` | 대역 밖이라고 판정할 수 있는 조건이 충족됐습니다. |
| `spoofed_bot` | 명확한 봇 주장과 다른 운영사의 최신 대역이 충돌합니다. 의도는 알 수 없습니다. |
| `not_checked` / `not_verifiable` | 필요한 검증 자료가 없거나 해당 봇을 확인할 피드가 없습니다. |

관측 날짜부터 확인하세요. 집계 중, 수신 중단, 피드 누락, 마감 0건은 각각 다릅니다. [기존 단일 파일 모니터](templates/mini-app/README.md)는 `schema_version: "1.0"` 읽기 계약과 일별 영수증을 유지합니다. Studio는 최근 한국 날짜 7일의 봇 집계와 오늘의 추천 유입을 따로 보여 줍니다.

## 3 · 추천 유입 근거 읽기

[선택형 유입 장부](templates/referral/README.md) · [로컬 저장과 복구](templates/node/README.md#한국어)

동의를 받은 공개 경로 한 곳에서 `AI_REFERRALS`를 켤 수 있습니다. 허용된 HTTPS 출처와 캠페인 표식, 둘의 일치를 구분하고 충돌은 제외합니다. `AI_SLOTS`는 공개 문서와 MCP 응답에 기간이 제한된 공용 링크를 제안합니다. 발급 기록과 도착이 맞으면 공유 링크가 사용됐다는 뜻입니다. 서명 헤더와 링크만으로 누가 열었는지 판정할 수 없습니다. 개인 지문·사용자별 결합·직접 유입 추정은 하지 않습니다. 두 기능은 모두 기본 꺼짐입니다.

Node 전달기는 일반 페이지 방문을 보내지 않습니다. 쿼리와 전체 UA는 제거하고 봇 주장에만 별도로 제공한 신뢰 IP를 쓸 수 있습니다. 수신기에는 일별 집계, 한도 제어용 가명키와 공식 대역이 남습니다. `.bot-logger`·자격값·백업·서버 로그는 비공개로 관리하세요. 소수 유입 집계를 공개하지 마세요. 실제 도입 전에는 동의, 비용, 보관 기간과 캐시 영향을 확인하세요.

## 운영과 검증

- [PR 검사·정책 변경 감시·심각도 4단계 알림](docs/alerts-and-policy-watch.md#한국어). 웹훅이 없으면 표준 출력으로 알리고 상태를 기록합니다. 발송과 상태 기록 없이 시험하려면 `--dry-run`을 쓰세요.
- [GA4·Search Console 내보내기 비교](docs/ga4-search-console.md#한국어). 크롤러와 매출·클릭·답변의 인과관계를 추정하지 않습니다.
- [수신기 업그레이드와 복귀](docs/release/v0.8.0-remote-checklist.md) · [근거 표기 규칙](references/evidence-rules.md) · [출시 점검](docs/release/v1.0.0.md)
- 에이전트에게는 현재 사본의 [SKILL.md](SKILL.md)를 사용하게 하세요. “이 스킬로 https://example.org 를 진단하고 근거를 알려 주세요. 설치 전에 먼저 확인해 주세요.”

```sh
# 전체 소스 사본, Node.js 24, Bash, Git, unzip과 복귀 시험용 v0.7.0 태그
npm test
node scripts/ci_gate.mjs --dir examples/ci-gate-site/pass
npm run agensi:zip
```

Chrome은 `npm run test:chrome`, Nginx·Vector는 `npm run test:proxy`로 [추가 검증](docs/release/v1.0.0.md)할 수 있습니다. 실행용 ZIP에는 [한·영 소개 페이지](docs/index.html)와 두 데모가 포함됩니다.

시험에는 고정 입력·임시 DB·루프백 HTTP를 씁니다. 운영 환경은 변경하지 않습니다. Agensi ZIP은 실행용으로, 시험과 재생성에는 전체 저장소를 사용하세요. [HTML 해석기와 별도 라이선스](scripts/vendor/NOTICE.md)를 함께 배포합니다. 프로젝트 코드는 [MIT](LICENSE)입니다.
