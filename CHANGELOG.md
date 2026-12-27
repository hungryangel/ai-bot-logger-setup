# Changelog · 변경 이력

[한국어 변경 이력](CHANGELOG.ko.md)

## v1.0.0 · 2026-12-27

- Open Morning briefing in Studio and the offline demo. Explore daily bands, crawler rules, referral sources and official IP matches. Reports for a new site never inherit sample traffic.
- Switch between a daily arc and a line chart in the standalone monitor. Unmeasured days stay separate from closed zeroes. Coverage excludes today and pre-install dates.
- Check one or two pages before installation. The bilingual CLI and Studio inspect initial HTML, action cues, business identity, local discovery and agent documents, then prepare editable drafts.
- Separate training, live assistant requests and search indexing. Preview individual robots rules with collision checks.
- Run a private receiver on Node.js 24 and two local SQLite ledgers. Includes a Docker recipe, Nginx ingress and an example serverless forwarder.
- Includes the closure and rollback safeguards from the v0.8.0 candidate and the optional v0.9.0 referral ledger. Receiver 1.2.0 and read schema 1.0 stay unchanged. The v0.8 and v0.9 entries below describe integrated work without separate release tags.
- Verify the example Nginx → Vector → authenticated proxy path on loopback. Reduce claims to labels before file logging, keep the write secret outside the config and frame one JSON event per request.
- [Local checks and publication limits](docs/release/v1.0.0.md) · [Bundled parser licenses](scripts/vendor/NOTICE.md)

## v0.9.0 · local candidate

An optional [referral worker](templates/referral/README.md) separates AI source evidence, campaign claims and shared agent links. Unmarked Direct stays unknown. Use a separate database.

## v0.8.0 · local candidate · 2026-12-24

v0.7.0 → v0.8.0 · No new dependencies. No secret is needed to run or test anything in this release.

### Receiver 1.2.0: rate limits per site (the v0.7.1 patch)

- Daily limits are now counted per site and per lane: bot traffic, lines without a usable IP, and signal-only requests. Each site has its own counters. The per-lane account ceiling and provider quotas remain shared. New optional variables: `RATE_SITE_PER_DAY` (default 5000), `RATE_ACCOUNT_PER_LANE` (10000) and `RATE_MISSING_PER_DAY` (defaults to `RATE_LIMIT_PER_DAY`).
- Losses are recorded on the day the event belongs to. Losses from before the migration stay marked `account_unassigned` and are never split across sites. A day with an unknown observation (a D1 failure during ingest) is `partial_missing`, not `complete`.
- `schema.sql` adds `rate_migrations`, `rate_scoped` and a trigger. Applying it twice is safe. The trigger stops a downgraded v0.7.0 cron from marking a day `complete` when that day has site-scoped losses.
- New per-day keys in `reconcile`: `rate_scope`, `legacy_account_unassigned`, `legacy_mixed_raw`, `ip_missing_rejected`, `signal_losses`, `ip_missing_ratio`. `schema_version` stays `1.0` and every existing key is kept.

### Pre-deploy gate for robots.txt, llms.txt and poppy.json

- `action.yml` (`uses: ./`) and `scripts/ci_gate.mjs` fail a PR or push in these cases: robots.txt blocks a live AI reader, an AI search indexer or a search crawler on your paths; it blocks `/llms.txt` or `poppy.json` for AI readers; robots.txt is HTML or returns 5xx; llms.txt has a broken structure; or poppy.json fails a MUST check. Training crawlers blocked on purpose are a warning, or a notice when listed in `intentionally_blocked`.
- Annotations point to the exact robots.txt line. `--url` checks a deployed preview over HTTPS with the same SSRF guard as the shell scripts.
- **Fix:** robots matching now follows RFC 9309 when a bot's own group has no rule for the path. The path is allowed, and the `*` group is no longer consulted. `check_access.sh` and the new Node evaluator share this rule, and tests run both against the same fixtures.
- **Fix:** blank lines and comment lines no longer split consecutive `User-agent` lines (RFC 9309 §2.2). `User-agent: GPTBot`, `# comment`, `User-agent: ClaudeBot`, `Disallow: /` now blocks both bots in both evaluators.
- **Security:** `safe_fetch.mjs` does not follow redirects when the request carries credential headers (Authorization, Cookie, token or API-key headers), and reads the body as a stream that stops at the byte limit. `bot_alert.mjs --receiver` reads with redirects off.

