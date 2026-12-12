[English (EN)](README.md) | 한국어 (KO)

# AI 봇 로거 — 설치 마법사

**홈페이지를 새로 만들거나 고칠 때, UI를 만지기 전에 제일 먼저 설치하는 것.**
URL 하나만 넣으면 무엇으로 만든 사이트인지 스스로 알아내고, 그 사이트에 맞는 설치 경로를 골라 5분 만에 AI 봇 출입 감지기를 붙인다.
설치가 끝나면 매일 열어 볼 **모니터링 화면(단일 HTML)** 까지 같이 생성된다.

```sh
./scripts/detect_stack.sh example.com     # 무엇으로 만들었나
./scripts/check_access.sh example.com     # AI 봇이 들어올 수 있나
```

**바로 보기**

- 체험 + 오픈소스 안내 페이지 — https://hungryangel.github.io/ai-bot-logger-setup/
- 저장소 — https://github.com/hungryangel/ai-bot-logger-setup
- 릴리스 — https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.5.4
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
| 모니터링 화면 | `templates/mini-app/bot-monitor.html` — 설정 3값만 치환하면 끝나는 단일 HTML (v0.5.3)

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
- 저장: 하루 × 사이트 × 봇 × 목적 × 검증상태 건수, 날짜별 마감 대사, 피드 CIDR, 일별 솔트 HMAC. **원문 IP·UA·경로는 저장하지 않고** 92일 뒤 정리한다
- 대신 **역DNS·ASN 검증과 페이지별 커버리지는 못 한다** — 원문 IP·경로를 안 남기는 선택의 비용이다
- 검증 범위: `verified_bot` / `unverified` / `not_checked`(피드 없음·24h 만료) / `not_verifiable`(공개 정본 없음)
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
- **보여 주는 것** — AI 인용용 헤드라인(검증됨/대역 밖/검증 못 함/검증 수단 없음 분리), 학습용·전통검색 다른 줄, 봇별 방문, 7일 막대, 복사되는 **작업 기록 요약(Activity receipt)**.
- **보여 주지 않는 것** — 목적 합산, 페이지별 순위, 403/429 차단, 적대적 접근(`/.env` 스캔) — 수신기가 경로·상태코드를 저장하지 않는다. 그래서 화면이 “없는 숫자”를 만들지 않는다.
- **연결 전** — 모든 카드에 `샘플` 배지와 “실제 기록 아님” 배너. 샘플을 실측처럼 보이게 두지 않는다.
- **토큰** — HTML에 심지 않는다. 화면에서 한 번 붙여넣고 `sessionStorage`의 **그 HTTPS 주소별 키**에만 남긴다. `http://` 주소는 받지 않고, 주소 변경·공개 전환·연결 해제 때 즉시 지운다.
- **브라우저에서 읽으려면** — 수신기 `READ_CORS_ORIGINS`에 그 페이지의 출처를 넣는다(정확히 일치만, `*` 불가). 기본은 꺼짐.
- **0건의 뜻** — 수신기가 그날 6시간 크론 **칸**을 모두 채우고 **그 사이트의 수집 경로가 그날 실제로 돌았다는 증거(수집 건수)**가 있으며 거절한 줄이 없을 때만 그날의 0을 **확정 0**으로 쓴다. 하트비트만 있는 날은 `수집 미확인(receiver_alive)`, 설치한 날·크론을 놓친 날·아직 끝나지 않은 오늘은 `미마감(not_closed)`이고, 그 0은 0이 아니라 **모름**이다.
- **7일 막대의 0(v0.5.3)** — 같은 규칙이 차트에도 그대로 간다. 마감된 날(`complete`)의 0만 `0건`이고, `미마감`·`수집 미확인` 날의 0은 빗금 막대에 `미확인`·`미확인 · 미마감`, `일부 누락` 날의 0은 빗금에 `미확인 (일부 누락)`이다. 양수가 있어도 툴팁은 `기록 N건 · 미마감`·`기록 N건 · 일부 누락`으로 상태를 병기한다. 영수증과 내보내기 텍스트는 같은 날을 `0이 확정 0이 아닌 날` 목록에 같은 태그로 적고, 모든 날이 마감일 때만 `모든 날 마감 — 0은 확정 0입니다`라고 쓴다.
- **공개 읽기(무인증)** — 기본은 꺼짐. 켜면 최근 7일 고정 창만 돌려주고(분당 20회, 60초 데이터센터 캐시), 무엇보다 **무료 한도는 계정 단위**라 사이트 전체 라우트 수집기와 같은 계정에서 켜면 수집까지 멈출 수 있다. 같은 계정에서는 켜지 않고, 수집기 라우트는 fail open으로 둔다.
- **환경** — 피클 앱의 미니앱 화면처럼 외부 네트워크가 막힌 곳에서는 API에 직접 닿지 않아 `샘플 · 미연결`로 남는다(거짓 숫자를 만들지 않는다). 일반 브라우저·정적 호스팅에서는 그대로 돈다.

