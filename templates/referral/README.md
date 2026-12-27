# AI referral evidence · included in v1.0.0, introduced in v0.9.0

**Which public page opens carried an AI source? Which used a link offered on a document or tool response?** Count requests with evidence. Never infer a person, conversion, endorsement or an agent's verified identity. Off by default. No client JS, cookies, analytics vendors or bot receiver migration.

[Node.js + SQLite guide](../node/README.md) · [Studio sample](../../docs/demo/studio.html)

## Install on one consenting site

1. Give this Worker its own empty D1 database and binding `REFERRAL_DB` per site. Apply [schema.sql](schema.sql) twice to that new database only. Do not bind the bot database or share the referral database across origins. A different binding name does not prove a different database. Check database IDs privately before activation. Account quotas can still be shared. Use a separate quota/account or upstream rate and spending limits before high-volume use.
2. Use [worker.mjs](worker.mjs) on a public origin route with an existing backend. Keep the sibling cloudflare-receiver source tree for the bot registry and KST helpers. If a Worker already handles the site, wrap its successful public response once with `withReferral(request, response, env)`. Do not double-fetch, double-log, or deploy a second overlapping route. Use only fixed, anonymous public content. Never instrument a patient, search, sign-in, checkout or personalized URL. The original HTTP request still reaches the site. Disable raw logging at the CDN, origin and APM independently.
3. Set `PUBLIC_ORIGIN=https://site.example` (canonical origin, no trailing slash) and `PUBLIC_LANDING=/ai` (one exact path, no redirect). Enable `AI_REFERRALS=on`. Enable `AI_SLOTS=on` separately if wanted, with an independent random secret of at least 32 bytes in the Worker secret store as `SLOT_SECRET`. Rotate to invalidate outstanding links. Never commit secrets. Route only the landing and the supported public documents. Respect GPC/DNT and obtain any necessary site consent before invoking this module.
4. Schedule the exported cleanup daily. It keeps the current KST date and 27 preceding dates. It also runs when collection is switched off. Monitor the schedule and purge separately on uninstall. Limit writes before the Worker and monitor shared D1 usage. A recognized visit normally performs one counter UPSERT. Document offers write too. Abuse or replays can inflate request counts. Storage and service costs are not guaranteed.
5. In a trusted backend, import `daily(env, '2026-12-26')` from index.mjs. No public read route is installed. Keep small cells private. The returned rows are observations only. `disabled`, `unavailable` and `no_evidence` have null rows. Database errors do not block the origin, so gaps may be invisible even on observed days. Monitor write failures separately using aggregate status only.

## What the labels mean

| kind | Evidence and exclusions |
| --- | --- |
| referrer | Exact HTTPS ChatGPT, Claude, Gemini or Perplexity host with cross-site user navigation. No general search domains. Referer is forgeable. |
| utm_claim | No Referer and exactly one recognized utm_source host. A campaign claim only. |
| both | Same provider in both fields, counted once. Conflicts, duplicate parameters and unrelated referrers are rejected. |
| offered | A shared link was prepared for a supported document or tool. A timeout, cache or interrupted response may prevent delivery. |
| arrival | A user-activated HTML navigation carried the signed link and a matching offer exists. No independent source was observed. |
| arrival_referrer / arrival_utm_claim / arrival_both | Same link evidence plus the named source evidence. One event, never a second referral. |

`slot` identifies the publication surface. `hint` records only the presence of Poppy-Session + Poppy-Version and/or Signature-Agent + Signature-Input on the document request. It does not authenticate the header sender or the visitor. The Worker adds an HTTP Link with rel="related" to successful llms.txt, llms-full.txt, /.well-known/poppy.json and /.well-known/agent.json responses of the expected type. It leaves the body and protocol fields intact. This is a site convention, not a mandatory agent feature. A cooperating client must preserve the absolute URL exactly. If it ignores Link, use the public MCP result slot below. Do not inject a tracking field into a standard manifest.

A link is shared across a site, destination, KST issue day, slot and header class. No per-person value, IP, cookie, prompt, raw URL, full UA, MAC or request ID enters the table. The signature binds those public dimensions. It survives through the end of the following KST day, not a fixed 24 hours. The time of an arrival is bucketed by arrival day. Resharing and replay are possible. Do not divide arrivals by offers or join people across days. Without a marker, Direct stays unknown, even one second after a manifest read. Browsers without Fetch Metadata and clients using different hosts can be missed. Automation mimicking a browser can pass these tests.

## 지코어 도입처 · 공개 AI 안내 페이지 예시

- 고객 동의 후 위 설정으로 공개 안내 페이지 한 곳만 선택한다. 예시 경로 /ai는 실제 고객 경로가 아니다. HTML GET 200, 리다이렉트 없음, 로그인·환자별 내용 없음부터 확인한다. 기존 봇 DB와 시험 DB 식별자가 다름을 확인한다.
- 문서 요청은 Link를 읽는 클라이언트에서만 연결된다. 공개 MCP 도구가 답변 링크를 직접 반환할 수 있다면 아래처럼 기존 공개 링크 위치에 넣는다. 모델에 개인정보나 URL 원문을 다시 보내거나 표준 필드를 임의로 추가하지 않는다.

```js
import { mcpLink, daily } from './templates/referral/index.mjs';
// 동의된 공개 안내 도구에서만 호출한다. 인증·민감 응답과 추적 거부 요청은 제외한다.
const publicUrl = (await mcpLink(env)) ?? env.PUBLIC_ORIGIN + env.PUBLIC_LANDING;
const result = { content: [{ type: 'text', text: '공개 안내 ' + publicUrl }] };
// 별도의 권한 있는 관리자 화면에서만 조회한다.
const report = await daily(env, '2026-12-26');
```

- 사전 점검은 합성 데이터로 진행한다. 문서 한 번 → 반환된 링크를 사용자 동작으로 열기 → offered 1, arrival 1을 확인한다. 이어서 표식 없는 직접 방문, 일반 검색, 미리보기를 보내 기존 값이 늘지 않는지 확인한다. 같은 링크 재방문은 추가 열람이다.
- 보고 문구 예시 — “AI 출처 헤더가 남은 열람 3건, 캠페인 표식만 있는 열람 2건, 문서 공유 링크 도착 1건. 무표식 유입은 식별 불가.” 예시 숫자는 실측이 아니다. 출처와 링크가 겹치는 열람은 결합 행 한 곳에만 둔다. 사람 수·예약·전환율·에이전트 인증으로 해석하지 않는다.
- 중단할 때 AI_REFERRALS와 AI_SLOTS를 끄고 예약 정리 작업을 유지한다. 새 D1과 라우트만 분리하며 기존 봇 수신기의 스키마·크론·마감은 변경하지 않는다.