### Policy watch, four severities, alerts with cooldown

- `scripts/policy_watch.mjs` re-reads the 8 official IP feeds and 9 crawler documentation pages, compares them with the last run, and reports P0–P3 findings. It also checks that the bot lists in code, TSV and JSON agree, and that the Yeti fallback snapshot has not expired. It proposes rule changes for a person to review and never edits the rules. A manually dispatched workflow keeps its state in the Actions cache.
- `scripts/bot_alert.mjs` judges surges, impersonation (`spoofed_bot`), drops, receiver-limit losses, robots blocks and 403/429 counts. It compares the last complete day with the median of up to 7 earlier complete days. Days that are not complete are listed as unmeasured. Receiver-limit losses are reported on every day read, including `partial_missing` and `not_closed` days.
- Per-key cooldown is 60 min for P0, 6 h for P1, 24 h for P2 and 72 h for P3. It survives reruns through a state file. A higher severity is sent at once, and a cleared P0 or P1 key gets one "resolved" line. A receiver key is resolved only when the run re-read it; a failed fetch, an empty input or another site's run keeps the entry. A failed webhook is not recorded, so the next run tries again. Slack and Discord webhooks are optional, with mentions disabled. Without a webhook, alerts print to standard output.

### GA4 and Search Console "Generative AI", side by side

- `docs/ga4-search-console.md` sets out the roles: AI crawler visits from the logger are the leading indicator, and Google generative AI search impressions and clicks are the lagging outcome. The API example sends `type: "web"`, `scope: "generativeAi"` and `dimensions: ["date"]` in the POST body; without `scope` the default is overall web search, which is not AI. Position is not provided, data starts 2026-05-18, the GA4 report shows the linked Search Console data, and the 48-hour delay is a conservative assumption. Checked against Google's API reference and GA4 Help on 2026-12-24, not against a live property.
- `scripts/compare_ai_search.mjs` builds an opt-in local table, schema in `references/ai-search-compare.schema.json`, from your own export files. It never sums, divides or scores across sources, and it never contacts Google. Unmeasured days are `pending`, `before_available` or `not_provided`, never 0. The two time zones are stated. It accepts only the evidence wrapper with that request body, and stops on a raw response, a missing or other scope, a dimension other than `date`, duplicate dates, an empty GA4 CSV or one without dates. Receiver files that are period totals (`window.days` > 1 or `start` ≠ `end`), from mixed sites or with duplicate dates are refused here and in `bot_alert.mjs`.

### Honest evidence

- `references/evidence-rules.md`: every number carries a source and a measurement time, unmeasured is not zero, and nothing promises rankings, traffic or citations. `scripts/evidence_lint.mjs` checks the wording in CI. Every alert and watch line includes `source` and `measured_at`.

### Packaging

- `scripts/build_agensi_zip.mjs` rebuilds the Agensi package deterministically, with the skill, required files and the MIT license. It leaves out tests, fixtures and local files, and refuses to write when it finds anything that looks like a secret. The ZIP root folder is `bot-logger-setup/`, the same as the `name` in `SKILL.md`, and the build refuses a mismatch. The file is still named `ai-bot-logger-setup-v0.8.0.zip`. The listing moves from v0.5.3 to v0.8.0.

**Upgrade** — Back up D1 and apply `schema.sql` (twice is fine), then deploy the receiver. `/health` reports `version: "1.2.0"`. The full remote list is in `docs/release/v0.8.0-remote-checklist.md`. The monitoring screen is unchanged; no regeneration is needed.

**Verification** — 456/456 tests passed on Node.js 24.8.0 (2026-12-24): shell scripts 37 + 19 + 65, new Node script suites 65 (gate, policy watch, alerts, AI search comparison, evidence lint, package), receiver 162, monitoring template 108. `sync-demo.mjs --check` is in sync. `test/replay-v070.sh` ran v0.7.0 from the local tag against the migrated SQLite database. Alert and comparison tests run the real receiver on synthetic multi-day data. **Not verified in this release:** remote D1, a deployed Worker, live IP feeds and documentation pages, real webhooks, and the GitHub Actions workflows on GitHub's runners.

## [v0.7.0](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.7.0) · 2026-12-19

