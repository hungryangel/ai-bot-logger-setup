# Changelog · 변경 이력

[한국어 변경 이력](CHANGELOG.ko.md)

## [v0.7.0](https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.7.0) · unreleased (verified 2026-12-19)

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

**Verification** — 365/365 tests passed on Node.js 24.8.0: scripts 37 + 17 + 65, receiver 138, monitoring template 108. `sync-demo.mjs --check` reports the public demo in sync. `check_poppy.sh` returned `ready` for velnoc.com on 2026-12-19. The receiver (1.1.0) was run under local workerd with wrangler 4.94.0, in a scratch copy with `compatibility_date` lowered to 2026-05-28 because that wrangler does not support the shipped date: health, auth, the size limit, cron loading all 8 remote feeds, `spoofed_bot`, signal-only requests and the read API behaved as documented. It was not run with the shipped date and was not deployed. The demo screen was checked in Chrome at 1280px and in 768px and 390px frames, in both languages.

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
