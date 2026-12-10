// SPDX-License-Identifier: MIT
// IP 파싱·CIDR 매칭 — 의존성 없음(Workers·Node 공통).
// 봇 대역 대조에만 쓰고, 원문 IP는 어디에도 저장하지 않는다.

const V4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** "1.2.3.4" → 32비트 정수(Number). 형식이 틀리면 null. 선행 0은 거부한다(010 ≠ 10). */
export function parseIpv4ToInt(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const m = V4_RE.exec(s);
  if (!m) return null;
  let out = 0;
  for (let i = 1; i <= 4; i++) {
    const part = m[i];
    if (part.length > 1 && part[0] === '0') return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n > 255) return null;
    out = out * 256 + n;
  }
  return out;
}

/** "::1" · "2001:4860:4801::/64의 주소" → 128비트 BigInt. 형식이 틀리면 null. */
export function parseIpv6ToBigInt(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (s === '::') return 0n;
  // 마지막 그룹이 IPv4 표기인 경우(::ffff:1.2.3.4) 16비트 두 개로 바꾼다.
  if (s.includes('.')) {
    const cut = s.lastIndexOf(':');
    if (cut < 0) return null;
    const v4 = parseIpv4ToInt(s.slice(cut + 1));
    if (v4 === null) return null;
    const hi = Math.floor(v4 / 65536).toString(16);
    const lo = (v4 % 65536).toString(16);
    s = `${s.slice(0, cut + 1)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...new Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out = (out << 16n) | BigInt(parseInt(g, 16));
  }
  return out;
}

/**
 * 주소 문자열 → { bits: 32|128, value: BigInt } 또는 null.
 * IPv4-mapped IPv6(::ffff:1.2.3.4)는 IPv4로 접어서 돌려준다.
 */
export function parseIp(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (!s) return null;
  if (s.includes(':')) {
    const v6 = parseIpv6ToBigInt(s);
    if (v6 === null) return null;
    if (v6 >> 32n === 0xffffn) return { bits: 32, value: v6 & 0xffffffffn };
    return { bits: 128, value: v6 };
  }
  const v4 = parseIpv4ToInt(s);
  return v4 === null ? null : { bits: 32, value: BigInt(v4) };
}

/** "20.171.206.0/24" → { bits, base, mask } 또는 null. */
export function parseCidr(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const slash = s.indexOf('/');
  const addr = slash >= 0 ? s.slice(0, slash) : s;
  const ip = parseIp(addr);
  if (!ip) return null;
  const maxBits = ip.bits;
  let len = maxBits;
  if (slash >= 0) {
    const raw = s.slice(slash + 1).trim();
    if (!/^\d{1,3}$/.test(raw)) return null;
    len = Number(raw);
  }
  if (!Number.isInteger(len) || len < 0 || len > maxBits) return null;
  const hostBits = BigInt(maxBits - len);
  const full = (1n << BigInt(maxBits)) - 1n;
  const mask = hostBits === 0n ? full : full ^ ((1n << hostBits) - 1n);
  return { bits: maxBits, base: ip.value & mask, mask };
}

export function cidrContains(cidr, ip) {
  if (!cidr || !ip || cidr.bits !== ip.bits) return false;
  return (ip.value & cidr.mask) === cidr.base;
}

/** 문자열 목록 → 파싱된 CIDR 배열. 형식이 틀린 항목은 조용히 버린다(집계에는 남기지 않는다). */
export function parseCidrList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const c = parseCidr(item);
    if (c) out.push(c);
  }
  return out;
}

export function matchAnyCidr(parsedCidrs, ip) {
  if (!Array.isArray(parsedCidrs) || !ip) return false;
  for (const c of parsedCidrs) if (cidrContains(c, ip)) return true;
  return false;
}
