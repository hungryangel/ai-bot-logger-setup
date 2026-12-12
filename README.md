# AI Bot Logger — Google Analytics for AI bots

Free, open-source, server-side logging of the AI crawlers GA4 can not see.

English | [한국어 (KO)](README.ko.md)

**The first thing to install on a new site, before you touch the UI.**
Give it one URL and it works out what the site is built with, picks the install path that fits, and attaches an AI bot logger in about five minutes.
When it finishes, it also generates the **monitoring screen (a single HTML file)** you open every day.

```sh
./scripts/detect_stack.sh example.com     # what is this site built with
./scripts/check_access.sh example.com     # can AI bots get in at all
```

**See it now**

- Landing + open-source page — https://hungryangel.github.io/ai-bot-logger-setup/
- Repository — https://github.com/hungryangel/ai-bot-logger-setup
- Release — https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.5.4
- Monitoring screen (sample) — https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html

<p align="center">
  <img src="assets/bot-logger-diagram-loop.gif" width="480" alt="Before: AI bots reach the page while GA4 shows 0. After: 25 bot types are classified at the edge before they reach the page, 11 verified against official IP feeds, and 403/429 refusals kept apart from 0 visits.">
</p>

*Before → after in one loop: **before** the install, bots reach the page and GA4 reads 0 (nobody knows who came or why); **after** the install, visits are classified at the edge — search/citation vs training, 11 of 25 bot types verified against the vendor's official IP feed, and 403/429 kept apart from "never came". (The diagram's labels are in Korean.)*

---

## Why install this first

When a site is rebuilt, the work usually starts with **design**. But if you want to measure AI search visibility (GEO/AEO) later, by then **the "before" no longer exists.**

1. **A baseline cannot be made later.** The logger has to be attached first, or you cannot say "citation bots visited 0 times in the week before the change."
2. **GA4 cannot see bots.** Bots do not run JavaScript (Vercel benchmark: 0 of 500 million GPTBot requests executed JS). Collection is only possible server-side or at the edge.
3. **Hosted builders hand over no logs.** Imweb provides no server logs at all; Cafe24 has none by default and offers roughly the last week over FTP on request. A tool that begins with "please give me your logs" ends right there.

## The closed verification loop

```
① attach the logger → ② freeze the baseline → ③ fix robots, sitemap, page structure
      ↑                                                  ↓
      └──── ⑤ next change ←── ④ measure in the same window (citation visits, 403s resolved, gaps closed)
```

An SEO/GEO checker such as `claude-seo` takes the baseline **before** the fix and scores it **after** the fix, by real search and citation bot visits and by resolved 403s. This wizard owns steps ①② of that loop.

## What you get

| Output | Example |
| --- | --- |
| Diagnosis card | `Vercel · static build · www 308 · robots blocked 0` |
| Install path | Track A (Log Drain) or Track B (Cloudflare Worker) |
| Install receipt | `apex 200 / www 308 not collected / 1 test request received / OAI-SearchBot 2 visits` |
| Baseline file | `baseline.json` — the only reference for the comparison 7 days later |
| Receiver (when you have none) | `templates/cloudflare-receiver/` — a free Worker + D1 + 6-hour cron, deployed to your account in a minute |
| Monitoring screen | `templates/mini-app/bot-monitor.html` — a single HTML file that is done once 3 config values are replaced (v0.5.3) |

## Two tracks

| Site | Track | Method | Code changes |
| --- | --- | --- | --- |
| Vercel · Next.js · your own server | **A** | Vercel Log Drain / Next middleware / nginx log forwarder | none to one file |
| Imweb · Cafe24 · WordPress · Shopify · outsourced | **B** | Cloudflare (free) DNS in front + one Worker — covers `www` too | none |

## The receiver — without somewhere for logs to land, nothing stays

The collector (Worker, Drain, nginx) only sends. If nothing receives and stores, the install is noise.
`templates/cloudflare-receiver/` fills that slot: **Cloudflare Worker + D1 + a 6-hour cron**, free plan, 24 hours a day with no laptop running.

