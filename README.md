# AI Bot Logger — Google Analytics for AI bots

Free, open-source, server-side logging of the AI crawlers GA4 can not see.

English | [한국어 (KO)](README.ko.md)

**Install it with one line.** Paste this into Claude Code, Codex, Muse, or Pickle and change only the address:

```text
Read SKILL.md in github.com/hungryangel/ai-bot-logger-setup as a skill and follow it from Step 0 for https://example.com: diagnose the site, attach the AI bot logger, freeze today's baseline, and build my monitoring screen. Never invent a number.
```

**What comes back.** The receipt the monitoring screen writes (v0.7.0). This sample is the fixture the test suite feeds the real receiver, not a real site:

```text
AI bot activity receipt — example-com
Period 2026-12-13 ~ 2026-12-19 (7 days · Asia/Seoul)

[Citation] 3 bots · 8 visits
  Verified 5 · Cannot verify 1 · Outside official range 1 · Different network 1
  ChatGPT-User 5 · OAI-SearchBot 2 · Claude-User 1
Training 1 bot · 1 visit
  Verified 1
  GPTBot 1
Traditional Search 1 bot · 1 visit
  Verified 1
  bingbot 1

Why there is no total: citation, training, and traditional search are different events.
Live AI reads confirmed by official IP: 3 of 6 claimed
  Live AI reads 6 · AI search indexing 2 · AI training 1 · Traditional search 1 (never summed)
AI manifest fetches: 2 requests
Signature headers seen (unverified): 2 requests
  Signals are counted apart from bot visits.
```

Open a tier on the screen and each bot's claim is set against the operator's official range:

```text
Live AI reads · claimed vs official range
  ChatGPT-User   openai-chatgpt-user   5 claimed   Verified 3 · Outside official range 1 · Different network 1
  Claude-User    No public IP list     1 claimed   Cannot verify 1
```

**The first thing to install on a new site, before you touch the UI.**
Give it one URL and it works out what the site is built with, picks the install path that fits, and attaches an AI bot logger in about five minutes.
When it finishes, it also generates the **monitoring screen (a single HTML file)** you open every day.

```sh
./scripts/detect_stack.sh example.com     # what is this site built with
./scripts/check_access.sh example.com     # can AI bots get in at all
./scripts/check_poppy.sh example.com      # is /.well-known/poppy.json ready for personal agents (Poppy 1.0)
```

**See it now**

