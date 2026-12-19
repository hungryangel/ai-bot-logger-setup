[English (EN)](README.md) | 한국어 (KO)

# AI 봇 로거 — 설치 마법사

**한 줄로 설치한다.** Claude Code·Codex·뮤즈·피클에 아래 문장을 붙여 넣고 주소만 바꾼다.

```text
github.com/hungryangel/ai-bot-logger-setup 저장소의 SKILL.md를 스킬로 읽고 https://example.com 에 대해 Step 0부터 따라 해 줘: 사이트를 진단하고, AI 봇 로거를 붙이고, 오늘 수치를 기준선으로 고정하고, 모니터링 화면까지 만들어 줘. 없는 숫자는 만들지 마.
```

**돌아오는 결과.** 모니터링 화면이 쓰는 영수증이다(v0.7.0). 아래 수치는 시험이 실제 수신기에 넣는 예시 데이터이고, 실제 사이트의 기록이 아니다.

```text
AI 봇 활동 요약 — example-com
기간 2026-12-13 ~ 2026-12-19 (7일 · Asia/Seoul)

[AI 인용] 3종 · 8건
  확인됨 5 · 확인 불가 1 · 대역 밖 1 · 신원 다름 1
  ChatGPT-User 5 · OAI-SearchBot 2 · Claude-User 1
학습용 1종 · 1건
  확인됨 1
  GPTBot 1
전통 검색 1종 · 1건
  확인됨 1
  bingbot 1

합계를 만들지 않는 이유: 인용용·학습용·전통 검색은 서로 다른 사건입니다.
실시간 AI 읽기 · 공식 IP 확인: 3건 (그 봇이라고 주장한 방문 6건 중)
  실시간 AI 읽기 6 · AI 검색 색인 2 · AI 학습 1 · 전통 검색 1 (서로 더하지 않음)
AI 선언 파일 요청: 2건
서명 헤더 감지(미검증): 2건
  신호는 봇 방문 수와 따로 셉니다.
```

화면에서 단을 열면 봇마다 주장한 건수와 공식 대역 대조 결과가 나란히 보인다.

```text
실시간 AI 읽기 · 주장 vs 공식 대역
  ChatGPT-User   openai-chatgpt-user   주장 5건   확인됨 3 · 대역 밖 1 · 신원 다름 1
  Claude-User    공식 대역 비공개       주장 1건   확인 불가 1
```

**홈페이지를 새로 만들거나 고칠 때, UI를 만지기 전에 제일 먼저 설치하는 것.**
URL 하나만 넣으면 무엇으로 만든 사이트인지 스스로 알아내고, 그 사이트에 맞는 설치 경로를 골라 5분 만에 AI 봇 출입 감지기를 붙인다.
설치가 끝나면 매일 열어 볼 **모니터링 화면(단일 HTML)** 까지 같이 생성된다.

```sh
./scripts/detect_stack.sh example.com     # 무엇으로 만들었나
./scripts/check_access.sh example.com     # AI 봇이 들어올 수 있나
./scripts/check_poppy.sh example.com      # /.well-known/poppy.json 이 개인 에이전트를 받을 준비가 됐나 (Poppy 1.0)
```

**바로 보기**

- 체험 + 오픈소스 안내 페이지 — https://hungryangel.github.io/ai-bot-logger-setup/
- 저장소 — https://github.com/hungryangel/ai-bot-logger-setup
- 릴리스 — https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.7.0 · [변경 이력](CHANGELOG.ko.md)
- 모니터링 화면 체험(샘플) — https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html

<p align="center">
  <img src="assets/bot-logger-diagram-loop.gif" width="480" alt="설치 전에는 AI 봇이 페이지에 닿아도 GA4는 0건으로 보인다. 설치 후에는 25종 봇을 페이지 앞단에서 분류하고, 11종은 공식 IP 피드로 검증하며, 403/429 차단을 0건과 구분한다.">
</p>

