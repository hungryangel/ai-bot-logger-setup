# Pre-deploy gate, policy watch and alerts (v0.8.0)

[한국어](#한국어)

For cross-repository examples, replace `REPLACE_WITH_REVIEWED_COMMIT_SHA` with a full, reviewed **published** commit SHA. Use `uses: ./` in this checkout. Do not point workflows at unpublished candidate tags.

다른 저장소의 예시에서는 검토 후 공개된 전체 SHA를 입력하세요. 이 사본은 `uses: ./`로 확인합니다.

Three small loops around the logger. None of them needs a secret to run or to be tested, and none of them adds a dependency.

## 1. Pre-deploy gate — `action.yml` + `scripts/ci_gate.mjs`

Runs on a pull request or push and fails the check when:

- `robots.txt` blocks a live AI reader, an AI search indexer or a traditional search crawler on the paths you list (error). Blocking a training crawler is a site owner's choice and is a warning. List deliberate blocks in `intentionally_blocked`.
- `robots.txt` blocks `/llms.txt` or `/.well-known/poppy.json` for AI readers (error).
- `robots.txt` is HTML (an SPA fallback) or returns 5xx (RFC 9309 lets crawlers treat that as a full block).
- `llms.txt` has no H1, more than one H1, a malformed link item in an H2 section, or is HTML.
- `poppy.json` fails a MUST check in `scripts/lib/poppy_check.mjs` (the same checker as `check_poppy.sh`).

Copy [`examples/github-actions/ai-access-gate.yml`](../examples/github-actions/ai-access-gate.yml). Locally: `node scripts/ci_gate.mjs --dir public`. Findings appear as PR annotations on the exact robots.txt line and in the job summary. Robots matching follows RFC 9309 and is shared with `check_access.sh`. Since v0.8.0, a group that names the bot is used alone, even when none of its rules matches the path, and `*` is not consulted.

## 2. Policy watch — `scripts/policy_watch.mjs`

Re-reads the eight official IP feeds the receiver uses and the crawler pages listed in [`references/policy-sources.json`](../references/policy-sources.json). Each run compares against the previous state file and reports:

| Severity | Examples |
|---|---|
| P0 critical | an IP feed that no longer parses or keeps failing; bot lists in code, TSV and purposes JSON disagree |
| P1 high | a token in our list disappears from its official page; a new crawler-like token appears; a feed shrinks by half; the fallback snapshot has expired |
| P2 medium | a page or feed changed; first failure to fetch a page; the fallback snapshot expires within 3 days |
| P3 low | unchanged, baseline recorded |

It never edits the rule files. A new token comes with a proposed TSV/registry line for a person to check against the vendor's page. `--offline DIR` replays saved bodies, so the loop is tested without network. Run the workflow manually from Actions. External notifications require both the repository variable `ENABLE_POLICY_ALERTS=true` and the webhook secret. See [`.github/workflows/policy-watch.yml`](../.github/workflows/policy-watch.yml).

## 3. Alerts — `scripts/bot_alert.mjs`

Inputs: the receiver read API (8 single-day responses), a `check_access.sh --json` or `ci_gate.mjs --json` report, a collector NDJSON export with 403/429 lines, or the policy watch report. Thresholds live in [`references/alert-rules.json`](../references/alert-rules.json).

- **Surge**: the last complete day against the median of up to 7 earlier complete days, per tier and per bot, from 20 visits upward. ×10 is P1, ×5 P2, ×3 P3.
- **Impersonation**: `spoofed_bot` (a bot user agent from another operator's official range) surging.
- **Drop**: an AI tier at 0 on a complete day after a baseline of 20 or more (P1), or below 20% (P2). This is a reason to check for a block. It does not prove one.
- **Loss**: `rate_limited_lines` on any day that was read, complete or not (`partial_missing` and `not_closed` days are marked as still open).
- **Block**: robots blocks by tier (live AI, AI index and search are P0), and 403/429 counts per bot.
- Days that are not complete are listed as unmeasured and never judged for surge or drop.

**Cooldown.** The state file keeps, per alert key, the last severity and send time. The same key at the same severity is not sent again within 60 min (P0), 6 h (P1), 24 h (P2) or 72 h (P3). A higher severity is sent at once. When a P0/P1 key disappears from the same kind of input, one "resolved" line is sent. For receiver keys this happens only when the run actually re-read that key: a day that failed to fetch, an empty input or a run for another site never resolves anything, and the state entry is kept. If the webhook fails, nothing is recorded, so the next run tries again. `--dry-run` never records.

**Webhook (optional).** Put the URL in `BOT_ALERT_WEBHOOK_URL` (an environment variable or Actions secret). `hooks.slack.com` gets Slack's `{text}`. `discord.com/api/webhooks/…` gets Discord's `{content}` with mentions disabled. Other hosts need `--webhook-format generic`. HTTPS and public addresses only, no redirects. The URL is never printed or stored. Without a webhook, standard output is the channel and cooldown still applies. See [`examples/github-actions/bot-alert.yml`](../examples/github-actions/bot-alert.yml).

Every alert line carries `source` and `measured_at`. The footer states that a visit is not a citation and that nothing predicts rankings or traffic ([evidence rules](../references/evidence-rules.md)).

---

## 한국어

- **배포 전 게이트**: PR·push 때 robots.txt가 실시간 AI 읽기·AI 검색 색인·전통 검색 봇을 지정 경로에서 막으면 실패(error). 학습용 차단은 운영자 선택이라 warning. 의도한 차단은 `intentionally_blocked`에 적는다. `/llms.txt`·`poppy.json`을 AI 봇에게 막아도 실패. robots가 HTML이거나 5xx여도 실패. llms.txt는 H1·H2 링크 목록 문법, poppy.json은 `poppy_check.mjs`의 MUST 항목으로 본다. PR 주석이 robots.txt의 해당 줄을 가리킨다. v0.8.0부터 봇 이름이 맞는 그룹이 있으면 규칙이 하나도 맞지 않아도 그 그룹만 본다(`*`로 넘어가지 않는다, RFC 9309).
- **정책 감시**: 수신기와 같은 공식 IP 피드 8개와 `policy-sources.json`의 크롤러 문서를 다시 읽어 지난 상태와 비교하고 P0~P3로 보고한다. 규칙 파일은 스스로 고치지 않는다. 새 토큰은 사람이 확인할 제안 줄로 나온다. `--offline`으로 네트워크 없이 재생한다. GitHub Actions에서 수동 실행한다. 웹훅 알림은 저장소 변수 `ENABLE_POLICY_ALERTS=true`와 시크릿을 모두 지정해야 발송한다.
- **알림**: 마지막 마감일(complete)을 앞선 마감일 최대 7일의 중앙값과 비교한다(20건 이상, ×10 P1·×5 P2·×3 P3). 위장(spoofed_bot) 급증, 기준 20건 이상에서 0건(P1)·20% 미만(P2) 급감도 본다. 급감은 차단을 의심할 근거일 뿐 증명이 아니다. 한도 손실(마감 여부와 상관없이 받은 모든 날, `partial_missing`·`not_closed`는 미마감으로 표시), robots 차단(단별), 403/429 계수도 본다. 마감 안 된 날은 급증·급감 판정 없이 미측정으로 적는다.
- **쿨다운**: 같은 키·같은 등급은 60분(P0)·6시간(P1)·24시간(P2)·72시간(P3) 안에 다시 보내지 않는다. 등급이 오르면 바로 보낸다. P0·P1이 같은 입력에서 사라지면 '해소'를 한 번 보낸다. 수신기 키는 이번 실행이 실제로 다시 읽은 것만 해소한다 — 받지 못한 날(fetch 실패)·빈 입력·다른 사이트 실행으로는 해소하지 않고 상태를 남긴다. 웹훅 실패는 기록하지 않아 다음 실행에서 다시 시도한다.
- **웹훅(선택)**: `BOT_ALERT_WEBHOOK_URL` 환경 변수/시크릿에만 둔다. Slack·Discord 자동 인식(Discord는 멘션 차단), 그 밖은 `--webhook-format generic`. HTTPS·공개 주소만 쓰고 리다이렉트는 따르지 않는다. 주소는 출력·저장하지 않는다. 웹훅이 없으면 표준 출력이 채널이다.
