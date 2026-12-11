// SPDX-License-Identifier: MIT
// 공개 읽기 속도 제한 — 외부 저장소 없이 Worker 인스턴스 메모리에서만 센다.
//
// 왜 D1이 아닌가: 읽기 경로에 매 요청 쓰기를 넣으면 무료 한도(하루 rows written 100k)를
// 읽기만으로 태운다. 공개 읽기는 "집계 숫자를 보여 주는" 낮은 가치의 문이라 메모리 카운터로 충분하다.
// 대신 인스턴스(아이솔레이트)마다 따로 세므로 전 세계 합산 한도는 아니다 — README·SKILL에 밝힌다.
//
// 창(window)은 고정 60초 버킷이다. 경계에서 두 배까지 몰릴 수 있지만,
// 목적이 "무한 반복으로 D1을 긁지 못하게" 하는 것이므로 이 정도면 충분하고 계산이 싸다.

import { parseIp } from './ip.mjs';

// 기본값을 낮춘 이유(2026-12-11 교차 레드팀): 60/분 × 하루 = 86,400회까지 한 IP가
// D1 읽기를 태울 수 있었다. 정상 모니터링 화면은 분당 몇 회면 충분하다.
export const DEFAULT_PUBLIC_READ_RATE_LIMIT = 20; // 분당 요청 수
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_RATE_LIMIT_KEYS = 10_000; // 아이솔레이트 메모리 보호용 상한

/**
 * 요청에서 클라이언트 식별자를 뽑는다. Cloudflare에서는 `cf-connecting-ip`가
 * 엣지가 채워 주는 값이라 위조할 수 없다. 그 밖의 런타임에서는 `x-forwarded-for` 첫 값,
 * `x-real-ip` 순으로 내려가며, 없으면 전부 같은 'unknown' 버킷으로 센다.
 */
export function clientKeyOf(request) {
  const headers = request && request.headers;
  if (!headers || typeof headers.get !== 'function') return 'unknown';
  const direct = String(headers.get('cf-connecting-ip') || '').trim();
  if (direct) return direct.slice(0, 64);
  const forwarded = String(headers.get('x-forwarded-for') || '').trim();
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first.slice(0, 64);
  }
  const real = String(headers.get('x-real-ip') || '').trim();
  if (real) return real.slice(0, 64);
  return 'unknown';
}

function formatIpv6(value) {
  const groups = [];
  for (let i = 7; i >= 0; i -= 1) groups.push(((value >> BigInt(i * 16)) & 0xffffn).toString(16));
  return groups.join(':');
}

/**
 * 한도 키의 원료. IPv6는 /64 단위로 묶는다.
 * 이유: 한 대의 컴퓨터가 /64 안에서 주소를 바꿔 가며 요청하면, 주소 문자열을 그대로 키로 쓰는
 * 한도는 매번 새 키가 되어 사실상 무제한이 된다(2026-12-11 교차 레드팀 지적).
 * IPv4·IPv4-mapped·해석 불가 값은 원문 그대로 둔다(그 자체가 한 대다).
 */
export function groupClientKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key || key === 'unknown') return 'unknown';
  if (!key.includes(':')) return key;
  const ip = parseIp(key);
  if (!ip || ip.bits !== 128) return key;
  const base = ip.value & 0xffffffffffffffff0000000000000000n; // 상위 64비트만
  return `${formatIpv6(base)}/64`;
}

/**
 * 고정 윈도 카운터. `check(key, nowMs, limit)`는 그 순간의 판정을 돌려주고,
 * 허용이면 카운터를 하나 올린다. `limit <= 0`은 호출하지 않는다(무제한).
 */
export function createRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, maxKeys = MAX_RATE_LIMIT_KEYS } = {}) {
  const buckets = new Map(); // key -> { windowIndex, count }
  let currentWindowIndex = null;

  function evictOldWindow(windowIndex) {
    for (const [key, bucket] of buckets) {
      if (bucket.windowIndex !== windowIndex) buckets.delete(key);
    }
  }

  function check(key, nowMs, limit) {
    const t = Number.isFinite(nowMs) ? nowMs : Date.now();
    const windowIndex = Math.floor(t / windowMs);
    const resetAtMs = (windowIndex + 1) * windowMs;

    // 창이 바뀌면 지난 창의 카운터는 통째로 버린다(한 번만 도는 O(n)).
    if (currentWindowIndex !== windowIndex) {
      evictOldWindow(windowIndex);
      currentWindowIndex = windowIndex;
    }

    let bucket = buckets.get(key);
    if (!bucket || bucket.windowIndex !== windowIndex) {
      bucket = { windowIndex, count: 0 };
      // 같은 창에 키가 너무 많이 쌓이면(위조 헤더로 부풀린 경우) 가장 오래된 것부터 버린다.
      if (buckets.size >= maxKeys) {
        const oldest = buckets.keys().next();
        if (!oldest.done) buckets.delete(oldest.value);
      }
      buckets.set(key, bucket);
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - t) / 1000));
    if (bucket.count >= limit) {
      return { allowed: false, limit, remaining: 0, resetAtMs, retryAfterSeconds };
    }
    bucket.count += 1;
    return { allowed: true, limit, remaining: limit - bucket.count, resetAtMs, retryAfterSeconds };
  }

  function size() {
    return buckets.size;
  }

  return { check, size };
}