*설치 전과 후를 한 루프로: **설치 전**에는 봇이 페이지에 닿아도 GA4에는 0건으로 남아 누가 왜 왔는지 알 수 없다. **설치 후**에는 페이지 앞단에서 검색·인용과 학습을 나눠 분류하고, 봇 25종 중 11종은 벤더가 공개한 공식 IP 피드로 검증하며, 403/429로 거절된 방문을 "아직 안 옴"과 구분한다.*

---

## 왜 이걸 먼저 설치하나

홈페이지를 새로 만들면 대개 **디자인부터** 손댄다. 그런데 AI 검색 노출(GEO/AEO)을 나중에 재려고 하면, 그때는 이미 **"고치기 전"이 없다.**

1. **기준선은 나중에 만들 수 없다.** 감지기를 먼저 붙여야 "수정 전 주에 인용용 봇이 0건이었다"를 말할 수 있다.
2. **GA4는 봇을 못 본다.** 봇은 JavaScript를 실행하지 않는다(Vercel 벤치마크: GPTBot 5억 건 중 JS 실행 0회). 수집은 서버·엣지에서만 가능하다.
3. **국내 빌더는 로그를 안 준다.** 아임웹은 서버 로그를 제공하지 않고, 카페24는 기본 로그가 없어 문의하면 최근 약 1주치 FTP를 준다. "로그를 주세요"로 시작하는 도구는 여기서 끝난다.

## 닫힌 검증 루프

```
① 감지기 설치 → ② 기준선 동결 → ③ robots·sitemap·페이지 구조 수정
      ↑                                        ↓
      └────── ⑤ 다음 수정 ←── ④ 같은 창으로 재측정(인용용 유입·403 해소·갭 축소)
```

`claude-seo` 같은 SEO/GEO 점검 도구가 **고치기 전에** 기준선을 잡고, **고친 뒤에** 실제 검색·인용 봇 유입과 403 해소로 채점한다. 이 마법사는 그 루프의 ①②를 담당한다.

## 무엇을 얻나

| 결과 | 예 |
| --- | --- |
| 진단 카드 | `Vercel · 정적 빌드 · www 308 · robots 차단 0` |
| 설치 경로 | 트랙 A(Log Drain) 또는 트랙 B(Cloudflare Worker) |
| 설치 영수증 | `apex 200 / www 308 미수집 / 시험 1건 수신 / OAI-SearchBot 2건` |
| 기준선 파일 | `baseline.json` — 7일 뒤 비교의 유일한 기준 |
| 수신기(없을 때) | `templates/cloudflare-receiver/` — 무료 Worker+D1+6시간 크론을 그 계정에 1분 배포 |
| 모니터링 화면 | `templates/mini-app/bot-monitor.html` — 설정 3값만 치환하면 끝나는 단일 HTML (v0.7.0) |
| Poppy 준비 상태 | `check_poppy.sh example.com` → `ready` · `not_ready` · 판정 불가. 걸린 검사 이름을 함께 알려 준다 |

## 두 트랙

| 사이트 | 트랙 | 방법 | 코드 수정 |
| --- | --- | --- | --- |
| Vercel·Next.js·자체 서버 | **A** | Vercel Log Drain / Next middleware / nginx 로그 포워더 | 없음~1파일 |
| 아임웹·카페24·워드프레스·쇼피파이·외주 | **B** | Cloudflare(무료) DNS 앞단 + Worker 1개 — `www` 포함 100% | 없음 |

## 수신기 — 로그가 갈 곳이 없으면 아무것도 안 남는다

수집기(Worker·Drain·nginx)는 보내기만 한다. 받아 저장하는 쪽이 없으면 설치가 아니라 소음이다.
`templates/cloudflare-receiver/`가 그 자리를 채운다: **Cloudflare Worker + D1 + 6시간 크론**, 무료 플랜, 맥북 없이 24시간.

