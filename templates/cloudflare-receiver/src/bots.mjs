// SPDX-License-Identifier: MIT
// 봇 정본 목록 — references/bot-purposes.json 과 같은 분류를 코드로 옮긴 것.
// 목적(group)이 다르면 절대 합산하지 않는다: 인용용 · 학습용 · 전통검색 · 집계제외.
//
// 두 층으로 나뉜다. 둘 다 classifyBot 이 판정하지만, 리포트에서 섞지 않는다.
//   core    : 18종 — 2026-11-27 정본. 공개 문서·robots 토큰이 확인된 봇.
//   확장    : 2026-12에 더한 7종 — 중국·글로벌 모델 크롤러와 중계형 에이전트.
//             벤더가 목적을 공개하지 않은 경우 assumed:true 로 표시한다(추정 배치).
//   참고    : watchlist:true — 정본 밖. 로그에 보이면 따로 세고 학습용 소계에 넣지 않는다.

export const PURPOSE_LABELS = {
  ai_citation: 'AI 인용용',
  training: '학습용',
  search_engine: '전통 검색',
  excluded: '집계 제외',
  unknown: '미등록',
};

export const PURPOSES = ['ai_citation', 'training', 'search_engine', 'excluded', 'unknown'];

/**
 * ua: UA에서 찾을 토큰(소문자 비교)
 * feed: IP 대역을 대조할 ip_feeds.provider. null이면 공개 정본이 없어 '검증 불가'.
 * assumed: 벤더가 목적을 문서로 밝히지 않아 우리가 배치한 경우(리포트에서 "추정"으로 적는다).
 * relay: 사용자 대신 여러 모델을 부르는 중계 에이전트. 어느 모델이 시킨 요청인지는
 *        UA 하나로 갈라지지 않는다 — 개별 모델로 쪼개지 말 것.
 * mode: 그 요청이 '언제·왜' 일어나는가. 저장 분류(group)와 별개인 조회용 축이다(v0.7).
 *        live     사람이 AI에게 지금 물어서 일어난 읽기(답변을 만드는 순간의 fetch)
 *        index    AI 검색이 나중에 인용하려고 미리 긁어 두는 색인 수집
 *        training 모델 학습용 수집
 *        search   전통 검색 색인
 *        excluded 집계 제외(광고·미리보기)
 *        group은 D1 기본키라 바꾸면 92일 이력이 갈라진다 — mode는 저장하지 않고 읽을 때만 쓴다.
 * feedShared: 다른 봇의 공식 대역을 얹혀 쓰는 봇. 대역 밖이어도 '다른 네트워크'(spoofed_bot)로 올리지 않는다.
 */
