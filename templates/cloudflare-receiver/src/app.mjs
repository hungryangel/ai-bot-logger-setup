// SPDX-License-Identifier: MIT
// 수신기 본체 — 순수 ES 모듈. Request를 받아 Response를 돌려주는 함수만 있고,
// Worker 전역(globalThis.fetch·Date.now)에 직접 기대지 않는다(now·fetchImpl 주입).
// 그래서 src/index.js는 얇은 껍데기가 되고, 테스트는 Node에서 그대로 돌린다.

import * as store from './store.mjs';
import { classifyBot, PURPOSE_LABELS, PURPOSES, feedProviders } from './bots.mjs';
import { REMOTE_FEEDS, STATIC_FEEDS, parseFeedJson, FEED_TTL_HOURS } from './feeds.mjs';
import { parseIp, parseCidrList, matchAnyCidr } from './ip.mjs';
import { actorHmac, timingSafeEqual, sha256Hex } from './crypto.mjs';
import { kstDate, addDaysYmd, addHours, parseTimestamp, isoString, isYmd } from './time.mjs';
import { createRateLimiter, clientKeyOf, DEFAULT_PUBLIC_READ_RATE_LIMIT } from './ratelimit.mjs';

export const SERVICE = 'velnoc-bot-logger-receiver';
export const VERSION = '1.0.0';
export const SCHEMA_VERSION = '1.0';
export const EVENT_SCHEMA = 'velnoc.bot_event.v1';
export const MAX_BODY_BYTES = 16384; // 16KB
export const RETENTION_DAYS = 92;
export const DEFAULT_MAX_EVENT_AGE_SECONDS = 3600; // 1시간 지난 줄은 버린다
export const CLOCK_SKEW_SECONDS = 300;
export const DEFAULT_RATE_LIMIT_PER_DAY = 2000;
export const FEED_FETCH_TIMEOUT_MS = 10000;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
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
    maxEventAgeSeconds: positive(env.MAX_EVENT_AGE_SECONDS, DEFAULT_MAX_EVENT_AGE_SECONDS),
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
    // 토큰 없는 공개 읽기의 분당 허용 요청 수(IP 기준). 기본 60 — 기존 계약·시험을 건드리지 않을 만큼 넉넉하다.
    // 0 또는 'off'면 끈다.
    publicReadRateLimit: perMinute(env.PUBLIC_READ_RATE_LIMIT, DEFAULT_PUBLIC_READ_RATE_LIMIT),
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

/**
 * 신고된 봇과 IP 대역을 대조한다.
 * - 공개 정본이 없는 봇: not_verifiable (UA만으로 '검증됨'이라고 말하지 않는다)
 * - IP가 없거나 형식이 틀림 / 피드가 없거나 24시간 만료: not_checked
 * - 대역 안: verified_bot, 대역 밖: unverified
 */
export function judgeVerification(bot, ipRaw, feedState) {
  if (!bot || !bot.feed) return 'not_verifiable';
  const ip = parseIp(ipRaw);
  if (!ip) return 'not_checked';
  const feed = feedState.get(bot.feed);
  if (!feed || feed.state !== 'fresh' || feed.prefixes === 0) return 'not_checked';
  return matchAnyCidr(feed.cidrs, ip) ? 'verified_bot' : 'unverified';
}

const VERIFICATION_STATUSES = ['verified_bot', 'unverified', 'not_checked', 'not_verifiable'];

/** Content-Length를 먼저 본다. 실제 바이트 검사는 본문을 읽은 뒤 한 번 더 한다(헤더는 위조될 수 있다). */
function declaredLengthTooLarge(request) {
  const declared = request.headers.get('content-length');
  return Boolean(declared) && Number(declared) > MAX_BODY_BYTES;
}

