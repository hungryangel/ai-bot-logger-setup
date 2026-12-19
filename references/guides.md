# 참조 가이드 — Vercel Log Drain · Next.js middleware · Cloudflare Worker · Nginx

이 문서는 `bot-logger-setup` 스킬이 트랙 A/B에서 실제로 복사해 쓰는 스니펫 모음이다.
**모든 스니펫은 자기 도메인·수신 URL로 바꿔서 쓴다.** 확인한 사실에는 확인 날짜를 붙였고, 확인하지 못한 것은 "미확인"이라고 적었다.

표시: 🟢 무해(로그만) · 🟡 코드 변경 · 🔴 DNS·SSL 변경(원복 절차 필수)

---

## 0. 수신기 계약 v0.1 (이 패키지가 가정하는 것)

로거는 "수집"과 "저장"이 분리되어 있다. 수집기(Drain·middleware·Worker·nginx)는 아래 모양의 JSON을 수신 엔드포인트로 보낸다. 수신기가 다르면 **필드 이름만 맞추면** 된다.

```json
{
  "schema": "velnoc.bot_event.v1",
  "ts": "2026-12-09T15:22:46.123Z",
  "source": "vercel-drain",
  "host": "example.com",
  "path": "/",
  "method": "GET",
  "status": 200,
  "ua": "GPTBot/1.2 (+https://openai.com/gptbot)",
  "ip": "20.171.206.14",
  "asn": 8075,
  "country": "US",
  "self_test": false,
  "bot": {
    "claimed": "GPTBot",
    "category": "training",
    "verification": "ip_list_match",
    "verified": true
  }
}
```

규칙 다섯:

0. **수집 엔드포인트를 인증 없이 열지 않는다.** 모든 수집기(§1~§4)는 POST에 공유 시크릿을 붙이고, 수신기는 그것을 **검증해 틀리면 401로 끊는다**. 인증이 없는 ingest URL은 무단 POST 폭탄(로그 위조·저장소 오염·요금 폭증)의 입구다. 경로별 방식: Drain=`x-vercel-signature`(HMAC-SHA1) · Worker·middleware·vector=`x-bot-logger-secret`(공유 시크릿) 또는 본문 `HMAC-SHA256` 서명. 상세는 §3-3.
1. **이미 돌아가는 수신기가 있으면 그것을 쓴다.** 예: `velnoc-bot-logger-live`의 `/v1/sites/<slug>/bot-activity`(schema_version 1.0)처럼 운영 중인 API가 있으면 새 스키마를 만들지 말고 필드만 맞춘다. 아래 수집기 스니펫이 넘기는 `path`·`status`·`ua`·`ip` 네 필드면 어떤 수신기에도 붙는다. **없으면 이 패키지의 `templates/cloudflare-receiver/`를 그 계정에 배포한다(§3-4)** — 경로(`/api/ingest`, `/v1/sites/:slug/bot-activity`)와 스키마가 이 계약 그대로다. `/health`는 이 템플릿에만 있는 **선택 경로**이고, 다른 수신기에서는 404일 수 있다 — 수신기가 살아 있는지는 **읽기 경로의 401**로 확인한다(`SKILL.md` 3-2).
2. `self_test: true`는 **사람이 넣은 시험 요청**이다. 대시보드·집계에서 실제 AI 방문과 절대 합치지 않는다.
3. `verification`은 `ip_list_match` / `rdns_fcrdns` / `asn_match` / `signature` / `none`. `verified`는 이 중 하나 이상 통과를 뜻하며, **UA만 보고는 절대 true가 아니다**.
4. `ip`는 개인정보일 수 있다. 기본 보관은 **원문 90일 후 앞 3옥텟 마스킹**(예: `20.171.206.0`)을 권한다. 사이트 개인정보처리방침에 수집 항목·목적·보관기간을 적는 것은 설치자의 몫이고, 스킬은 대신 써 넣지 않는다.
5. **`path`에는 경로만 넣는다 — 쿼리 문자열을 보내지 않는다.** 쿼리에는 검색어·이메일·예약번호·토큰이 실린다. 수집기는 `url.pathname`만 보내고(§3-2), nginx는 쿼리를 잘라 낸 값만 로그에 남긴다(§4). `referer`도 같은 이유로 보내지 않는다. 이 패키지 수신기는 경로를 저장하지 않지만(§3-4), 다른 수신기는 저장할 수 있으므로 **보내는 쪽에서 끊는다.**

### 0-1. 신호 (v0.7 · 선택) — 봇 UA가 아닌 AI 에이전트의 흔적

브라우저처럼 보이는 AI 에이전트는 UA로 잡히지 않는다. 대신 두 가지 흔적을 남긴다: **AI 전용 선언 파일을 읽어 가고**(`/llms.txt`·`/.well-known/poppy.json` 등), **서명 헤더를 단다**(`Signature-Agent`·`Signature-Input`, RFC 9421). 수집기가 이 요청도 보내면 수신기는 **봇 집계와 분리된 신호 장부**에 건수만 적는다.

```json
"path": "/llms.txt",
"signals": { "v": 1, "web_bot_auth": true, "signature_agent": "chatgpt.com" }
```

| 필드 | 뜻 | 수신기가 하는 일 |
| --- | --- | --- |
| `path` | 요청 경로(쿼리 없음) | 선언 파일 6종과 **정확히 같으면** `ai_manifest_fetch` +1. 경로는 저장하지 않는다 |
| `signals.v` | `1` — 이 수집기는 봇 UA가 아닌 요청의 신호도 보낸다 | 이 표시가 있어야 "봇 UA 아닌 요청 0건"을 **0으로** 읽는다. 없으면 `null`(모름) |
| `signals.web_bot_auth` | 서명 헤더가 있었다(`true`) | `web_bot_auth_seen` +1. **서명은 검증하지 않는다** |
| `signals.signature_agent` | `Signature-Agent`의 호스트만(예: `chatgpt.com`) | 알려진 호스트는 이름표로, 나머지는 `other`. 값은 저장하지 않는다 |
| `signals.poppy` | `{session, version, extensions, channel}` — Poppy 헤더가 있었다 | **기본 꺼짐.** 수집기 스위치와 수신기 `POPPY_SIGNALS=on`이 둘 다 켜져야 센다 |

세 가지를 지킨다.