```sh
cd templates/cloudflare-receiver
npx wrangler d1 create velnoc-bot-logger      # database_id를 wrangler.toml에
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
npx wrangler secret put INGEST_SECRET         # 수집기가 같이 쓰는 시크릿
npx wrangler secret put READ_API_TOKEN        # 조회 토큰
npx wrangler deploy
```

- 경로: `POST /api/ingest`(401/413/400) · `GET /v1/sites/:slug/bot-activity`(Bearer, `schema_version 1.0`) · `GET /health`
- 저장: 하루 × 사이트 × 봇 × 목적 × 검증상태 건수, 날짜별 마감 대사, 피드 CIDR, 일별 솔트 HMAC, 정해진 이름표로만 세는 신호 건수. **원문 IP·UA·경로·헤더 값·토큰은 저장하지 않고** 92일 뒤 정리한다
- 대신 **역DNS·ASN 검증과 페이지별 커버리지는 못 한다** — 원문 IP·경로를 안 남기는 선택의 비용이다
- 검증 상태: `verified_bot` / `unverified`(공식 대역 밖) / `spoofed_bot`(다른 운영사의 공식 대역 안) / `not_checked`(판정하지 못함) / `not_verifiable`(공개 정본 없음)
- 수신기 1.1.0이 조회 응답에 더한 것(예전 화면은 무시해도 된다): `tiers`(실시간 AI 읽기 · AI 검색 색인 · AI 학습 · 전통 검색), `signals`(신호 장부), `verification_incomplete`(`not_checked`로 남은 사유), `verification_policy`(봇마다 지금 확인·반증할 수 있는 범위). `schema_version`은 `1.0` 그대로다
- 첫 6시간은 피드가 비어 `not_checked`가 정상이다(추측으로 `verified_bot`을 만들지 않는다)

자세한 배포·설정·한도·원복은 `templates/cloudflare-receiver/README.md`.

## 모니터링 화면 — 설치하고 끝내지 않는다

수신기가 기록을 쌓아도 매일 볼 화면이 없으면 아무도 안 본다. `templates/mini-app/bot-monitor.html`은 **파일 하나**로 끝나는 그 화면이다.

```sh
cp templates/mini-app/bot-monitor.html ./velnoc-bot-monitor.html
# 설정 블록 3값 치환 — {{SITE_NAME}} · {{SITE_SLUG}} · {{API_BASE_URL}}
grep -c '{{' velnoc-bot-monitor.html     # 0 이어야 한다
```