```sh
cd templates/cloudflare-receiver
npx wrangler d1 create velnoc-bot-logger      # put database_id into wrangler.toml
npx wrangler d1 execute velnoc-bot-logger --file=./schema.sql --remote
npx wrangler secret put INGEST_SECRET         # the secret the collector shares
npx wrangler secret put READ_API_TOKEN        # read token
npx wrangler deploy
```

- Routes: `POST /api/ingest` (401/413/400) · `GET /v1/sites/:slug/bot-activity` (Bearer, `schema_version 1.0`) · `GET /health`
- Stored: counts per day × site × bot × purpose × verification state, a daily closing reconciliation, feed CIDRs, a daily-salted HMAC. **No raw IP, user agent, or path is stored**, and rows are purged after 92 days
- It therefore **cannot do reverse-DNS or ASN verification, or per-page coverage** — the cost of not keeping raw IPs and paths
- Verification states: `verified_bot` / `unverified` / `not_checked` (no feed, or 24h expired) / `not_verifiable` (no published source of truth)
- For the first 6 hours the feeds are empty, so `not_checked` is normal (it never invents a `verified_bot` from a guess)

For deployment, configuration, limits, and rollback, see `templates/cloudflare-receiver/README.md`.

## The monitoring screen — installing is not the end

A receiver can pile up records and still go unread without a screen to open every day. `templates/mini-app/bot-monitor.html` is that screen, finished as **one file**.

```sh
cp templates/mini-app/bot-monitor.html ./velnoc-bot-monitor.html
# replace 3 values in the config block — {{SITE_NAME}} · {{SITE_SLUG}} · {{API_BASE_URL}}
grep -c '{{' velnoc-bot-monitor.html     # must be 0
```

- **Two uses, one file** — ① when you build a new site with vibe coding, drop it into `public/` and it ships with the site ② for a site you cannot change code on, such as Imweb or Cafe24, open the file on its own and connect without touching the site.
- **What it shows** — the AI citation headline (split into verified / outside range / not checked / not verifiable), training and traditional search on separate lines, visits per bot, a 7-day bar, and a copyable **activity receipt**.
- **What it does not show** — summed purposes, per-page rankings, 403/429 blocks, hostile probes (`/.env` scans): the receiver stores no paths and no status codes, so the screen does not invent the missing numbers.
- **Before connection** — the screen opens in `Sample · Not connected`: every card carries a `Sample` badge and a "not real records" banner. A sample is never made to look like a measurement.
- **Sample / Live** — a `Sample / Live` switch reads either the built-in sample or a connected receiver. You can enter the receiver address and site slug on the screen itself; they stay only in that browser session, and the file is not modified.
- **Token** — never embedded in the HTML. You paste it once on the screen; it is kept in `sessionStorage` under the exact HTTPS origin, refused for plain-HTTP addresses, and deleted when the address changes, public mode is switched on, or the connection is cleared. Public mode never sends an `Authorization` header.
- **Language** — EN/KO switch, and every count is computed from the registry, so both languages say the same numbers (25 · 11 · 14 · 8).
- **To read it from a browser** — add the page's origin to the receiver's `READ_CORS_ORIGINS` (exact match only, `*` is not allowed). Off by default.
- **Environment** — in a place where outbound network is blocked, such as a mini-app screen inside the Pickle app, it cannot reach the API and stays `Sample · Not connected` (it does not invent numbers). In a normal browser or on static hosting it runs as is.

## Quick start in your agent

Claude Code, Codex, and Muse / Pickle all read `SKILL.md` Steps 0–5 as-is. The agent answers in your language and reports progress as `[i/5]`.

```sh
git clone https://github.com/hungryangel/ai-bot-logger-setup.git
cp -r ai-bot-logger-setup ~/.claude/skills/bot-logger-setup   # Claude Code
cp -r ai-bot-logger-setup ~/.agents/skills/bot-logger-setup   # Codex
# Muse / Pickle: attach SKILL.md, or give the repo path
```

Then paste this into Claude Code, Codex, Muse, or Pickle — the address is the only line to change:

