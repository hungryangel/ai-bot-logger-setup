# Evidence rules · 근거 표기 규칙 (v0.8.0)

These rules apply to every report, alert, README line and release note this project produces. `scripts/evidence_lint.mjs` checks the wording part in CI.

## 1. Every number carries its source and when it was measured

| What | Required with it |
|---|---|
| A visit count from the receiver | site slug, date range, time zone (Asia/Seoul), and day status (`complete` or not) |
| A Google AI impression or click | the export file, the property, `fetched_at`, and the reporting delay (pending days marked) |
| A policy watch finding | the source URL and `measured_at` |
| An alert | `source` and `measured_at` on each line (the alert script adds them) |
| A release verification claim | the command, the tool version, and the date it was run |

A date without a time zone, or a number without a source, is not reported.

## 2. Never promise an outcome

Do not write, or let a generated report say, that this tool or any setting:

- guarantees or will improve rankings, search position, traffic, citations or AI answers
- gets a page "into ChatGPT", "into AI Overviews", or ranked first
- proves that a visit led to a citation, or that a Google AI impression came from a bot visit

Allowed: describing what was measured, what was not measured, and what the reader can check next.
A negation such as "does not guarantee rankings" is fine and is how this project states limits.

## 3. Unmeasured is not zero

- A receiver day that is not `complete` has no confirmed zero.
- A Google day inside the 48-hour delay is `pending`. A day before the data start date is `before_available`.
- A signal that is off shows a dash, never `0`.
- A feed or page that could not be fetched is `undetermined` / unreachable, never a pass.

## 4. Do not merge different events

Bot tiers (live AI reads, AI search indexing, AI training, traditional search) are never summed.
Bot logger visits and Google AI search figures are placed side by side and never added, divided or turned into a single score.

## 5. Neutral by default

No paid call to action and no required commercial service. Vendors are named only to identify their crawlers or their official documents.

---

<details>
<summary>한국어 원문 · Korean original</summary>

## 1. 숫자에는 출처와 측정 시점을 붙인다

| 무엇 | 함께 적을 것 |
|---|---|
| 수신기 방문 수 | 사이트 slug, 기간, 시간대(Asia/Seoul), 그날 상태(complete 여부) |
| 구글 AI 노출·클릭 | 내보낸 파일, 속성, `fetched_at`, 보고 지연(대기 중인 날 표시) |
| 정책 감시 발견 | 출처 URL과 `measured_at` |
| 알림 | 줄마다 `source`와 `measured_at`(알림 스크립트가 붙인다) |
| 릴리스 검증 문구 | 명령, 도구 버전, 실행 날짜 |

시간대 없는 날짜, 출처 없는 숫자는 보고하지 않는다.

## 2. 결과를 약속하지 않는다

이 도구나 어떤 설정이 순위·검색 위치·트래픽·인용·AI 답변을 보장하거나 올려 준다고 쓰지 않는다.
"ChatGPT에 들어간다", "AI 개요에 뜬다", "1위" 같은 표현을 쓰지 않는다.
방문이 인용으로 이어졌다거나, 구글 AI 노출이 봇 방문에서 왔다고 증명된 것처럼 쓰지 않는다.
허용: 측정한 것, 측정하지 못한 것, 다음에 확인할 것. "순위를 보장하지 않는다" 같은 부정문은 이 프로젝트가 한계를 적는 방식이다.

## 3. 미측정은 0이 아니다

complete가 아닌 날에는 확정 0이 없다. 48시간 지연 안의 구글 날짜는 pending, 제공 시작 전은 before_available. 꺼진 신호는 0이 아니라 대시. 받지 못한 피드·문서는 통과가 아니라 판정 불가.

## 4. 다른 사건을 합치지 않는다

봇 단(실시간 AI 읽기·AI 검색 색인·AI 학습·전통 검색)은 합산하지 않는다. 봇 로거 방문과 구글 AI 검색 수치는 나란히 놓을 뿐 더하거나 나누거나 하나의 점수로 만들지 않는다.

## 5. 기본은 중립

유료 CTA·특정 상용 서비스 강제 없음. 업체 이름은 크롤러나 공식 문서를 가리킬 때만 쓴다.

</details>