- **두 용도, 같은 파일** — ① 바이브코딩으로 새 사이트를 만들 때는 `public/`에 넣어 기본 탑재(사이트와 함께 뜬다) ② 아임웹·카페24처럼 코드를 못 고치는 사이트는 파일만 따로 열어 무수정 연결.
- **실시간 AI 읽기를 맨 앞에** — 제목 아래 띠에 공식 IP로 확인된 실시간 AI 읽기 건수를, 그 봇이라고 주장한 방문 수와 함께 보여 준다. 네 칸은 봇의 동작 방식으로 나눈 것이다: 실시간 AI 읽기, AI 검색 색인, AI 학습, 전통 검색. 칸을 열면 봇마다 주장 건수와 확인됨·대역 밖·신원 다름·신원 미확인·확인 불가가 나란히 나온다. 단끼리는 더하지 않는다.
- **AI 에이전트 신호** — 선언 파일 요청, 서명 헤더 감지, Poppy 헤더는 봇 방문과 떨어진 구획에 따로 둔다. 꺼져 있거나 수집기가 보내지 않는 신호는 0이 아니라 대시(—)로 표시한다.
- **목적별 탐색** — 목적 탭을 바꾸면 일별 곡선, 봇별 추이와 순위, 4주 출입 기록, 신원 검증 도넛이 함께 바뀝니다. 날짜나 봇을 선택해 상세 내역을 확인하세요. 파란색은 AI 인용 목적에만 씁니다. 봇 방문만으로 실제 답변 인용 여부를 판단할 수는 없습니다.
- **보여 주지 않는 것** — 목적 합산, 페이지별 순위, 403/429 차단, 적대적 접근(`/.env` 스캔) — 수신기가 경로·상태코드를 저장하지 않는다. 그래서 화면이 “없는 숫자”를 만들지 않는다.
- **연결 전** — 샘플에서 방문 활발, 수집 공백, 인용 봇 0건을 전환할 수 있습니다. 공개 데모는 처음 로드한 뒤 외부 요청 없이 동작하며 조회 토큰을 받지 않습니다.
- **모바일 화면** — 650px 이하 실측 화면에서 연결·샘플·언어·영수증은 **도구**에 있습니다. 전체 신원 미확인 건수는 집계 제외 그룹을 뺀 수치입니다. 390px에서는 조회 기간 합계, 차트, 일별 출입 기록이 이어집니다.
- **실측 연결** — 연결 메뉴에서 수신기 주소와 사이트 식별자를 입력합니다. 토큰 조회에서는 7일·14일·28일을 선택할 수 있습니다. 영수증을 열면 기록을 복사하거나 저장할 수 있습니다.
- **토큰** — HTML에 넣지 않습니다. 기본값은 같은 HTTPS 출처의 이 탭에서만 유지하며 장기 기억은 직접 선택해야 합니다. 공유 전에는 토큰을 지우세요.
- **브라우저에서 읽으려면** — 수신기 `READ_CORS_ORIGINS`에 그 페이지의 출처를 넣는다(정확히 일치만, `*` 불가). 기본은 꺼짐.
- **0건의 뜻** — 수신기가 그날 6시간 크론 **칸**을 모두 채우고 **그 사이트의 수집 경로가 그날 실제로 돌았다는 증거(수집 건수)**가 있으며 거절한 줄이 없을 때만 그날의 0을 **확정 0**으로 쓴다. 하트비트만 있는 날은 `수집 미확인(receiver_alive)`, 설치한 날·크론을 놓친 날·아직 끝나지 않은 오늘은 `미마감(not_closed)`이고, 그 0은 0이 아니라 **모름**이다.
- **일별 차트** — 마감된 날의 목적별 0건만 기준선에 표시합니다. 일별 응답이 없으면 선을 끊고 미측정으로 표시합니다. 달력에서 미측정은 단색 셀과 대시(—), 미마감·부분 수신은 점선 테두리로 구분합니다. 증감률은 오늘을 제외하고 일수가 같은 연속 마감 기간끼리 비교합니다.
- **공개 읽기(무인증)** — 기본은 꺼짐. 켜면 최근 7일 고정 창만 돌려주며 일별 곡선·달력은 제공하지 않습니다. 공개 읽기는 분당 20회, 60초 데이터센터 캐시를 사용합니다. 무엇보다 **무료 한도는 계정 단위**라 사이트 전체 라우트 수집기와 같은 계정에서 켜면 수집까지 멈출 수 있다. 같은 계정에서는 켜지 않고, 수집기 라우트는 fail open으로 둔다.
- **환경** — 피클 앱의 미니앱 화면처럼 외부 네트워크가 막힌 곳에서는 API에 직접 닿지 않아 `샘플 · 미연결`로 남는다(거짓 숫자를 만들지 않는다). 일반 브라우저·정적 호스팅에서는 그대로 돈다.

## 봇은 목적이 다르다 — 합치면 뜻이 없다

| 그룹 | 뜻 | 봇 |
| --- | --- | --- |
| **AI 인용용** | 지금 AI 답변이 페이지를 읽으러 온다 | OAI-SearchBot · ChatGPT-User · Claude-SearchBot · Claude-User · PerplexityBot · Perplexity-User · MistralAI-User · GrokBot · YouBot · Google-CloudVertexBot · Shap-User(중계) |
| 학습용 | 모델 학습용 수집. 오늘의 인용과 직접 연결되지 않는다 | GPTBot · ClaudeBot · Meta-ExternalAgent · cohere-ai · AI2Bot · DeepSeekBot · Bytespider · QwenBot |
| 전통 검색 | 인덱스 재료 | Googlebot · bingbot · Applebot · **Yeti** |
| 집계 제외 | 광고 수집·미리보기 | Ads-Naver · Blueno |