- Landing + open-source page — https://hungryangel.github.io/ai-bot-logger-setup/
- Repository — https://github.com/hungryangel/ai-bot-logger-setup
- Release — https://github.com/hungryangel/ai-bot-logger-setup/releases/tag/v0.7.0 · [Changelog](CHANGELOG.md)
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
| Monitoring screen | `templates/mini-app/bot-monitor.html` — a single HTML file that is done once 3 config values are replaced (v0.7.0) |
| Poppy readiness | `check_poppy.sh example.com` → `ready` · `not_ready` · undetermined, each with the failed check named |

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
- Stored: counts per day × site × bot × purpose × verification state, a daily closing reconciliation, feed CIDRs, a daily-salted HMAC, and signal counts under fixed labels. **No raw IP, user agent, path, header value, or token is stored**, and rows are purged after 92 days
- It therefore **cannot do reverse-DNS or ASN verification, or per-page coverage** — the cost of not keeping raw IPs and paths
- Verification states: `verified_bot` / `unverified` (outside the official range) / `spoofed_bot` (inside another operator's official range) / `not_checked` (could not be judged) / `not_verifiable` (no published source of truth)
- Read-time additions in receiver 1.1.0, all optional for older clients: `tiers` (live AI reads · AI search indexing · AI training · traditional search), `signals` (the side ledger), `verification_incomplete` (why a visit stayed `not_checked`), `verification_policy` (what each bot can confirm or rule out right now). `schema_version` stays `1.0`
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
- **Live AI reads first** — The strip under the title shows live AI reads confirmed by official IP, out of the visits that claimed those bots. Four tiles split visits by how the bot works: live AI reads, AI search indexing, AI training, traditional search. Open a tile to see each bot's claimed count against verified, outside range, different network, not confirmed and cannot verify. Tiers are never summed.
- **AI agent signals** — Manifest fetches, signature headers seen and Poppy headers sit in their own section, apart from bot visits. A signal that is off or that the collector does not report shows a dash, never 0.
- **Explore by purpose** — Select a purpose tab to update its sparkline, daily curve, bot ranking, four-week calendar and identity ring. Select a day or bot for details. AI citation is the only blue series. Visits alone cannot establish whether an answer cited a page.
- **What it does not show** — summed purposes, per-page rankings, 403/429 blocks, hostile probes (`/.env` scans): the receiver stores no paths and no status codes, so the screen does not invent the missing numbers.
- **Before connection** — Try three labeled samples covering active traffic, collection gaps and zero citation-bot visits. The public demo runs offline after loading and accepts no read token.
- **Mobile dashboard** — On connected screens up to 650px wide, open **Tools** for the receiver host, connection, sample, language and receipt. The identity notice covers all purposes except excluded traffic. At 390px, the period total, chart and daily calendar appear in sequence. A dash marks a missing reading. Only a closed day can confirm zero.
- **Live data** — Use Connection to enter the receiver and site slug. With a read token you can switch between 7, 14 and 28 days. Public read returns a single fixed window without daily details. Expand the activity receipt to copy or save the record.
- **Token** — Keep it out of the HTML. By default it stays in this tab for the exact HTTPS origin. Remembering it across sessions is opt-in. Clear it before sharing. Public requests omit the authorization header.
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

### Three tiers at read time (v0.7)

"AI citation" holds two different events: a person asked an AI a question just now, and a crawler built a search index earlier. v0.7 keeps the stored purpose as it is, so 92 days of history stay comparable, and regroups at read time by how each bot works.

| Tier | Meaning | Bots |
| --- | --- | --- |
| **Live AI reads** | A person asked an AI and it fetched the page for that answer | ChatGPT-User · Perplexity-User · Claude-User · MistralAI-User · Shap-User (relay) |
| AI search indexing | Crawling to build an AI search index | OAI-SearchBot · PerplexityBot · Claude-SearchBot · YouBot · GrokBot · Google-CloudVertexBot |
| AI training | Collection for model training | GPTBot · ClaudeBot · Meta-ExternalAgent · cohere-ai · AI2Bot · DeepSeekBot · Bytespider · QwenBot |
| Traditional search | Index material | Googlebot · bingbot · Applebot · Yeti |

The headline is **live AI reads confirmed by official IP**. Only ChatGPT-User and Perplexity-User publish a range for that tier, so the figure is a floor, and the screen shows it beside the number of visits that claimed those bots. Ad collection, link previews and unregistered bots belong to no tier.

The table lists **25 classified bot types**: the 18 core bots, plus 7 added for Chinese and global models (DeepSeekBot, Bytespider, QwenBot, GrokBot, YouBot, Google-CloudVertexBot) and the relay agent Shap-User. Where a vendor publishes no statement of purpose, the bucket is our placement and the registry marks it `assumed: true`.

**A relay is not a model.** `Shap-User/0.1.0` (arriving `via Parallel`) is a shared agent that fetches on someone's behalf — the Morse four-model test sent all 19 requests through it. It is classified as an AI agent in the citation bucket with `relay: true`, and it is **never split into DeepSeek, GPT, or any other model**: one user agent cannot tell you which model asked. A single direct user agent identifies a service, not the human or model behind it.

## Official IP verification covers 11 of the 25 bot types

11 of the 25 bot types publish a public IP feed (OpenAI, Perplexity, Google, Bing, Naver), so a visit can be matched against the official range: `verified_bot`, `unverified`, or `spoofed_bot`. Google-CloudVertexBot is one of Google's documented common crawlers, so it is matched against the same `common-crawlers.json` ranges as Googlebot.

The other fourteen — ClaudeBot, Claude-SearchBot, Claude-User, MistralAI-User, Applebot, Meta-ExternalAgent, cohere-ai, AI2Bot, DeepSeekBot, Bytespider, QwenBot, GrokBot, YouBot, Shap-User — publish no feed and are always `not_verifiable`: never marked verified, and never called a spoof.

**Confirming is lenient, ruling out is strict (v0.7).** A match inside the trusted range is `verified_bot`. The receiver says `unverified` only when the remote feed was fetched within 13 hours and the recorded IP belongs to the visitor, not to a proxy. It says `spoofed_bot` only when the user agent clearly claims the bot and the IP sits inside a different operator's official range. Everything it cannot judge stays `not_checked`, with the reason counted: no IP, a proxy or private address, no usable feed, or a feed too old to rule anything out.

**Naver Yeti is now a remote feed.** The receiver fetches Naver's published list every 6 hours like the other seven feeds. The 36-range snapshot in the code is only a fallback for when the remote copy fails and the stored one has expired, and it keeps its own 14-day limit.

## AI agent signals — traces with no bot user agent

Some AI agents never announce a bot user agent. v0.7 counts three traces in a side ledger (`signal_daily_counts`). The ledger is kept apart from bot totals, day closing and confirmed zero.

| Signal | What is counted | What it does not mean |
| --- | --- | --- |
| `ai_manifest_fetch` | Requests for `/llms.txt`, `/llms-full.txt`, and under `/.well-known/`: `poppy.json`, `ai-plugin.json`, `agent.json`, `agent-card.json` | The file was fetched. It does not show a citation |
| `web_bot_auth_seen` | Requests carrying a `Signature-Agent` or `Signature-Input` header (RFC 9421) | Presence only. The signature is not verified in v0.7 |
| `poppy_header_seen` | Requests carrying a `Poppy-Session` header. **Off by default** on both the collector and the receiver | Presence only. No token is received and nothing is validated |

The collector sends booleans and a signer host, never a header value or token, and `path` is the pathname only: query strings no longer leave the site. A collector that predates v0.7 still works. The screen then shows signature headers as unknown instead of 0.

`check_poppy.sh` is a separate, read-only check of your own discovery document: HTTPS-only redirect chain, exact final path, `organization.domain` matching the serving host, required fields, and issuer discovery through `/.well-known/oauth-protected-resource`. It is not the official validator, and it exits 3 instead of guessing when a check cannot be decided.

## Blocked is not the same as never visited

- **403 / 429**: the bot came and was turned away. Even with robots open, a WAF, a CDN rule, or a login wall can block it.
- **0 visits**: it has not come yet. A dashboard that shows both as the same "0" is useless.

`check_access.sh --seen` counts the two apart.

## GA4 and Search Console — result and process are different things

- **GA4** sees humans clicking links in ChatGPT, Gemini, and Claude answers (referral), and automatically drops known crawlers. **AI Bot Logger** sees the AI bots themselves reading your site, server-side — the process before any human click.
- **Google Search Console's** Generative AI report shows the *outcome* of AI exposure: whether your links were surfaced in AI Overviews and AI Mode, and whether people clicked. It does not show the *process*: which AI bot read the site, when, whether its IP matched the vendor's official range, and whether it was turned away.
- Google stops at the result. The bot-visit process behind it is what this logger records. They complement each other rather than compete.

## What it can and cannot audit

**What v0.7.0 can audit** — The receiver classifies visits, checks supported bots against official IP ranges, separates live AI reads from indexing and training at read time, counts AI agent signals in a side ledger and reports daily collection status. The separate `check_access.sh` script checks robots rules and HTTP blocks. Only a closed day can establish zero visits for a purpose. A heartbeat alone cannot. The chart breaks at a missing response and uses dashed or hatched marks for open and partial days. Changes compare consecutive, equally long sets of closed days.

**What it cannot audit:** intrusion detection, hostile-probe separation, page-level coverage, or WAF analysis — the receiver stores no paths and no status codes. It does not verify HTTP message signatures or Poppy sessions either. It counts that the header was there.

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

The three scripts in this package check the destination with `scripts/lib/ssrf_guard.sh` before every request. When it is refused, no request is sent and the script exits with code 2.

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

The collector sends the pathname only. Query strings and referrers stay on the site, and header values and tokens are never forwarded.

The logger records a visitor's IP, user agent, path, and time. An IP can be personal data.
Default retention is **90 days raw, then the first three octets masked**. The site's privacy policy must state the collected items, the purpose, and the retention period.

## Layout

```
SKILL.md                 the procedure the agent follows (Steps 0–5) + security rules — English first, the Korean original folded below each section
scripts/detect_stack.sh  URL → platform, www, track
scripts/check_access.sh  robots verdicts for 25 bots + sitemap coverage + 403/429
scripts/check_poppy.sh   Poppy 1.0 discovery readiness (offline --file and --replay modes) · checks in scripts/lib/poppy_check.mjs
scripts/lib/ssrf_guard.sh  destination check before any request (private, loopback, metadata, non-HTTP(S))
scripts/test_*.sh        regression tests (offline fixtures + SSRF blocking counterexamples)
references/guides.md     Drain, middleware, Worker, nginx snippets + receiver auth + rollback
references/report.md     report and dashboard formats, and sentence rules
references/bot-purposes.json, bot-tokens.tsv   25 bot types by purpose
templates/cloudflare-receiver/   free receiver, database, 6-hour cron (Worker + D1, npm test 138)
templates/mini-app/            single-file monitoring screen + 108 tests (0 external dependencies)
docs/index.html               landing + open-source page (GitHub Pages root)
docs/demo/bot-monitor.html    the demo screen in its pre-connection "Sample · Not connected" state
examples/baseline.velnoc.com.json             a real site's baseline example — public information only, traffic null
```

## Verified

| Test | Result (2026-12-19) |
| --- | --- |
| `test_detect_stack.sh` | 37/37 (14 verdicts + 15 SSRF blocks + 5 SSRF allows + 3 redirect bypasses) |
| `test_check_access.sh` | 17/17 (robots, coverage, 403 · 9 + SSRF, sitemap guards · 7 + JSON · 1) |
| `test_check_poppy.sh` | 65/65 (document, transport, issuer and alias checks, offline fixtures and replayed captures, SSRF refusals) |
| Receiver `npm test` | **138/138** — 112 receiver (auth, privacy, five verification states, `spoofed_bot` only from another operator's range, the 13-hour limit on ruling out, time-shifted feed and snapshot expiry, Naver Yeti remote feed with snapshot fallback, read-time tiers, the signal ledger kept apart from bot totals and day closing, Poppy off by default, honest day-closing, 5-query read budget) + 11 real-SQLite parity (`node:sqlite`) + 15 doc↔code contract (collector regex covers all 25 bot types, the documented Worker example leaks no query string, header value or token and its output is accepted by the receiver, the manifest list matches the receiver) |
| Monitoring template `npm test` | **108/108** — includes 12 new tests that feed the real receiver's response to the model and the real screen script: tiers, per-bot claimed vs official range, signals, older receivers, sample data |
| Total | **365 tests, all passing** (2026-12-19, Node 24.8.0) |
| Receiver runtime check (2026-12-19) | receiver 1.1.0 under wrangler 4.94.0 / workerd locally, with `compatibility_date` lowered to 2026-05-28 in a scratch copy because that wrangler does not support the shipped 2026-12-01 — `/health` 200 with `schema.signal_ledger: "ok"` · POST without a secret 401 · `self_test` is `qa_test` and not counted · 20KB 413 · cron loads all 8 remote feeds (Naver Yeti 36 ranges) · a GPTBot user agent from a Bing range is `spoofed_bot` · a request with a signature header and no bot user agent returns `signal_only` and is not counted as a bot · read 200 `private, no-store` |
| Screen check in Chrome (2026-12-19) | the public demo at 1280px and in 768px and 390px frames, in English and Korean — tier strip, per-bot claimed-vs-official drawer, three signal tiles and their drawers, receipt card; no console errors |
| Prior receiver runtime check | v0.6 series, wrangler 4.172.1 / workerd locally — `verified_bot` for the same IP after cron |
| Prior run including `--live` | 40/40 · `velnoc.com` (vercel, www 308), `wordpress.org` (nginx), `github.com`, a domain that does not exist |

The v0.7.0 suite includes 37 + 17 + 65 + 138 + 108 = **365/365** tests. `sync-demo.mjs --check` confirms the public demo matches the template. The prior-runtime and `--live` rows are historical results from earlier versions. The v0.7.0 runtime check used a lowered compatibility date on a local machine; the receiver has not been run with the shipped `compatibility_date` and has not been deployed.

## License

MIT. The collector snippets (`references/guides.md`) and the receiver template (`templates/cloudflare-receiver/`) are part of this package.
