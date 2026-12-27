# GA4 and Search Console "Generative AI" beside the bot logger

[한국어](#한국어) · v0.8.0 · written 2026-12-24

> **Sources.** Search Console API reference for [`searchAnalytics.query`](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) and GA4 Help article [19061024](https://support.google.com/analytics/answer/19061024?hl=en), read on 2026-12-24. What this guide takes from them: AI search values come only from a POST body that sets `"scope": "generativeAi"`. If `scope` is left out, the default is overall web search, which is not AI. Position is not provided for this scope. Data starts on 2026-05-18. The GA4 Generative AI report shows data from the linked Search Console property. The **48-hour delay is a conservative assumption** used to mark recent days as pending. It is not a figure Google guarantees. None of this was tested against a live property in this release.

## 1. Two different questions

| | AI bot logger (this project) | Search Console / GA4 Generative AI |
|---|---|---|
| What it records | Server-side visits by the AI crawlers on this project's list (25 types, such as ChatGPT-User, Perplexity-User, Claude-User, OAI-SearchBot and PerplexityBot), when they reach the receiver | Impressions, clicks and CTR of your pages in Google's generative AI search features (no position) |
| Role | Leading indicator: did AI systems read the page? | Lagging outcome: did Google's AI search show or send people to the page? |
| Covers | Listed crawlers whose requests reach your server and are logged. Crawlers not on the list, or blocked before the receiver, are not counted | Google AI search only |
| Time zone | Asia/Seoul days (receiver) | Search Console reporting days (Pacific Time) |
| Delay | Minutes (day closes at the next cron) | Treated as 48 hours (conservative assumption) |

The two are placed **side by side** and never summed, divided or turned into one score. A bot visit is not a citation. A Google AI impression says nothing about ChatGPT or Perplexity. A rise in one column and the other in the same week is not evidence that one caused the other.

## 2. Turn on the Google side (your own accounts)

1. **Link Search Console to GA4.** GA4 › Admin › Product links › Search Console links › Link. You need edit access to the GA4 property and verified owner access to the Search Console property. The GA4 report reads its data from this linked Search Console property.
2. **Open the report.** GA4 › Reports › Search Console › Generative AI (the report may need to be published to the Reports navigation through Library first).
3. **Download a daily CSV.** Use a table with one row per **date**, then Share this report › Download file › CSV. Keep the file local. A CSV without a date column (a period total, or rows split by page or country) is refused, because it cannot be read as daily values. **If you cannot get a daily CSV from GA4, use the Search Console API in step 4 instead.**
4. **Or use the API.** With an OAuth client limited to `https://www.googleapis.com/auth/webmasters.readonly`, call `searchAnalytics.query`. The body must contain `type`, `scope` and `dimensions` exactly as below:

```http
POST https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query
Authorization: Bearer <access token from your own OAuth flow — never paste it into a chat or a repo>
Content-Type: application/json

{ "startDate": "2026-12-01", "endDate": "2026-12-21", "type": "web", "scope": "generativeAi", "dimensions": ["date"] }
```

   `scope` is a field of the POST body. The OAuth scope (`webmasters.readonly`) is a different thing. Do not add other dimensions: they split a day into several rows.
5. **Save the response in the evidence wrapper.** The comparison only accepts this wrapper, and it checks `request.body`:

```json
{
  "schema": "velnoc.google_ai_export.v1",
  "property": "sc-domain:example.com",
  "fetched_at": "2026-12-23T00:00:00Z",
  "request": { "method": "POST", "body": { "startDate": "2026-12-01", "endDate": "2026-12-21", "type": "web", "scope": "generativeAi", "dimensions": ["date"] } },
  "response": { "rows": [ { "keys": ["2026-12-01"], "clicks": 3, "impressions": 410, "ctr": 0.0073 } ] }
}
```

The full schema is [`references/ai-search-compare.schema.json`](../references/ai-search-compare.schema.json). The comparison stops with an error, and does not label anything as AI, when:

- the file is a raw response without the wrapper, or `request.body.scope` is missing (default overall) or not `generativeAi`
- `request.body.type` is not `web`, or `dimensions` is not exactly `["date"]`
- a row's `keys` is not a single date, or a date appears twice
- the GA4 CSV is empty, has no date column, or repeats a date

## 3. Build the local comparison (opt-in)

```sh
# 1) daily receiver responses (days=1&date=YYYY-MM-DD), one file per day, one site
#    bot_alert.mjs --receiver ... fetches the same shape; or save them yourself
# 2) put the Google export next to them
node scripts/compare_ai_search.mjs \
  --activity-dir ./daily \
  --gsc ./gsc-generative-ai.json \
  --ga4 ./ga4-generative-ai.csv \
  --out ./ai-search-compare.local.json --html ./ai-search-compare.local.html
```

Try it with the synthetic samples: `--activity-dir examples/alerts/daily --gsc examples/ai-search-compare/gsc-generative-ai.sample.json --ga4 examples/ai-search-compare/ga4-generative-ai.sample.csv --now 2026-12-23T00:00:00Z`.

Receiver files must each cover one day. A response with `window.days` above 1 or `start` different from `end` (a period total), files from more than one site, or two files for the same date are refused, in both this script and `bot_alert.mjs`. Otherwise a period total would be shown as one day.

What the table shows:

- `AI live reads` and `AI index visits` from the receiver. A day that is not `complete` carries its status, and only a complete day can show a final zero.
- Google AI impressions, clicks and CTR from your file. Each day has a state: `measured`, `pending` (inside the assumed 48-hour delay), `before_available` (before 2026-05-18) or `not_provided` (missing from the export).
- Nothing else. There is no position, no total row, no ratio across sources, and no network call to Google. Files named `*.local.json` / `*.local.html` are ignored by git.

The monitoring mini-app is unchanged in v0.8.0. The comparison is a separate local file, so a dashboard never mixes the two sources by accident.

---

## 한국어

> **출처.** Search Console API [`searchAnalytics.query`](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) 문서와 GA4 도움말 [19061024](https://support.google.com/analytics/answer/19061024?hl=en)(2026-12-24 확인). AI 검색 값은 POST body에 `"scope": "generativeAi"`를 넣었을 때만 나온다. `scope`를 빼면 기본값은 전체 웹 검색(overall)이고 AI가 아니다. 이 스코프는 게재순위(position)를 주지 않는다. 데이터는 2026-05-18부터다. GA4 생성형 AI 보고서는 연결된 Search Console 속성의 데이터를 보여 준다. **48시간 지연은 최근 날을 pending으로 두기 위한 보수적 가정**이고, 구글이 보장하는 수치가 아니다. 이번 릴리스에서 실제 속성으로 시험하지는 않았다.

### 1. 서로 다른 질문

- **AI 봇 로거** = 이 프로젝트 목록에 있는 AI 크롤러(25종: ChatGPT-User·Perplexity-User·Claude-User·OAI-SearchBot·PerplexityBot 등)가 수신기까지 와서 기록된 서버단 방문(선행 지표). 목록에 없는 크롤러나 수신기 앞에서 막힌 요청은 세지 않는다. 수신기 날짜는 Asia/Seoul.
- **Search Console/GA4 생성형 AI** = 구글 생성형 AI 검색 기능의 노출·클릭·CTR(후행 성과, position 없음). 구글 AI 검색만. 지연은 48시간으로 가정(보수적), 날짜는 태평양 시간 기준.
- 두 출처는 **나란히** 놓을 뿐 더하거나 나누거나 하나의 점수로 만들지 않는다. 봇 방문은 인용이 아니고, 구글 AI 노출은 ChatGPT·Perplexity와 무관하다. 같은 주에 둘 다 올랐다고 인과가 증명되지 않는다.

### 2. 구글 쪽 켜기 (자기 계정)

1. GA4 › 관리 › 제품 링크 › Search Console 링크로 연결(GA4 편집 권한 + Search Console 소유자 권한). GA4 보고서는 이 연결된 Search Console 속성의 데이터를 읽는다.
2. GA4 › 보고서 › Search Console › 생성형 AI(필요하면 라이브러리에서 보고서 탐색에 게시).
3. **날짜(일별) 행**이 있는 표로 공유 › 파일 다운로드 › CSV. 파일은 로컬에 둔다. 날짜 열이 없는 내보내기(기간 합계, 페이지·국가별 행)는 일별 값으로 읽을 수 없어 거부한다. **GA4에서 일별 CSV를 받을 수 없으면 4번 Search Console API를 쓴다.**
4. API: `webmasters.readonly` OAuth로 `searchAnalytics.query`를 POST한다. body에 `"type": "web"`, `"scope": "generativeAi"`, `"dimensions": ["date"]`를 그대로 넣는다(위 영어 예시). `scope`는 POST body 필드이고 OAuth 스코프와 다른 것이다. 다른 차원은 넣지 않는다. 토큰은 채팅·저장소에 붙이지 않는다.
5. 응답을 위 `velnoc.google_ai_export.v1` 증빙 래퍼로 저장한다(`request.body`·`fetched_at` 필수). 비교 스크립트는 이 래퍼만 받고 `request.body`를 확인한다.

다음은 AI로 표기하지 않고 오류로 멈춘다: 래퍼 없는 원본 응답, `request.body.scope` 없음(기본값 overall) 또는 `generativeAi`가 아님, `type`이 `web`이 아님, `dimensions`가 정확히 `["date"]`가 아님, 행의 `keys`가 날짜 하나가 아님, 날짜 중복, 빈 GA4 CSV·날짜 열 없는 GA4 CSV·GA4 날짜 중복.

### 3. 로컬 비교표 (옵트인)

`node scripts/compare_ai_search.mjs --activity-dir ./daily --gsc ./gsc.json --ga4 ./ga4.csv --html ./ai-search-compare.local.html`

- 수신기 파일은 하루에 하나, 한 사이트만. `window.days`가 1보다 크거나 `start`와 `end`가 다른 응답(기간 합계), 사이트가 섞인 입력, 같은 날짜 파일 두 개는 이 스크립트와 `bot_alert.mjs` 모두 거부한다. 기간 합계가 하루치로 보이지 않게 하기 위해서다.
- 수신기 쪽: complete가 아닌 날은 상태를 함께 적고, 확정 0은 complete인 날만.
- 구글 쪽: `measured` · `pending`(가정한 48시간 지연 안) · `before_available`(2026-05-18 전) · `not_provided`(파일에 없음).
- position·합계 줄·출처 간 비율·구글 접속 없음. `*.local.*` 파일은 git에 올라가지 않는다. 미니앱 화면은 v0.8.0에서 바꾸지 않았다. 두 출처가 한 화면에서 섞이지 않게 별도 파일로 둔다.