- **신호만 실어 온 요청(봇 UA 아님)은 봇으로 세지 않는다.** 봇 합계·일 마감·확정 0에 들어가지 않는다.
- **헤더 값·토큰 원문을 보내지 않는다.** `Poppy-Session`의 JWT, `Signature`·`Signature-Input`의 값은 수집기 밖으로 나가지 않는다. 있었다는 사실(`true`)과 운영사 호스트만 보낸다.
- **신호는 '읽어 갔다'·'헤더가 있었다'까지다.** 인용했다·서명이 맞다·예약했다로 읽지 않는다.

---

## 0-2. 수집기 × 수신기 지원 조합표 (2026-12-11)

수집기와 수신기는 **별개**다. 둘의 인증·형식이 맞지 않으면 로그는 401·400으로 사라지고, 수집기는 그 실패를 삼킨다(`.catch(() => {})`) — 그래서 화면에는 영원히 0이 쌓인다. **아래 표에 없는 조합은 붙이지 않는다.**

| 수집기 (어디서) | 보내는 인증 | 본문 형식 | 이 패키지 수신기 `templates/cloudflare-receiver` | 다른 수신기(예: 운영 중인 velnoc 수신기) |
| --- | --- | --- | --- | --- |
| Cloudflare Worker (§3-2) | `x-bot-logger-secret` | `velnoc.bot_event.v1` 1건 | ✅ 지원 | 필드만 맞추면 됨(§0 규칙 1) |
| Next.js middleware (§2) | `x-bot-logger-secret` | `velnoc.bot_event.v1` 1건 | ✅ 지원 — 단 **`www`만 수집**한다(apex는 미수집, §2) | 같다 |
| nginx 접속 로그 + Vector (§4) | `x-bot-logger-secret` | `velnoc.bot_event.v1` 1건 | ⚠️ **예시만 — 이번 판에서 실 vector 실행으로 검증하지 않았다** | 실측 전에는 `✅`로 말하지 않는다 |
| Vercel Log Drain (§1) | `x-vercel-signature` (HMAC-SHA1), 본문은 로그 **배열** | Vercel 로그 JSON | ❌ **미지원** — 템플릿은 Vercel 서명·배열 형식을 검증하지 않는다 | 수신기에 Drain 어댑터가 있어야 함 |
| 본문 HMAC 서명(`x-bot-logger-signature`) | 헤더가 아니라 본문 서명 | 1건 | ❌ 미지원(헤더 시크릿만 받는다) | 수신기 수정 필요 |
| 웹훅/프록시가 헤더를 못 붙이는 환경 | — | — | ❌ 미지원 | 헤더를 붙일 수 있는 중계를 하나 둔다 |

**미지원 조합을 만났을 때 (지키는 규칙)**

1. 그 자리에서 **멈춘다.** 수집기만 붙이고 "설치 완료"라고 말하지 않는다 — 화면의 0은 '아직 안 옴'이 아니라 '보낸 것이 전부 거절됨'이 된다.
2. 영수증에 `collector_receiver: not_supported` 와 이유 한 줄(예: `drain signature not verified by receiver`)을 적는다.
3. 고를 수 있는 길을 하나 제시한다: ① 수신기에 그 인증·형식 어댑터를 추가 ② 수집기를 `x-bot-logger-secret` 방식으로 바꾼다(§2·§3-2 예제) ③ 수신기를 이 템플릿으로 새로 배포.
4. 수집기가 보내지 않는 봇이 있으면(예: 예전 8종 정규식) 그 사실도 영수증에 적는다 — 미니앱은 그 봇을 `0`이 아니라 **미수집**으로 표시한다(`collector_bots` 설정).

**트랙 A + 이 템플릿 = `www`만 수집된다.** Next middleware는 `www` 요청만 처리하고 apex는 Vercel 도메인 리다이렉트가 코드보다 먼저 끝난다. 그래서 이 조합의 영수증에는 `coverage: www_only`를 적고, apex 방문은 `0`이 아니라 `미수집`으로 말한다(2026-12-11 교차 판정 P0).

---

## 1. Vercel Log Drain 🟢

**전제(2026-12-09 문서 확인):** Drains는 **Pro·Enterprise**에서만 쓸 수 있다. Hobby는 업그레이드 없이는 불가. Pro 종량 **$0.50/GB**(비압축 JSON 기준).

**단계**

1. 수신 엔드포인트를 먼저 만든다(HTTPS, `POST`에 `200` 응답). 엔드포인트가 없으면 Drain은 만들어도 검증에서 실패한다.
2. Vercel → 프로젝트(또는 팀) → **Settings → Drains → Create** → *Custom endpoint*.
   - 데이터 타입: **Logs**
   - 포맷: **JSON**
   - Sources: **Static + Edge + Lambda** (정적 HTML·`robots.txt`가 바로 우리가 잡아야 하는 요청이다)
   - Sampling: **100%** (샘플링이 켜져 있으면 봇 요청이 조용히 빠진다)
3. 발급된 **Drain signature secret**을 수신기 환경변수에 넣는다.
4. 수신기에서 서명을 검증한다: `x-vercel-signature` = `HMAC-SHA1(secret, 원문 body)` hex — 2026-12-09 문서 확인.

```js
// 수신기(예: Next.js Route Handler / Cloudflare Worker)에서 서명 검증
import crypto from 'node:crypto';
const expected = crypto.createHmac('sha1', process.env.DRAIN_SECRET)
                       .update(await req.text(), 'utf8').digest('hex');
if (expected !== req.headers.get('x-vercel-signature')) return new Response('forbidden', { status: 403 });
```

**레코드 → 봇 이벤트 매핑** (스키마 2026-12-09 확인)

| 봇 이벤트 | Vercel 로그 필드 |
| --- | --- |
| `ip` | `proxy.clientIp` |
| `ua` | `proxy.userAgent[0]` (배열이다) |
| `path` | `proxy.path` |
| `status` | `proxy.statusCode` |
| `host` | `proxy.host` |
| `source` | `source` (`static`·`edge`·`lambda`·`redirect`·`firewall` 등) |
| 힌트 | `proxy.pathType` (`static`·`edge`·`func`…), `ja3Digest`/`ja4Digest` |

**반드시 알고 설치할 것 4개**

