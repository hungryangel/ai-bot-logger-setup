# Reporting observations · 관측 보고 방법

Begin with the source and its blind spots. Label the example, the site and the window on every exported view. Separate an observation from the proposed next step.

## Worked example · 합성 예시

**Orbit Studio · orbit.example · 20–26 Dec 2026 · Asia/Seoul · synthetic.** Run the [offline Studio](../docs/demo/studio.html#visits) to reproduce the numbers. No public site supplied these requests.

| Question | Observation | What is still unknown |
| --- | --- | --- |
| Can a reader find actionable information? | Static checks found 4/8 clues in the first example and 8/8 in the second. | How a particular agent ranks, interprets or quotes it. |
| Which requests matched an official range? | Live reads, 14 of 18 claims. The other four have no supported verification method. | A range match does not establish that a person saw the answer. |
| What else visited? | AI index 7, training 14, traditional search 7. | These are separate purposes. Keep each series separate. |
| Is the window complete? | 3/6 past days complete, three partial, today open. | Missing evidence is not a closed zero. |
| What evidence arrived at the public landing page? | Two ChatGPT referrers, one Claude referrer, one Gemini referrer. Separately, one Perplexity campaign label, one shared link offered and one arrival. | Labels can be forged. A link may be replayed. No unique people, sales, or unmarked Direct attribution. |

In a real report, replace every value with an authenticated aggregate. If a source is unavailable, say **unmeasured**. Where the older activity API groups live and index under a single purpose, prefer `tiers` when present. Never reverse-engineer the split from a combined number.

## Reusable weekly brief · 주간 보고 양식

1. **Scope / 범위** — public origin, collector, covered paths, dates, time zone, closed-day denominator, missing days, QA and known exclusions. Identify sample vs observed. Use a site label, never credentials or raw request details.
2. **Page readability / 초기 문서** — which public facts were readable without running scripts? State the check time, URL without query parameters, missing facts and page owner. Treat possible identity conflicts as questions for a human.
3. **Requests / 봇 요청** — one line each for live, AI indexing, training and traditional search. Report verified / claims and the reasons the remainder could not be verified. A missing feed, a nonmatch and a bot without a feed have distinct meanings.
4. **Arrivals / 유입 근거** — list referrer, campaign claim, shared-link issuance and shared-link arrival separately. A disabled ledger, lack of evidence and a failed query require different captions. Do not join a later visit to a prior crawl by time or address.
5. **Action / 다음 조치** — name one owner, one reversible change and a matched window to recheck. Show both denominators. Skip relative growth when the baseline is zero or the two windows differ in coverage.

**한국어 예시** — 위 합성 자료에서 지난 6일 중 3일만 마감됐습니다. 실시간 읽기 요청 18건 중 14건은 공식 대역과 일치했고 4건은 검증 수단이 없었습니다. ChatGPT 출처 표식은 2건입니다. 추천을 본 사람 수와 실제 예약 여부는 알 수 없습니다. 다음 작업은 부분 누락된 날의 수신 경로와 검증 피드를 점검하는 것입니다.

## Evidence that requires another source · 별도 근거가 필요한 항목

- The default aggregate has no page inventory, visitor history, search rank, or full denial log. Do not infer an unvisited URL, a 403, a lost booking or a blocked crawler from an absent row. A policy preview describes a rule for a test path. A response check describes one request.
- When a site owner supplies a separate, approved aggregate for those questions, name its source and method. Keep [GA4 and Search Console](../docs/ga4-search-console.md) in their own sections.
- 기본 집계만으로 페이지별 미방문, 차단, 인용, 매출 효과를 알 수 없습니다. 차단 판단은 해당 응답이나 정책 검사 근거를, 전환은 별도 승인된 사업 지표를 붙입니다. 원본 IP, 전체 UA, 쿼리, 개별 이용자 기록은 보고서에서 제외합니다.
