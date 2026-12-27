// SPDX-License-Identifier: MIT
// 수신기 본체 — 순수 ES 모듈. Request를 받아 Response를 돌려주는 함수만 있고,
// Worker 전역(globalThis.fetch·Date.now)에 직접 기대지 않는다(now·fetchImpl 주입).
// 그래서 src/index.js는 얇은 껍데기가 되고, 테스트는 Node에서 그대로 돌린다.

import * as store from './store.mjs';
import { classifyBot, PURPOSE_LABELS, PURPOSES, feedProviders, TIERS, tierOfBot, tierStats, botById } from './bots.mjs';
import { REMOTE_FEEDS, STATIC_FEEDS, parseFeedJson, FEED_TTL_HOURS, staticFeedExpiresAt } from './feeds.mjs';
import { parseCidrList, parseIp } from './ip.mjs';
import { judgeVerification, judgeVerificationDetail, verificationPolicy, VERIFICATION_STATUSES } from './verify.mjs';
import { deriveSignals, incompleteKey, shapeSignals } from './signals.mjs';
import { actorHmac, timingSafeEqual, sha256Hex } from './crypto.mjs';
import { kstDate, addDaysYmd, addHours, parseTimestamp, isoString, isYmd, cronSlotOf } from './time.mjs';
import { createRateLimiter, clientKeyOf, groupClientKey, DEFAULT_PUBLIC_READ_RATE_LIMIT } from './ratelimit.mjs';

export const SERVICE = 'velnoc-bot-logger-receiver';
export const VERSION = '1.2.0';
export const SCHEMA_VERSION = '1.0';
export const EVENT_SCHEMA = 'velnoc.bot_event.v1';
export const MAX_BODY_BYTES = 16384; // 16KB
export const RETENTION_DAYS = 92;
export const DEFAULT_MAX_EVENT_AGE_SECONDS = 3600; // 1시간 지난 줄은 버린다
export const CLOCK_SKEW_SECONDS = 300;
export const DEFAULT_RATE_LIMIT_PER_DAY = 2000;
export const FEED_FETCH_TIMEOUT_MS = 10000;
// 원격 피드가 저장본의 이 비율 아래로 줄면 잘린 응답으로 보고 저장본을 유지한다(저장본이 유효한 동안만).
export const FEED_SHRINK_RATIO = 0.5;
export const FEED_SHRINK_MIN_PREFIXES = 4;
const KST_OFFSET_MINUTES_FOR_RETRY = 540;

// 공개 읽기(무인증)는 쿼리를 받지 않는다 — 고정 창만 돌려준다.
// 이유: days(최대 31)·date를 그대로 받으면 요청마다 D1 읽기 양이 달라져 한 IP가
// 하루 수만 번으로 무료 읽기 한도(500만 행)를 태울 수 있다.
export const PUBLIC_READ_WINDOW_DAYS = 7;
export const PUBLIC_READ_CACHE_SECONDS = 60; // Cloudflare caches.default 내부 캐시(데이터센터별)
// 6시간 크론이면 하루 4회다. 그 4회가 모두 찍힌 날만 '온전히 살아 있던 날'로 본다.
export const EXPECTED_CRON_BEATS_PER_DAY = 4;
// 크론이 놓친 날을 다음 실행에서 되메우기 위해 되돌아보는 일수(오늘 포함).
export const RECONCILE_WINDOW_DAYS = 8;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/** 이미 만든 JSON 문자열을 그대로 돌려준다(캐시 본문 재사용). */
function jsonText(text, status = 200, headers = {}) {
  return new Response(text, { status, headers: { ...JSON_HEADERS, ...headers } });
}

function error(code, status, extra = {}, headers = {}) {
  return json({ ok: false, error: code, schema_version: SCHEMA_VERSION, ...extra }, status, headers);
}

function readConfig(env = {}) {
  const positive = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  // 분당 한도는 0(또는 off)을 '끔'으로 받는다. 잘못 적은 값은 기본값으로 되돌린다.
  const perMinute = (value, fallback) => {
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return fallback;
    if (raw === 'off' || raw === 'none' || raw === 'unlimited') return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  let slugMap = {};
  if (env.SITE_SLUG_MAP) {
    try {
      const parsed = JSON.parse(env.SITE_SLUG_MAP);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) slugMap = parsed;
    } catch {
      slugMap = {};
    }
  }
  return {
    ingestSecret: typeof env.INGEST_SECRET === 'string' ? env.INGEST_SECRET : '',
    readToken: typeof env.READ_API_TOKEN === 'string' ? env.READ_API_TOKEN : '',
    rateSalt: typeof env.RATE_SALT === 'string' && env.RATE_SALT ? env.RATE_SALT : '',
    rateLimitPerDay: positive(env.RATE_LIMIT_PER_DAY, DEFAULT_RATE_LIMIT_PER_DAY),
    missingLimit: positive(env.RATE_MISSING_PER_DAY, positive(env.RATE_LIMIT_PER_DAY, DEFAULT_RATE_LIMIT_PER_DAY)),
    siteLimit: positive(env.RATE_SITE_PER_DAY, 5000),
    accountLimit: positive(env.RATE_ACCOUNT_PER_LANE, 10000),
    maxEventAgeSeconds: positive(env.MAX_EVENT_AGE_SECONDS, DEFAULT_MAX_EVENT_AGE_SECONDS),
    expectedCronBeats: Math.max(1, Math.floor(positive(env.EXPECTED_CRON_BEATS_PER_DAY, EXPECTED_CRON_BEATS_PER_DAY))),
    slugMap,
    sites: String(env.SITES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    // 조회 API를 브라우저 대시보드(단일 HTML)가 읽을 때만 쓴다. 기본은 꺼짐 = 응답 변화 없음.
    // '*'는 받지 않는다 — 누가 이 주소를 열어도 읽을 수 있게 만들면 토큰의 뜻이 사라진다.
    corsOrigins: String(env.READ_CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== '*'),
    // 공개 읽기를 허용할 슬러그 목록(기본 없음 = 전부 토큰 필요). 여기 적힌 슬러그의
    // 집계만 토큰 없이 읽힌다 — 원문 IP·UA·경로는 설계상 저장되지 않는다.
    // Set으로 바꿔 '정확히 같은 slug'만 통과시킨다: 배열 includes와 달리 부분 일치·접두사 일치가
    // 끼어들 여지가 없고, `velnoc-com`을 적었을 때 `velnoc`이나 `com`이 열리지 않는다.
    // 대문자로 적힌 값은 slug가 늘 소문자이므로 소문자로 맞춰 준다(안 맞추면 조용히 죽은 설정이 된다).
    publicReadSites: new Set(
      String(env.PUBLIC_READ_SITES || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)),
    ),
    // 토큰 없는 공개 읽기의 분당 허용 요청 수(IP 기준). 기본 20.
    // 낮춘 이유: 60/분은 IP 한 대가 하루 86,400회 D1을 읽게 한다. 0 또는 'off'면 끈다.
    publicReadRateLimit: perMinute(env.PUBLIC_READ_RATE_LIMIT, DEFAULT_PUBLIC_READ_RATE_LIMIT),
    // 공개 읽기 내부 캐시(초). 0 또는 'off'면 캐시하지 않는다.
    publicCacheSeconds: perMinute(env.PUBLIC_READ_CACHE_SECONDS, PUBLIC_READ_CACHE_SECONDS),
    // 신호 장부(곁장부) — 기본 켜짐. 'off'면 쓰지도 읽지도 않는다(D1 쓰기·읽기를 아낀다).
    signalLedger: !/^(off|0|false|no)$/i.test(String(env.SIGNAL_LEDGER ?? '').trim()),
    // Poppy 헤더 관측 — 기본 꺼짐. 수집기 쪽 스위치와 이 값이 둘 다 켜져야 센다(두 열쇠).
    poppySignals: /^(on|1|true|yes)$/i.test(String(env.POPPY_SIGNALS ?? '').trim()),
  };
}

