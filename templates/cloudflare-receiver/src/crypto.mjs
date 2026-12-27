// SPDX-License-Identifier: MIT
// 해시·상수시간 비교·HMAC — WebCrypto만 쓴다(Workers·Node 18+ 공통).

const encoder = new TextEncoder();

function toHex(bytes) {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function bytesToHex(bytes) {
  return toHex(bytes);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
  return toHex(new Uint8Array(digest));
}

/**
 * 두 문자열을 SQLite/메모리 비교로 직접 비교하지 않는다.
 * 각각 SHA-256한 뒤 바이트 단위 XOR 누적으로 비교해 길이 차이도 시간에 새지 않게 한다.
 */
export async function timingSafeEqual(a, b) {
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(a ?? ''))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(b ?? ''))),
  ]);
  const xa = new Uint8Array(x);
  const ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

export async function hmacSha256Hex(key, message) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(key)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(String(message)));
  return toHex(new Uint8Array(sig));
}

/**
 * 일별 솔트를 포함한 행위자 식별자.
 * 같은 IP라도 날짜가 다르면 값이 달라져, 날짜 단위로 지우면 그날의 연결고리가 사라진다.
 */
export async function actorHmac(salt, ip, dateYmd, site = null) {
  const key = await hmacSha256Hex(salt, site ? `actor-v2:${dateYmd}:${site}` : `actor-v1:${dateYmd}`);
  const digest = await hmacSha256Hex(key, String(ip ?? ''));
  return digest.slice(0, 32);
}
