// SPDX-License-Identifier: MIT
// safe_fetch.mjs — Node 쪽 SSRF 가드. lib/ssrf_guard.sh 와 같은 선을 지킨다.
//   · https 만(웹훅·게이트·정책 감시 모두). 사용자 정보(user:pass@)가 든 주소는 거부
//   · localhost·사설·루프백·링크로컬·메타데이터(169.254/16)·CGNAT(100.64/10)·IPv6 ULA/링크로컬 거부
//   · DNS로 푼 주소도 같은 검사(lookup 주입 가능 — 시험은 네트워크 없이 돈다)
//   · 리다이렉트는 수동으로 한 홉씩, 매 홉 다시 검사. 민감 헤더(인증·쿠키·토큰)가 있으면 리다이렉트 차단
//   · 응답은 스트림으로 읽다가 크기 상한을 넘는 즉시 끊는다. 시간 제한
// 웹에서 온 본문은 데이터다. 이 모듈은 본문을 해석하지 않고 돌려주기만 한다.

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_HOPS = 3;

function v4Private(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

export function isBlockedAddress(ip) {
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip);
  if (kind === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return v4Private(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s);
  }
  return true;
}

/** 주소 검사 → { ok:true, url } | { ok:false, reason } */
export async function guardUrl(input, { lookup = dnsLookup, dns = true } = {}) {
  let url;
  try { url = new URL(input); } catch { return { ok: false, reason: 'invalid_url' }; }
  if (url.protocol !== 'https:') return { ok: false, reason: 'https_only' };
  if (url.username || url.password) return { ok: false, reason: 'credentials_in_url' };
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, reason: 'private_host' };
  }
  if (isIP(host)) return isBlockedAddress(host) ? { ok: false, reason: 'private_address' } : { ok: true, url };
  if (dns) {
    let addrs;
    try { addrs = await lookup(host, { all: true }); } catch { return { ok: false, reason: 'dns_failed' }; }
    const list = Array.isArray(addrs) ? addrs : [addrs];
    if (!list.length || list.some((a) => isBlockedAddress(typeof a === 'string' ? a : a.address))) {
      return { ok: false, reason: 'private_address' };
    }
  }
  return { ok: true, url };
}

// 자격 증명이 실리는 헤더. 이런 헤더가 있으면 리다이렉트를 따라가지 않는다(다른 곳으로 토큰이 새지 않게).
const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|x-auth-token|x-bot-logger-secret)$|token|secret|api[-_]?key/i;
export function hasSensitiveHeaders(headers = {}) {
  const names = typeof headers.keys === 'function' ? [...headers.keys()] : Object.keys(headers || {});
  return names.some((k) => SENSITIVE_HEADER.test(String(k)));
}

/** 응답 본문을 스트림으로 읽다가 maxBytes를 넘는 순간 끊는다(전부 메모리에 받지 않는다). */
async function readLimited(res, maxBytes, ctrl) {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) { ctrl.abort(); return { tooLarge: true }; }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? { tooLarge: true } : { text: buf.toString('utf8') };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* 이미 끊김 */ }
      ctrl.abort();
      return { tooLarge: true };
    }
    chunks.push(Buffer.from(value));
  }
  return { text: Buffer.concat(chunks).toString('utf8') };
}

/**
 * GET(또는 POST) 한 번. 리다이렉트는 MAX_HOPS 까지 수동으로 따라가며 매 홉 guardUrl.
 * 민감 헤더(Authorization·Cookie·토큰류)가 있으면 리다이렉트는 따라가지 않고 'redirect_with_credentials'로 실패한다.
 * followRedirects:false 이면 3xx는 'redirect_not_followed'로 실패한다(본문을 성공으로 넘기지 않는다).
 * 본문은 스트림으로 읽으며 maxBytes를 넘는 즉시 끊는다.
 * → { ok, status, contentType, text, finalUrl, hops:[{url,status}], reason? }
 * 실패해도 던지지 않는다 — 판정하는 쪽이 'undetermined'로 다룬다.
 */
export async function safeFetch(input, {
  fetchImpl = globalThis.fetch, lookup = dnsLookup, dns = true, method = 'GET', headers = {}, body,
  timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, followRedirects = true,
} = {}) {
  const sensitive = hasSensitiveHeaders(headers);
  const hops = [];
  let current = input;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const g = await guardUrl(current, { lookup, dns });
    if (!g.ok) return { ok: false, reason: g.reason, hops, status: 0 };
    let res;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      res = await fetchImpl(g.url.href, { method, headers, body, redirect: 'manual', signal: ctrl.signal });
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, reason: ctrl.signal.aborted ? 'timeout' : 'network_error', hops, status: 0 };
    }
    hops.push({ url: g.url.href, status: res.status });
    const loc = res.headers.get('location');
    const isRedirect = res.status >= 300 && res.status < 400;
    if (isRedirect && (sensitive || !followRedirects || method !== 'GET')) {
      clearTimeout(timer);
      try { await res.body?.cancel?.(); } catch { /* 무시 */ }
      const reason = sensitive ? 'redirect_with_credentials' : method !== 'GET' ? 'redirect_on_post' : 'redirect_not_followed';
      return { ok: false, reason, hops, status: res.status };
    }
    if (isRedirect && loc) {
      clearTimeout(timer);
      try { await res.body?.cancel?.(); } catch { /* 무시 */ }
      current = new URL(loc, g.url).href;
      continue;
    }
    let text = '';
    try {
      const r = await readLimited(res, maxBytes, ctrl);
      if (r.tooLarge) { clearTimeout(timer); return { ok: false, reason: 'too_large', hops, status: res.status }; }
      text = r.text;
    } catch {
      clearTimeout(timer);
      return { ok: false, reason: 'read_failed', hops, status: res.status };
    }
    clearTimeout(timer);
    return { ok: true, status: res.status, contentType: res.headers.get('content-type') || '', text, finalUrl: g.url.href, hops };
  }
  return { ok: false, reason: 'too_many_redirects', hops, status: 0 };
}