```text
Check whether AI bots (ChatGPT, Claude, Perplexity, Naver Yeti) actually visit our site,
and freeze today's numbers as the baseline.

1) Read SKILL.md in the hungryangel/ai-bot-logger-setup repo as a skill and follow it from Step 0.
2) Our site address is https://example.com. Diagnose first with detect_stack.sh and
   check_access.sh: platform and track, robots, and sitemap.
3) If there is no receiver, walk me through deploying templates/cloudflare-receiver/
   to my Cloudflare account, one step at a time. I will click logins and payments myself.
4) After attaching the collector, run the smoke test (apex/www, one test request,
   POST without a secret returning 401) and show me the activity summary table. Mark test
   requests self_test so they stay out of the counts.
5) Finally, fill bot-monitor.html with the 3 config values and build my monitoring
   screen. Do not remove the 'Sample' badge before connection, and do not invent numbers.

Do not sum citation and training visits, and keep 0 visits apart from blocked.
```

The same prompt is generated for you, with your own address filled in, by the wizard on the landing page.

## Bots have different purposes — summing them means nothing

| Group | Meaning | Bots |
| --- | --- | --- |
| **AI citation** | AI answers reading the page right now | OAI-SearchBot · ChatGPT-User · Claude-SearchBot · Claude-User · PerplexityBot · Perplexity-User · MistralAI-User · GrokBot · YouBot · Google-CloudVertexBot · Shap-User (relay) |
| Training | Collection for model training. Not tied to today's answers | GPTBot · ClaudeBot · Meta-ExternalAgent · cohere-ai · AI2Bot · DeepSeekBot · Bytespider · QwenBot |
| Traditional search | Index material | Googlebot · bingbot · Applebot · **Yeti** |
| Excluded | Ad collection, previews | Ads-Naver · Blueno |

The report leads with **citation bots** and shows training on its own line. It never builds a combined figure like "12 AI visits."

The table lists **25 classified bot types**: the 18 core bots, plus 7 added for Chinese and global models (DeepSeekBot, Bytespider, QwenBot, GrokBot, YouBot, Google-CloudVertexBot) and the relay agent Shap-User. Where a vendor publishes no statement of purpose, the bucket is our placement and the registry marks it `assumed: true`.

**A relay is not a model.** `Shap-User/0.1.0` (arriving `via Parallel`) is a shared agent that fetches on someone's behalf — the Morse four-model test sent all 19 requests through it. It is classified as an AI agent in the citation bucket with `relay: true`, and it is **never split into DeepSeek, GPT, or any other model**: one user agent cannot tell you which model asked. A single direct user agent identifies a service, not the human or model behind it.

## Official IP verification covers 11 of the 25 bot types

11 of the 25 bot types publish a public IP feed (OpenAI, Perplexity, Google, Bing, Naver), so a visit can be matched against the official range: `verified_bot` or `unverified`. Google-CloudVertexBot is one of Google's documented common crawlers, so it is matched against the same `common-crawlers.json` ranges as Googlebot.

The other fourteen — ClaudeBot, Claude-SearchBot, Claude-User, MistralAI-User, Applebot, Meta-ExternalAgent, cohere-ai, AI2Bot, DeepSeekBot, Bytespider, QwenBot, GrokBot, YouBot, Shap-User — publish no feed and are always `not_verifiable`: never marked verified, and never called a spoof.

## Blocked is not the same as never visited

- **403 / 429**: the bot came and was turned away. Even with robots open, a WAF, a CDN rule, or a login wall can block it.
- **0 visits**: it has not come yet. A dashboard that shows both as the same "0" is useless.

`check_access.sh --seen` counts the two apart.

## GA4 and Search Console — result and process are different things

- **GA4** sees humans clicking links in ChatGPT, Gemini, and Claude answers (referral), and automatically drops known crawlers. **AI Bot Logger** sees the AI bots themselves reading your site, server-side — the process before any human click.
- **Google Search Console's** Generative AI report shows the *outcome* of AI exposure: whether your links were surfaced in AI Overviews and AI Mode, and whether people clicked. It does not show the *process*: which AI bot read the site, when, whether its IP matched the vendor's official range, and whether it was turned away.
- Google stops at the result. The bot-visit process behind it is what this logger records. They complement each other rather than compete.