리포트는 **인용용을 헤드라인**으로, 학습용을 별도 줄로 쓴다. `AI 방문 12건` 같은 합산은 만들지 않는다.

### 조회할 때 나누는 3단 보기 (v0.7)

"AI 인용용"에는 서로 다른 두 사건이 섞여 있다. 사람이 방금 AI에게 물어서 일어난 방문과, 크롤러가 미리 검색 색인을 만든 방문이다. v0.7은 저장된 목적을 그대로 두어 92일 이력을 계속 비교할 수 있게 하고, 조회할 때 봇의 동작 방식으로 다시 나눈다.

| 단 | 뜻 | 봇 |
| --- | --- | --- |
| **실시간 AI 읽기** | 사람이 AI에게 물었고, 그 답을 위해 페이지를 가져갔다 | ChatGPT-User · Perplexity-User · Claude-User · MistralAI-User · Shap-User(중계) |
| AI 검색 색인 | AI 검색 색인을 만들기 위한 수집 | OAI-SearchBot · PerplexityBot · Claude-SearchBot · YouBot · GrokBot · Google-CloudVertexBot |
| AI 학습 | 모델 학습용 수집 | GPTBot · ClaudeBot · Meta-ExternalAgent · cohere-ai · AI2Bot · DeepSeekBot · Bytespider · QwenBot |
| 전통 검색 | 인덱스 재료 | Googlebot · bingbot · Applebot · Yeti |

헤드라인은 **공식 IP로 확인된 실시간 AI 읽기**다. 이 단에서 대역을 공개한 봇은 ChatGPT-User와 Perplexity-User뿐이라 이 수치는 하한이고, 화면은 그 봇이라고 주장한 방문 수를 옆에 함께 적는다. 광고 수집·링크 미리보기·미등록 봇은 어느 단에도 넣지 않는다.

표의 봇은 **판정 대상 25종**이다. 정본 18종에 최근 확장으로 7종(DeepSeekBot · Bytespider · QwenBot · GrokBot · YouBot · Google-CloudVertexBot · 중계형 Shap-User)을 더했다. 벤더가 목적을 문서로 밝히지 않은 봇은 우리가 배치한 것이므로 레지스트리에 `assumed: true`로 표시한다.

**중계는 모델이 아니다.** `Shap-User/0.1.0`(`via Parallel`)은 누군가를 대신해 페이지를 가져오는 공용 에이전트다 — 모세 4모델 시험의 19건도 모두 이 중계로 들어왔다. 인용용 버킷에 `relay: true`로 넣되, **DeepSeek·GPT 같은 개별 모델로는 절대 쪼개지 않는다**: UA 하나로는 어느 모델이 시켰는지 알 수 없다. 직접 오는 UA 하나가 알려 주는 것은 서비스이지, 그 뒤의 사람이나 모델이 아니다.

## 공식 IP 검증 — 확인은 너그럽게, 반증은 엄격하게 (v0.7)

25종 중 11종은 운영사가 IP 대역을 공개해(OpenAI·Perplexity·Google·Bing·네이버) 방문을 공식 대역과 대조할 수 있다. 나머지 14종은 공개 정본이 없어 언제나 `not_verifiable`이다.

- 신뢰기한 안의 대역에 IP가 들어 있으면 `verified_bot`이다.
- `unverified`(대역 밖)는 원격 피드를 받은 지 13시간 안이고, 기록된 IP가 프록시가 아닌 방문자의 것일 때만 말한다.
- `spoofed_bot`은 UA가 그 봇을 분명히 주장하는데 IP가 **다른 운영사의 공식 대역** 안에 있을 때만 쓴다.
- 판정하지 못한 방문은 `not_checked`로 남기고 사유를 센다: IP 없음, 프록시·사설 주소, 쓸 수 있는 피드 없음, 반증하기엔 낡은 피드.