[Demo · 샘플 체험](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [v0.6.1 → v0.7.0](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.6.1...v0.7.0)

### Live AI reads, confirmed by official IP

- The screen now leads with **live AI reads confirmed by official IP**, shown beside the number of visits that claimed those bots. In this tier only ChatGPT-User and Perplexity-User publish an IP range, so the confirmed figure is a floor.
- Visits are regrouped at read time into four tiers by how each bot works: live AI reads (5 bots), AI search indexing (6), AI training (8) and traditional search (4). Stored purposes are unchanged, so 92 days of history stay comparable. Tiers are never summed.
- Open a tier to see each bot's claimed count against verified, outside official range, different network, not confirmed and cannot verify.
- The receiver adds a fifth verification state, `spoofed_bot`, used only when the user agent clearly claims a bot and the IP sits inside a different operator's official range. `unverified` is now reported only when the remote feed was fetched within 13 hours and the recorded IP belongs to the visitor. Visits that cannot be judged stay `not_checked`, with the reason counted.
- Naver Yeti verification now uses Naver's published list, fetched every 6 hours. The in-code snapshot remains as a fallback with its own 14-day limit. Before this change Yeti verification would have stopped on 2026-12-24, when the old snapshot expired.

### AI agent signals, counted apart from bot visits

- `ai_manifest_fetch` counts requests for `/llms.txt`, `/llms-full.txt` and four `/.well-known/` manifests, including `poppy.json`. A fetch does not show a citation.
- `web_bot_auth_seen` counts requests carrying a `Signature-Agent` or `Signature-Input` header (RFC 9421). Only presence is counted. Signature verification is not part of this release.
- `poppy_header_seen` counts requests carrying a `Poppy-Session` header. It is off by default on both the collector and the receiver, is never shown on public reads, and validates nothing.
- Signals live in a side ledger. They never enter bot totals, day closing or confirmed zero. A signal that is off or not reported by the collector shows a dash, never 0.
- Collectors now send the pathname only. Query strings, referrers, header values and tokens stay on the site. The documented Worker example forwards signals as booleans and a signer host.

### Poppy 1.0 readiness check

- `scripts/check_poppy.sh example.com` reads your own `/.well-known/poppy.json` and reports `ready`, `not_ready` with the failed check named, or undetermined. It follows HTTPS-only redirects hop by hop through the SSRF guard, and `--file` and `--replay` run offline. It is not the official validator.

**Upgrade** — Back up D1, apply `schema.sql` again (it adds one table, `signal_daily_counts`, and leaves existing tables and rows untouched), then deploy the receiver. `/health` reports `schema.signal_ledger: "ok"` when the table is in place. Regenerate your monitor from `templates/mini-app/bot-monitor.html` with the existing site name, slug and receiver URL. The response keeps `schema_version: "1.0"` and every existing key; the new keys are additions. To count signature headers and manifest fetches from non-bot user agents, replace the collector with the v0.7 Worker example in `references/guides.md` §3-2. An older collector keeps working, and the screen marks those signals as unknown.

**Verification** — 365/365 tests passed on Node.js 24.8.0: scripts 37 + 17 + 65, receiver 138, monitoring template 108. `sync-demo.mjs --check` reports the public demo in sync. `check_poppy.sh` returned `ready` for velnoc.com on 2026-12-19. The receiver (1.1.0) was run under local workerd with wrangler 4.176.0 and the shipped `compatibility_date` 2026-12-01: health, auth, the size limit, cron loading all 8 remote feeds, `verified_bot`, `spoofed_bot`, signal-only requests and the read API behaved as documented. wrangler 4.94.0 does not support that date, so use a current wrangler. This version was not deployed to a Cloudflare account. The demo screen was checked in Chrome at 1280px and in 768px and 390px frames, in both languages.

## [v0.6.1](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.6.1) · 2026-12-13

[Demo · 샘플 체험](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [v0.6.0 → v0.6.1](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.6.0...v0.6.1)

### Mobile dashboard

- On connected screens up to 650px wide, the site, live status, Refresh and Tools fit on one line. Open **Tools** to check the receiver host, change the connection, switch to sample data, change languages or open the receipt. Closing the panel restores focus.
- One expandable notice shows visits whose identity could not be checked at collection time. It covers all purposes except excluded traffic. The selected purpose keeps its own visit count.
- Missing days use a small mark beside the date and a dash in the calendar. Full-height hatching is gone in dark mode. The chart, calendar, legend and day detail share one daily status. Only a closed day can show a final zero.
- At 390px, the period total, trend and daily calendar appear together. Select a date to see its observed count and whether the day is still open. Bot coverage details now sit below the rankings.

**Upgrade** — Regenerate your monitor from `templates/mini-app/bot-monitor.html` using the existing site name, slug and receiver URL. No receiver deployment or D1 migration is required. Enter the read token through Connection.

**Verification** — 245/245 tests passed on Node.js 24.8.0, including six new mobile and daily-state regression tests.

## [v0.6.0](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.6.0) · 2026-12-12

[Interactive demo · 체험하기](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html) · [Compare with v0.5.4 · 변경 내용](https://github.com/hungryangel/ai-bot-logger-setup/compare/v0.5.4...v0.6.0)

### English

- Explore bot visits in a single HTML file. Each purpose tab has a sparkline on wide screens. Switching tabs updates the smooth daily curve, bot rankings, four-week calendar and identity verification ring. Only AI citation activity uses blue. A bot visit alone cannot establish whether a page appeared in an answer.
- Switch between 7, 14 and 28 days. Hover or focus a date to see each bot’s count for that day. Select a date, bot or comparison to inspect the underlying figures. The English and Korean layouts fit 390px mobile screens.
- Try three offline samples covering active traffic, gaps in collection and zero citation-bot visits. Missing responses break the line. Only closed days can establish zero. Percentage changes compare adjacent sets of closed days and omit changes that would round to 0%.
- Search 25 classified bot types. Eleven support IP verification through eight distinct official feeds. The ring reports checks for the selected purpose.
- The public demo is generated with `node templates/mini-app/sync-demo.mjs`. Run the same command with `--check` to detect drift. Ten new tests cover sample consistency, comparisons, UI interactions and demo synchronization.

**Upgrade** — Generate a fresh monitor from `templates/mini-app/bot-monitor.html` with your existing site name, slug and receiver URL. Enter the read token in the connection panel. Remembering it is off by default. Authenticated views load daily data on demand. A public read provides a fixed window without daily detail. The receiver API and D1 schema are unchanged.

### 한국어

- 목적 탭을 선택하면 일별 곡선 차트와 봇 순위, 4주 출입 기록, 신원 검증 도넛이 함께 바뀝니다. 넓은 화면에서는 탭별 스파크라인으로 추이를 미리 볼 수 있습니다. 파란색은 AI 인용 목적의 방문에만 사용합니다. 방문만으로 답변에 실제 인용됐는지는 알 수 없습니다.
- 7일·14일·28일을 전환하고, 날짜에 마우스나 키보드 포커스를 두면 봇별 당일 건수를 확인할 수 있습니다. 날짜와 봇, 증감률을 누르면 상세 근거가 열립니다. 한국어와 영어 모두 390px 모바일 화면에 맞췄습니다.
- 방문이 활발한 기간, 수집 공백, 인용 봇 0건을 오프라인 샘플로 체험할 수 있습니다. 일별 응답이 없으면 선을 끊고 마감된 날의 0건과 구분합니다. 증감률은 일수가 같은 연속 마감 기간끼리 비교하고 반올림하면 0%가 되는 변화는 숨깁니다.
- 분류 대상 25종을 검색할 수 있습니다. 이 중 11종은 서로 다른 공식 IP 피드 8개로 검증할 수 있습니다. 도넛은 선택한 목적의 검증 결과를 보여 줍니다.
- 공개 데모는 `node templates/mini-app/sync-demo.mjs`로 생성합니다. 같은 명령에 `--check`를 붙이면 동기화 상태를 확인합니다. 샘플 정합성, 기간 비교, UI 동작과 데모 동기화 시험 10개를 추가했습니다.

**업데이트 방법** — 기존 사이트 이름·식별자·수신기 주소를 새 `templates/mini-app/bot-monitor.html`에 적용하고 연결 화면에서 토큰을 입력하세요. 토큰 기억은 기본으로 꺼져 있습니다. 인증 조회에서 기간별 일일 기록을 불러옵니다. 공개 조회는 고정 기간 집계만 제공합니다. 수신기 API와 D1 스키마는 그대로입니다.