1. **`vercel logs`에는 정적 요청이 보이지 않는다.** 12/07 실측: `vercel.request.count`에는 `OAI-SearchBot` 홈 2·robots 3, `GPTBot` 홈 1·sitemap 1이 찍혔지만 `vercel logs`는 비어 있었다 → 원 IP·UA를 얻는 길은 Drain뿐이다.
2. **`www` 308은 빠질 수 있다.** 12/07·12/08 실측에서 `www → apex` 308 리다이렉트가 Drain에 **0/13, 0/6**으로 도착했다(apex 경로는 10/10 수신). 스키마에 `source: "redirect"`가 있으므로 **설정에 따라 다를 수 있다** — 설치 후 자기 사이트에서 직접 세라(§7). 빠지면 §2(middleware)로 www만 보완한다.
3. **샘플링 규칙**이 켜져 있으면 저빈도 봇이 사라진다. 봇은 사람보다 드물게 오므로 샘플링의 타격이 가장 크다.
4. **비용**: Pro는 GB당 과금. 레코드 1건 ≈ 300B → 4만 건/일 ≈ 12MB/일 ≈ 0.36GB/월 ≈ $0.18/월(계산 예시, 실제 필드 수에 따라 다름).

**원복:** Drain을 끄거나 삭제. 사이트 동작에는 영향이 없다(로그 사본만 끊긴다).

---

## 2. Next.js `middleware.ts` — www 308을 코드가 직접 처리 🟡

**왜 필요한가:** Vercel 프로젝트의 도메인 설정에 `www → apex` 자동 리다이렉트가 켜져 있으면, 그 308은 **내 코드가 실행되기 전에** Vercel 엣지에서 끝난다. 그래서 middleware도 Drain도 그 요청의 UA·IP를 못 본다(위 §1-2 실측).

**순서 (순서를 바꾸면 안 된다)**

1. Vercel → Settings → Domains에서 **`www` 도메인이 apex로 리다이렉트하는 설정을 끈다**(둘 다 "Production"으로 두고 리다이렉트 없음).
2. 아래 middleware가 그 리다이렉트를 대신한다 — 기록을 먼저 남기고 308을 돌려준다.
3. 배포 후 §7로 확인한다: `www`가 여전히 308이고, 수신기에 `source=middleware-www` 레코드가 남아야 한다.

```ts
// middleware.ts — 프로젝트 루트
// 범위: www만. apex는 Vercel 도메인 리다이렉트가 먼저 끝나므로 이 코드가 보지 못한다.
// 그래서 이 수집기의 커버리지는 www_only이고, 영수증에 그렇게 적는다(apex는 '미수집'이지 0이 아니다).
import { NextResponse, type NextRequest, type FetchNextEvent } from 'next/server';

// 이 저장소에는 npm 패키지가 없다. 수집은 아래 5줄짜리 fetch가 전부다.
// (@velnoc/bot-logger/edge 같은 없는 패키지를 import하면 배포가 깨진다 — 2026-12-11 정정)
function logBot(req: NextRequest, source: string) {
  return fetch(process.env.LOG_URL!, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bot-logger-secret': process.env.BOT_LOGGER_SECRET ?? '',   // ← 수신기가 검증한다(필수)
    },
    body: JSON.stringify({
      schema: 'velnoc.bot_event.v1',
      ts: new Date().toISOString(),
      source,
      host: new URL(req.url).host,
      path: new URL(req.url).pathname,
      method: req.method,
      ua: req.headers.get('user-agent') ?? '',
      ip: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '',
      self_test: /self-?test/i.test(req.headers.get('user-agent') ?? ''),
    }),
  }).catch(() => {});   // 수집 실패가 사이트 응답을 막지 않는다
}

export function middleware(req: NextRequest, event: FetchNextEvent) {
  const url = new URL(req.url);
  if (!url.hostname.startsWith('www.')) return;            // apex는 손대지 않는다
  event.waitUntil(logBot(req, 'middleware-www'));          // 응답 지연 0 (기다리지 않음)
  url.hostname = url.hostname.slice(4);
  return NextResponse.redirect(url, 308);
}
export const config = { matcher: '/:path*' };
```

**주의**

- `await`로 수집을 기다리면 모든 www 요청이 느려진다. `event.waitUntil`(fire-and-forget)을 쓴다.
- matcher가 정적 자산까지 잡으면 middleware 호출 수가 페이지뷰의 20~30배가 된다. www만 필요하면 `matcher`를 `'/:(path*)'` 대신 문서 경로로 좁히거나, 아래처럼 확장자로 거른다.
- 패키지를 쓰지 않고 직접 만들 경우, 수집 함수는 §0 계약 JSON을 POST하면 된다. 5줄이면 된다.

```ts
// 패키지 없이 최소 구현 (www 308만 잡기) — 템플릿 수신기(templates/cloudflare-receiver)와 바로 연결된다.
// 수신기는 `x-bot-logger-secret`을 검증하고 `velnoc.bot_event.v1` 단건만 받는다.
// 커버리지: www만(apex 미수집). 영수증에 coverage: www_only를 적는다.
const log = (req: Request) => fetch(process.env.LOG_URL!, { method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-bot-logger-secret': process.env.BOT_LOGGER_SECRET ?? '',   // ← 이 헤더가 없으면 수신기가 401로 끊는다
  },
  body: JSON.stringify({ schema: 'velnoc.bot_event.v1', ts: new Date().toISOString(), source: 'middleware-www',
    host: new URL(req.url).host, path: new URL(req.url).pathname, ua: req.headers.get('user-agent') ?? '',
    ip: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '', self_test: /self-?test/i.test(req.headers.get('user-agent') ?? '') }) })
  .catch(() => {});   // 수집 실패(401 포함)가 사이트를 막지 않는다
```

> **다른 수신기를 쓴다면** 인증 방식이 다르다. 이 패키지 수신기는 `x-bot-logger-secret`만 받고,
> Vercel Drain은 `x-vercel-signature`(HMAC-SHA1)를 쓴다. 아래 §0-2 조합표를 먼저 보고,
> 수신기가 지원하지 않는 조합이면 **설치를 멈추고 영수증에 그 이유를 적는다**.

**원복:** `middleware.ts` 삭제 → Vercel 도메인 리다이렉트 재활성화 → 재배포. (순서를 바꾸면 www가 잠시 404가 된다.)