/** 요청 Origin이 허용 목록에 있으면 응답에 붙일 CORS 헤더를 돌려준다. 없으면 빈 객체. */
export function corsHeadersFor(request, cfg) {
  const origin = String(request.headers.get('origin') || '').trim();
  if (!origin || origin === 'null') return {}; // 파일(file://)·샌드박스 출처는 열지 않는다
  if (!cfg || !Array.isArray(cfg.corsOrigins) || !cfg.corsOrigins.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, vary: 'Origin' };
}

/** 응답 헤더에 CORS 헤더를 덧붙인 새 Response. 본문·상태는 그대로다. */
function withHeaders(response, extra) {
  if (!extra || Object.keys(extra).length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** host 헤더 문자열에서 호스트 이름만 뽑는다(포트·대괄호 처리). */
export function hostnameOf(host) {
  const raw = String(host || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 0 ? raw.slice(1, end) : '';
  }
  return raw.split(':')[0];
}

/**
 * host → site_slug. www.는 떼고, 영숫자·하이픈만 남긴다.
 * 명시 매핑(SITE_SLUG_MAP)이 있으면 그것이 우선한다.
 */
export function siteSlugFromHost(host, slugMap = {}) {
  const hostname = hostnameOf(host);
  if (!hostname) return null;
  const mapped = slugMap[hostname] ?? slugMap[String(host || '').trim().toLowerCase()];
  if (typeof mapped === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(mapped)) return mapped;
  const bare = hostname.replace(/^www\./, '');
  const slug = bare
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  return slug;
}

const cidrCache = new Map();

function parsedCidrsFor(row) {
  const key = `${row.provider}|${row.fetched_at}`;
  const hit = cidrCache.get(key);
  if (hit) return hit;
  let list = [];
  try {
    list = parseCidrList(JSON.parse(row.cidrs_json));
  } catch {
    list = [];
  }
  if (cidrCache.size > 64) cidrCache.clear();
  cidrCache.set(key, list);
  return list;
}

async function loadFeedState(db, nowDate) {
  const rows = await store.getFeeds(db);
  const map = new Map();
  for (const row of rows) {
    const parsed = parsedCidrsFor(row);
    const expiresMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    // expires_at이 NULL이면 만료 없음(옛 스키마의 정적 행). 새 코드는 정적 피드에도 만료를 넣는다.
    const fresh = !row.expires_at || (Number.isFinite(expiresMs) && expiresMs > nowDate.getTime());
    map.set(row.provider, {
      provider: row.provider,
      state: fresh ? 'fresh' : 'expired',
      fetched_at: row.fetched_at,
      expires_at: row.expires_at ?? null,
      source: row.source || 'remote',
      prefixes: parsed.length,
      cidrs: parsed,
    });
  }
  return map;
}

// 신원 판정은 src/verify.mjs에 있다(다섯 상태·사유·음성 판정 조건). 기존 가져오기 경로를 지킨다.
export { judgeVerification };

/** Content-Length를 먼저 본다. 실제 바이트 검사는 본문을 읽은 뒤 한 번 더 한다(헤더는 위조될 수 있다). */
function declaredLengthTooLarge(request) {
  const declared = request.headers.get('content-length');
  return Boolean(declared) && Number(declared) > MAX_BODY_BYTES;
}

async function handleIngest(request, env, cfg, nowDate, capabilityMarks) {
  if (request.method !== 'POST') return error('method_not_allowed', 405, { allow: 'POST' });
  // 설정이 비어 있으면 열지 않는다(fail closed) — 시크릿 없이 문을 여는 기본값은 두지 않는다.
  if (!cfg.ingestSecret) return error('receiver_not_configured', 503);

  const provided = request.headers.get('x-bot-logger-secret') || '';
  const authorized = provided ? await timingSafeEqual(provided, cfg.ingestSecret) : false;
  if (!authorized) return error('unauthorized', 401); // 파싱·DB 접근 전에 끊는다 — 401은 D1에 쓰지 않는다

  const size = declaredLengthTooLarge(request);
  if (size) return error('payload_too_large', 413, { max_bytes: MAX_BODY_BYTES });

  let raw;
  try {
    raw = await request.text();
  } catch {
    return error('unreadable_body', 400);
  }
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return error('payload_too_large', 413, { max_bytes: MAX_BODY_BYTES });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return error('invalid_json', 400);
  }
  if (!event || typeof event !== 'object' || Array.isArray(event)) return error('invalid_body', 400);
  if (event.schema !== EVENT_SCHEMA) return error('unsupported_schema', 400, { expected: EVENT_SCHEMA });

  const ts = parseTimestamp(event.ts);
  if (!ts) return error('invalid_ts', 400);

  const siteSlug = siteSlugFromHost(event.host, cfg.slugMap);
  if (!siteSlug) return error('invalid_host', 400);

  const db = env.DB;
  if (!db) return error('receiver_not_configured', 503);

  // 사람이 넣은 시험 요청 — 어떤 통계에도 넣지 않고, 행위자 하루 한도도 쓰지 않는다.
  // (설치 영수증의 시험 몇 건이 그 사이트의 진짜 봇 한도를 깎으면 안 된다.)
  if (event.self_test === true) {
    return json(
      {
        ok: true,
        mode: 'qa_test',
        stored: false,
        counted: false,
        schema_version: SCHEMA_VERSION,
        note: 'self_test 이벤트는 운영 통계에 합산하지 않습니다.',
      },
      200,
    );
  }

  const bot = classifyBot(event.bot, event.ua);
  const derived = deriveSignals(event, bot, cfg);
  // 봇 UA가 아닌 요청이 신호(AI 선언 파일·서명 헤더)만 실어 온 경우 — 봇으로 세지 않는다.
  // 세면 '미등록 봇' 합계와 그날의 수집 증거(일 마감의 근거)가 사람·에이전트 요청으로 부풀려진다.
  const signalOnly = !bot.matched && derived.carrier;

  const ageSeconds = (nowDate.getTime() - ts.getTime()) / 1000;
  const eventDate = kstDate(ts);
  try {
    if (ageSeconds < -CLOCK_SKEW_SECONDS) {
      return error('ts_in_future', 400, { skew_seconds: CLOCK_SKEW_SECONDS });
    }
    // Receiver time bounds traffic. The lost observation belongs to the event day.
    const today = kstDate(nowDate);
    const stale = ageSeconds > cfg.maxEventAgeSeconds;
    const lane = signalOnly ? 'signal' : 'bot';
    const ip = signalOnly || stale ? null : parseIp(event.ip);
    const actor = ip ? await actorHmac(cfg.rateSalt || cfg.ingestSecret,
      `${ip.bits}:${ip.value}`, today, siteSlug) : '';
    const kind = signalOnly ? 'signal:' + (derived.names.join('+') || 'disabled')
      : ip ? 'bot' : 'missing';
    const cap = await store.reserve(db, {
      today, eventDate, siteSlug, actor,
      lane: stale ? 'stale_' + lane : lane,
      kind: stale ? lane + '_stale_attempt' : kind,
      limit: !stale && kind === 'missing' ? cfg.missingLimit : cfg.rateLimitPerDay,
      siteLimit: cfg.siteLimit, accountLimit: cfg.accountLimit,
    });
    if (cap) {
      const elapsed = (nowDate.getTime() + KST_OFFSET_MINUTES_FOR_RETRY * 60000) % 86400000;
      const retry = Math.max(1, Math.ceil((86400000 - elapsed) / 1000));
      return error('rate_limited', 429, { limit_per_day: cap, retry_after_seconds: retry },
        { 'retry-after': String(retry) });
    }
    if (stale) {
      if (signalOnly) await store.markLoss(db, eventDate, siteSlug, 'signal_stale');
      else await store.bumpStale(db, { dateYmd: eventDate, siteSlug, updatedAt: isoString(nowDate) });
      return json(
        {
          ok: true,
          stored: false,
          counted: false,
          reason: 'stale_rejected',
          age_seconds: Math.round(ageSeconds),
          max_age_seconds: cfg.maxEventAgeSeconds,
          schema_version: SCHEMA_VERSION,
        },
        202,
      );
    }
    let verdict = null;
    if (!signalOnly) {
      const feedState = await loadFeedState(db, nowDate);
      verdict = judgeVerificationDetail(bot, event.ip, feedState, { nowMs: nowDate.getTime(), ua: event.ua });
      await store.bumpCount(db, {
        dateYmd: eventDate,
        siteSlug,
        botId: bot.id,
        purpose: bot.group,
        verificationStatus: verdict.status,
      });
    }

    // 신호 장부는 덤이다 — 이 블록의 실패는 위에서 끝난 수집(202)을 되돌리지 않는다.
    const signals = await recordSignals(db, cfg, {
      dateYmd: eventDate,
      siteSlug,
      derived,
      verdict,
      capabilityMarks,
    });

    if (signalOnly) {
      return json(
        {
          ok: true,
          stored: false,
          counted: false,
          signal_only: true,
          reason: 'signal_only',
          site: siteSlug,
          date: eventDate,
          signals,
          schema_version: SCHEMA_VERSION,
        },
        202,
      );
    }

    return json(
      {
        ok: true,
        stored: true,
        counted: true,
        site: siteSlug,
        date: eventDate,
        bot_id: bot.id,
        purpose: bot.group,
        verification_status: verdict.status,
        // 판정 사유는 응답에만 싣는다(저장 키는 상태까지). not_checked의 사유별 집계는 신호 장부가 맡는다.
        verification_reason: verdict.reason,
        signals,
        schema_version: SCHEMA_VERSION,
      },
      202,
    );
  } catch (err) {
    // Best effort only. A total D1 outage requires external reconciliation.
    try {
      await store.markLoss(db, eventDate, siteSlug, signalOnly ? 'signal_unknown' : 'unknown');
    } catch { /* unavailable */ }
    return error('receiver_busy', 503, { observation: 'unknown', retry_after_seconds: 5 }, { 'retry-after': '5' });
  }
}

/**
 * 신호 장부에 적는다. 절대 던지지 않는다 — 표가 없는 DB(v0.6에서 올린 뒤 schema.sql을 다시
 * 적용하지 않은 경우)에서도 수집은 202로 끝나야 한다.
 * 수집기 능력 표시(collector_signals:*)는 아이솔레이트마다 하루·사이트에 한 번만 적는다(쓰기 절약).
 */
async function recordSignals(db, cfg, { dateYmd, siteSlug, derived, verdict, capabilityMarks }) {
  if (!cfg.signalLedger) return { ledger: 'off', recorded: [] };
  const keys = [...derived.keys];
  const reasonKey = incompleteKey(verdict);
  if (reasonKey) keys.push(reasonKey);
  for (const cap of derived.capability) {
    const mark = `${dateYmd}|${siteSlug}|${cap}`;
    if (capabilityMarks && capabilityMarks.has(mark)) continue;
    keys.push(cap);
  }
  if (keys.length === 0) return { ledger: 'ok', recorded: [] };
  try {
    for (const signal of keys) {
      await store.bumpSignal(db, { dateYmd, siteSlug, signal });
      if (capabilityMarks && signal.startsWith('collector_signals:')) {
        if (capabilityMarks.size > 512) capabilityMarks.clear();
        capabilityMarks.add(`${dateYmd}|${siteSlug}|${signal}`);
      }
    }
    return { ledger: 'ok', recorded: derived.names };
  } catch {
    return { ledger: 'unavailable', recorded: [] };
  }
}

function emptyGroup(purpose) {
  return {
    label: PURPOSE_LABELS[purpose] || purpose,
    total: 0,
    verified_bot: 0,
    unverified: 0,
    spoofed_bot: 0,
    not_checked: 0,
    not_verifiable: 0,
    by_bot: {},
  };
}

/**
 * 조회용 3단 + 전통 검색 보기. 저장된 행(purpose 기본키)은 건드리지 않고 bot_id → mode로 다시 묶는다.
 * 같은 countRows에서 만들므로 summary와 같은 순간의 값이다(질의를 더 쓰지 않는다).
 */
export function buildTiers(countRows) {
  const stats = tierStats();
  const groups = {};
  for (const tier of TIERS) {
    groups[tier.id] = {
      label: tier.label,
      purpose: tier.purpose,
      bots: stats[tier.id].bots,
      verifiable_bots: stats[tier.id].verifiable,
      total: 0,
      verified_bot: 0,
      unverified: 0,
      spoofed_bot: 0,
      not_checked: 0,
      not_verifiable: 0,
      by_bot: {},
      // 봇별 '주장 vs 공식 대역' — claimed는 UA가 그 봇이라고 한 건수, 나머지는 대조 결과다.
      by_bot_status: {},
    };
  }
  let outside = 0;
  for (const row of countRows) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    const tierId = tierOfBot(row.bot_id);
    if (!tierId) {
      outside += count; // 집계 제외·미등록·참고 목록
      continue;
    }
    const group = groups[tierId];
    group.total += count;
    group.by_bot[row.bot_id] = (group.by_bot[row.bot_id] || 0) + count;
    let detail = group.by_bot_status[row.bot_id];
    if (!detail) {
      const def = botById(row.bot_id);
      detail = {
        feed: def ? def.feed : null,
        claimed: 0,
        verified_bot: 0,
        unverified: 0,
        spoofed_bot: 0,
        not_checked: 0,
        not_verifiable: 0,
      };
      group.by_bot_status[row.bot_id] = detail;
    }
    detail.claimed += count;
    if (VERIFICATION_STATUSES.includes(row.verification_status)) {
      group[row.verification_status] += count;
      detail[row.verification_status] += count;
    }
  }
  const live = groups.ai_live;
  return {
    basis: 'mode',
    stored_purpose_unchanged: true,
    sum_across_tiers: false,
    headline: 'ai_live',
    order: TIERS.map((t) => t.id),
    rule: '저장 분류(purpose)는 그대로 두고 읽을 때 봇의 동작 방식(mode)으로 나눈 보기입니다. 실시간 AI 읽기·AI 검색 색인·AI 학습·전통 검색은 서로 다른 사건이라 합산하지 않습니다.',
    groups,
    outside_tiers: { total: outside, note: '집계 제외·미등록·참고 목록 봇은 어느 단에도 넣지 않습니다(summary.excluded·summary.unknown).' },
    // 킬러 시그널 ① — 사람이 AI에게 물어서 일어난 읽기 가운데 공식 IP로 확인된 건수.
    headline_metric: {
      id: 'verified_live_ai_reads',
      value: live.verified_bot,
      claimed: live.total,
      verifiable_bots: live.verifiable_bots,
      note: '실시간 AI 읽기 5종 가운데 공식 대역이 공개된 봇만 확인할 수 있습니다. 나머지는 not_verifiable로 남습니다.',
    },
  };
}