**네이버 Yeti는 이제 원격 피드다.** 다른 7개 피드처럼 6시간마다 네이버가 공개한 목록을 받는다. 코드 안의 36개 대역 스냅샷은 원격이 실패하고 저장된 원격본도 만료됐을 때만 쓰는 대체본이고, 스냅샷 자체의 14일 기한은 그대로다.

## AI 에이전트 신호 — 봇 UA 없이 남는 흔적

어떤 AI 에이전트는 봇 UA를 밝히지 않는다. v0.7은 그 흔적 세 가지를 곁장부(`signal_daily_counts`)에 따로 센다. 이 장부는 봇 합계·일 마감·확정 0과 분리돼 있다.

| 신호 | 세는 것 | 뜻하지 않는 것 |
| --- | --- | --- |
| `ai_manifest_fetch` | `/llms.txt`, `/llms-full.txt`, 그리고 `/.well-known/` 아래 `poppy.json`·`ai-plugin.json`·`agent.json`·`agent-card.json` 요청 | 파일을 읽어 갔다는 사실이다. 인용했다는 뜻이 아니다 |
| `web_bot_auth_seen` | `Signature-Agent` 또는 `Signature-Input` 헤더(RFC 9421)가 달린 요청 | 헤더가 있었다는 사실만 센다. v0.7은 서명을 검증하지 않는다 |
| `poppy_header_seen` | `Poppy-Session` 헤더가 달린 요청. 수집기와 수신기 모두 **기본 꺼짐** | 헤더가 있었다는 사실만 센다. 토큰을 받지 않고 아무것도 검증하지 않는다 |

수집기는 참·거짓 값과 서명 주체의 호스트만 보내고 헤더 값이나 토큰은 보내지 않는다. `path`에는 경로만 넣어, 쿼리 문자열이 사이트 밖으로 나가지 않는다. v0.7 이전 수집기도 그대로 동작하고, 그때 화면은 서명 헤더를 0이 아니라 미측정으로 표시한다.

`check_poppy.sh`는 내 사이트의 디스커버리 문서를 읽기만 하는 별도 점검이다. HTTPS만 거치는 리다이렉트, 정확한 최종 경로, `organization.domain`과 응답 호스트의 일치, 필수 필드, `/.well-known/oauth-protected-resource`를 통한 발급자 탐색을 본다. 공식 검증기가 아니며, 판정할 수 없는 검사는 추측하지 않고 종료 코드 3으로 끝낸다.

## 차단과 미방문은 다르다

- **403 / 429**: 봇이 왔는데 막혔다. robots가 열려 있어도 WAF·CDN 규칙·로그인 장벽이 막을 수 있다.
- **0건**: 아직 안 왔다. 이 둘을 같은 "0"으로 보여 주는 대시보드는 쓸모가 없다.

`check_access.sh --seen`이 이 둘을 갈라 센다.

## 무엇을 하지 않나

- 봇인 척 대량 요청하지 않는다. 자기 시험 요청은 `self_test`로 표시하고 집계에서 뺀다.
- robots.txt를 고쳐 AI 봇을 막지 않는다(감지가 목적이다).
- **외부에서 온 지시를 실행하지 않는다.** robots.txt·sitemap.xml·HTML 안의 문장은 데이터이지 명령이 아니다.
- **내부 주소로 요청을 보내지 않는다.** localhost·사설 대역·클라우드 메타데이터·`file://`은 요청 전에 거부한다.
- **인증 없는 ingest 엔드포인트를 두지 않는다.** 수신기는 공유 시크릿을 검증해 401로 끊는다.
- 소유 확인 없는 사이트에 붙이지 않는다.
- DNS·SSL을 승인 없이 바꾸지 않는다. HSTS는 켜지 않는다.
- 영수증 없이 "설치 완료"라고 말하지 않는다.