---

## 3. Cloudflare Worker — 코드도 서버 로그도 없을 때 🟢+🔴

아임웹·카페24·워드프레스(관리만)·외주 사이트는 **서버 로그를 줄 수 없다**(아임웹은 서버 로그 미제공, 카페24는 기본 로그 없이 문의 시 최근 약 1주 FTP). 남은 길은 **DNS 앞단에 Cloudflare를 세우고 Worker가 모든 요청을 먼저 보게 하는 것**이다. 이 경로는 `www` 포함 100% 수집된다.

### 3-1. 🔴 도메인을 Cloudflare로 옮긴다 (가장 위험한 단계)

1. **지금 DNS 레코드를 전부 캡처**한다(스크린샷 + `dig` 출력). A·AAAA·CNAME·MX·TXT(SPF·DKIM·도메인 소유확인)·CAA.
2. Cloudflare에 사이트 추가 → 플랜 Free → 표시된 NS 2개를 도메인 등록업체(가비아·후이즈·카페24 등)에서 교체.
3. Cloudflare DNS에 1번 레코드를 **그대로** 옮긴다. 처음에는 **프록시 끔(회색 구름)** — 여기서 사이트가 정상인지 먼저 확인한다.
4. SSL/TLS 모드: **Full (strict)**. 오리진(빌더)이 제공하는 인증서를 그대로 쓰거나, Cloudflare Origin Certificate를 오리진에 설치할 수 있어야 한다.
   - **Flexible은 쓰지 않는다** — 오리진이 http로 받아 리다이렉트 루프가 난다.
   - **HSTS는 켜지 않는다** — 문제가 생겼을 때 되돌릴 수 없게 만든다.
5. 카페24 쇼핑몰의 기본 SSL처럼 **오리진 인증서를 바꿀 수 없는 상품은 이 경로에서 제외**한다(3자 검토 12/05 지적).

**깨지는 순서(실패 지점)**: ① 빌더가 도메인 소유확인을 TXT로 하는 경우 → 위임 후 TXT가 사라져 인증 만료 ② 빌더 SSL이 자체 발급이면 Full(strict)에서 526 ③ 오리진이 Host 헤더를 보고 리다이렉트하면 루프 ④ 레코드 누락(MX·SPF)으로 메일 장애.

**원복(5분):** 도메인 등록업체에서 NS를 원래 값으로 되돌린다. **위임 전 NS 값을 반드시 적어 둔다.** TTL을 미리 300초로 낮추면 전파가 빨리 끝난다.

### 3-2. Worker 배포 🟢

```js
// worker.js — 봇이거나 AI 신호가 있으면 기록하고, 무조건 오리진으로 그대로 넘긴다.
// BOT-TOKENS-START  (판정 25종 전체 — 수신기 src/bots.mjs의 ua 토큰과 같아야 한다. 계약 시험이 대조한다.)
const BOT = /(google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)/i;
// BOT-TOKENS-END
// ↑ robots.txt 제어 토큰(Google-Extended·Applebot-Extended)은 UA에 나오지 않으므로 여기 넣지 않는다.
// AI-MANIFESTS-START  (AI 에이전트용 선언 파일 6종 — 수신기 src/signals.mjs의 AI_MANIFESTS와 같아야 한다. 계약 시험이 대조한다.)
const MANIFEST = /^\/(llms\.txt|llms-full\.txt|\.well-known\/(poppy|ai-plugin|agent|agent-card)\.json)$/i;
// AI-MANIFESTS-END
const POPPY_OBSERVE = false;   // Poppy 헤더 관측. 기본 꺼짐 — 켜려면 수신기의 POPPY_SIGNALS=on도 필요하다(두 열쇠).

// Signature-Agent 값에서 운영사 호스트만 남긴다(경로·키 id·따옴표는 버린다). 못 읽으면 'unparsed'.
function agentHost(value) {
  const m = /https:\/\/([a-z0-9.-]+)/i.exec(String(value || ''));
  return m ? m[1].toLowerCase() : 'unparsed';
}

export default {
  async fetch(request, env, ctx) {
    const h = request.headers;
    const ua = h.get('user-agent') || '';
    const url = new URL(request.url);
    // 서명 헤더(RFC 9421 · Web Bot Auth)와 Poppy 헤더는 '있었다'는 사실만 본다. 값·토큰은 보내지 않는다.
    const signed = h.has('signature-agent') || h.has('signature-input');
    const poppy = POPPY_OBSERVE && (h.has('poppy-session') || h.has('poppy-version'));
    if (BOT.test(ua) || MANIFEST.test(url.pathname) || signed || poppy) {
      const cf = request.cf || {};
      const signals = { v: 1 };
      if (signed) {
        signals.web_bot_auth = true;
        if (h.has('signature-agent')) signals.signature_agent = agentHost(h.get('signature-agent'));
      }
      if (POPPY_OBSERVE) signals.poppy_observe = true;
      if (poppy) {
        signals.poppy = {
          session: h.has('poppy-session'), version: h.get('poppy-version') || '',
          extensions: h.has('poppy-extensions'), channel: 'web',
        };
      }
      ctx.waitUntil(fetch(env.LOG_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bot-logger-secret': env.BOT_LOGGER_SECRET,   // ← 수신기가 이 값을 검증한다 (필수)
        },
        body: JSON.stringify({
          schema: 'velnoc.bot_event.v1', ts: new Date().toISOString(), source: 'cloudflare-worker',
          host: url.host, path: url.pathname, method: request.method,   // 경로만 — 쿼리 문자열(url.search)은 보내지 않는다
          ua, ip: h.get('cf-connecting-ip'), asn: cf.asn || null,
          country: cf.country || null, self_test: /self-?test/i.test(ua), signals,
        }),
      }).catch(() => {}));          // 수집 실패(401 포함)가 사이트를 막지 않는다
    }
    return fetch(request);           // 그대로 오리진(빌더)으로
  },
};
```

- **보내는 요청이 늘지 않는다.** 봇 UA에 더해 선언 파일 6종과 서명 헤더가 달린 요청만 추가로 보낸다 — 사람의 일반 페이지뷰는 여전히 보내지 않는다.
- **쿼리 문자열은 Worker 밖으로 나가지 않는다.** `?email=…`·`?token=…`이 붙은 요청도 수신기에는 경로만 간다.
- 예전 판(v0.6)의 Worker를 그대로 두어도 수집은 계속된다. 다만 수신기는 "봇 UA가 아닌 요청의 신호"를 **0이 아니라 모름**으로 답한다(`signals.collector_reports_signals: false`).

