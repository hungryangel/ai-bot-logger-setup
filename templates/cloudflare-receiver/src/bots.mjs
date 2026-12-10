// SPDX-License-Identifier: MIT
// 봇 정본 목록 — references/bot-purposes.json(18종)과 같은 분류를 코드로 옮긴 것.
// 목적(group)이 다르면 절대 합산하지 않는다: 인용용 · 학습용 · 전통검색 · 집계제외.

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
 */
export const BOT_REGISTRY = [
  { id: 'gptbot', name: 'GPTBot', ua: ['gptbot'], group: 'training', feed: 'openai-gptbot' },
  { id: 'oai_searchbot', name: 'OAI-SearchBot', ua: ['oai-searchbot'], group: 'ai_citation', feed: 'openai-searchbot' },
  { id: 'chatgpt_user', name: 'ChatGPT-User', ua: ['chatgpt-user'], group: 'ai_citation', feed: 'openai-chatgpt-user' },
  { id: 'claude_bot', name: 'ClaudeBot', ua: ['claudebot'], group: 'training', feed: null },
  { id: 'claude_searchbot', name: 'Claude-SearchBot', ua: ['claude-searchbot'], group: 'ai_citation', feed: null },
  { id: 'claude_user', name: 'Claude-User', ua: ['claude-user'], group: 'ai_citation', feed: null },
  { id: 'perplexitybot', name: 'PerplexityBot', ua: ['perplexitybot'], group: 'ai_citation', feed: 'perplexity-perplexitybot' },
  { id: 'perplexity_user', name: 'Perplexity-User', ua: ['perplexity-user'], group: 'ai_citation', feed: 'perplexity-perplexity-user' },
  { id: 'mistralai_user', name: 'MistralAI-User', ua: ['mistralai-user'], group: 'ai_citation', feed: null },
  { id: 'naver_yeti', name: 'Yeti', ua: ['yeti'], group: 'ai_citation', feed: 'naver-yeti' },
  { id: 'googlebot', name: 'Googlebot', ua: ['googlebot'], group: 'search_engine', feed: 'google-common-crawlers' },
  { id: 'bingbot', name: 'bingbot', ua: ['bingbot'], group: 'search_engine', feed: 'bing-bingbot' },
  { id: 'applebot', name: 'Applebot', ua: ['applebot'], group: 'search_engine', feed: null },
  { id: 'meta_external_agent', name: 'Meta-ExternalAgent', ua: ['meta-externalagent', 'facebookbot'], group: 'training', feed: null },
  { id: 'cohere_ai', name: 'cohere-ai', ua: ['cohere-ai'], group: 'training', feed: null },
  { id: 'ai2bot', name: 'AI2Bot', ua: ['ai2bot'], group: 'training', feed: null },
  { id: 'ads_naver', name: 'Ads-Naver', ua: ['ads-naver'], group: 'excluded', feed: 'naver-yeti' },
  { id: 'blueno', name: 'Blueno', ua: ['blueno'], group: 'excluded', feed: 'naver-yeti' },
  // 정본 18종 밖 — 참고용으로만 센다(학습용 소계에 섞지 않는다는 원칙은 리포트에서 지킨다).
  { id: 'ccbot', name: 'CCBot', ua: ['ccbot'], group: 'training', feed: null, watchlist: true },
  { id: 'bytespider', name: 'Bytespider', ua: ['bytespider'], group: 'training', feed: null, watchlist: true },
];

const BY_ID = new Map(BOT_REGISTRY.map((b) => [b.id, b]));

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
  return { id: best.bot.id, name: best.bot.name, group: best.bot.group, feed: best.bot.feed, matched: true };
}