async function handleIngest(request, env, cfg, nowDate) {
  if (request.method !== 'POST') return error('method_not_allowed', 405, { allow: 'POST' });
  // 설정이 비어 있으면 열지 않는다(fail closed) — 시크릿 없이 문을 여는 기본값은 두지 않는다.
  if (!cfg.ingestSecret) return error('receiver_not_configured', 503);

  const provided = request.headers.get('x-bot-logger-secret') || '';
  const authorized = provided ? await timingSafeEqual(provided, cfg.ingestSecret) : false;
  if (!authorized) return error('unauthorized', 401); // 파싱·DB 접근 전에 끊는다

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

  // 행위자 식별자는 일별 솔트를 넣은 HMAC이다. 날짜가 바뀌면 같은 IP도 다른 값이 된다.
  const today = kstDate(nowDate);
  const actor = await actorHmac(cfg.rateSalt || cfg.ingestSecret, event.ip ?? '', today);
  const hits = await store.bumpActor(db, { dateYmd: today, actorHmac: actor });
  if (hits > cfg.rateLimitPerDay) return error('rate_limited', 429, { limit_per_day: cfg.rateLimitPerDay });

  // 사람이 넣은 시험 요청 — 어떤 통계에도 넣지 않고 격리 응답만 돌려준다.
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

  const ageSeconds = (nowDate.getTime() - ts.getTime()) / 1000;
  const eventDate = kstDate(ts);
  if (ageSeconds > cfg.maxEventAgeSeconds) {
    await store.bumpStale(db, { dateYmd: eventDate, siteSlug, updatedAt: isoString(nowDate) });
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
  if (ageSeconds < -CLOCK_SKEW_SECONDS) {
    return error('ts_in_future', 400, { skew_seconds: CLOCK_SKEW_SECONDS });
  }

  const bot = classifyBot(event.bot, event.ua);
  const feedState = await loadFeedState(db, nowDate);
  const verificationStatus = judgeVerification(bot, event.ip, feedState);

  await store.bumpCount(db, {
    dateYmd: eventDate,
    siteSlug,
    botId: bot.id,
    purpose: bot.group,
    verificationStatus,
  });

  return json(
    {
      ok: true,
      stored: true,
      counted: true,
      site: siteSlug,
      date: eventDate,
      bot_id: bot.id,
      purpose: bot.group,
      verification_status: verificationStatus,
      schema_version: SCHEMA_VERSION,
    },
    202,
  );
}

function emptyGroup(purpose) {
  return {
    label: PURPOSE_LABELS[purpose] || purpose,
    total: 0,
    verified_bot: 0,
    unverified: 0,
    not_checked: 0,
    not_verifiable: 0,
    by_bot: {},
  };
}

async function handleActivity(request, env, cfg, slug, url, nowDate, limiter) {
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
  return withHeaders(await activityPayload(request, env, cfg, slug, url, nowDate, limiter), cors);
}

/**
 * 속도 제한 키 — IP 원문을 메모리에 그대로 두지 않도록 솔트를 섞은 해시로 줄인다.
 * (일별로 바뀌는 행위자 HMAC과 달리, 같은 분 안에서는 같은 키여야 하므로 고정 솔트를 쓴다.)
 */
async function rateLimitKey(request, cfg) {
  const salted = `${cfg.rateSalt || cfg.ingestSecret || 'public-read'}\u0000${clientKeyOf(request)}`;
  return (await sha256Hex(salted)).slice(0, 24);
}

async function activityPayload(request, env, cfg, slug, url, nowDate, limiter) {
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
  // 같은 한도를 적용하면 정상 모니터링이 먼저 막힌다. 기본 60/분은 기존 계약을 건드리지 않는다.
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

  const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 31);
  const requestedEnd = url.searchParams.get('date');
  const end = isYmd(requestedEnd) ? requestedEnd : kstDate(nowDate);
  const start = addDaysYmd(end, -(days - 1));

  const [countRows, reconcileRows, feedState] = await Promise.all([
    store.sumCounts(db, slug, start, end),
    store.getReconcile(db, slug, start, end),
    loadFeedState(db, nowDate),
  ]);

  const summary = Object.fromEntries(PURPOSES.map((p) => [p, emptyGroup(p)]));
  for (const row of countRows) {
    const purpose = PURPOSES.includes(row.purpose) ? row.purpose : 'unknown';
    const group = summary[purpose];
    const count = Number(row.count) || 0;
    group.total += count;
    if (VERIFICATION_STATUSES.includes(row.verification_status)) group[row.verification_status] += count;
    group.by_bot[row.bot_id] = (group.by_bot[row.bot_id] || 0) + count;
  }

  const needed = feedProviders();
  const feeds = needed.map((provider) => {
    const state = feedState.get(provider);
    if (!state) {
      return { provider, state: 'missing', fetched_at: null, expires_at: null, source: null, prefixes: 0 };
    }
    return {
      provider,
      state: state.state,
      fetched_at: state.fetched_at,
      expires_at: state.expires_at,
      source: state.source,
      prefixes: state.prefixes,
    };
  });
  const feedStatus = feeds.every((f) => f.state === 'fresh' && f.prefixes > 0)
    ? 'fresh'
    : 'stale_not_checked';

  const staleRejected = reconcileRows.reduce((sum, r) => sum + (Number(r.stale_rejected_lines) || 0), 0);
  const reconcileStatus =
    staleRejected > 0 || reconcileRows.some((r) => r.status === 'partial_missing')
      ? 'partial_missing'
      : 'complete';

  return withHeaders(
    json(
      {
        schema_version: SCHEMA_VERSION,
        service: SERVICE,
        generated_at: isoString(nowDate),
        site: slug,
        window: { days, start, end, timezone: 'Asia/Seoul' },
        purpose_separation: {
          sum_across_purposes: false,
          headline: 'ai_citation',
          groups: PURPOSE_LABELS,
          rule: '인용용·학습용·전통검색·제외는 서로 다른 사건이므로 합산하지 않습니다.',
        },
        summary,
        feed_status: feedStatus,
        feeds,
        reconcile_status: reconcileStatus,
        reconcile: reconcileRows.map((r) => ({
          date: r.date_ymd,
          status: r.status,
          stale_rejected_lines: Number(r.stale_rejected_lines) || 0,
          updated_at: r.updated_at,
        })),
        stale_rejected_attempt_lines: staleRejected,
        notes: [
          'IP 원문·UA 원문·경로·쿼리 문자열은 저장하지 않습니다. 저장되는 것은 일별 집계뿐입니다.',
          'verified_bot은 신고된 봇의 공식 IP 대역 안에 있다는 뜻이고, 그 대역이 24시간 안에 갱신됐을 때만 판정합니다.',
          'feed_status가 stale_not_checked이면 검증을 못 한 상태이며, unverified와 다릅니다.',
        ],
      },
      200,
      { 'cache-control': 'private, no-store' },
    ),
    rateHeaders,
  );
}

