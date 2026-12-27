# Site check and crawler policy

[한국어](#한국어) · [Quickstart](../README.md) · [Offline comparison](demo/studio.html) · [Node receiver](../templates/node/README.md)

## Check the public response

Use Node.js 24 and the extracted folder. No crawler, analytics tag, API key or npm install is needed on the target site. Only submit a public address you are permitted to check.

```sh
node scripts/diagnose.mjs --sample --lang en
node scripts/diagnose.mjs https://example.org
node scripts/diagnose.mjs https://example.org --compare https://www.example.org --json
node scripts/diagnose.mjs --sample --drafts .tmp-drafts.local.new
node scripts/serve.mjs
```

For a real comparison, replace both URLs with your canonical page and a public alternative such as `https://ai.example.org/visit`. Run the last command from the same folder, then open [the local wizard](http://127.0.0.1:8787/). A normal run has a 7.5 s network budget and a 9.3 s worker cutoff for both pages. The target is a result in about ten seconds, including an explicit unmeasured result when needed. Cold startup, a slow computer and HTTP transport can add latency. The browser timeout is 11.5 s.

`--json` returns `diagnosis.v1` with `sample`, `elapsed_ms` and one or two `site_readiness.v1` reports. Exit 0 means HTML was measured, 2 means some HTML could not be measured, 1 means input or export failed. Missing optional documents do not fail the command. `--drafts` creates a **new directory** and writes numbered `.draft` files. The example uses fictional data. Check the final host, replace the placeholders and compare the current files first. No changes are published. The files are intended for `/llms.txt` and `/.well-known/poppy.json`. The latter describes a public web surface only. Do not add tools, authentication or booking actions the business does not provide.

| Group | Evidence inspected | How to use it |
| --- | --- | --- |
| Business identity | Page title, first H1, site name, business names and host declarations, typed JSON-LD, street location | Compare branch, public name and canonical host. Similar or conflicting declarations call for human review. |
| Customer actions | Monetary amounts, opening times, phone or email, booking target, equipment or model wording | Show public facts in initial HTML or typed data. No action is executed. An apparent link can still be broken. |
| Local discovery | Naver Place or Map detail and Blog URLs in links or business `sameAs` | Verify branch ownership manually. Short links are not resolved. |
| Agent documents | [llms.txt proposal](https://llmstxt.org/) and [Poppy 1.0 discovery](https://personalagentprotocol.org/docs/1.0/spec) | Review format and organization host. Neither document proves adoption or a signed agent. |
| Crawler access | HTML text, robots response and groups for the checked path, robots meta and X-Robots-Tag | Inspect restrictions per token. A usable file can intentionally block access. |

**Score.** Each of eight service-site indicators counts once. They are initial text (at least 40 characters), aligned names with a location cue, typed JSON-LD, address, price, hours, contact and booking. The other seven indicators are context. A missed or uncertain item may be appropriate for the business. No extrapolation to a whole domain, ranking, citation rate, real visits or accuracy. Comparison means two current snapshots, not a causal before/after experiment.

**Limits.** This is a static heuristic for English and Korean. It considers source text and inline hiding, not computed CSS or JavaScript rendering. It does not run scripts, load subresources, validate schema.org semantics or search directories for other businesses. It reads a page plus three root files. It never follows URLs mentioned in a document, opens a reservation or checks a JWT. HTTP errors, oversized bodies, decoding issues and TLS/DNS failures are reported separately. A missing optional file (404 or 410) is different from an inconclusive response. A 200 error page can still look like ordinary HTML.

## Choose an explicit policy

The **Robots policy** tab in Studio and this CLI use the same registry and evaluator. Inspect the real file for the final origin. Do not overwrite `robots.txt` with the snippet. Preserve the sitemap, regional rules and exceptions.

```sh
node scripts/robots.mjs --list
node scripts/robots.mjs --block ai_training
node scripts/robots.mjs --allow ai_live,ai_index --block GPTBot,ClaudeBot
node scripts/robots.mjs --check ./robots.txt
node scripts/robots.mjs --block GPTBot --path /ai --existing ./robots.txt
node scripts/ci_gate.mjs --dir examples/ci-gate-site/pass
```

- Choose a tier or individual registry names. Keep means no change. Conflicting CLI choices are rejected. Presets replace the current UI selection. A bot with aliases emits all of them. `Google-Extended` is a control token with no visit counter.
- `--check` is a limited syntax check. Generation also tests the merged policy at the target path, `/`, `/llms.txt` and `/.well-known/poppy.json`. The CLI prints only the snippet on successful text output. With `--json` inspect `ok` before using proposed text. Exit 2 means review, 1 means a usage or file error.
- A specific group can lose wildcard restrictions. A repeated group can combine with existing rules. The builder blocks copying an unsafe automatic merge. If in doubt, paste the complete current file (evaluated only in the tab). Known provider extensions such as `Crawl-delay`, `Host`, `Clean-param` and `Content-Signal` keep the standard per-bot Allow/Disallow results visible. They still require manual review before copying. Unrecognized syntax has no reliable group preview. Do not place private URLs or credentials in a public robots file.
- This is a conservative subset of [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html). It compares literal paths, wildcards and final anchors with a 256 KiB local limit. It does not normalize every encoded octet or model vendor-specific behavior. Robots policy expresses a preference. User-triggered fetches and non-compliant clients may ignore it. Use authentication for private resources.

## Hosting a wizard for people without Node

Serve the **diagnosis-only** process behind an HTTPS reverse proxy you control. No account on the operator's site is needed to enter a URL. Static hosting alone can only offer the working sample and local policy editor because other origins generally restrict response reading.

```sh
node scripts/serve.mjs --public-wizard https://check.example.org
```

Bind the proxy to one canonical host and retain that Host header. Forward only `GET /` and `POST /api/diagnose` to `127.0.0.1:8787`. Require exact Origin, JSON and the Studio request header. Do not expose the `--live` server this way. The public mode and live receiver cannot be combined. An Origin check alone cannot authenticate an external HTTP client.

The reader accepts public HTTPS hostnames on 443 without user info, queries or fragments. For an HTML redirect only, it can follow a single same-origin `lang` or `locale` parameter such as `?lang=ko` or `?locale=en-US`. The parameter is dropped from the displayed address and drafts. Verify language-specific links yourself. Other query redirects are blocked. It checks A/AAAA answers, pins an approved address for TLS, tries one additional prechecked address only after a transport failure within the same time budget, limits redirects to two (HTML apex/www pair only, files same origin), limits HTML to 1 MiB and each file to 256 KiB, and reads identity encoding. The service processes one scan at a time, at most ten attempts per minute per process. All users of that process share one budget. **Do not expose the wizard without separate gateway limits.** Before making a public instance available, restrict network egress to public HTTPS, block local and cloud-internal ranges at the network boundary, disable request-body logging, configure abuse limits at the gateway and consider an approved-domain list. DNS queries and web requests disclose the server address to the destination. Only enter public paths. The result includes the checked host and path. The reader does not persist the submitted address, body, detected contact values or prices.

## 한국어

대상 홈페이지에 태그를 설치할 필요가 없습니다. Node.js 24가 있는 컴퓨터에서 `node scripts/serve.mjs`를 실행하고 [로컬 화면](http://127.0.0.1:8787/)을 여세요. 브라우저에서는 운영 권한이 있는 공개 HTTPS 페이지 한 개 또는 두 개를 입력합니다. GitHub Pages와 ZIP의 정적 화면에서는 예시 비교와 정책 편집이 가능합니다. 다른 사이트의 원문 확인에는 로컬 또는 별도 진단 서버가 필요합니다.

```sh
node scripts/diagnose.mjs --sample --lang ko
node scripts/diagnose.mjs https://example.org --lang ko --compare https://www.example.org
node scripts/diagnose.mjs https://example.org --lang ko --drafts drafts.local.new
node scripts/robots.mjs --list --lang ko
node scripts/robots.mjs --block ai_training --existing ./robots.txt --lang ko
```

- **무엇을 세나요?** 초기 본문 40자, 상호·지점 표기 일치, 유형이 있는 JSON-LD, 소재지, 가격, 영업·진료 시간, 연락처, 예약 링크를 각 1점으로 봅니다. 장비·모델명, 네이버 플레이스와 블로그, 두 가지 선언 파일, robots.txt, 색인 지시문은 별도로 설명합니다. 온라인 전용 사업자 등에는 일부 항목이 필요 없을 수 있습니다.
- **어떻게 해석하나요?** 초기 응답에서 찾은 단서입니다. 화면을 렌더링하거나 동명 업체 검색, 예약 성공, 인용 여부를 확인하지 않습니다. 비교는 두 URL을 지금 각각 읽은 결과입니다. 차이만으로 개선 효과를 판단하지 마세요. 7.5초 네트워크 예산과 9.3초 작업 제한을 두며 컴퓨터 상태에 따라 전체 시간은 달라집니다. 측정할 수 없는 페이지의 점수는 비어 있습니다.
- **초안과 정책**은 사람이 검토합니다. `--drafts`는 새 폴더에만 씁니다. `llms.txt`와 `.well-known/poppy.json`의 임시 문구를 바꾸고 기존 선언을 보존하세요. `--check`는 기본 문법 검사입니다. `--existing`에 기존 파일을 넣으면 전용 그룹 중복과 공통 제한 손실을 살핍니다. 충돌 시 복사를 막습니다. 직접 요청한 읽기는 robots.txt를 따르지 않을 수 있습니다. 비공개 자료는 별도 인증으로 보호하세요.
- **언어와 정책 예외** · 같은 출처의 HTML 리다이렉트에 한해 언어 매개변수 한 개만 허용합니다. 예를 들어 `?lang=ko`는 진단할 수 있고 주소와 초안에서는 지웁니다. 첫 주소의 연결이 실패하면 남은 시간 안에서 검증한 다른 IP 하나만 재시도합니다. HTTP 503은 다시 요청하지 않습니다. `Crawl-delay` 등 알려진 확장 지시어가 있으면 표준 허용·차단만 표시하고 정책 자동 병합을 보류합니다.
- **외부 제공 전**에는 진단 전용 모드만 별도 HTTPS 프록시 뒤에 두세요. 외부 통신은 공개 HTTPS로 제한하고 내부망을 차단하세요. 동시 진단 1건과 분당 10회는 전 사용자가 공유하므로 게이트웨이에서 별도 호출 제한을 먼저 적용해야 합니다. 요청 본문 기록을 끄고 진단 가능한 도메인을 제한하는 방법도 검토하세요. 조회 결과에는 주소와 경로가 표시됩니다. 인증 주소, 사용자별 주소, 민감 경로는 입력하지 마세요.
