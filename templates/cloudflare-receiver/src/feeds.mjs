// SPDX-License-Identifier: MIT
// 공식 IP 피드 정의와 파서.
//
// 왜 goog.json이 아니라 common-crawlers.json인가 (2026-12-10 확인):
//   - goog.json(https://www.gstatic.com/ipranges/goog.json)은 Google Cloud 전체 대역 148개다.
//     GCP에서 돌리는 아무 서버나 'Googlebot 검증됨'이 된다 → 검증이 아니라 오탐이다.
//   - googlebot.json은 2026-12-10 현재 301로 /static/crawling/ipranges/common-crawlers.json에 넘긴다(317개).
//     크롤러 전용 목록이므로 이쪽을 쓴다.
//   - OpenAI·Perplexity·Naver는 봇별 JSON을 그대로 제공하므로 그것을 쓴다.

export const FEED_TTL_HOURS = 24;

export const REMOTE_FEEDS = [
  { provider: 'openai-gptbot', url: 'https://openai.com/gptbot.json', label: 'OpenAI GPTBot' },
  { provider: 'openai-searchbot', url: 'https://openai.com/searchbot.json', label: 'OpenAI OAI-SearchBot' },
  { provider: 'openai-chatgpt-user', url: 'https://openai.com/chatgpt-user.json', label: 'OpenAI ChatGPT-User' },
  { provider: 'perplexity-perplexitybot', url: 'https://www.perplexity.ai/perplexitybot.json', label: 'PerplexityBot' },
  { provider: 'perplexity-perplexity-user', url: 'https://www.perplexity.ai/perplexity-user.json', label: 'Perplexity-User' },
  { provider: 'google-common-crawlers', url: 'https://developers.google.com/static/crawling/ipranges/common-crawlers.json', label: 'Google 크롤러 공통' },
  { provider: 'bing-bingbot', url: 'https://www.bing.com/toolbox/bingbot.json', label: 'bingbot' },
];

// 네이버 Yeti 36개 대역 — https://searchadvisor.naver.com/doc/naverbot.json (2026-12-10 확인, 36개 전부).
// 원격 조회가 실패해도 최소한 이 스냅샷으로 대조할 수 있게 코드에 둔다.
export const NAVER_YETI_CIDRS = [
  '110.93.146.32/29', '110.93.150.21/32', '110.93.150.22/31', '110.93.150.24/29',
  '110.93.150.32/27', '110.93.150.64/26', '110.93.150.128/26', '110.93.150.192/28',
  '110.93.150.208/29', '110.93.150.216/30', '110.93.150.220/32', '114.111.32.21/32',
  '114.111.32.22/31', '114.111.32.24/29', '114.111.32.32/27', '114.111.32.64/26',
  '114.111.32.128/26', '114.111.32.192/28', '114.111.32.208/29', '114.111.32.216/30',
  '114.111.32.220/32', '125.209.235.167/32', '125.209.235.168/29', '125.209.235.176/29',
  '125.209.235.184/31', '125.209.235.186/32', '211.249.46.21/32', '211.249.46.22/31',
  '211.249.46.24/29', '211.249.46.32/27', '211.249.46.64/26', '211.249.46.128/26',
  '211.249.46.192/28', '211.249.46.208/29', '211.249.46.216/30', '211.249.46.220/32',
];

export const STATIC_FEEDS = [
  {
    provider: 'naver-yeti',
    label: '네이버 Yeti',
    cidrs: NAVER_YETI_CIDRS,
    source_url: 'https://searchadvisor.naver.com/doc/naverbot.json',
    as_of: '2026-12-10',
  },
];

/**
 * 피드 JSON → CIDR 문자열 배열.
 * 받아들이는 모양: {"prefixes":[{"ipv4Prefix":..,"ipv6Prefix":..}]} · {"prefixes":["1.2.3.0/24"]} ·
 * ["1.2.3.0/24"] · {"cidrs":[...]}. 형식이 다르면 빈 배열(그 피드는 '실패'로 처리된다).
 */
export function parseFeedJson(text) {
  let data;
  try {
    data = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return [];
  }
  const out = [];
  const push = (v) => {
    if (typeof v === 'string' && v.trim()) out.push(v.trim());
  };
  const eat = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === 'string') { push(item); continue; }
      if (!item || typeof item !== 'object') continue;
      push(item.ipv4Prefix);
      push(item.ipv6Prefix);
      push(item.ip_prefix);
      push(item.cidr);
    }
  };
  if (Array.isArray(data)) eat(data);
  else if (data && typeof data === 'object') {
    eat(data.prefixes);
    eat(data.cidrs);
  }
  // 중복 제거(순서 유지)
  return [...new Set(out)];
}