## 봇은 목적이 다르다 — 합치면 뜻이 없다

| 그룹 | 뜻 | 봇 |
| --- | --- | --- |
| **AI 인용용** | 지금 AI 답변이 페이지를 읽으러 온다 | OAI-SearchBot · ChatGPT-User · Claude-SearchBot · Claude-User · PerplexityBot · Perplexity-User · MistralAI-User · GrokBot · YouBot · Google-CloudVertexBot · Shap-User(중계) |
| 학습용 | 모델 학습용 수집. 오늘의 인용과 직접 연결되지 않는다 | GPTBot · ClaudeBot · Meta-ExternalAgent · cohere-ai · AI2Bot · DeepSeekBot · Bytespider · QwenBot |
| 전통 검색 | 인덱스 재료 | Googlebot · bingbot · Applebot · **Yeti** |
| 집계 제외 | 광고 수집·미리보기 | Ads-Naver · Blueno |

리포트는 **인용용을 헤드라인**으로, 학습용을 별도 줄로 쓴다. `AI 방문 12건` 같은 합산은 만들지 않는다.

표의 봇은 **판정 대상 25종**이다. 정본 18종에 최근 확장으로 7종(DeepSeekBot · Bytespider · QwenBot · GrokBot · YouBot · Google-CloudVertexBot · 중계형 Shap-User)을 더했다. 벤더가 목적을 문서로 밝히지 않은 봇은 우리가 배치한 것이므로 레지스트리에 `assumed: true`로 표시한다.

**중계는 모델이 아니다.** `Shap-User/0.1.0`(`via Parallel`)은 누군가를 대신해 페이지를 가져오는 공용 에이전트다 — 모세 4모델 시험의 19건도 모두 이 중계로 들어왔다. 인용용 버킷에 `relay: true`로 넣되, **DeepSeek·GPT 같은 개별 모델로는 절대 쪼개지 않는다**: UA 하나로는 어느 모델이 시켰는지 알 수 없다. 직접 오는 UA 하나가 알려 주는 것은 서비스이지, 그 뒤의 사람이나 모델이 아니다.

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

이 패키지의 두 스크립트는 `scripts/lib/ssrf_guard.sh`로 모든 요청 전에 목적지를 검사한다. 거부되면 요청을 보내지 않고 `exit 2`로 끝난다.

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

감지기는 방문자의 IP·UA·경로·시각을 저장한다. IP는 개인정보일 수 있다.
기본 보관은 **원문 90일 → 앞 3옥텟 마스킹**. 사이트 개인정보처리방침에 수집 항목·목적·보관기간이 적혀 있어야 한다.

## 구성

```
SKILL.md                 에이전트가 따라 실행하는 절차 (Step 0~5) + 보안 규칙 — 영문 우선, 각 절 아래에 한국어 원문 접이식
scripts/detect_stack.sh  URL → 플랫폼·www·트랙 판정
scripts/check_access.sh  robots 25종 판정 + sitemap 커버리지 + 403/429
scripts/lib/ssrf_guard.sh  요청 전 목적지 검사(사설·루프백·메타데이터·비-HTTP(S))
scripts/test_*.sh        회귀 시험 (오프라인 픽스처 + SSRF 차단 반례)
references/guides.md     Drain·middleware·Worker·nginx 스니펫 + 수신기 인증 + 원복
references/report.md     리포트·대시보드 양식과 문장 규칙
references/bot-purposes.json, bot-tokens.tsv   25종 목적 분류
templates/cloudflare-receiver/   무료 수신기·DB·6시간 크론 (Worker + D1, npm test 95)
templates/mini-app/            모니터링 단일 HTML + 시험 40 (외부 의존 0)
docs/index.html               체험 + 오픈소스 통합 안내 페이지 (GitHub Pages 루트)
docs/demo/bot-monitor.html    연결 전 '샘플 · 미연결' 상태 그대로의 체험 화면
examples/baseline.velnoc.com.json              실제 사이트 기준선 예시 — 공개 정보만, 트래픽은 null
```