시크릿은 **코드에 적지 않는다.** Worker 비밀값으로 넣는다:

```sh
# 값은 대화·문서·스크린샷에 찍지 않는다. 생성은 로컬에서:
openssl rand -hex 32          # 예: 64자 — 이 값을 수신기 환경변수에도 같이 넣는다
npx wrangler secret put BOT_LOGGER_SECRET --name ai-bot-logger
npx wrangler secret put LOG_URL --name ai-bot-logger      # https://logger.example.com/ingest
# (대시보드 → Workers & Pages → Worker → Settings → Variables and Secrets 에서도 가능)
```

> `LOG_URL`·`LOG_TOKEN`을 `[vars]`(일반 텍스트)로 두지 않는다. 비밀값은 secret으로 넣어야 `wrangler`가 코드·로그에 남기지 않는다.

배포·라우팅:

```sh
npx wrangler deploy worker.js --name ai-bot-logger
# 대시보드 → Workers & Pages → 해당 Worker → Settings → Domains & Routes
#   Route: example.com/*   ,  www.example.com/*      (둘 다)
#   Zone:  example.com
```

그다음 Cloudflare DNS에서 해당 레코드의 **프록시를 켠다(주황 구름)**. 프록시가 꺼져 있으면 Worker는 요청을 한 건도 보지 못한다.

### 3-3. 수신기 인증 — 공유 시크릿 검증 (필수) 🟡

Worker는 인터넷 어디서나 호출할 수 있는 URL로 로그를 보낸다. 수신기가 아무 POST나 받으면 누구든 ① 가짜 봇 로그로 리포트를 오염시키고 ② 저장소를 채워 비용을 만들고 ③ `self_test: false`짜리 위조 기록을 심을 수 있다. **Worker만 고쳐서는 막을 수 없다 — 잠그는 쪽은 수신기다.**

**수신기 (Cloudflare Worker 예)**

```js
// 수신기 — 시크릿이 다르면 401로 끊는다. 파싱·저장은 그 뒤에만.
async function timingSafeEqual(a, b) {        // 길이가 달라도 시간이 새지 않게 해시 후 비교
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
    const got = request.headers.get('x-bot-logger-secret') || '';
    if (!(await timingSafeEqual(got, env.BOT_LOGGER_SECRET))) {
      return new Response('unauthorized', { status: 401 });   // ← 저장 전에 끊는다
    }
    const body = await request.text();
    if (body.length > 16 * 1024) return new Response('payload too large', { status: 413 });
    const ev = JSON.parse(body);
    if (ev.schema !== 'velnoc.bot_event.v1') return new Response('bad schema', { status: 400 });
    const path = String(ev.path || '').split('?')[0].slice(0, 512);   // 쿼리가 붙어 와도 저장하지 않는다
    await env.DB.prepare('INSERT INTO bot_events (ts, host, path, status, ua, ip) VALUES (?,?,?,?,?,?)')
      .bind(ev.ts, ev.host, path, ev.status, ev.ua, ev.ip).run();
    return new Response('ok');
  },
};
```

헤더를 못 쓰는 프록시를 끼는 경우엔 본문 서명으로 바꾼다: `x-bot-logger-signature: HMAC-SHA256(secret, body)` — Worker에서 `crypto.subtle.sign('HMAC', key, body)`로 만들고 수신기에서 같은 방식으로 다시 계산해 `timingSafeEqual`로 비교한다.

**시험 — 문이 잠겼는지 10초 확인** (설치 영수증에 넣는다)

```sh
# ① 시크릿 없이 POST → 401 이어야 한다. 200이면 문이 열린 것이다.
curl -sS -o /dev/null -w 'no-secret   %{http_code}\n' -X POST \
  -H 'content-type: application/json' -d '{"schema":"velnoc.bot_event.v1","path":"/forged"}' \
  https://logger.example.com/ingest
# ② 틀린 시크릿 → 401
curl -sS -o /dev/null -w 'bad-secret  %{http_code}\n' -X POST \
  -H 'content-type: application/json' -H 'x-bot-logger-secret: wrong' -d '{}' \
  https://logger.example.com/ingest
# ③ 맞는 시크릿 → 200 (값은 셸 환경변수로만 넘긴다)
curl -sS -o /dev/null -w 'good-secret %{http_code}\n' -X POST \
  -H 'content-type: application/json' -H "x-bot-logger-secret: ${BOT_LOGGER_SECRET}" \
  -d '{"schema":"velnoc.bot_event.v1","path":"/self-test","self_test":true}' \
  https://logger.example.com/ingest
```

판정: ①·②가 401, ③이 200이면 통과. **①이 200이면 설치를 멈추고 수신기부터 고친다.**

**체크리스트**

- [ ] Worker가 `x-bot-logger-secret`(또는 HMAC 서명)을 **조건 없이 매 POST에** 붙인다.
- [ ] 수신기가 그 값을 검증하고 틀리면 401 — 파싱·저장 **전에** 끝낸다.
- [ ] 시크릿은 `wrangler secret`/환경변수에만. 코드·문서·영수증·화면 캡처에 값이 없다.
- [ ] 본문 크기 상한(16KB)·`schema` 확인·rate limit(예: IP당 60/분)을 둔다.
- [ ] Worker의 수집 호출은 `.catch(() => {})` — 401이 와도 사이트 응답은 정상이어야 한다.
- [ ] 시크릿 교체는 Worker와 수신기를 함께. 교체 사이 로그는 유실될 수 있다고 사용자에게 말한다.
- [ ] Drain을 같이 쓴다면 `x-vercel-signature` 검증도 별도로 켠다(§1). 둘 중 하나만 켜면 나머지가 구멍이다.

**쿼터(2026-12-09 문서 확인)**: Free **100,000 요청/일**, CPU 10ms, subrequest 50/요청. 라우트에 걸린 **모든 요청**이 1건으로 계산된다(정적 자산 포함).