export const BOT_REGISTRY = [
  // ── core 18 ─────────────────────────────────────────────────────
  { id: 'gptbot', name: 'GPTBot', ua: ['gptbot'], group: 'training', mode: 'training', feed: 'openai-gptbot' },
  { id: 'oai_searchbot', name: 'OAI-SearchBot', ua: ['oai-searchbot'], group: 'ai_citation', mode: 'index', feed: 'openai-searchbot' },
  { id: 'chatgpt_user', name: 'ChatGPT-User', ua: ['chatgpt-user'], group: 'ai_citation', mode: 'live', feed: 'openai-chatgpt-user' },
  { id: 'claude_bot', name: 'ClaudeBot', ua: ['claudebot'], group: 'training', mode: 'training', feed: null },
  { id: 'claude_searchbot', name: 'Claude-SearchBot', ua: ['claude-searchbot'], group: 'ai_citation', mode: 'index', feed: null },
  { id: 'claude_user', name: 'Claude-User', ua: ['claude-user'], group: 'ai_citation', mode: 'live', feed: null },
  { id: 'perplexitybot', name: 'PerplexityBot', ua: ['perplexitybot'], group: 'ai_citation', mode: 'index', feed: 'perplexity-perplexitybot' },
  { id: 'perplexity_user', name: 'Perplexity-User', ua: ['perplexity-user'], group: 'ai_citation', mode: 'live', feed: 'perplexity-perplexity-user' },
  { id: 'mistralai_user', name: 'MistralAI-User', ua: ['mistralai-user'], group: 'ai_citation', mode: 'live', feed: null },
  // Yeti — 네이버 '검색' 수집기다(네이버 검색·AI 브리핑의 재료). 2026-12-11 교차 레드팀 지적으로
  // AI 인용 근거(ai_citation)에서 떼어 전통 검색에 둔다 — 네이버가 '이 요청으로 답변을 썼다'고
  // 알려 주지 않으므로 인용용 헤드라인에 넣으면 없는 근거를 만든다.
  { id: 'naver_yeti', name: 'Yeti', ua: ['yeti'], group: 'search_engine', mode: 'search', feed: 'naver-yeti' },
  { id: 'googlebot', name: 'Googlebot', ua: ['googlebot'], group: 'search_engine', mode: 'search', feed: 'google-common-crawlers' },
  { id: 'bingbot', name: 'bingbot', ua: ['bingbot'], group: 'search_engine', mode: 'search', feed: 'bing-bingbot' },
  { id: 'applebot', name: 'Applebot', ua: ['applebot'], group: 'search_engine', mode: 'search', feed: null },
  { id: 'meta_external_agent', name: 'Meta-ExternalAgent', ua: ['meta-externalagent', 'facebookbot'], group: 'training', mode: 'training', feed: null },
  { id: 'cohere_ai', name: 'cohere-ai', ua: ['cohere-ai'], group: 'training', mode: 'training', feed: null },
  { id: 'ai2bot', name: 'AI2Bot', ua: ['ai2bot'], group: 'training', mode: 'training', feed: null },
  { id: 'ads_naver', name: 'Ads-Naver', ua: ['ads-naver'], group: 'excluded', mode: 'excluded', feedShared: true, feed: 'naver-yeti' },
  { id: 'blueno', name: 'Blueno', ua: ['blueno'], group: 'excluded', mode: 'excluded', feedShared: true, feed: 'naver-yeti' },

  // ── 확장 7종 (2026-12) ─────────────────────────────────────────────
  // DeepSeek — UA "DeepSeekBot"·"DeepSeek". 벤더가 목적 문서를 공개하지 않아
  // 데이터 수집 크롤러로 보고 학습용에 배치했다(assumed). 피드 없음 → 검증 불가.
  { id: 'deepseek', name: 'DeepSeekBot', ua: ['deepseekbot', 'deepseek'], group: 'training', mode: 'training', feed: null, extended: true, assumed: true },
  // ByteDance / Doubao — 학습 수집 크롤러. UA 위조가 잦아 IP 대조 없이는 "왔다"고 말하지 않는다.
  { id: 'bytespider', name: 'Bytespider', ua: ['bytespider'], group: 'training', mode: 'training', feed: null, extended: true, assumed: true },
  // Alibaba / Qwen — UA "QwenBot"·"Qwen". 수집 크롤러로 보고 학습용에 배치(assumed).
  { id: 'qwen', name: 'QwenBot', ua: ['qwenbot', 'qwen'], group: 'training', mode: 'training', feed: null, extended: true, assumed: true },
  // xAI / Grok — UA "GrokBot"·"xAI-Bot". 답변을 위한 fetch로 보고 인용용에 배치(assumed).
  { id: 'grok', name: 'GrokBot', ua: ['grokbot', 'xai-bot', 'grok'], group: 'ai_citation', mode: 'index', feed: null, extended: true, assumed: true },
  // You.com — UA "YouBot". 검색 인용 크롤러.
  { id: 'youbot', name: 'YouBot', ua: ['youbot'], group: 'ai_citation', mode: 'index', feed: null, extended: true, assumed: true },
  // Google Vertex AI(Gemini) — 구글 공통 크롤러로 문서화돼 있고, 같은 IP 대역에서 나온다.
  // 그래서 google-common-crawlers 피드로 대역 검증이 가능하다("일반적으로" 같은 대역 — 구글 문서).
  { id: 'google_cloudvertexbot', name: 'Google-CloudVertexBot', ua: ['google-cloudvertexbot'], group: 'ai_citation', mode: 'index', feedShared: true, feed: 'google-common-crawlers', extended: true },
  // Parallel 의 중계 에이전트 — 사용자를 대신해 여러 모델을 부른다(예: 모세 4모델 시험).
  // UA 하나로는 어느 모델이 시켰는지 알 수 없으므로 개별 모델로 쪼개지 않는다.
  { id: 'shap_user', name: 'Shap-User', ua: ['shap-user'], group: 'ai_citation', mode: 'live', feed: null, extended: true, relay: true, assumed: true },

  // ── 참고(정본 밖) ────────────────────────────────────────────────
  // 로그에 보이면 따로 세고, 학습용 소계에 섞지 않는다.
  { id: 'ccbot', name: 'CCBot', ua: ['ccbot'], group: 'training', mode: 'training', feed: null, watchlist: true },
];

const BY_ID = new Map(BOT_REGISTRY.map((b) => [b.id, b]));

/** 정본 18종 — 리포트의 "직접 오는 봇" 수 */
export const CORE_BOT_COUNT = BOT_REGISTRY.filter((b) => !b.watchlist && !b.extended).length;

/** 정본에 더해 판정하는 확장 봇 — 화면·문서의 총 봇 수 */
export const CLASSIFIED_BOT_COUNT = BOT_REGISTRY.filter((b) => !b.watchlist).length;

/** 공개 IP 피드가 있어 대역 검증이 가능한 봇 수 */
export const VERIFIABLE_BOT_COUNT = BOT_REGISTRY.filter((b) => !b.watchlist && b.feed).length;