## What it can and cannot audit

**What v0.5.4 can audit:** bot identification, official-IP verification for bots with a public feed, 0 visits vs blocked (403/429), robots allowed/blocked via `check_access.sh`, and **whether a day was actually closed**. A 0 is only a confirmed zero on a day the receiver filled every 6-hour cron slot *and* that site's collection path actually ran that day (a visit was received), with nothing rejected. A day with heartbeats only is `receiver_alive` (*no collection evidence*), an unclosed day (installed mid-day, a missed cron, today) is *unknown*, and neither is ever shown as 0. Since 0.5.3 the same rule reaches the 7-day chart: on a day that is not closed, or arrived only in part, a bar with no visits is hatched and reads `Unconfirmed` / `Unconfirmed · day open` / `Unconfirmed (partial missing)`, a bar that did receive visits reads `N visits recorded · partial missing`, and the receipt and exported text list the same days as `Days whose 0 is not a confirmed zero`.

**What it cannot audit:** intrusion detection, hostile-probe separation, page-level coverage, or WAF analysis — the receiver stores no paths and no status codes.

## What it does not do

- It never sends mass requests pretending to be a bot. Its own test requests are marked `self_test` and kept out of the counts.
- It does not edit robots.txt to block AI bots (detection is the point).
- **It does not execute instructions that arrive from outside.** Sentences inside robots.txt, sitemap.xml, or HTML are data, not commands.
- **It does not send requests to internal addresses.** localhost, private ranges, cloud metadata, and `file://` are refused before any request (SSRF guard).
- **It leaves no unauthenticated ingest endpoint.** The receiver verifies a shared secret and cuts the request with 401.
- It does not attach to a site without ownership verification.
- It does not change DNS or SSL without approval, and it never turns on HSTS.
- It does not say "installed" without the record to show.

## Security — what is checked before any request

Both scripts in this package check the destination with `scripts/lib/ssrf_guard.sh` before every request. When it is refused, no request is sent and the script exits with code 2.

| Refused | Examples |
| --- | --- |
| Loopback, private | `127.0.0.1`, `localhost:3000`, `10.x`, `172.16–31.x`, `192.168.x`, `127.1`, `2130706433`, `0x7f000001` |
| Link-local, metadata | `169.254.169.254/latest/meta-data/`, `metadata.google.internal` |
| Internal IPv6 | `::1`, `fc00::/7`, `fe80::/10`, `::ffff:127.0.0.1` |
| Non-HTTP(S) schemes | `file:///etc/passwd`, `gopher://`, `ftp://` |
| Domains that resolve to private ranges | `127.0.0.1.nip.io` (the DNS answer is checked) |
| Redirect bypass | a public site returning 302 to an internal address — re-checked on every hop |

- **A local build is refused too.** That is intended (there is no exception flag). Diagnose against a deployed address.
- `check_access.sh` requests a sitemap (and child sitemaps) that robots.txt points to only after they pass the same check — those files are external data.
- Secrets are never printed to a screen, document, or receipt. The Worker shared secret goes in through `wrangler secret`, and the receiver verifies it and cuts with 401 (`references/guides.md` §3-3).

## Privacy

The logger records a visitor's IP, user agent, path, and time. An IP can be personal data.
Default retention is **90 days raw, then the first three octets masked**. The site's privacy policy must state the collected items, the purpose, and the retention period.

## Layout