async function handleActivity(request, env, cfg, slug, url, nowDate, limiter, cache, withSeries) {
  // 브라우저는 Authorization 헤더 때문에 preflight(OPTIONS)를 먼저 보낸다.
  // preflight에는 토큰이 실리지 않으므로, 허용된 Origin에게만 통과를 알려 주고 토큰 검사는 본 요청에서 한다.
  const cors = corsHeadersFor(request, cfg);
  if (request.method === 'OPTIONS') {
    if (!cors['access-control-allow-origin']) return error('cors_origin_not_allowed', 403);
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'authorization, accept',
        'access-control-max-age': '600',
      },
    });
  }
  return withHeaders(await activityPayload(request, env, cfg, slug, url, nowDate, limiter, cache, withSeries), cors);
}

/**
 * 속도 제한 키 — IP 원문을 메모리에 그대로 두지 않도록 솔트를 섞은 해시로 줄인다.
 * IPv6는 /64로 묶는다(한 대가 주소를 바꿔 가며 한도를 우회하지 못하게).
 * (일별로 바뀌는 행위자 HMAC과 달리, 같은 분 안에서는 같은 키여야 하므로 고정 솔트를 쓴다.)
 */
async function rateLimitKey(request, cfg) {
  const client = groupClientKey(clientKeyOf(request));
  const salted = `${cfg.rateSalt || cfg.ingestSecret || 'public-read'}\u0000${client}`;
  return (await sha256Hex(salted)).slice(0, 24);
}

