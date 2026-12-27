# AI Bot Logger

[한국어](README.ko.md) · [MIT](LICENSE) · **v1.0.0** · [Changes](CHANGELOG.md)

**What can a crawler read? Which bots claimed a visit? Which requests carried an AI source?** Check a public URL first. Add a collector only when you want real request counts. Keep referral evidence separate from crawlers.

[Open the briefing](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html) · [Compare pages](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html#check) · [Review bot policy](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html#policy) · [Four-week demo](https://hungryangel.github.io/ai-bot-logger-setup/demo/bot-monitor.html)

Choose a purpose to explore daily requests and IP matches. **Decide today** links to site checks, crawler rules and collection gaps. The public demo uses fictional data and prepares local commands without transmitting the URLs you enter.

```sh
# From the extracted v1 folder with Node.js 24. No npm install.
node scripts/serve.mjs
```

Open [Studio on your machine](http://127.0.0.1:8787/). Try a single URL, compare it with an AI-facing page, or choose **Explore sample**. Without Node, open [the standalone Studio example](docs/demo/studio.html) from the extracted folder. It includes the comparison and policy editor. Only a running wizard can check arbitrary URLs.

[![Open Studio’s Morning briefing with sample data for orbit.example](assets/studio-briefing.png)](https://hungryangel.github.io/ai-bot-logger-setup/demo/studio.html)

### A worked example

These are **fictional local fixtures** reproduced by the analyzer and two SQLite ledgers. Counts are requests. A claim can fail verification.

| Question | What Studio shows | What to do next |
| --- | --- | --- |
| Is the page readable without running JS? | Orbit Studio has 4/8 core signals. The comparison page has 8/8. | Review the conflicting name, missing price, hours and booking link. |
| Which claims matched? | Over 7 KST dates, 14 of 18 live-assistant claims matched an official range. AI search indexing had 7 claims, training 14, traditional search 7. | Check the identity breakdown. Never sum purposes or treat a request as a citation. |
| Which requests had source evidence? | One sample day has 2 ChatGPT referrers, 1 campaign-only Perplexity claim and 1 shared link arrival, among other rows. | Keep each evidence type distinct. A shared link can be forwarded. Unmarked Direct remains unknown. |

## 1 · Diagnose a page

```sh
node scripts/diagnose.mjs --sample
node scripts/diagnose.mjs https://example.org
node scripts/diagnose.mjs https://example.org --compare https://www.example.org --json
node scripts/diagnose.mjs https://example.org --drafts drafts.local.new
```

Use public HTTPS pages you may inspect. No target-site JS or account is required. The wizard looks at initial HTML, JSON-LD, business identity and location, price, opening hours, contact and booking, equipment, Naver Place/Blog, `robots.txt`, `llms.txt` and Poppy discovery. It targets a result in about ten seconds. Unavailable HTML gets no score. Suggested drafts are local placeholders and must be checked against the business and current files. No automatic edits, no scan of competing businesses.

[Scoring, network safeguards and optional web hosting](docs/diagnosis.md)

## 2 · Set crawler policy, then measure

In **Robots policy**, choose **Block training only**, **Allow AI search & assistants**, or make individual selections. Review the proposed snippet with your existing file before merging. Named groups can override wildcard restrictions. User-triggered requests may ignore robots rules.

```sh
node scripts/robots.mjs --list
node scripts/robots.mjs --block ai_training --allow ai_live,ai_index
node scripts/robots.mjs --block GPTBot --existing ./robots.txt
node scripts/robots.mjs --check ./robots.txt
```

**Five-minute local path.** Stop the wizard first. Substitute your exact HTTPS origin and a public landing path for this fictional address.

```sh
node scripts/serve.mjs init https://orbit.example/ai
node scripts/serve.mjs --live
# In another terminal
node scripts/serve.mjs verify
```

`stored=false · counted=false` means the private self-test worked. Now connect the response handler and verify an actual site delivery. The first step alone does not monitor a website. Deployment time depends on the site.

| Environment | Path | Scope |
| --- | --- | --- |
| Node.js or Docker | [Local receiver and 5-minute check](templates/node/README.md) | Private SQLite, daily maintenance and optional second ledger. No cloud account required. |
| Nginx or serverless, including Vercel-style handlers | [TLS ingress and forwarding](templates/node/README.md#connect-a-server-side-page) | Selected requests after routing. Excludes raw Drain and pre-handler redirects. Cached responses can be missed. |
| Cloudflare Workers + D1 | [Receiver 1.2.0](templates/cloudflare-receiver/README.md) · [collector guide](references/guides.md) | Existing managed route. D1 and DNS changes require separate planning and a rollback. |
| Static hosting only | [Offline Studio](docs/demo/studio.html) · [monitor sample](docs/demo/bot-monitor.html) | Sample and policy editor. Static files alone cannot observe incoming requests. |

The Mac used for this release had no Docker engine. We could not start the container on that machine. See the [verification notes](docs/release/v1.0.0.md) for the scope of the local checks.

**Identity and coverage.** The registry classifies 25 bot types. Official range checks cover 11 when current feeds and a trusted client IP are available. Local remote refresh defaults off. A live-assistant label describes the bot's usual role. It does not identify the model or prove a question was asked. `Google-Extended` is only a policy token. The [registry](references/bot-tokens.tsv) and [check definitions](templates/cloudflare-receiver/src/verify.mjs) document the distinctions.

| Label | Meaning |
| --- | --- |
| `verified_bot` | A claim matched a usable official network range. |
| `unverified` | Outside the claimed range with sufficient negative evidence. |
| `spoofed_bot` | A supported strict claim conflicts with another operator's fresh range. Intent remains unknown. |
| `not_checked` / `not_verifiable` | A required check was unavailable / the bot lacks a supported feed. |

Check the covered dates first. An open day, a silent receiver, a missing feed and a confirmed zero are different states. The [one-file monitor](templates/mini-app/README.md) retains the `schema_version: "1.0"` read contract and daily receipt. Studio shows local aggregates for seven KST dates plus a separate referral view for today.

## 3 · Read AI referral evidence

[Opt-in referral guide](templates/referral/README.md) · [Private Node storage](templates/node/README.md#data-and-recovery)

With permission, enable `AI_REFERRALS` on a single public landing. Recognized HTTPS referrers, campaign claims, agreements and conflicting sources are distinguished. `AI_SLOTS` additionally offers shared, time-bounded links on supported public documents or MCP responses. A matching arrival shows use of that shared link. Neither a signature header nor a shared URL proves who opened it. No fingerprinting, matching people across logs or guessing unattributed traffic. Both options start off.

Collectors and storage are separate. The Node helper discards ordinary visits, strips query text and raw user agents before forwarding, and accepts an explicit trusted IP only for a bot claim. The receiver stores daily counters, rate pseudonyms and official network data. Protect `.bot-logger`, credentials, backups and infrastructure logs. Small referral counts stay private. Review consent, request costs, retention and cache behavior before enabling collection.

## Operate and verify

- [Check a pull request, watch policy changes and configure four alert severities](docs/alerts-and-policy-watch.md). Review existing rules. Without a webhook, alerts go to stdout and update cooldown state. Use `--dry-run` for a stateless preview.
- [Compare your own GA4 and Search Console exports](docs/ga4-search-console.md) with crawl data without attributing a sale, click or answer to a crawler.
- [Receiver upgrade and rollback](docs/release/v0.8.0-remote-checklist.md) · [Evidence rules](references/evidence-rules.md) · [Release checks](docs/release/v1.0.0.md)
- For an agent, use [SKILL.md](SKILL.md) from this checkout. An example instruction is “Diagnose https://example.org using this skill. Report the evidence and ask before installing anything.”

```sh
# Full source checkout with the v0.7.0 tag, Node.js 24, Bash, Git and unzip
npm test
node scripts/ci_gate.mjs --dir examples/ci-gate-site/pass
npm run agensi:zip
```

Optional local checks use `npm run test:chrome` with Chrome or `npm run test:proxy` with Nginx and Vector. See [reproduction instructions](docs/release/v1.0.0.md). The [bilingual landing page](docs/index.html) and both demos are included in the runtime ZIP.

The test suite uses fixtures, temporary databases and loopback HTTP. It makes no production changes. The Agensi ZIP is a runtime distribution, not the development checkout. Use the full source for tests and rebuilding. HTML parsing ships with [parse5 and entities, including their licenses](scripts/vendor/NOTICE.md). The project code is [MIT licensed](LICENSE).