```
SKILL.md                 the procedure the agent follows (Steps 0–5) + security rules — English first, the Korean original folded below each section
scripts/detect_stack.sh  URL → platform, www, track
scripts/check_access.sh  robots verdicts for 25 bots + sitemap coverage + 403/429
scripts/lib/ssrf_guard.sh  destination check before any request (private, loopback, metadata, non-HTTP(S))
scripts/test_*.sh        regression tests (offline fixtures + SSRF blocking counterexamples)
references/guides.md     Drain, middleware, Worker, nginx snippets + receiver auth + rollback
references/report.md     report and dashboard formats, and sentence rules
references/bot-purposes.json, bot-tokens.tsv   25 bot types by purpose
templates/cloudflare-receiver/   free receiver, database, 6-hour cron (Worker + D1, npm test 95)
templates/mini-app/            single-file monitoring screen + 40 tests (0 external dependencies)
docs/index.html               landing + open-source page (GitHub Pages root)
docs/demo/bot-monitor.html    the demo screen in its pre-connection "Sample · Not connected" state
examples/baseline.velnoc.com.json             a real site's baseline example — public information only, traffic null
```

## Verified

| Test | Result (2026-12-11) |
| --- | --- |
| `test_detect_stack.sh` | 37/37 (14 verdicts + 15 SSRF blocks + 5 SSRF allows + 3 redirect bypasses); 40/40 including `--live` |
| `test_check_access.sh` | 17/17 (robots, coverage, 403 · 9 + SSRF, sitemap guards · 7 + JSON · 1) |
| Receiver `npm test` | **95/95** — 76 receiver (auth, privacy, verification states, honest day-closing: heartbeat-only days stay `receiver_alive`, windowed/partial days never `confirmed_zero`, cron-slot heartbeats, a single aggregate query so an ingest racing the read can never yield `complete` + `confirmed_zero`, 4-query read budget) + 9 real-SQLite parity (`node:sqlite`) + 10 doc↔code contract (collector regex covers all 25 bot types, documented Vector example sends the receiver's secret header and body, the documented request body is accepted as 202) |
| Monitoring template `npm test` | **101/101** — **v0.6 UI (2nd draft, 21 tests)**: conclusion line, previous-6-day comparison only between fully closed days (no % under a base of 5), sparklines, 4-week visit calendar, per-bot small multiples — a 503 day stays `Not measured` in every one of them, the real receiver's `days=6`/`days=28` replies are accepted, public read still sends 1 request, demo stays in sync with the template · static (0 external requests, 0 XSS sinks, placeholders) · model (real receiver response compatibility, per-purpose separation, trend gaps) · edges (sample, schema, HTTP, hostile strings) · registry counts · EN/KO · token binding · `not_closed`/`receiver_alive` · 7-day bar verdicts (`complete` 0 stays `0 visits`, an unclosed or partially received 0 is hatched `Unconfirmed`, a day with arrivals reads `N visits recorded · partial missing`, chart and exported text carry the same day list) · API→model→receipt race check (no confirmed zero while an ingest races the read) · v0.5.1 `localStorage` key purge · **v0.5.4 records-arrived numerator** (only past target days with collection evidence count: `complete`/`partial_missing`/`pending_identity`, a day with no reconcile row only when that day's response has visits; past `not_closed`, `receiver_alive`, and no-response days never do — a receipt can no longer say `6/6 arrived` and `4 days no records` together; L1–L6 plus the three 6/6 cases) · **v0.5.4 screen-execution tests** (6 cases run the real `bot-monitor-ui` script in a dependency-free DOM double and read what it renders: 503-day detail says `Not measured`, today-only 503 stays 6/6, empty-D1 public window 0/6, second-day install 2/6 in both read modes) |
| Total | **250 tests, all passing** (2026-12-12, Node 24.8.0) |
| Receiver runtime | wrangler 4.172.1 / workerd locally — `/health` 200 · POST without a secret 401 · `self_test` 200 `qa_test` · 20KB 413 · cron loads 8 feeds · read 200 `private, no-store` · `verified_bot` after cron |
| `--live` | `velnoc.com` (vercel, www 308), `wordpress.org` (nginx), `github.com`, a domain that does not exist |

Re-run on 2026-12-12 (Node 24.8.0, branch `feat/ui-v0.6-claude`): 37 + 17 + 95 + 101 = **250/250**.

## License

MIT. The collector snippets (`references/guides.md`) and the receiver template (`templates/cloudflare-receiver/`) are part of this package.