계산 예: 페이지뷰 2,000/일 × 요청 20개/페이지 = 40,000/일 → 여유 2.5배. 5,000/일 × 25 = 125,000/일 → **초과**. 초과 시 Workers Paid($5/월, 요청 무제한) 또는 라우트를 문서 경로로 좁힌다.

**주의:** 무료 플랜에는 봇 진위 신호가 없다. `cf.botManagement.verifiedBot`은 Enterprise 전용이고 `cf.verifiedBotCategory`는 신뢰 사례가 보고됐다(12/05 조사). Worker가 하는 일은 **수집**이고, 진위 판정은 수신기에서 IP 대역·rDNS로 한다.

**원복:** Worker 라우트 삭제 → 프록시 끔(회색) → 필요하면 NS 원복. Worker를 지워도 사이트는 계속 뜬다(라우트가 없으면 요청이 Worker를 지나지 않는다).

### 3-4. 수신기를 아직 안 만들었다면 — 이 패키지의 무료 템플릿 (권장)

수집기만 붙이고 받는 쪽이 없으면 로그는 사라진다. `templates/cloudflare-receiver/`는 **Worker + D1 + 6시간 크론**을 한 폴더에 담았다. 무료 플랜에서 24시간 돌고, 맥북이 꺼져 있어도 계속 받는다.

```sh
cd templates/cloudflare-receiver
npx wrangler login                                   # 브라우저 1회 — 사용자가 누른다
npx wrangler d1 create velnoc-bot-logger             # 출력된 database_id를 wrangler.toml에 붙여 넣는다
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
openssl rand -hex 32                                 # 수집 시크릿 (화면·문서에 남기지 않는다)
npx wrangler secret put INGEST_SECRET
npx wrangler secret put READ_API_TOKEN               # 조회용 — 다른 값
npx wrangler deploy
```

| 경로 | 인증 | 응답 |
| --- | --- | --- |
| `POST /api/ingest` (`/ingest`) | `x-bot-logger-secret` | 202 적재 / 401 / 413 / 400 |
| `GET /v1/sites/:slug/bot-activity?days=7` | `Authorization: Bearer` (또는 `PUBLIC_READ_SITES`의 slug) | 200 `schema_version: "1.0"`, `Cache-Control: private, no-store`. `days`는 1~31 정수, `date`는 실제 날짜·미래 불가(아니면 400) |
| `GET /v1/sites/:slug/bot-activity` (공개) | 없음 | **최근 7일 고정 창**(`days`·`date` 무시), IP당 분당 20회, 내부 60초 캐시 |
| `GET /health` | 없음 | `{ok, version, db}` |
| 크론 `0 */6 * * *` | — | 생존 하트비트 → 피드 갱신 → 최근 8일 마감 대사 → 92일 정리 |

**저장하는 것**: 하루 × 사이트 × 봇 × 목적 × 검증상태 건수, 날짜별 마감 대사, IP 피드 CIDR, `일별 솔트+IP` HMAC(레이트 리밋).
**저장하지 않는 것**: 원문 IP·UA·경로·쿼리·리퍼러·쿠키. 92일 뒤 자동 삭제.

그래서 이 수신기가 답하는 것과 못 하는 것을 미리 말한다.

- 답한다: 인용용/학습용 분리 건수, 봇별 건수, 검증 상태(`verified_bot`·`unverified`·`spoofed_bot`·`not_checked`·`not_verifiable`), 조회 시 3단 보기(`tiers` — 실시간 AI 읽기·AI 검색 색인·AI 학습·전통 검색과 봇별 주장 vs 공식 대역), 신호 장부(`signals` — 봇 합계와 따로 센다), 피드 신선도, **날짜별 마감 상태**(`complete`·`receiver_alive`·`partial_missing`·`not_closed`)와 확정 0(`confirmed_zero`). `receiver_alive`는 수신기는 살았지만 이 사이트의 수집 증거가 없는 날로, 0이 아니라 '미확인'이다(하트비트만으로 complete가 되지 않는다).
- 못 한다: **역DNS·ASN 검증**(원문 IP를 안 남기므로), **페이지별 커버리지 갭**(경로를 안 남기므로). 커버리지가 필요하면 `check_access.sh --seen`에 넣을 경로 수준 내보내기를 따로 만들어야 한다고 말한다.

**첫 6시간은 `not_checked`가 정상이다** — 피드는 첫 크론에서 채워진다. 로컬에서 즉시 확인: `npx wrangler dev --test-scheduled --local` + `curl "http://127.0.0.1:8787/__scheduled?cron=0+*/6+*+*+*"`.

**무료 한도(2026-12-10 문서 확인)**: Workers 100,000요청/일, D1 rows written 100,000/일, rows read 5,000,000/일, 저장 5GB. 수집 1건 ≈ 쓰기 2행·읽기 9행 → 약 5만 건/일까지 무료. 봇 방문은 하루 수백~수천 건이므로 넘지 않는다.

**공개 읽기를 켜기 전에** — 무료 한도는 **계정 단위**다. 사이트 전체 라우트 수집기와 **같은 무료 계정**에서 공개 읽기를 켜면, 공개 조회가 D1 읽기(요청당 **5질의** — 집계(날짜·봇·목적·상태별 한 번)·대사·하트비트·피드·신호. 신호 장부를 끄면 4질의, 7일 창이면 수십~수백 행)와 Workers 요청을 함께 태워 **수집까지 멈출 수 있다**. 같은 계정에서는 켜지 말고(샘플·정적 스냅샷으로 시연), 필요하면 수신기를 다른 무료 계정에 두거나 **수집기 라우트를 fail open**으로 둔다. 한도 계산에 수집기·공개 읽기를 함께 넣는다 — Workers 요청과 D1 행은 따로 센다. 내부 캐시(`caches.default`)와 메모리 카운터는 **데이터센터·인스턴스별**이라 전역 상한이 아니다.

**시험**: `npm test` — **138케이스**(수신기 112 + 진짜 SQLite 파리티 11 + 문서↔코드 계약 15). 네트워크 0, 외부 의존 0.

---

## 4. Nginx — 직접 서버가 있을 때 🟡

`nginx.conf`의 `http {}` 안:

