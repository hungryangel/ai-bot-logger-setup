// SPDX-License-Identifier: MIT
// 신원 판정 — '이 UA가 주장하는 봇'과 '그 봇의 공식 IP 대역'을 대조한다.
//
// 무료 환경(공식 피드 + 6시간 크론)에서 틀리지 않기 위한 원칙 하나: **양성은 너그럽게, 음성은 엄격하게.**
//   - '대역 안'(verified_bot)은 신뢰기한 안의 피드에 IP가 들어 있으면 말한다(대체 스냅샷도 인정).
//   - '대역 밖'(unverified)·'다른 네트워크'(spoofed_bot)는 남을 깎는 말이므로 근거가 약하면 말하지 않고
//     not_checked로 남긴다: 피드가 원격 정본이 아니거나, 받은 지 오래됐거나, 그 주소 체계를 피드가
//     다루지 않거나, 기록된 IP가 방문자의 것이 아닐 수 있을 때.
//
// 상태는 서로 겹치지 않는 다섯 가지다.
//   verified_bot    공식 대역 안
//   unverified      공식 대역 밖(근거가 충분할 때만)
//   spoofed_bot     공식 대역 밖 + UA가 그 봇을 분명히 주장 + IP가 '다른 회사'의 공식 대역 안
//   not_checked     판정하지 못함(사유는 NOT_CHECKED_REASONS)
//   not_verifiable  공개 정본이 없는 봇

import { parseIp, parseCidrList, matchAnyCidr } from './ip.mjs';
import { BOT_REGISTRY, botById } from './bots.mjs';

export const VERIFICATION_STATUSES = ['verified_bot', 'unverified', 'spoofed_bot', 'not_checked', 'not_verifiable'];

export const NOT_CHECKED_REASONS = ['ip_missing', 'ip_not_client', 'feed_unavailable', 'negative_not_safe'];

/**
 * '대역 밖'을 말할 수 있는 피드 나이(시간). 6시간 크론이 두 번 연속 실패해도(12시간) 버티고,
 * 세 번째 실패부터는 음성 판정을 멈춘다. 양성 판정의 신뢰기한(24시간)보다 짧다.
 */
export const NEGATIVE_FRESH_HOURS = 13;

// 방문자의 주소일 수 없는 대역 — 수집기가 프록시·내부 홉의 주소를 적었다는 뜻이다.
// 이 주소로 '대역 밖'이라고 하면 수집기 설정 오류를 봇의 위장으로 읽게 된다.
const NON_CLIENT_CIDRS = parseCidrList([
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.168.0.0/16',
  '::/127', 'fc00::/7', 'fe80::/10',
]);

// Cloudflare 프록시 대역 — https://www.cloudflare.com/ips-v4 · /ips-v6 (2026-12-19 확인, 15 + 7개).
// 수집기가 CF-Connecting-IP 대신 연결 상대(프록시)의 주소를 적으면 여기에 걸린다.
// 음성 판정을 막는 데만 쓴다(양성에는 영향 없음). 목록이 낡으면 보호가 줄 뿐 거짓 검증은 생기지 않는다.
const PROXY_CIDRS = parseCidrList([
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
]);

export function isNonClientIp(ip) {
  return matchAnyCidr(NON_CLIENT_CIDRS, ip) || matchAnyCidr(PROXY_CIDRS, ip);
}

/** 'openai-gptbot' → 'openai'. 같은 회사의 다른 봇 대역은 '다른 네트워크'가 아니다. */
export function vendorOfFeed(provider) {
  return String(provider || '').split('-')[0];
}

/**
 * UA 원문이 그 봇의 토큰을 '낱말로' 담고 있는가.
 * 수집기의 신고값(bot.claimed)만으로 붙은 이름, 다른 낱말 안에 묻힌 토큰(ngrok 속 grok)은 주장으로 보지 않는다.
 */
export function strictUaClaim(botId, ua) {
  const def = botById(botId);
  const text = typeof ua === 'string' ? ua.toLowerCase() : '';
  if (!def || !text) return false;
  for (const token of def.ua) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(token, from);
      if (at < 0) break;
      const before = at === 0 ? '' : text[at - 1];
      const after = text[at + token.length] || '';
      if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
      from = at + 1;
    }
  }
  return false;
}

function feedCoversFamily(feed, ip) {
  return Array.isArray(feed.cidrs) && feed.cidrs.some((c) => c.bits === ip.bits);
}

/** 이 피드로 '대역 밖'을 말해도 되는가 — 원격 정본이고, 받은 지 NEGATIVE_FRESH_HOURS 안인가. */
export function negativeSafe(feed, nowMs) {
  if (!feed || feed.state !== 'fresh' || feed.prefixes === 0) return false;
  if (feed.source !== 'remote') return false;
  const fetchedMs = Date.parse(feed.fetched_at);
  if (!Number.isFinite(fetchedMs)) return false;
  return nowMs - fetchedMs <= NEGATIVE_FRESH_HOURS * 3600000;
}