async function handleHealth(env, nowDate) {
  let dbState = 'ok';
  try {
    await store.ping(env.DB);
  } catch {
    dbState = 'unavailable';
  }
  const ok = dbState === 'ok';
  return json(
    {
      ok,
      service: SERVICE,
      version: VERSION,
      schema_version: SCHEMA_VERSION,
      db: dbState,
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

  for (const feed of REMOTE_FEEDS) {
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
      await store.putFeed(db, {
        provider: feed.provider,
        cidrs,
        fetchedAt: isoString(nowDate),
        expiresAt: isoString(addHours(nowDate, FEED_TTL_HOURS)),
        source: 'remote',
      });
      refreshed.push({ provider: feed.provider, prefixes: cidrs.length });
    } catch (err) {
      // 실패해도 기존 피드는 지우지 않는다 — 만료되면 읽기 쪽에서 not_checked로 내려간다.
      failed.push({
        provider: feed.provider,
        error: String((err && err.message) || err).slice(0, 120),
        kept_existing: existing.has(feed.provider),
      });
    }
  }

  for (const feed of STATIC_FEEDS) {
    const have = existing.get(feed.provider);
    const sameList = have && have.cidrs_json === JSON.stringify(feed.cidrs);
    if (sameList) {
      staticFeeds.push({ provider: feed.provider, prefixes: feed.cidrs.length, source: 'static' });
      continue;
    }
    try {
      await store.putFeed(db, {
        provider: feed.provider,
        cidrs: feed.cidrs,
        fetchedAt: isoString(nowDate),
        expiresAt: null, // 정적 스냅샷은 만료 없음
        source: 'static',
      });
      staticFeeds.push({ provider: feed.provider, prefixes: feed.cidrs.length, source: 'static' });
    } catch (err) {
      failed.push({ provider: feed.provider, error: String((err && err.message) || err).slice(0, 120), kept_existing: Boolean(have) });
    }
  }

  return { refreshed, failed, static: staticFeeds };
}

async function closeDaily(env, cfg, nowDate) {
  const db = env.DB;
  const yesterday = addDaysYmd(kstDate(nowDate), -1);
  const sites = new Set(cfg.sites);
  try {
    for (const site of await store.distinctSitesOnDate(db, yesterday)) sites.add(site);
  } catch (err) {
    return [{ error: `sites_read_failed:${String((err && err.message) || err).slice(0, 80)}` }];
  }

  const closed = [];
  for (const site of [...sites].sort()) {
    try {
      const rows = await store.getReconcile(db, site, yesterday, yesterday);
      const stale = rows.reduce((sum, r) => sum + (Number(r.stale_rejected_lines) || 0), 0);
      const status = stale > 0 ? 'partial_missing' : 'complete';
      await store.upsertReconcile(db, {
        dateYmd: yesterday,
        siteSlug: site,
        status,
        staleRejectedLines: stale,
        updatedAt: isoString(nowDate),
      });
      closed.push({ date: yesterday, site, status, stale_rejected_lines: stale });
    } catch (err) {
      closed.push({ date: yesterday, site, error: String((err && err.message) || err).slice(0, 120) });
    }
  }
  return closed;
}

async function runScheduled(controller, env = {}, cfg = null, nowDate = null, fetchImpl = null, log = () => {}) {
  if (!env.DB) return { ok: false, error: 'receiver_not_configured' };
  const now = nowDate || new Date();
  const result = { ok: true, ran_at: isoString(now), cron: controller && controller.cron, version: VERSION };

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
 * 앱 팩토리. now·fetchImpl을 주입할 수 있어 테스트가 시계와 네트워크를 통제한다.
 * 반환값은 Worker의 fetch/scheduled와 같은 모양이다.
 */
export function createApp({ now = () => new Date(), fetchImpl = (input, init) => globalThis.fetch(input, init), log = () => {} } = {}) {
  // 공개 읽기 속도 제한 카운터는 앱 인스턴스(=Worker 아이솔레이트) 안에서만 산다.
  // 테스트는 createApp마다 새 카운터를 받으므로 한 시험이 다른 시험의 한도를 깎지 않는다.
  const readLimiter = createRateLimiter();

  const currentDate = () => {
    const d = now();
    return d instanceof Date ? d : new Date(d);
  };

  async function fetchHandler(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const cfg = readConfig(env);
    const nowDate = currentDate();

    if (path === '/health') return handleHealth(env, nowDate);
    if (path === '/api/ingest' || path === '/ingest') return handleIngest(request, env, cfg, nowDate);

    const activity = /^\/v1\/sites\/([^/]+)\/bot-activity$/.exec(path);
    if (activity) {
      const slug = decodeURIComponent(activity[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return error('invalid_site_slug', 400);
      return handleActivity(request, env, cfg, slug, url, nowDate, readLimiter);
    }

    return error('not_found', 404);
  }

  async function scheduledHandler(controller, env = {}) {
    const cfg = readConfig(env);
    return runScheduled(controller, env, cfg, currentDate(), fetchImpl, log);
  }

  return { fetch: fetchHandler, scheduled: scheduledHandler };
}