```nginx
# 쿼리 문자열은 로그 파일에도 남기지 않는다 — $request_uri에서 '?' 앞까지만 꺼낸다.
# ($uri는 내부 rewrite 뒤의 값이라 try_files를 쓰면 원래 요청 경로와 달라진다.)
map $request_uri $bot_path {
  ~^(?<p>[^?]*) $p;
}
log_format botlog escape=json
  '{"ts":"$time_iso8601","host":"$host","path":"$bot_path","method":"$request_method",'
  '"status":$status,"ua":"$http_user_agent","ip":"$remote_addr",'
  '"rt":$request_time}';
access_log /var/log/nginx/bot.jsonl botlog;
```

`referer`는 남기지 않는다 — 다른 사이트의 검색어·세션 값이 실려 오고, 수신기는 쓰지 않는다. 이 예시는 **봇 UA만** 보낸다(§0-1의 `signals`는 보내지 않는다). 그래서 수신기는 서명 헤더·봇 UA가 아닌 선언 파일 요청을 **0이 아니라 관측 불가**로 답한다. 그 신호가 필요하면 Worker 수집기(§3-2)를 쓴다.

Cloudflare 뒤에 있다면 실제 IP를 되돌려야 한다(없으면 전부 CF IP로 찍힌다):

```nginx
# /etc/nginx/conf.d/cloudflare-realip.conf  (Cloudflare IP 목록은 https://www.cloudflare.com/ips/ 에서 갱신)
set_real_ip_from 173.245.48.0/20;
# … 나머지 대역 …
real_ip_header CF-Connecting-IP;
```

포워더는 `vector`를 권한다(회전·재전송·백프레셔를 직접 만들지 않아도 된다):

> **이 예시의 검증 상태**: 필드·인증을 계약(`velnoc.bot_event.v1` 1건 + `x-bot-logger-secret`)에 맞춰 고쳤지만, **이번 판에서 실 vector 실행으로 로컬 수신기 집계까지 확인하지 않았다.** 아래 §7의 ③·④로 한 건이 수신되는 것을 먼저 보고, 안 되면 "설치 완료"라고 말하지 않는다.

```toml
# vector.toml
[sources.nginx]
type = "file"
include = ["/var/log/nginx/bot.jsonl"]

[transforms.bots]
type = "filter"
# BOT-TOKENS-START — 판정 25종 전체(정규식은 RE2 계열 — 사례는 (?i)로 무시)
condition = 'match(.ua, r"(?i)(google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)")'
# BOT-TOKENS-END

# 수신기 계약으로 바꾼다 — nginx 원시 로그를 그대로 보내면 400(schema)이다.
[transforms.bot_event]
type = "remap"
inputs = ["bots"]
source = '''
. = {
  "schema": "velnoc.bot_event.v1",
  "ts": .ts,
  "source": "nginx-vector",
  "host": .host,
  "path": .path,
  "method": .method,
  "status": to_int(.status) ?? 0,
  "ua": .ua,
  "ip": .ip,
  "self_test": false
}
'''

[sinks.receiver]
type = "http"
inputs = ["bot_event"]
uri = "https://logger.example.com/ingest"
method = "post"
encoding.codec = "json"
# 수신기는 이 헤더를 검증한다 — Bearer 토큰이 아니다(없으면 401).
request.headers."x-bot-logger-secret" = "${BOT_LOGGER_SECRET}"
```

`tail -F` + `curl` 루프는 소규모에만 쓴다(회전 시 중복·누락 위험). 어떤 포워더를 쓰든 **수신기로 가는 몸통은 `velnoc.bot_event.v1` 1건**이어야 한다 — nginx 원시 로그 한 줄을 그대로 POST하면 400이다.

**원복:** `access_log` 줄을 주석 처리하고 `nginx -t && systemctl reload nginx`. 기존 로그는 남는다.

---

## 5. 각 경로가 무엇을 보는가

| 요청 | Vercel Drain | Next middleware | Cloudflare Worker | Nginx |
| --- | --- | --- | --- | --- |
| apex HTML 200 | ✅ (12/08 10/10) | ❌ **미수집**(코드가 못 본다 — `coverage: www_only`) | ✅ | ✅ |
| `www` 308 리다이렉트 | ⚠️ 실측 0/6 (설정에 따라 다름) | ✅ (리다이렉트를 코드가 하면) | ✅ | ✅ |
| `robots.txt`·`sitemap.xml` | ✅ (12/07 확인) | ✅ | ✅ | ✅ |
| 정적 자산(css·js·img) | ✅ (`pathType: static`) | ⚠️ matcher에 따라 | ✅ (요청 수에 포함) | ✅ |
| POST·API | ✅ | ✅ | ✅ | ✅ |
| 원 IP | ✅ `proxy.clientIp` | ⚠️ `x-forwarded-for` 첫 값 | ✅ `cf-connecting-ip` | ✅ (`real_ip` 설정 시) |
| 로그인·코드 수정 | 불필요 | 필요 | 불필요(단, DNS 변경) | 서버 접근 필요 |

---

## 6. 비용·쿼터 요약 (2026-12-09 확인)

| 항목 | 값 | 주의 |
| --- | --- | --- |
| Vercel Drains | Pro·Enterprise 전용, $0.50/GB | Hobby 불가 |
| Cloudflare Workers Free | 100,000 요청/일 | 라우트에 걸린 모든 요청 계산 |
| Cloudflare Workers Paid | $5/월, 요청 무제한 | CPU 30초 기본 |
| Cloudflare 프록시 | 무료 | 봇 진위 신호는 Enterprise |
| Nginx | 0원 | 서버 접근·회전 관리 필요 |

---

## 7. 설치 후 스모크 테스트 (Step 2가 쓰는 명령)

```sh
# 1) apex가 200인가
curl -sS -o /dev/null -w 'apex %{http_code} %{time_total}s\n' https://example.com/

# 2) www가 무엇을 하는가 (308이면 §2 대상, 200이면 둘 다 수집 대상)
curl -sS -o /dev/null -D - https://www.example.com/ | head -5

# 3) 봇 UA로 1건 (자기 사이트에만! 수집기에 self_test로 남긴다)
curl -sS -o /dev/null -w 'bot %{http_code}\n' \
  -H 'User-Agent: GPTBot/1.2 self-test (+https://openai.com/gptbot)' https://example.com/

# 4) 수신기에 도착했는가 (수신기 구현에 맞게 — 템플릿이면 아래)
curl -sS "https://velnoc-bot-logger.<계정>.workers.dev/v1/sites/example-com/bot-activity?days=1" \
  -H "authorization: Bearer $READ_API_TOKEN" | head -c 400

# 5) 수신기 문이 잠겼는가 — 시크릿 없이 POST하면 401이어야 한다 (§3-3)
curl -sS -o /dev/null -w 'no-secret %{http_code}\n' -X POST \
  -H 'content-type: application/json' -d '{}' https://logger.example.com/ingest
```