## 검증된 것

| 시험 | 결과 (2026-12-11) |
| --- | --- |
| `test_detect_stack.sh` | 37/37 통과 (판정 14 + SSRF 차단 15 + SSRF 허용 5 + 리다이렉트 우회 3) `--live` 포함 40/40 |
| `test_check_access.sh` | 17/17 통과 (robots·커버리지·403 9 + SSRF·sitemap 가드 7 + JSON 1) |
| 수신기 `npm test` | **95/95** — 수신기 76(인증·개인정보 미저장·검증 4상태·정직한 마감: 하트비트만 있는 날은 `receiver_alive`, 부분/미마감 날은 `confirmed_zero` 금지, 크론 칸 하트비트, 조회 중 수집이 끼어드는 경합에서도 `complete`+`confirmed_zero` 불가, 읽기 질의 4회 고정) + 진짜 SQLite 파리티 9 + 문서↔코드 계약 10(수집기 정규식이 판정 25종을 모두 잡는지·문서의 Vector 예제가 수신기 시크릿 헤더와 계약 몸통을 보내는지·문서 예제 몸통이 실제로 202로 집계되는지) |
| 모니터링 템플릿 `npm test` | **101/101** — **v0.6 UI 2안 21건**(결론 한 줄·마감된 날끼리만 직전 6일 비교(기준 5건 미만은 % 없음)·스파크라인·4주 출입 달력·봇별 작은 다중 — 503 날은 어디서도 `미측정`, 진짜 수신기의 `days=6`/`days=28` 응답 수용, 공개 읽기 요청 1건 유지, 데모·템플릿 동기화) · 정적·모델·경계 + 레지스트리 산출값·EN/KO 동기화·토큰 origin 결박·`not_closed`/`receiver_alive`·7일 막대 판정(마감된 날의 0만 `0건`, 미확인·일부 누락의 0은 빗금 `미확인`, 양수는 `기록 N건 · 일부 누락`, 차트와 내보내기 문장의 날짜 목록 일치)·API→모델→영수증 경합 확인(조회 중 수집이 끼어도 확정 0 없음)·v0.5.1 localStorage 열쇠 정리·미수집 표시·**v0.5.4 '기록 도착' 분자**(수집 증거가 있는 지난 대상일만 도착 — 지난 `not_closed`·`receiver_alive`·응답 없음은 제외, 판정 행이 없는 날은 그날 방문이 있을 때만. L1~L6 + 기존 6/6 세 사례)·**v0.5.4 화면 실실행 시험 6건**(실제 `bot-monitor-ui` 스크립트를 DOM 대역에서 돌려 그린 글자를 읽는다) |
| 합계 | **250개 시험 전수 통과** (2026-12-12, Node 24.8.0) |
| 수신기 실런타임 | wrangler 4.172.1/workerd 로컬 — `/health` 200 · 무시크릿 POST 401 · `self_test` 200 `qa_test` · 20KB 413 · 크론이 피드 8종 적재 · 읽기 200 `private, no-store` · 크론 뒤 `verified_bot` |
| `--live` | `velnoc.com`(vercel, www 308), `wordpress.org`(nginx), `github.com`, 없는 도메인 |

2026-12-12 재실행(Node 24.8.0, 브랜치 `feat/ui-v0.6-claude`): 37 + 17 + 95 + 101 = **250/250**.

## 라이선스

MIT. 수집기 스니펫(`references/guides.md`)과 수신기 템플릿(`templates/cloudflare-receiver/`)까지 이 패키지에 들어 있다.