/**
 * 판정과 그 사유.
 * @param bot       classifyBot() 결과
 * @param ipRaw     수집기가 적은 방문자 IP(저장하지 않는다)
 * @param feedState loadFeedState() 결과 Map(provider → {state, source, fetched_at, prefixes, cidrs})
 * @param opts      { nowMs, ua } — nowMs가 없으면 피드 나이를 따지지 않는다(순수 대역 대조).
 * @returns {{status: string, reason: string}}
 */
export function judgeVerificationDetail(bot, ipRaw, feedState, opts = {}) {
  if (!bot || !bot.feed) return { status: 'not_verifiable', reason: 'no_public_feed' };
  const ip = parseIp(ipRaw);
  if (!ip) return { status: 'not_checked', reason: 'ip_missing' };
  const feed = feedState.get(bot.feed);
  if (!feed || feed.state !== 'fresh' || feed.prefixes === 0) {
    return { status: 'not_checked', reason: 'feed_unavailable' };
  }
  if (matchAnyCidr(feed.cidrs, ip)) return { status: 'verified_bot', reason: 'in_official_range' };

  // ── 여기부터 음성 판정 — 근거가 약하면 멈춘다 ──
  if (isNonClientIp(ip)) return { status: 'not_checked', reason: 'ip_not_client' };
  const hasClock = Number.isFinite(opts.nowMs);
  if (hasClock && !negativeSafe(feed, opts.nowMs)) return { status: 'not_checked', reason: 'negative_not_safe' };
  if (!feedCoversFamily(feed, ip)) return { status: 'not_checked', reason: 'negative_not_safe' };

  // 대역을 얹혀 쓰는 봇(Ads-Naver·Blueno·Google-CloudVertexBot)은 '다른 네트워크'로 올리지 않는다 —
  // 그 대역이 이 봇의 것이라는 벤더 문서가 "일반적으로"까지만 말하기 때문이다.
  const def = botById(bot.id);
  const canEscalate = Boolean(def) && def.feedShared !== true && strictUaClaim(bot.id, opts.ua);
  if (canEscalate) {
    const ownVendor = vendorOfFeed(bot.feed);
    for (const [provider, other] of feedState) {
      if (vendorOfFeed(provider) === ownVendor) continue;
      if (hasClock && !negativeSafe(other, opts.nowMs)) continue;
      if (!hasClock && (other.state !== 'fresh' || other.prefixes === 0)) continue;
      if (matchAnyCidr(other.cidrs, ip)) return { status: 'spoofed_bot', reason: 'in_other_vendor_range' };
    }
  }
  return { status: 'unverified', reason: 'outside_official_range' };
}

/** 상태만 필요할 때. */
export function judgeVerification(bot, ipRaw, feedState, opts = {}) {
  return judgeVerificationDetail(bot, ipRaw, feedState, opts).status;
}

/**
 * 읽기 응답의 verification_policy — 규칙을 응답에 실어 화면·문서가 같은 말을 하게 한다.
 * bots에는 대역 대조가 가능한 봇만 싣는다(나머지는 not_verifiable).
 */
export function verificationPolicy(feedState, nowMs) {
  const bots = {};
  for (const def of BOT_REGISTRY) {
    if (def.watchlist || !def.feed) continue;
    const feed = feedState.get(def.feed);
    const usable = Boolean(feed) && feed.state === 'fresh' && feed.prefixes > 0;
    bots[def.id] = {
      feed: def.feed,
      feed_state: feed ? feed.state : 'missing',
      feed_source: feed ? feed.source : null,
      can_confirm: usable,
      can_rule_out: usable && negativeSafe(feed, nowMs),
      can_flag_other_network: def.feedShared !== true,
    };
  }
  return {
    statuses: VERIFICATION_STATUSES,
    not_checked_reasons: NOT_CHECKED_REASONS,
    negative_fresh_hours: NEGATIVE_FRESH_HOURS,
    rules: {
      verified_bot: '신뢰기한 안의 공식 대역(원격 24시간·대체 스냅샷 14일)에 IP가 들어 있습니다.',
      unverified: `공식 대역 밖입니다. 원격 정본을 받은 지 ${NEGATIVE_FRESH_HOURS}시간 안이고, 기록된 IP가 방문자의 것일 때만 말합니다.`,
      spoofed_bot: 'UA가 그 봇을 분명히 주장하지만 IP가 다른 회사의 공식 대역 안에 있습니다. 대역을 얹혀 쓰는 봇에는 쓰지 않습니다.',
      not_checked: '판정하지 못했습니다(IP 없음·프록시나 내부 주소·피드 없음이나 만료·대역 밖이라고 말하기엔 근거 부족). 대역 밖과 다릅니다.',
      not_verifiable: '공개된 IP 정본이 없는 봇입니다.',
    },
    bots,
  };
}