**판정**

| 상태 | 뜻 | 다음 |
| --- | --- | --- |
| `received` | 해당 시각·경로 레코드가 있음 | 영수증에 건수 기록 |
| `not_received` | 30초 안에 안 들어옴 | 경로(Drain sources·라우트·프록시) 재확인 |
| `not_connected` | 수신기를 아직 안 붙임 | Step 1로 |
| `not_verifiable` | 수신기 조회 권한이 없음 | 사용자가 대시보드에서 확인해야 함 — 대신 확인했다고 말하지 않는다 |

3번 요청은 **`self_test`로 표시**하고 실제 AI 방문 집계에서 뺀다. 이걸 안 빼면 "AI가 왔다"는 거짓 영수증이 된다.

5번이 **200이면 설치를 멈춘다.** 인증 없는 ingest는 누구나 로그를 심고 저장소를 채울 수 있는 문이다(§3-3).

## 8. 모니터링 미니앱 — 설정 3값과 CORS (Step 3이 쓰는 것)

수신기가 기록을 쌓아도 매일 볼 화면이 없으면 아무도 안 본다. `templates/mini-app/bot-monitor.html`이 그 화면이고,
**파일 하나**로 끝난다(외부 CDN·폰트·이미지 0건, 요청은 수신기 API 하나로만).

### 8-1. 치환 — 손으로 바꾸는 것은 세 값뿐

```sh
cp templates/mini-app/bot-monitor.html ./example-com-bot-monitor.html
```

| 자리 | 넣을 값 | 어디서 얻나 |
| --- | --- | --- |
| `{{SITE_NAME}}` | 화면 제목·영수증에 쓰는 이름 | 사이트 이름 (예: `벨녹`) |
| `{{SITE_SLUG}}` | 수신기의 `site` 값 | `GET …/bot-activity` 응답의 `"site"` (예: `velnoc-com`). `SITE_SLUG_MAP`으로 고정했다면 그 값 |
| `{{API_BASE_URL}}` | 수신기 주소, **끝 슬래시 없이** | `https://velnoc-bot-logger.<계정>.workers.dev` |

```sh
grep -c '{{' example-com-bot-monitor.html    # 0 — 남아 있으면 화면은 '샘플 · 미연결'로 남는다
```

설정은 파일 안의 `bot-monitor-config` JSON 블록에 있다. 값은 JSON 문자열이므로 따옴표를 넣지 않는다.

### 8-2. CORS — 브라우저가 읽을 때만 필요하다

브라우저는 `Authorization` 헤더 때문에 preflight(`OPTIONS`)를 먼저 보낸다. 수신기는 기본적으로 CORS 헤더를 붙이지 않으므로
(서버끼리 쓰는 기본값), 화면을 브라우저에서 열려면 **그 페이지의 출처**를 알려 줘야 한다.

```sh
# wrangler.toml [vars] — 정확히 일치하는 출처만. '*'는 코드가 받지 않는다
# READ_CORS_ORIGINS = "https://velnoc.com"
npx wrangler deploy

# 확인: preflight가 204 + allow-origin을 돌려주는가
curl -sS -o /dev/null -D - -X OPTIONS \
  -H 'origin: https://velnoc.com' -H 'access-control-request-headers: authorization' \
  "https://velnoc-bot-logger.<계정>.workers.dev/v1/sites/example-com/bot-activity?days=7" | head -8
```

| 상황 | 증상 | 조치 |
| --- | --- | --- |
| `READ_CORS_ORIGINS` 비어 있음 | 브라우저: `연결 실패(offline)` / curl: 200 | 출처를 넣고 재배포 |
| 출처가 `http://localhost:3000`인데 목록엔 `https://…` | preflight 403 | scheme·host·port까지 똑같이 적는다 |
| `file://`로 열었다 | Origin이 `null` — 열지 않는다(의도) | 정적 호스팅이나 로컬 서버로 연다 |
| 피클 앱의 미니앱 화면 | 외부 네트워크가 막혀 있음 | 브라우저에서 열거나, 미니앱 백엔드로 중계(별도 작업) |

### 8-3. 토큰 — 파일에 심지 않는다

```text
화면 → "조회 토큰(READ_API_TOKEN)" 입력칸 → 이 기기 브라우저 저장소에만 저장
```

- HTML에 토큰을 박으면 그 파일을 받은 누구나 읽는다. 영수증·공유본에도 넣지 않는다.
- 토큰을 바꿨다면 화면에서 "토큰 지우기" 후 새 값을 넣는다(401/403이면 화면이 그렇게 말한다).

### 8-4. 무엇을 보여 주고 무엇을 보여 주지 않는가

| 보여 준다 | 이유 |
| --- | --- |
| AI 인용용 헤드라인 + 검증 5상태 분리 | 목적이 다르면 합산이 뜻이 없다 |
| 학습용·전통검색·집계제외 별도 줄 | 같다 |
| 봇별 방문 수, 7일 막대(인용용/학습용) | 일별 응답을 7번 더 읽어 그린다(실패한 날은 `0`이 아니라 *미수신*) |
| 작업 기록 요약(Activity receipt, 복사/`.txt`) | 고객·파트너에게 "AI 봇이 언제 읽어갔는지"를 보여 줄 때 쓰는 한 장 — 서명 없는 참고용 요약이다 |

| 보여 주지 않는다 | 이유 |
| --- | --- |
| 페이지별 순위·커버리지 갭 | 수신기가 경로를 저장하지 않는다 |
| 403/429 차단 건수 | 수신기가 상태코드를 저장하지 않는다 — `check_access.sh --seen`이 필요한 영역 |
| 적대적 접근(`/.env`·`/wp-admin` 스캔) | 수신기는 경로를 저장하지 않는다 — WAF·서버 로그가 답한다 |
| 목적 합산("AI 방문 N건") | 뜻이 없는 숫자 |