/**
 * 화면·문서가 인용하는 단일 산출값. 숫자를 손으로 적지 않는다 —
 * 미니앱은 자기 레지스트리에서 같은 값을 다시 계산하고, 이 값과 어긋나면 계약 시험이 깨진다.
 *   total      25종 (정본 18 + 확장 7) — 판정 대상
 *   verifiable 11종 (공개 IP 피드가 있어 대역 대조 가능)
 *   unlinked   14종 (피드 없음 → not_verifiable)
 *   feeds      8개 (서로 다른 ip_feeds.provider)
 *   watchlist  1종 (CCBot — 판정 밖)
 */
export function registryStats() {
  const classified = BOT_REGISTRY.filter((b) => !b.watchlist);
  return {
    total: classified.length,
    verifiable: classified.filter((b) => Boolean(b.feed)).length,
    unlinked: classified.filter((b) => !b.feed).length,
    feeds: feedProviders().length,
    watchlist: BOT_REGISTRY.filter((b) => b.watchlist).length,
    core: classified.filter((b) => !b.extended).length,
    extended: classified.filter((b) => b.extended).length,
  };
}

/**
 * 수집기 정규식의 정본 — UA에서 찾을 토큰 전부(참고 목록 제외, 소문자).
 * guides.md 의 Worker·nginx·vector 예제가 이 목록 전체를 잡는지 계약 시험이 대조한다.
 * 정규식은 (대소문자 무시) `(gptbot|oai-searchbot|…)` 모양이어야 하고, 토큰은 긴 것부터 놓는다.
 */
export function uaTokens() {
  const tokens = new Set();
  for (const bot of BOT_REGISTRY) {
    if (bot.watchlist) continue; // CCBot 은 판정 밖 — 수집기 예제는 판정 25종만 잡는다
    for (const token of bot.ua) tokens.add(token.toLowerCase());
  }
  return [...tokens].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/** 조회용 3단 + 전통 검색 — tier id → 그 tier에 속한 mode. 집계 제외·미등록은 tier가 아니다. */
export const TIERS = [
  { id: 'ai_live', mode: 'live', label: '실시간 AI 읽기', purpose: 'ai_citation' },
  { id: 'ai_index', mode: 'index', label: 'AI 검색 색인', purpose: 'ai_citation' },
  { id: 'ai_training', mode: 'training', label: 'AI 학습', purpose: 'training' },
  { id: 'search_engine', mode: 'search', label: '전통 검색', purpose: 'search_engine' },
];

const TIER_BY_MODE = new Map(TIERS.map((t) => [t.mode, t.id]));

/** bot_id → tier id. 집계 제외·미등록·참고 목록은 null. */
export function tierOfBot(id) {
  const def = BY_ID.get(String(id || '').toLowerCase());
  if (!def || def.watchlist) return null;
  return TIER_BY_MODE.get(def.mode) || null;
}

/** tier별 봇 수와 대역 대조가 가능한 봇 — 화면·문서가 인용하는 값(5·6·8·4). */
export function tierStats() {
  const out = {};
  for (const tier of TIERS) {
    const bots = BOT_REGISTRY.filter((b) => !b.watchlist && b.mode === tier.mode);
    out[tier.id] = {
      bots: bots.length,
      verifiable: bots.filter((b) => Boolean(b.feed)).map((b) => b.id),
    };
  }
  return out;
}

export function botById(id) {
  return BY_ID.get(String(id || '').toLowerCase()) || null;
}

/** 이 정본이 참조하는 ip_feeds.provider 목록 */
export function feedProviders() {
  return [...new Set(BOT_REGISTRY.map((b) => b.feed).filter(Boolean))].sort();
}

/**
 * 봇 판정은 UA·신고값(claimed)으로만 한다. 진위는 대역 대조(verification_status)가 따로 답한다.
 * 긴 토큰이 먼저 이기게 해 'Claude-SearchBot'이 다른 토큰에 먹히지 않게 한다.
 */
export function classifyBot(botField, ua) {
  const claimed = typeof botField?.claimed === 'string' ? botField.claimed : '';
  const uaStr = typeof ua === 'string' ? ua : '';
  const haystack = `${claimed} ${uaStr}`.toLowerCase();
  let best = null;
  for (const bot of BOT_REGISTRY) {
    for (const token of bot.ua) {
      if (!haystack.includes(token)) continue;
      if (!best || token.length > best.tokenLength) best = { bot, tokenLength: token.length };
    }
  }
  if (!best) {
    return { id: 'unknown', name: claimed || 'unknown', group: 'unknown', feed: null, matched: false };
  }
  return {
    id: best.bot.id,
    name: best.bot.name,
    group: best.bot.group,
    feed: best.bot.feed,
    matched: true,
    extended: best.bot.extended === true,
    relay: best.bot.relay === true,
    assumed: best.bot.assumed === true,
    mode: best.bot.mode,
  };
}
