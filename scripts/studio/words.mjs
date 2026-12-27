// SPDX-License-Identifier: MIT
// The CLI, sample and live wizard share every evidence label and recommendation.
const checks={
  identity:['Business identity','사업자 식별'],
  actions:['Customer actions','고객 행동 단서'],
  regional:['Local discovery','국내 검색 연결'],
  manifests:['Agent documents','에이전트 문서'],
  access:['Crawler access','크롤러 접근'],
  name:['Consistent name','이름 일치','Use the same public name and branch in the title, H1, organization data and Poppy. Check the canonical host.','제목·H1·조직 정보와 Poppy에 같은 상호와 지점을 쓰고 대표 도메인을 점검하세요.'],
  schema:['Typed JSON-LD','구조화 데이터','Include a valid JSON-LD object with @type. Keep its facts in sync with the page.','@type이 있는 JSON-LD를 넣고 본문과 같은 사실을 유지하세요.'],
  address:['Location','소재지','Include a street and locality for a physical branch. Leave this out for online-only services.','실제 지점이라면 도로명과 지역을 함께 적으세요. 온라인 전용이면 건너뜁니다.'],
  price:['Price','가격','Show a public amount, currency and unit in text or an Offer. Do not invent a quote.','공개 가능한 금액과 통화·단위를 본문이나 Offer에 적으세요. 임의 견적은 넣지 마세요.'],
  hours:['Business hours','영업·진료 시간','List days and hours in text or openingHoursSpecification. Explain holiday exceptions.','요일과 시간을 본문이나 openingHoursSpecification에 쓰고 휴일 예외를 설명하세요.'],
  contact:['Contact route','연락처','Offer a public phone number or email in text, a link or structured data.','공개 전화·메일을 본문, 링크 또는 구조화 데이터에 넣으세요.'],
  booking:['Booking link','예약 링크','Give the booking or consultation action a real link. A button that needs JavaScript can be missed.','예약·상담 버튼에 실제 링크를 연결하세요. 스크립트가 필요한 버튼은 누락될 수 있습니다.'],
  equipment:['Equipment or model','장비·모델명','Where applicable, state the actual model next to the equipment label.','해당하는 경우 장비명 옆에 정확한 모델을 표기하세요.'],
  place:['Naver Place','네이버 플레이스','Link to the exact branch on Naver Place or Map. Short-link destinations are not followed.','해당 지점의 플레이스·지도 상세 주소를 연결하세요. 단축 URL은 추적하지 않습니다.'],
  blog:['Naver Blog','네이버 블로그','Link the official blog directly when relevant. A link does not verify ownership.','운영 중인 공식 블로그를 직접 연결하세요. 링크만으로 소유권은 확인할 수 없습니다.'],
  llms:['llms.txt','llms.txt','Review the proposed Markdown index. Use only public, canonical links.','제안 형식의 마크다운 목차를 검토하고 공개 대표 링크만 넣으세요.'],
  poppy:['poppy.json','poppy.json','Review the public web draft and organization domain. Declare only interfaces you actually offer.','공개 웹 초안과 조직 도메인을 확인하고 실제 제공하는 인터페이스만 선언하세요.'],
  html:['Initial HTML','초기 HTML','Put useful text in the server response. The text check requires 40 visible-source characters.','첫 응답에 유용한 설명을 본문으로 넣으세요. 정적 텍스트 40자 이상을 검사합니다.'],
  robots:['robots.txt','robots.txt','Review the file and individual rules in Policy. A valid file can still block a bot.','정책 탭에서 파일과 봇별 규칙을 확인하세요. 문법이 맞아도 특정 봇은 막힐 수 있습니다.'],
  robotsMeta:['Index directive','색인 지시문','Review X-Robots-Tag and the robots and Googlebot meta directives. A missing noindex does not establish indexing.','X-Robots-Tag와 robots·Googlebot 메타를 확인하세요. noindex가 없어도 실제 색인은 알 수 없습니다.'],
};
const labels={
  found:['Found','확인'],unknown:['Unmeasured','미측정'],review:['Review','검토'],missing:['Missing','미발견'],
  html:['Page text or link','본문·링크'],both:['HTML + JSON-LD','본문 + JSON-LD'],jsonld:['JSON-LD','JSON-LD'],
  absent:['Not found','미발견'],thin:['Little text','본문 부족'],readable:['Static text','본문 확인'],
  no_meta_block:['No noindex found','noindex 미발견'],noindex:['noindex','색인 제외'],
  invalid_jsonld:['Malformed JSON-LD','JSON-LD 오류'],linked:['Link found','링크 확인'],
  near_name:['Similar names','유사 상호 확인'],name_conflict:['Names differ','명칭 불일치'],domain_conflict:['Host differs','도메인 불일치'],
  few_names:['One name source','이름 근거 부족'],few_anchors:['Check branch','지점 단서 부족'],aligned:['Names align','표기 일치'],
  review_file:['Check format','형식 확인'],valid:['Format checked','형식 확인됨'],
  ai_training:['Training','학습용'],ai_index:['AI search index','AI 검색 색인'],ai_live:['Live assistants','실시간 비서'],
  search_engine:['Traditional search','전통 검색'],robots_token:['Control token only','정책 전용 토큰'],
  excluded:['Other agents','기타 에이전트'],watchlist:['Watchlist','참고 목록'],
  blocked:['Blocked','차단'],allowed:['Allowed','허용'],mixed:['Mixed','혼합'],
  invalid_address:['Enter a public HTTPS address without a port, credentials, query or fragment.','포트·인증 정보·쿼리·해시가 없는 공개 HTTPS 주소를 입력하세요.'],
  analysis_failed:['Could not analyze this page','페이지 분석 실패'],timeout:['Time limit reached','시간 제한'],network_error:['Connection failed','연결 실패'],
  dns_failed:['DNS unavailable','DNS 확인 실패'],non_public:['Non-public destination','비공개 목적지'],redirect_blocked:['Redirect outside scope','이동 범위 초과'],
  not_html:['Not HTML','HTML 아님'],size_or_encoding:['Size or encoding unsupported','크기·인코딩 확인'],
  allow:['Allow','허용'],block:['Block','차단'],keep:['Leave unchanged','유지'],
  review_extensions:['Allow/Disallow only. Review provider rules before merging.','허용·차단 규칙만 판독했습니다. 확장 지시어는 병합 전 확인하세요.'],
  robots_size:['File exceeds 256 KiB','파일 256 KiB 초과'],
  syntax:['Invalid line','잘못된 줄'],agent:['Check user-agent','봇 이름 확인'],rule:['Check rule','규칙 확인'],extension:['Unrecognized directive','미지원 지시문'],
  unfinished:['Group has no rules','규칙 없는 그룹'],existing_group:['Merge the existing named group first','기존 전용 그룹을 먼저 병합하세요'],
  wildcard_loss:['Named allow would bypass wildcard restrictions','전용 허용 시 공통 제한이 풀립니다'],
};
export function label(key,lang='en') {return labels[key]?.[Number(lang==='ko')] || key;}
export function title(key,lang='en') {return checks[key]?.[Number(lang==='ko')] || key;}
export function advice(key,lang='en') {return checks[key]?.[lang==='ko'?3:2] || '';}
export function actionFor(check,lang) {
  if (check.status==='unknown') return lang==='ko'?'접근 권한과 응답 상태를 확인한 뒤 다시 진단하세요.':'Check access and the HTTP response, then retry.';
  return advice(check.key,lang);
}