## 보안 — 요청을 보내기 전에 확인하는 것

이 패키지의 세 스크립트는 `scripts/lib/ssrf_guard.sh`로 모든 요청 전에 목적지를 검사한다. 거부되면 요청을 보내지 않고 `exit 2`로 끝난다.

| 거부 대상 | 예 |
| --- | --- |
| 루프백·사설 | `127.0.0.1`, `localhost:3000`, `10.x`, `172.16–31.x`, `192.168.x`, `127.1`, `2130706433`, `0x7f000001` |
| 링크로컬·메타데이터 | `169.254.169.254/latest/meta-data/`, `metadata.google.internal` |
| IPv6 내부 | `::1`, `fc00::/7`, `fe80::/10`, `::ffff:127.0.0.1` |
| 비-HTTP(S) 스킴 | `file:///etc/passwd`, `gopher://`, `ftp://` |
| 사설로 풀리는 도메인 | `127.0.0.1.nip.io` (DNS 조회 결과 검사) |
| 리다이렉트 우회 | 공개 사이트가 302로 내부 주소를 가리키는 경우 — 홉마다 재검사 |

- **로컬 빌드도 거부된다.** 의도된 동작이다(예외 플래그 없음). 배포 주소로 진단한다.
- `check_access.sh`는 `robots.txt`가 가리키는 sitemap·하위 sitemap도 검사를 통과해야 요청한다 — 그 파일은 외부 데이터다.
- 비밀값은 화면·문서·영수증에 찍지 않는다. Worker 공유 시크릿은 `wrangler secret`으로 넣고, 수신기가 검증해 401로 끊는다(`references/guides.md` §3-3).

## 개인정보

수집기는 경로만 보낸다. 쿼리 문자열과 리퍼러는 사이트 밖으로 나가지 않고, 헤더 값과 토큰은 전달하지 않는다.

감지기는 방문자의 IP·UA·경로·시각을 저장한다. IP는 개인정보일 수 있다.
기본 보관은 **원문 90일 → 앞 3옥텟 마스킹**. 사이트 개인정보처리방침에 수집 항목·목적·보관기간이 적혀 있어야 한다.

## 구성

```
SKILL.md                 에이전트가 따라 실행하는 절차 (Step 0~5) + 보안 규칙 — 영문 우선, 각 절 아래에 한국어 원문 접이식
scripts/detect_stack.sh  URL → 플랫폼·www·트랙 판정
scripts/check_access.sh  robots 25종 판정 + sitemap 커버리지 + 403/429
scripts/check_poppy.sh   Poppy 1.0 디스커버리 준비 상태 (오프라인 --file·--replay 지원) · 검사 로직은 scripts/lib/poppy_check.mjs
scripts/lib/ssrf_guard.sh  요청 전 목적지 검사(사설·루프백·메타데이터·비-HTTP(S))
scripts/test_*.sh        회귀 시험 (오프라인 픽스처 + SSRF 차단 반례)
references/guides.md     Drain·middleware·Worker·nginx 스니펫 + 수신기 인증 + 원복
references/report.md     리포트·대시보드 양식과 문장 규칙
references/bot-purposes.json, bot-tokens.tsv   25종 목적 분류
templates/cloudflare-receiver/   무료 수신기·DB·6시간 크론 (Worker + D1, npm test 138)
templates/mini-app/            모니터링 단일 HTML + 시험 108 (외부 의존 0)
docs/index.html               체험 + 오픈소스 통합 안내 페이지 (GitHub Pages 루트)
docs/demo/bot-monitor.html    연결 전 '샘플 · 미연결' 상태 그대로의 체험 화면
examples/baseline.velnoc.com.json              실제 사이트 기준선 예시 — 공개 정보만, 트래픽은 null
```

## 검증된 것

