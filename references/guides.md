# Collector recipes · 사이트별 수집 가이드

Use [the Node guide](../templates/node/README.md) first for a standalone installation, a private Docker volume, a serverless forwarder or a dedicated Nginx reverse proxy. The examples here concern hosting that can intercept selected public requests. Keep raw URLs, full user agents, authorization and ordinary IPs out of collector storage. Review upstream logging separately. The receiver stores daily counts, rate identifiers and official ranges.

아래는 공개 페이지에만 적용하는 예시입니다. 소유권과 권한·요금·백업·복구를 먼저 확인하세요. 설정값은 개인 저장소에 두고, 로그인·결제·예약 제출·진료 기록 경로는 연결하지 않습니다. 수신 중단이 공개 사이트를 막지 않는지도 확인하세요.

## 0. Single-event contract · 수신기 계약

One authenticated POST to `/api/ingest` carries one JSON object. Use `x-bot-logger-secret` over HTTPS. Never put read credentials on this path. A **synthetic example of the data shape** for a disposable test environment follows. Never replay as a real visitor. For a private self-test use `verify` or `self_test: true` with the current UTC timestamp and authorized host.

```json
{
  "schema": "velnoc.bot_event.v1",
  "ts": "2026-12-09T15:22:46.123Z",
  "source": "node",
  "host": "example.com",
  "path": "/",
  "method": "GET",
  "ua": "GPTBot",
  "ip": "",
  "self_test": false
}
```

- Send only a recognized claim and a minimal path class. Use a trusted client address for a declared bot only if authorized. Do not send unchecked proxy headers. An empty IP is deliberately unchecked. The receiver decides verification using supported IP feeds. No assertion in a payload can force a positive check.
- `signals.v=1` means the collector observes signals. Only a known manifest path should identify a manifest. Signature and Poppy fields indicate **presence**, never validated identity. A signal-only request has no visitor IP. A shared offer or a source-marked landing belongs to a [separate opt-in ledger](../templates/referral/README.md).
- 수신기에 원 IP·원문 UA·쿼리·자격값을 보관하지 않습니다. 허가된 봇 대조에만 신뢰할 수 있는 IP를 일시 사용하고 신호 단독 요청에는 IP를 전송하지 않습니다. 사이트·차선별 한도와 계정 한도는 별개입니다. 신호는 봇 합계나 마감 근거에 섞지 않습니다.

### Collector compatibility · 수집기 × 수신기 지원 조합

| Route | Scope | Receiver |
| --- | --- | --- |
| Node `observe` | Exact origin and selected successful public responses | Local Node, two isolated stores |
| `forwardBot` | Selected handlers, bot or manifest only | Node or Worker, one authenticated event |
| Worker example below | Approved GET paths, request observed before the response | Worker or matching single-host Node |
| Next middleware | Only handled www redirects, `coverage: www_only`. www만 수집 | Worker, check slug mapping |
| Nginx → Vector | Selected successful HTML, no IP checks | Loopback example tested, production configuration 미검증 |
| Raw Vercel Drain | Signed array, `x-vercel-signature` | 미지원 · `not_supported` |

Stop on a mismatch. Report `collector_receiver: not_supported` rather than an installed status. Document unmatched routes and legacy token filters. A registered bot that cannot reach the collector is unmeasured.

## 1. Vercel