/** 공개 읽기 내부 캐시 키 — 출처·슬러그·창·스키마. 인증(Bearer) 응답은 캐시하지 않는다. */
export function publicCacheKey(request, slug, days, end) {
  const origin = new URL(request.url).origin;
  // 수신기 판(VERSION)도 키에 넣는다 — 새 판을 올린 직후 옛 모양의 응답이 캐시에서 나오지 않게.
  return `${origin}/__bot-activity-cache/${encodeURIComponent(slug)}?days=${days}&end=${end}&v=${SCHEMA_VERSION}-${VERSION}`;
}

async function cacheRead(cache, key) {
  if (!cache || typeof cache.match !== 'function') return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    return await hit.text();
  } catch {
    return null;
  }
}

async function cacheWrite(cache, key, text, seconds) {
  if (!cache || typeof cache.put !== 'function' || !(Number(seconds) > 0)) return;
  try {
    // 내부 캐시용 응답은 캐시 가능 헤더를 달아야 Cache API가 받는다.
    // 클라이언트에 나가는 헤더는 jsonText가 다시 만든다(private, no-store).
    await cache.put(
      key,
      new Response(text, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${Number(seconds)}` },
      }),
    );
  } catch {
    // 캐시 실패가 응답을 막지 않는다.
  }
}

/**
 * 요청 파라미터 검증. days는 1~31의 정수만, date는 실제 달력 날짜이며 미래일 수 없다.
 * 소수(1.5)·문자·0·32·미래 날짜는 400 — 조용히 빈 창을 만들어 '확정 0'처럼 보이게 하지 않는다.
 */
export function validateWindowParams(url, todayYmd) {
  const rawDays = url.searchParams.get('days');
  let days = 7;
  if (rawDays !== null) {
    if (!/^\d{1,3}$/.test(String(rawDays).trim())) return { ok: false, error: 'invalid_days', detail: 'days must be an integer 1-31' };
    days = Number(String(rawDays).trim());
    if (!Number.isInteger(days) || days < 1 || days > 31) return { ok: false, error: 'invalid_days', detail: 'days must be an integer 1-31' };
  }
  const rawDate = url.searchParams.get('date');
  let end = todayYmd;
  if (rawDate !== null) {
    const value = String(rawDate).trim();
    if (!isYmd(value)) return { ok: false, error: 'invalid_date', detail: 'date must be YYYY-MM-DD' };
    if (todayYmd && value > todayYmd) return { ok: false, error: 'date_in_future', detail: 'date cannot be after today (KST)' };
    end = value;
  }
  return { ok: true, days, end };
}

/**
 * 그날 수신기가 살아 있었는가 — 크론 칸(UTC 0·6·12·18시)으로만 판정한다.
 * 같은 칸에 몰아 찍은 호출은 한 번으로 센다. 'none'은 0건이 아니라 '모름'이다.
 */
export function coverageOf(heartbeat, expectedBeats) {
  const beats = heartbeat ? Number(heartbeat.beats) || 0 : 0;
  const expected = Number(expectedBeats) > 0 ? Number(expectedBeats) : EXPECTED_CRON_BEATS_PER_DAY;
  if (beats <= 0) return { coverage: 'none', beats: 0 };
  if (beats >= expected) return { coverage: 'full', beats };
  return { coverage: 'partial', beats };
}

/**
 * 날짜 하나의 마감 판정.
 *  - 오늘·미래            → not_closed (day_open)
 *  - 버린 줄(오래된/한도)  → partial_missing
 *  - 수신기 생존 기록 없음 → not_closed (no_receiver_evidence)
 *  - 하트비트 칸 부족       → partial_missing (heartbeat_gap)
 *  - 사이트 수집 증거 없음 → receiver_alive — 수신기는 살았지만 이 사이트가 그날 수집을 돌렸다는
 *                            증거가 없다. 0건이 아니라 '미확인'이므로 확정 0을 금지한다.
 *  - 그 외                → complete
 * complete인 날의 0만 '확정 0'이다.
 */
export function reconcileStatusOf({ date, todayYmd, coverage, stale, rateLimited, siteEvidence, uncertain }) {
  if (!todayYmd || date >= todayYmd) return { status: 'not_closed', reason: 'day_open' };
  if (uncertain) return { status: 'partial_missing', reason: 'observation_unknown' };
  // 버린 줄이 있으면 그 자체가 '부분 누락'의 증거다(수신기 생존 기록이 없어도 남긴다).
  if (Number(stale) > 0) return { status: 'partial_missing', reason: 'stale_rejected' };
  if (Number(rateLimited) > 0) return { status: 'partial_missing', reason: 'rate_limited' };
  if (!coverage || coverage.coverage === 'none') return { status: 'not_closed', reason: 'no_receiver_evidence' };
  if (coverage.coverage === 'partial') return { status: 'partial_missing', reason: 'heartbeat_gap' };
  // 수신기 하트비트는 계정 전체의 생존 신호다 — 이 사이트의 수집 경로가 돌았다는 증거가 아니다.
  // 그 증거(그날 그 사이트로 들어온 수집 건수)가 없으면 complete로 올리지 않는다(2026-12-11 교차 레드팀 P0).
  if (siteEvidence !== true) return { status: 'receiver_alive', reason: 'no_site_collection_evidence' };
  return { status: 'complete', reason: 'closed' };
}

/** 창의 지난 날들을 하나의 상태로 묶는다. 보수적인 것이 위다(미확인 > 부분 누락 > 수신기 생존). */
export function aggregateReconcile(statuses) {
  const list = Array.isArray(statuses) ? statuses : [];
  if (list.length === 0) return 'not_closed';
  if (list.includes('not_closed')) return 'not_closed';
  if (list.includes('partial_missing')) return 'partial_missing';
  if (list.includes('receiver_alive')) return 'receiver_alive';
  return 'complete';
}

/** 확정 0의 근거 한 줄 — 화면·영수증이 '왜 아닌지'를 말할 수 있게. */
export function confirmedZeroReasonOf({ reconcileStatus, closedDays, totalCount }) {
  if (Number(totalCount) > 0) return 'counts_present';
  if (Number(closedDays) === 0) return 'no_closed_day';
  if (reconcileStatus === 'not_closed') return 'day_not_closed';
  if (reconcileStatus === 'partial_missing') return 'partial_missing';
  if (reconcileStatus === 'receiver_alive') return 'no_site_collection_evidence';
  return 'verified';
}

async function activityPayload(request, env, cfg, slug, url, nowDate, limiter, cache, withSeries = false) {
  if (request.method !== 'GET') return error('method_not_allowed', 405, { allow: 'GET' });
  if (!cfg.readToken) return error('receiver_not_configured', 503);

  // 토큰이 있으면 검사한다(틀리면 403 — 조용히 넘기지 않는다).
  // 토큰이 없으면 PUBLIC_READ_SITES에 적힌 슬러그만 연다. 그 밖은 401.
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  let publicRead = false;
  if (match) {
    if (!(await timingSafeEqual(match[1], cfg.readToken))) return error('forbidden', 403, {}, { 'www-authenticate': 'Bearer' });
  } else if (!cfg.publicReadSites.has(slug)) {
    return error('unauthorized', 401, {}, { 'www-authenticate': 'Bearer' });
  } else {
    publicRead = true;
  }

  // 토큰 없이 열린 문만 센다. 토큰을 가진 쪽(서버·대시보드)은 이미 신뢰된 상대라
  // 같은 한도를 적용하면 정상 모니터링이 먼저 막힌다.
  let rateHeaders = {};
  if (publicRead && cfg.publicReadRateLimit > 0) {
    const verdict = limiter.check(await rateLimitKey(request, cfg), nowDate.getTime(), cfg.publicReadRateLimit);
    rateHeaders = {
      'x-ratelimit-limit': String(verdict.limit),
      'x-ratelimit-remaining': String(verdict.remaining),
      'x-ratelimit-reset': String(Math.ceil(verdict.resetAtMs / 1000)),
    };
    if (!verdict.allowed) {
      return error(
        'public_read_rate_limited',
        429,
        { limit_per_minute: verdict.limit, retry_after_seconds: verdict.retryAfterSeconds },
        { ...rateHeaders, 'retry-after': String(verdict.retryAfterSeconds) },
      );
    }
  }

  const db = env.DB;
  if (!db) return error('receiver_not_configured', 503);

  const today = kstDate(nowDate);
  // 공개 읽기도 파라미터는 검증한다(미래 날짜·소수 days는 400) — 다만 값은 쓰지 않고 고정 창을 돌려준다.
  const validated = validateWindowParams(url, today);
  if (!validated.ok) return error(validated.error, 400, { detail: validated.detail });

  const days = publicRead ? PUBLIC_READ_WINDOW_DAYS : validated.days;
  const end = publicRead ? today : validated.end;
  const start = addDaysYmd(end, -(days - 1));
  if (!start) return error('invalid_window', 400);

  // 허용된 무인증 200만 데이터센터 내부 캐시(기본 60초)에 담는다. Bearer·오류는 캐시하지 않는다.
  const cacheKey = publicRead ? publicCacheKey(request, slug, days, end) : null;
  if (cacheKey) {
    const hit = await cacheRead(cache, cacheKey);
    if (hit) {
      return jsonText(hit, 200, {
        'cache-control': 'private, no-store',
        'x-bot-logger-cache': 'hit',
        ...rateHeaders,
      });
    }
  }

  // 읽기 1회 = D1 5질의(신호 장부를 끄면 4질의). 집계 조회는 한 번이고(summary와 일별 수집 증거를
  // 같은 행에서 파생), 그 뒤 대사·하트비트·피드·신호 조회만 더한다 — 질의 사이의 경합으로 두 값이
  // 갈라지지 않는다. 신호 조회는 곁장부라 실패해도(표 없음) 나머지 응답은 그대로 나간다.
  const [countRows, reconcileRows, heartbeatRows, feedState, signalRead] = await Promise.all([
    store.sumCountsByDateAndGroup(db, slug, start, end),
    store.getReconcile(db, slug, start, end),
    store.getHeartbeats(db, start, end),
    loadFeedState(db, nowDate),
    cfg.signalLedger
      ? store.sumSignals(db, slug, start, end).then(
          (rows) => ({ ledger: 'ok', rows }),
          () => ({ ledger: 'unavailable', rows: [] }),
        )
      : Promise.resolve({ ledger: 'off', rows: [] }),
  ]);

  // summary 총계와 evidenceDates는 **같은 행 집합**에서 만든다(rc3 P0). 조회를 나누면 그 사이에
  // 첫 이벤트가 저장될 때 summary는 0, evidenceDates는 그날을 채워 complete + confirmed_zero=true가
  // 동시에 나올 수 있었다. 이제 complete는 그날 행이 있다는 뜻이고 그 행은 총계에 들어간다.
  const summary = Object.fromEntries(PURPOSES.map((p) => [p, emptyGroup(p)]));
  const evidenceDates = new Set();
  for (const row of countRows) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    evidenceDates.add(String(row.date_ymd));
    const purpose = PURPOSES.includes(row.purpose) ? row.purpose : 'unknown';
    const group = summary[purpose];
    group.total += count;
    if (VERIFICATION_STATUSES.includes(row.verification_status)) group[row.verification_status] += count;
    group.by_bot[row.bot_id] = (group.by_bot[row.bot_id] || 0) + count;
  }

  const needed = feedProviders();
  const feeds = needed.map((provider) => {
    const state = feedState.get(provider);
    const staticFeed = STATIC_FEEDS.find((f) => f.provider === provider);
    if (!state) {
      return {
        provider,
        state: 'missing',
        fetched_at: null,
        expires_at: null,
        source: null,
        as_of: staticFeed ? staticFeed.as_of : null,
        prefixes: 0,
      };
    }
    return {
      provider,
      state: state.state,
      fetched_at: state.fetched_at,
      expires_at: state.expires_at,
      source: state.source,
      // 정적 스냅샷은 '언제 받은 목록인지'를 숨기지 않는다. 이 날짜 + 신뢰기한이 지나면 expired.
      as_of: state.source === 'static' && staticFeed ? staticFeed.as_of : null,
      prefixes: state.prefixes,
    };
  });
  const feedStatus = feeds.every((f) => f.state === 'fresh' && f.prefixes > 0)
    ? 'fresh'
    : 'stale_not_checked';

  // 대사: 저장된 행이 없는 날도 창 안에 있으면 not_closed로 채운다(빈 칸을 complete로 읽지 않게).
  const heartbeatByDate = new Map(heartbeatRows.map((r) => [String(r.date_ymd), r]));
  const reconcileByDate = new Map(reconcileRows.map((r) => [String(r.date_ymd), r]));
  const reconcile = [];
  const closedStatuses = [];
  let closedUntil = null;
  let totalCount = 0;
  for (const g of Object.values(summary)) totalCount += g.total;
  for (let i = 0; i < days; i += 1) {
    const date = addDaysYmd(start, i);
    const row = reconcileByDate.get(date);
    const stale = Number(row && row.stale_rejected_lines) || 0;
    const rateLimited = Number(row && row.rate_limited_lines) || 0;
    const coverage = coverageOf(heartbeatByDate.get(date), cfg.expectedCronBeats);
    const verdict = reconcileStatusOf({
      date,
      todayYmd: today,
      coverage,
      stale,
      rateLimited,
      siteEvidence: evidenceDates.has(date),
      uncertain: row?.unknown || row?.legacy,
    });
    // 오늘은 아직 끝나지 않은 날이다 — 창 전체 판정에서는 빼고 따로 센다(넣으면 항상 not_closed가 된다).
    if (date < today) {
      closedStatuses.push(verdict.status);
      closedUntil = date;
    }
    reconcile.push({
      date,
      status: verdict.status,
      reason: verdict.reason,
      coverage: coverage.coverage,
      beats: coverage.beats,
      site_collection_evidence: evidenceDates.has(date),
      stale_rejected_lines: stale,
      rate_limited_lines: rateLimited,
      rate_scope: row?.ambiguous ? 'mixed_unknown' : row?.scoped || row?.admitted ? 'site' : row?.legacy ? 'account_unassigned' : null,
      legacy_account_unassigned: row?.ambiguous ? null : row?.legacyLoss || 0,
      legacy_mixed_raw: row?.ambiguous ? row.persisted : null,
      ip_missing_rejected: row?.missingDenied || 0,
      signal_losses: row?.signals || {},
      ip_missing_ratio: row?.admitted ? row.missing / row.admitted : null,
      updated_at: row ? row.updated_at : null,
    });
  }
  // 마감 판정은 '닫을 수 있었던 지난 날'만 본다. 오늘(열린 날)은 어느 판정에도 넣지 않는다.
  const closedTargetDays = closedStatuses.length;
  const reconcileStatus = aggregateReconcile(closedStatuses);
  const staleRejected = reconcile.reduce((sum, r) => sum + r.stale_rejected_lines, 0);
  const rateLimitedLines = reconcile.reduce((sum, r) => sum + r.rate_limited_lines, 0);
  // 창이 닫혔다 = 지난 날이 하나 이상 있고 그 전부가 complete. partial·receiver_alive·not_closed는 닫힘이 아니다.
  const windowClosed = closedTargetDays > 0 && reconcileStatus === 'complete';
  // 확정 0은 '닫힌 날의 수집 총계가 0'일 때만이다. 창에 열린 오늘이 있으면 오늘 집계를 빼고 봐야 하는데,
  // 총계가 0이면 오늘 집계도 0이므로 같은 판정이다(총계가 있으면 보수적으로 확정 0을 주지 않는다).
  // 불변식(rc3 P0): complete인 날은 그날 수집 행이 있다는 뜻이고(evidenceDates), 그 행은 위 summary 총계에
  // 들어간다. 둘이 같은 조회에서 나오므로 windowClosed && totalCount === 0, 곧 complete + confirmed_zero=true는
  // 같은 응답에서 나올 수 없다. 이 불변식은 receiver.test.mjs 사례 E가 경합을 끼워 넣어 지킨다.
  const confirmedZero = windowClosed && totalCount === 0;
  const confirmedZeroReason = confirmedZero
    ? 'verified'
    : confirmedZeroReasonOf({ reconcileStatus, closedDays: closedTargetDays, totalCount });
  const closedDays = reconcile.filter((r) => r.status === 'complete').length;
  const receiverAliveDays = reconcile.filter((r) => r.status === 'receiver_alive').length;
  const notClosedDays = reconcile.filter((r) => r.status === 'not_closed').length;
  const partialDays = reconcile.filter((r) => r.status === 'partial_missing').length;

  let notCheckedTotal = 0;
  for (const g of Object.values(summary)) notCheckedTotal += g.not_checked;
  const shaped = shapeSignals(signalRead.rows, { ledger: signalRead.ledger, cfg, publicRead, notCheckedTotal });

  const payload = {
    schema_version: SCHEMA_VERSION,
    service: SERVICE,
    generated_at: isoString(nowDate),
    site: slug,
    window: {
      days,
      start,
      end,
      timezone: 'Asia/Seoul',
      fixed: publicRead,
      // 마감 판정과 집계가 보는 실제 종료일 — 창에 열린 오늘이 있으면 '어제'다.
      closed_until: closedUntil,
      closed_days: closedTargetDays,
      includes_open_day: end >= today,
    },
    purpose_separation: {
      sum_across_purposes: false,
      headline: 'ai_citation',
      groups: PURPOSE_LABELS,
      rule: '인용용·학습용·전통검색·제외는 서로 다른 사건이므로 합산하지 않습니다.',
    },
    summary,
    // v0.7 조회용 보기 — summary와 같은 행에서 만든다. summary(저장 분류)는 호환을 위해 그대로 둔다.
    tiers: buildTiers(countRows),
    feed_status: feedStatus,
    feeds,
    // 신호 장부 — 봇 합계·일 마감과 분리된 곁장부. 꺼져 있거나 표가 없으면 0이 아니라 enabled:false다.
    signals: shaped.signals,
    // not_checked의 사유별 내역(응답 키 not_checked는 그대로 둔다).
    verification_incomplete: shaped.verification_incomplete,
    // 판정 규칙과 봇별 '지금 무엇을 말할 수 있는가' — feed_status(전체 AND)가 stale이어도 피드가 살아 있는 봇은 판정된다.
    verification_policy: verificationPolicy(feedState, nowDate.getTime()),
    reconcile_status: reconcileStatus,
    window_closed: windowClosed,
    // 창 안의 지난 날이 전부 '수집 증거 있는 마감(complete)'이고 그 기간 수집 총계가 0일 때만 '확정 0'이다.
    confirmed_zero: confirmedZero,
    // 왜 확정 0이 아닌지 — counts_present | day_not_closed | partial_missing | no_site_collection_evidence | no_closed_day | verified
    confirmed_zero_reason: confirmedZeroReason,
    reconcile_days: { complete: closedDays, receiver_alive: receiverAliveDays, partial_missing: partialDays, not_closed: notClosedDays, target: closedTargetDays },
    reconcile,
    stale_rejected_attempt_lines: staleRejected,
    rate_limited_lines: rateLimitedLines,
    notes: [
      'IP 원문·UA 원문·경로·쿼리 문자열은 저장하지 않습니다. 저장되는 것은 일별 집계뿐입니다.',
      'tiers는 저장 분류(summary)를 봇의 동작 방식으로 다시 묶은 조회용 보기입니다. 실시간 AI 읽기 가운데 공식 대역이 공개된 봇은 ChatGPT-User·Perplexity-User 둘입니다.',
      'signals는 봇 합계·일 마감·확정 0과 분리된 곁장부입니다. enabled:false나 null은 0이 아니라 미측정입니다. 헤더 신호는 존재만 세며 서명을 검증하지 않습니다.',
      'verified_bot은 신고된 봇의 공식 IP 대역 안에 있다는 뜻이고, 그 대역이 신뢰기한(원격 24시간·대체 스냅샷 14일) 안일 때만 판정합니다.',
      'feed_status가 stale_not_checked이면 필요한 피드 중 하나 이상이 없거나 만료된 상태입니다. 그 피드를 쓰는 봇만 not_checked가 되며(verification_policy.bots), unverified와 다릅니다.',
      'unverified(대역 밖)와 spoofed_bot(다른 회사 대역)은 원격 정본을 받은 지 13시간 안이고 기록된 IP가 방문자의 것일 때만 말합니다. 그렇지 않으면 not_checked입니다.',
      'reconcile_status가 complete인 날의 0만 확정 0입니다. partial_missing은 0이 아닐 수 있고, not_closed는 그날 수신 기록 자체가 없으며(설치 전·크론 누락·아직 안 끝난 오늘), receiver_alive는 수신기는 살았지만 이 사이트의 수집 경로가 돌았다는 증거가 없는 날입니다 — 둘 다 0이 아니라 모름입니다.',
      'window.closed_until은 마감 판정이 실제로 본 마지막 날입니다. 창에 오늘이 들어 있으면 오늘은 판정에서 빠집니다.',
      'rate_limited_lines는 봇 한도(429)로 받지 못한 줄 수입니다. legacy_account_unassigned는 구버전 계정 손실로 사이트별 합산 금지. ip_missing_ratio는 수신일 한도 통과 봇 중 IP 누락·무효 비율, ip_missing_rejected는 이벤트 날짜 기준 IP 누락·무효 거절 수입니다. complete는 봇 집계에만 해당합니다.',
      `공개 읽기(무인증)는 days·date를 받지 않고 최근 ${PUBLIC_READ_WINDOW_DAYS}일 고정 창만 돌려줍니다. 내부 캐시는 데이터센터별 ${cfg.publicCacheSeconds}초입니다.`,
    ],
  };

  // The local dashboard needs days, not a fictitious hourly breakdown. Reuse the
  // same snapshot as the totals and closure evidence. No extra query or public key.
  if (withSeries && !publicRead) {
    const daily = new Map();
    for (const {date_ymd, bot_id, count} of countRows) {
      const mode = tierOfBot(bot_id);
      if (!mode || !(Number(count) > 0)) continue;
      const row = daily.get(date_ymd) || {};
      row[mode] = (row[mode] || 0) + Number(count);
      daily.set(date_ymd, row);
    }
    payload.activity_days = reconcile.map(({date, status}) => ({
      date, status, counts: Object.fromEntries(TIERS.map(({id}) =>
        [id, daily.get(date)?.[id] ?? (status === 'complete' ? 0 : null)])),
    }));
  }
  const text = JSON.stringify(payload);
  const headers = {
    'cache-control': 'private, no-store',
    'x-bot-logger-cache': publicRead ? 'miss' : 'bypass',
    ...rateHeaders,
  };
  if (cacheKey) await cacheWrite(cache, cacheKey, text, cfg.publicCacheSeconds);
  return jsonText(text, 200, headers);
}

async function handleHealth(env, cfg, nowDate) {
  let dbState = 'ok';
  try {
    if (!await store.ping(env.DB)) dbState = 'unavailable';
  } catch {
    dbState = 'unavailable';
  }
  const ok = dbState === 'ok';
  // 스키마 상태 — v0.7에서 더한 신호 장부 표가 이 DB에 있는가. 없어도 수집·조회는 정상이다(ok에 넣지 않는다).
  let ledger = 'unknown';
  if (ok) {
    if (!cfg.signalLedger) ledger = 'off';
    else ledger = (await store.signalLedgerOk(env.DB)) ? 'ok' : 'missing';
  }
  return json(
    {
      ok,
      service: SERVICE,
      version: VERSION,
      schema_version: SCHEMA_VERSION,
      db: dbState,
      schema: {
        signal_ledger: ledger,
        ...(ledger === 'missing' ? { hint: 'schema.sql을 한 번 더 적용하면 signal_daily_counts 표가 생깁니다. 기존 표와 집계는 그대로입니다.' } : {}),
      },
      signals: { ledger, poppy_header_seen: cfg.poppySignals ? 'on' : 'off' },
      time: isoString(nowDate),
    },
    ok ? 200 : 503,
  );
}

async function refreshFeeds(env, nowDate, fetchImpl, log) {
  const refreshed = [];
  const failed = [];
  const staticFeeds = [];
  const db = env.DB;
  let existing = new Map();
  try {
    existing = new Map((await store.getFeeds(db)).map((row) => [row.provider, row]));
  } catch (err) {
    log('feeds_read_failed', { error: String(err && err.message) });
  }

  // 원격 피드는 한꺼번에 받는다 — 차례로 받으면 최악의 경우 피드 수 × 제한시간만큼 크론이 늘어진다.
  const nowMs0 = nowDate.getTime();
  const outcomes = await Promise.all(REMOTE_FEEDS.map(async (feed) => {
    let signal;
    try {
      signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS) : undefined;
    } catch {
      signal = undefined;
    }
    try {
      const res = await fetchImpl(feed.url, {
        headers: { accept: 'application/json', 'user-agent': `${SERVICE}/${VERSION}` },
        signal,
      });
      if (!res || !res.ok) throw new Error(`http_${res ? res.status : 'no_response'}`);
      const text = await res.text();
      const cidrs = parseFeedJson(text);
      if (cidrs.length === 0) throw new Error('empty_feed');
      // 갑자기 절반 아래로 줄어든 목록은 잘린 응답일 수 있다 — 그대로 쓰면 진짜 봇이 '대역 밖'이 된다.
      // 저장된 목록이 아직 유효한 동안은 그쪽을 쓰고, 만료될 때까지 계속 작으면 그때 받아들인다.
      const have = existing.get(feed.provider);
      if (have && have.source === 'remote') {
        const haveCount = parsedCidrsFor(have).length;
        const haveFresh = have.expires_at && Date.parse(have.expires_at) > nowMs0;
        if (haveFresh && haveCount >= FEED_SHRINK_MIN_PREFIXES && cidrs.length < haveCount * FEED_SHRINK_RATIO) {
          throw new Error(`feed_shrunk_${haveCount}_to_${cidrs.length}`);
        }
      }
      await store.putFeed(db, {
        provider: feed.provider,
        cidrs,
        fetchedAt: isoString(nowDate),
        expiresAt: isoString(addHours(nowDate, FEED_TTL_HOURS)),
        source: 'remote',
      });
      return { ok: true, provider: feed.provider, prefixes: cidrs.length };
    } catch (err) {
      // 실패해도 기존 피드는 지우지 않는다 — 만료되면 읽기 쪽에서 not_checked로 내려간다.
      return {
        ok: false,
        provider: feed.provider,
        error: String((err && err.message) || err).slice(0, 120),
        kept_existing: existing.has(feed.provider),
      };
    }
  }));
  for (const o of outcomes) {
    if (o.ok) refreshed.push({ provider: o.provider, prefixes: o.prefixes });
    else failed.push({ provider: o.provider, error: o.error, kept_existing: o.kept_existing });
  }

  // 정적 스냅샷은 대체본이다 — 원격이 이번에 성공했거나 저장된 원격본이 아직 유효하면 건드리지 않는다.
  const refreshedProviders = new Set(refreshed.map((f) => f.provider));
  const nowMs = nowDate.getTime();
  for (const feed of STATIC_FEEDS) {
    const base = { provider: feed.provider, prefixes: feed.cidrs.length, source: 'static', as_of: feed.as_of };
    if (refreshedProviders.has(feed.provider)) {
      staticFeeds.push({ ...base, state: 'not_needed' });
      continue;
    }
    const have = existing.get(feed.provider);
    const haveExpiresMs = have && have.expires_at ? Date.parse(have.expires_at) : NaN;
    const haveFresh = Number.isFinite(haveExpiresMs) && haveExpiresMs > nowMs;
    // 정적 스냅샷의 만료는 '대조한 날(as_of) + 신뢰기한'이다. 크론이 돌아도 늘리지 않는다.
    const expiresAt = staticFeedExpiresAt(feed.as_of);
    const snapshotFresh = Boolean(expiresAt) && Date.parse(expiresAt) > nowMs;
    if (have && have.source === 'remote' && haveFresh) {
      // 원격이 이번엔 실패했지만 직전에 받은 원격본이 24시간 안이다 — 그쪽이 더 새 정본이다.
      staticFeeds.push({ ...base, state: 'kept_remote' });
      continue;
    }
    const sameSnapshot = have && have.source === 'static'
      && have.cidrs_json === JSON.stringify(feed.cidrs) && have.expires_at === expiresAt;
    if (sameSnapshot) {
      staticFeeds.push({ ...base, state: 'kept' });
      continue;
    }
    if (have && have.source === 'remote' && !snapshotFresh) {
      // 원격본도 스냅샷도 만료 — 덮어써도 검증에 쓸 수 없으니 받은 시각 기록을 남겨 둔다.
      staticFeeds.push({ ...base, state: 'expired_not_written' });
      continue;
    }
    try {
      await store.putFeed(db, {
        provider: feed.provider,
        cidrs: feed.cidrs,
        fetchedAt: `${feed.as_of}T00:00:00.000Z`,
        expiresAt,
        source: 'static',
      });
      staticFeeds.push({ ...base, state: 'written' });
    } catch (err) {
      failed.push({ provider: feed.provider, error: String((err && err.message) || err).slice(0, 120), kept_existing: Boolean(have) });
    }
  }

  return { refreshed, failed, static: staticFeeds };
}

/**
 * 마감 대사 — 오늘을 뺀 최근 날짜들을 사이트마다 다시 계산한다.
 * 크론이 한 번 놓친 날도 다음 실행에서 채워지고, 근거가 없는 날은 not_closed로 남는다.
 */
async function closeDaily(env, cfg, nowDate) {
  const db = env.DB;
  const today = kstDate(nowDate);
  if (!db || !today) return [{ error: 'receiver_not_configured' }];

  const sites = new Set(cfg.sites);
  const start = addDaysYmd(today, -(RECONCILE_WINDOW_DAYS - 1));
  const end = addDaysYmd(today, -1);
  for (let d = start; d && d <= end; d = addDaysYmd(d, 1)) {
    try {
      for (const site of await store.distinctSitesOnDate(db, d)) sites.add(site);
    } catch (err) {
      return [{ error: `sites_read_failed:${String((err && err.message) || err).slice(0, 80)}` }];
    }
  }

  let heartbeatRows = [];
  try {
    heartbeatRows = await store.getHeartbeats(db, start, end);
  } catch (err) {
    return [{ error: `reconcile_read_failed:${String((err && err.message) || err).slice(0, 80)}` }];
  }
  const heartbeatByDate = new Map(heartbeatRows.map((r) => [String(r.date_ymd), r]));

  const closed = [];
  for (const site of [...sites].sort()) {
    let rows = [];
    let evidenceDates = new Set();
    try {
      rows = await store.getReconcile(db, site, start, end);
      // 이 사이트의 수집 경로가 그날 실제로 돌았다는 증거 — 하트비트만으로 complete가 되지 않게.
      const byDate = await store.sumCountsByDate(db, site, start, end);
      evidenceDates = new Set(byDate.filter((r) => Number(r.count) > 0).map((r) => r.date_ymd));
    } catch (err) {
      closed.push({ date: end, site, error: String((err && err.message) || err).slice(0, 120) });
      continue;
    }
    const rowByDate = new Map(rows.map((r) => [String(r.date_ymd), r]));
    for (let date = start; date && date <= end; date = addDaysYmd(date, 1)) {
      const row = rowByDate.get(date);
      const stale = Number(row && row.stale_rejected_lines) || 0;
      const rateLimited = Number(row && row.rate_limited_lines) || 0;
      const coverage = coverageOf(heartbeatByDate.get(date), cfg.expectedCronBeats);
      const verdict = reconcileStatusOf({
        date,
        todayYmd: today,
        coverage,
        stale,
        rateLimited,
        siteEvidence: evidenceDates.has(date),
        uncertain: row?.unknown || row?.legacy,
      });
      // 저장값이 같으면 다시 쓰지 않는다(D1 쓰기를 아낀다). 단 저장값이 없으면 반드시 남긴다.
      const unchanged = row?.legacy || row?.ambiguous || (row && row.status === verdict.status && Number(row.persisted) === rateLimited);
      if (!unchanged) {
        try {
          await store.upsertReconcile(db, {
            dateYmd: date,
            siteSlug: site,
            status: verdict.status,
            staleRejectedLines: stale,
            rateLimitedLines: rateLimited,
            updatedAt: isoString(nowDate),
          });
        } catch (err) {
          closed.push({ date, site, error: String((err && err.message) || err).slice(0, 120) });
          continue;
        }
      }
      closed.push({
        date,
        site,
        status: verdict.status,
        reason: verdict.reason,
        coverage: coverage.coverage,
        beats: coverage.beats,
        site_collection_evidence: evidenceDates.has(date),
        stale_rejected_lines: stale,
        rate_limited_lines: rateLimited,
      });
    }
  }
  return closed;
}

async function runScheduled(controller, env = {}, cfg = null, nowDate = null, fetchImpl = null, log = () => {}) {
  if (!env.DB) return { ok: false, error: 'receiver_not_configured' };
  const now = nowDate || new Date();
  const result = { ok: true, ran_at: isoString(now), cron: controller && controller.cron, version: VERSION };

  // 수신기 생존 기록 — 이게 없으면 그날 0건과 '수신기가 꺼져 있었다'를 구분할 수 없다.
  // 칸(UTC 0·6·12·18시)마다 하나만 센다 — 같은 시각에 몰아 찍은 호출로 complete가 되지 않게.
  try {
    await store.bumpHeartbeat(env.DB, {
      dateYmd: kstDate(now),
      at: isoString(now),
      slot: cronSlotOf(now, cfg ? cfg.expectedCronBeats : EXPECTED_CRON_BEATS_PER_DAY),
    });
    result.heartbeat = { date: kstDate(now), slot: cronSlotOf(now, cfg ? cfg.expectedCronBeats : EXPECTED_CRON_BEATS_PER_DAY), ok: true };
  } catch (err) {
    result.heartbeat = { ok: false, error: String((err && err.message) || err).slice(0, 120) };
  }

  try {
    result.receiver_first_seen = await store.firstHeartbeatDate(env.DB);
  } catch {
    result.receiver_first_seen = null;
  }

  result.feeds = await refreshFeeds(env, now, fetchImpl, log);
  result.reconcile = await closeDaily(env, cfg, now);

  const cutoff = addDaysYmd(kstDate(now), -RETENTION_DAYS);
  try {
    result.pruned = await store.pruneBefore(env.DB, cutoff, isoString(addHours(now, -24 * 7)));
    result.pruned.cutoff_date = cutoff;
  } catch (err) {
    result.pruned = { error: String((err && err.message) || err).slice(0, 120) };
  }
  // 피드 일부가 실패해도 크론은 성공으로 끝난다(기존 피드를 유지하고 다음 주기에 다시 시도).
  // 실패 목록은 결과에 남겨 로그·대시보드에서 볼 수 있게 한다.
  return result;
}

/**
 * 앱 팩토리. now·fetchImpl·cache를 주입할 수 있어 테스트가 시계·네트워크·캐시를 통제한다.
 * 반환값은 Worker의 fetch/scheduled와 같은 모양이다.
 * cache는 Cloudflare Cache API의 `caches.default`와 같은 match/put 모양이면 된다(없으면 캐시 안 함).
 */
export function createApp({
  now = () => new Date(),
  fetchImpl = (input, init) => globalThis.fetch(input, init),
  log = () => {},
  cache = null,
  withSeries = false,
} = {}) {
  // 공개 읽기 속도 제한 카운터는 앱 인스턴스(=Worker 아이솔레이트) 안에서만 산다.
  // 테스트는 createApp마다 새 카운터를 받으므로 한 시험이 다른 시험의 한도를 깎지 않는다.
  const readLimiter = createRateLimiter();
  const resolvedCache =
    cache || (typeof caches !== 'undefined' && caches && caches.default ? caches.default : null);

  const currentDate = () => {
    const d = now();
    return d instanceof Date ? d : new Date(d);
  };

  // 수집기 능력 표시를 '이미 적었다'는 기억 — DB마다 따로 둔다(아이솔레이트가 사는 동안만).
  const capabilityMarksByDb = new WeakMap();
  const marksFor = (db) => {
    if (!db || typeof db !== 'object') return null;
    let marks = capabilityMarksByDb.get(db);
    if (!marks) {
      marks = new Set();
      capabilityMarksByDb.set(db, marks);
    }
    return marks;
  };

  async function fetchHandler(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const cfg = readConfig(env);
    const nowDate = currentDate();

    try {
      if (path === '/health') return handleHealth(env, cfg, nowDate);
      if (path === '/api/ingest' || path === '/ingest') return handleIngest(request, env, cfg, nowDate, marksFor(env.DB));

      const activity = /^\/v1\/sites\/([^/]+)\/bot-activity$/.exec(path);
      if (activity) {
        let slug;
        try {
          // 깨진 퍼센트 인코딩(%E0 등)은 500이 아니라 400이다 — 클라이언트 입력 오류다.
          slug = decodeURIComponent(activity[1]);
        } catch {
          return error('invalid_site_slug', 400, { detail: 'malformed percent-encoding' });
        }
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return error('invalid_site_slug', 400);
        return handleActivity(request, env, cfg, slug, url, nowDate, readLimiter, resolvedCache, withSeries);
      }

      return error('not_found', 404);
    } catch (err) {
      // 어떤 예외도 HTML 500 페이지가 아니라 JSON으로 돌려준다(수집기·화면이 이유를 읽을 수 있게).
      return error('internal_error', 500, { detail: String((err && err.message) || err).slice(0, 120) });
    }
  }

  async function scheduledHandler(controller, env = {}) {
    const cfg = readConfig(env);
    return runScheduled(controller, env, cfg, currentDate(), fetchImpl, log);
  }

  return { fetch: fetchHandler, scheduled: scheduledHandler };
}