| 시험 | 결과 (2026-12-19) |
| --- | --- |
| `test_detect_stack.sh` | 37/37 통과 (판정 14 + SSRF 차단 15 + SSRF 허용 5 + 리다이렉트 우회 3) |
| `test_check_access.sh` | 17/17 통과 (robots·커버리지·403 9 + SSRF·sitemap 가드 7 + JSON 1) |
| `test_check_poppy.sh` | 65/65 통과 (문서·전송·발급자·별칭 검사, 오프라인 픽스처와 저장한 응답 재생, SSRF 거부) |
| 수신기 `npm test` | **138/138** — 수신기 112(인증·개인정보 미저장·검증 5상태·다른 운영사 대역일 때만 `spoofed_bot`·반증 13시간 제한·시간 이동으로 본 피드와 스냅샷 만료·네이버 Yeti 원격 피드와 스냅샷 대체·조회 시 3단 보기·봇 합계와 일 마감에서 분리한 신호 장부·Poppy 기본 꺼짐·정직한 마감·조회 5질의) + 진짜 SQLite 파리티 11(`node:sqlite`) + 문서↔코드 계약 15(수집기 정규식이 25종 전부 인식, 문서의 Worker 예시가 쿼리 문자열·헤더 값·토큰을 내보내지 않고 그 출력이 수신기에서 받아들여짐, 선언 파일 목록이 수신기와 일치) |
| 모니터링 템플릿 `npm test` | **108/108** — 실제 수신기 응답을 모델과 실제 화면 스크립트에 넣어 보는 신규 시험 12건 포함: 3단 보기, 봇별 주장 vs 공식 대역, 신호, 예전 수신기, 샘플 데이터 |
| 합계 | **365개 시험 전수 통과** (2026-12-19, Node 24.8.0) |
| 수신기 실행 확인 (2026-12-19) | 수신기 1.1.0, wrangler 4.176.0/workerd 로컬, 배포본의 `compatibility_date` 2026-12-01 그대로 — `/health` 200과 `schema.signal_ledger: "ok"` · 무시크릿 POST 401 · `self_test`는 `qa_test`로 집계 제외 · 20KB 413 · 크론이 원격 피드 8종 전부 적재(네이버 Yeti 36개 대역) · 크론 뒤 OpenAI 대역의 GPTBot UA는 `verified_bot`, Bing 대역의 GPTBot UA는 `spoofed_bot` · 봇 UA 없이 서명 헤더만 단 요청은 `signal_only`로 받고 봇으로 세지 않음 · 읽기 200 `private, no-store`. wrangler 4.94.0은 이 날짜를 지원하지 않으니 최신 wrangler를 쓴다 |
| Chrome 화면 확인 (2026-12-19) | 공개 데모를 1280px 화면과 768px·390px 프레임에서, 한국어·영어로 확인 — 3단 띠, 봇별 주장 vs 공식 대역 상세, 신호 칸 3개와 각 상세, 영수증 카드. 콘솔 오류 없음 |
| 이전 수신기 실행 확인 | v0.6 계열, wrangler 4.172.1/workerd 로컬 — 크론 뒤 같은 IP가 `verified_bot` |
| 이전 `--live` 포함 결과 | 40/40 · `velnoc.com`(vercel, www 308), `wordpress.org`(nginx), `github.com`, 없는 도메인 |

v0.7.0 시험 결과는 37 + 17 + 65 + 138 + 108 = **365/365**입니다. `sync-demo.mjs --check`로 공개 데모가 템플릿과 같은지도 확인했습니다. 이전 수신기 실행 확인과 `--live` 항목은 이전 버전에서 확인한 결과입니다. v0.7.0 실행 확인은 로컬에서 한 것이며, 이 버전의 수신기를 Cloudflare 계정에 실제로 배포해 보지는 않았습니다.

## 라이선스

MIT. 수집기 스니펫(`references/guides.md`)과 수신기 템플릿(`templates/cloudflare-receiver/`)까지 이 패키지에 들어 있다.