Use [the server-side forwarder](../templates/node/README.md#connect-a-server-side-page) on pages you own. Static files, cached replies and redirects handled before the function can be absent. A raw Drain needs a **separate adapter** for its schema, authentication, filtering, replay policy, privacy controls and quotas. Never point it directly at this receiver. Confirm actual availability and cost with the hosting provider.

Vercel의 www → apex 자동 이동은 애플리케이션 코드 전에 끝날 수 있습니다. 기존 한 환경의 관측에서는 apex 10/10, www 308은 0/6으로 전달됐습니다. 다른 사이트에 적용할 수 있는 수신율이 아닙니다. 확인하려는 응답이 실제 실행 경로를 지나는지 점검하세요.

## 2. Next middleware · www_only

This optional fragment is only for sites that already handle the redirect in application code. It does not collect apex visits. Do not change a working redirect merely to add logging. Keep the existing target and status, preserve query semantics for the browser and never send the query to the receiver. Replace the exact two example domains, verify that the application controls this host, and restrict the middleware matcher to the approved paths. This is a source example, not a verified deployment on a host.

```ts
// 패키지 없이 최소 구현 · www만 관측 · x-bot-logger-secret 필수
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server';

const known = /(?:^|[^a-z0-9_-])(google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)(?=$|[^a-z0-9_-])/i;
export function middleware(req: NextRequest, ctx: NextFetchEvent) {
  const url = new URL(req.url);
  if (url.origin !== 'https://www.example.com') return;
  const h = req.headers;
  const ua = h.get('user-agent') || '';
  const label = ua.length <= 1024 && ua.match(known)?.[1];
  const secret = process.env.BOT_LOGGER_SECRET;
  if (label && secret && req.method === 'GET' && ['/', '/pricing'].includes(url.pathname) &&
      !h.has('authorization') && h.get('dnt') !== '1' && h.get('sec-gpc') !== '1') {
    const event = {schema:'velnoc.bot_event.v1', ts:new Date().toISOString(), host:url.hostname,
      source:'middleware-www', method:'GET', path:'/', ua:label, ip:'', self_test:/self-?test/i.test(ua)};
    ctx.waitUntil(fetch('https://collector.example/api/ingest', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(2000),
      headers:{'content-type':'application/json','x-bot-logger-secret':secret},
      body:JSON.stringify(event)
    }).then(r=>r.body?.cancel()).catch(()=>{}));
  }
  url.hostname = 'example.com';
  return NextResponse.redirect(url,308);
}
```

Keep a rollback for the redirect separate from turning off the collector. Check SEO, HSTS, canonical URLs, query preservation, latency and both hostnames. No request to a secondary receiver is evidence of a completed redirect.

## 3. Worker · 공개 경로 한정

Use a site-specific allowlist and a receiver on a **different** host. Bind only the intended zone and exclude the collector itself. Store `LOG_URL` and `BOT_LOGGER_SECRET` as secrets on the **collector**. Configure the same write value as `INGEST_SECRET` on the receiver. Enable `POPPY_SIGNALS` only if the two-sided header option was approved.

The request hook below does not claim a successful page load. For response filtering or AI referrals use a response-side integration. For a DNS change first back up delegation and zone records, check domain verification, origin TLS and redirects on a test site, then verify both hosts. Prepare a route disable switch and test an origin-only rollback before changing delegation. DNS propagation time varies.

```js
// worker.js — 봇이거나 AI 신호가 있으면 기록하고, 수집 실패 시 원래 응답을 유지한다.
// BOT-TOKENS-START (판정 25종, 토큰은 수신기 등록 목록과 대조)
const BOT = /(google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)/i;
// BOT-TOKENS-END
const exact = new RegExp('(?:^|[^a-z0-9_-])'+BOT.source+'(?=$|[^a-z0-9_-])','i');
// AI-MANIFESTS-START
const MANIFEST = /^\/(llms\.txt|llms-full\.txt|\.well-known\/(poppy|ai-plugin|agent|agent-card)\.json)$/i;
// AI-MANIFESTS-END
const POPPY_OBSERVE = false;
const publicPages = new Set(['/','/pricing']);
const publicHosts = new Set(['example.com','www.example.com']);
function collect(request,env,ctx) {
  const url=new URL(request.url), h=request.headers, dest=new URL(env.LOG_URL);
  const file=MANIFEST.test(url.pathname);
  if (!env.BOT_LOGGER_SECRET || dest.protocol!=='https:' || dest.origin===url.origin ||
      dest.username || dest.password || dest.search || dest.hash ||
      !publicHosts.has(url.host) || url.protocol!=='https:' || request.method!=='GET' ||
      (!file && !publicPages.has(url.pathname)) || h.has('authorization') ||
      h.get('sec-gpc')==='1' || h.get('dnt')==='1' || h.has('purpose') || h.has('sec-purpose')) return;
  const ua=h.get('user-agent') || '';
  if (/^(?:ai-bot-logger-(?:diagnose|policy-watch)|velnoc-(?:poppy-check|stack-detect|access-check))\/|(?:^|[\s;(])self-?test\b/i.test(ua)) return;
  const label=ua.length<=1024 ? ua.match(exact)?.[1] : null;
  const signed=h.has('signature-agent') || h.has('signature-input');
  const poppy=POPPY_OBSERVE && (h.has('poppy-session') || h.has('poppy-version'));
  if (!label && !file && !signed && !poppy) return;
  const signals={v:1};
  if (signed) {
    signals.web_bot_auth=true;
    if (h.has('signature-agent')) signals.signature_agent=
      /^"?https:\/\/chatgpt\.com(?:\/|"?$)/i.test(h.get('signature-agent'))?'chatgpt.com':'other';
  }
  if (POPPY_OBSERVE) signals.poppy_observe=true;
  if (poppy) {
    const version=h.get('poppy-version') || '';
    signals.poppy={session:h.has('poppy-session'),version:/^\d{1,3}\.\d{1,3}$/.test(version)?version:version?'?':'',
      extensions:h.has('poppy-extensions'),channel:'web'};
  }
  const event={schema:'velnoc.bot_event.v1',ts:new Date().toISOString(),source:'cloudflare-worker',
    host:url.hostname,path:url.pathname,method:'GET',ua:label || '',ip:label?h.get('cf-connecting-ip') || '':'',
    self_test:/self-?test/i.test(ua),signals};
  ctx.waitUntil(fetch(dest.href,{method:'POST',redirect:'error',
    headers:{'content-type':'application/json','x-bot-logger-secret':env.BOT_LOGGER_SECRET},
    body:JSON.stringify(event)}).then(r=>r.body?.cancel()).catch(()=>{}));
}
export default {
  async fetch(request,env,ctx) {
    ctx.passThroughOnException?.();
    try { collect(request,env,ctx); } catch {}
    return fetch(request);
  }
};
```

This example relies on a trustworthy edge-provided client IP. Omit the value when its provenance is uncertain. Inspect delivery failures using aggregate receiver counters and a redacted acknowledgement path. Keep side effects out of response handling. Check limits at the provider and set fail-open routing deliberately. Turning off the Worker does not automatically restore DNS, TLS or old provider settings.

## 4. Nginx · Vector

Prefer the [authenticated reverse proxy](../templates/node/README.md#connect-a-server-side-page) if an application already emits events. The alternative below uses only the restricted public **sample** origin, GET paths, 200 HTML, and recognized bot labels. Change the host and paths deliberately. User input must never control an upstream hostname. Bot claims lack an IP in this example. No request path, full UA, raw IP, referrer or query is needed on disk. Disable ordinary access logging separately where required and check errors, inherited logs, buffering and retention. No manifest/header detection here.

Place maps and log format at `http` scope, and the marked access directive only inside a dedicated public location. Use a dedicated restricted directory. No self-test entry is written.

```nginx
map $request_uri $bot_path {
    default "";
    ~^/(pricing)?(?:\?|$) /;
}
map $http_user_agent $bot_label {
    default "";
    ~*self-?test "";
    ~*(?:^|[^a-z0-9_-])(?<bot_match>google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)(?:$|[^a-z0-9_-]) $bot_match;
}
map $http_authorization $no_auth {
    default 0;
    "" 1;
}
map "$host|$request_method|$status|$bot_path|$http_dnt|$http_sec_gpc|$no_auth|$bot_label|$sent_http_content_type" $save_bot {
    default 0;
    "~*^example\.com\|GET\|200\|/\|0?\|0?\|1\|[a-z0-9_-]+\|text/html(?:;|$)" 1;
}
log_format botlog escape=json
  '{"ts":"$time_iso8601","host":"$host","path":"$bot_path","method":"$request_method",'
  '"status":$status,"ua":"$bot_label","ip":""}';
# location only
access_log /var/log/nginx/bot.jsonl botlog if=$save_bot;
```

Vector must parse the file line as JSON, then deliver one JSON object per POST. Replace the static receiver address. Mount only the write secret as a read-only file named `ingest` under `/run/secrets/bot-logger`. Use a restricted directory and the [Vector secret backend](https://vector.dev/docs/reference/configuration/secrets/). Never include credentials in the TOML or enable general environment interpolation. Limit local file permissions and rotation. Retries may duplicate counts. Do not forward unfiltered server logs.

```toml
# vector.toml
[secret.writer]
type = "directory"
path = "/run/secrets/bot-logger"

[sources.nginx]
type = "file"
include = ["/var/log/nginx/bot.jsonl"]
read_from = "beginning"
fingerprint.strategy = "device_and_inode"

[transforms.decode]
type = "remap"
inputs = ["nginx"]
source = '. = parse_json!(.message)'

[transforms.bots]
type = "filter"
inputs = ["decode"]
# BOT-TOKENS-START
condition = "match(string!(.ua), r'(?i)(google-cloudvertexbot|meta-externalagent|claude-searchbot|perplexity-user|mistralai-user|oai-searchbot|perplexitybot|chatgpt-user|claude-user|deepseekbot|facebookbot|bytespider|ads-naver|claudebot|cohere-ai|googlebot|shap-user|applebot|deepseek|bingbot|grokbot|qwenbot|xai-bot|ai2bot|blueno|gptbot|youbot|grok|qwen|yeti)')"
# BOT-TOKENS-END

[transforms.bot_event]
type = "remap"
inputs = ["bots"]
source = '''
. = {
  "schema": "velnoc.bot_event.v1",
  "ts": .ts,
  "source": "nginx-vector",
  "host": .host,
  "path": "/",
  "method": "GET",
  "status": 200,
  "ua": .ua,
  "ip": "",
  "self_test": false
}
'''

[sinks.receiver]
type = "http"
inputs = ["bot_event"]
uri = "https://collector.example/api/ingest"
method = "post"
healthcheck.enabled = false
batch.max_events = 1
framing.method = "newline_delimited"
encoding.codec = "json"
request.headers."Content-Type" = "application/json"
request.headers."x-bot-logger-secret" = "SECRET[writer.ingest]"
```

Reproduce with `npm run test:proxy` from the full checkout. The local example used Nginx 1.31.11 and Vector 0.64.0. Check your own versions against an isolated receiver. See [Nginx maps](https://nginx.org/en/docs/http/ngx_http_map_module.html), [conditional access logging](https://nginx.org/en/docs/http/ngx_http_log_module.html), [VRL regular expressions](https://vector.dev/docs/reference/vrl/expressions/) and [HTTP sink framing](https://vector.dev/docs/reference/configuration/sinks/http/). The provider defaults are not the receiver contract.

## 5. Verify delivery

1. Check exact origins, deadlines and coverage. Confirm the receiver's `/health` and read credentials separately. Missing and wrong ingest credentials must return 401. No secret goes in the URL or a screenshot.
2. For local Node use `node scripts/serve.mjs verify`. On a managed receiver send an authenticated current-time `self_test: true` on an approved test path. Require 200, `mode: qa_test`, `counted: false`, `stored: false`. A synthetic event cannot prove real site delivery.
3. Use a disposable origin and an isolated test database to check admitted/rejected events, redirects, consent and shutdown. Refuse to attach a collector if authorizations, rate budgets or restoration are uncertain. For managed migrations see [the rollback checklist](../docs/release/v0.8.0-remote-checklist.md).
4. Inspect the real site only with approval. Show delivery status and independent scope, account for losses, and distinguish a refused or absent request from an unmeasured window. Do not claim delivery from an HTTP 200 on the public page.

## 6. Costs and rollback

Count routed requests (including ordinary traffic), database rows read/written, index writes, pruning, feed refresh, scheduled work and public reads. Account limits can be shared even with separate logical counters. Test realistic traffic before enabling public reads. Use a private local instance or sample to avoid exposing a collector budget. To roll back, disable forwarding, retain approved aggregates under the existing policy, restore prior route and proxy settings, and verify the original public response and TLS chain.

## 7. 운영 점검

- 적용 대상은 합의한 호스트·공개 경로로 한정합니다. 예시 주소는 실제 주소와 반드시 바꾸세요. 연결 전후 응답, 도메인, 인증서, 원복 방법을 각각 확인하세요.
- 자체 시험은 수신기 인증·비저장 확인용입니다. 미수신이나 한도·피드·증거 부족은 정상 0건과 다릅니다. 운영 수치를 만들기 위한 시험 요청은 보내지 않습니다.
- Nginx 예제는 기록 전에 봇 토큰만 골라 쓰며 IP가 없으므로 신원은 미확인입니다. 외부 호스팅의 일반 로그·오류 로그와 회전·보존은 별도로 확인하세요. Worker 경로는 응답 전 요청 기준입니다.

## 8. Monitoring

Use [the monitor guide](monitor-setup.md) and [the single-file template](../templates/mini-app/README.md). Configure only the nonsecret site name, slug and receiver origin. The public demos have no live connection. A live badge marks a successful read, not complete coverage. Leave credential persistence off by default.
