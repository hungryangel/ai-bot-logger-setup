// SPDX-License-Identifier: MIT
// 날짜 계산 — 보고는 한국 시간(KST, +09:00) 기준 'YYYY-MM-DD'로 자른다.
// DST가 없으므로 고정 오프셋을 쓴다.

export const KST_OFFSET_MINUTES = 540;
const DAY_MS = 86400000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseTimestamp(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isYmd(value) {
  if (typeof value !== 'string' || !YMD_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const back = new Date(Date.UTC(y, m - 1, d));
  return back.toISOString().slice(0, 10) === value;
}

/** Date → KST 기준 YYYY-MM-DD */
export function kstDate(input = new Date()) {
  const d = parseTimestamp(input);
  if (!d) return null;
  return new Date(d.getTime() + KST_OFFSET_MINUTES * 60000).toISOString().slice(0, 10);
}

export function addDaysYmd(ymd, days) {
  if (!isYmd(ymd) || !Number.isInteger(days)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

export function addHours(date, hours) {
  return new Date(date.getTime() + hours * 3600000);
}

export function isoString(input = new Date()) {
  const d = parseTimestamp(input);
  return d ? d.toISOString() : null;
}

export function daysBetweenYmd(fromYmd, toYmd) {
  if (!isYmd(fromYmd) || !isYmd(toYmd)) return null;
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

/**
 * 6시간 크론의 '칸' 번호 — UTC 0·6·12·18시가 0·1·2·3이다.
 * 하루에 몇 번 찍혔나(호출 수)가 아니라 몇 개의 칸이 채워졌나를 세기 위해 쓴다:
 * 같은 시각에 몰아 찍은 하트비트 4개는 한 칸이다(2026-12-11 교차 레드팀 P0).
 */
export function cronSlotOf(input, slotsPerDay = 4) {
  const d = parseTimestamp(input);
  const n = Number.isFinite(Number(slotsPerDay)) && Number(slotsPerDay) > 0 ? Math.floor(Number(slotsPerDay)) : 4;
  if (!d) return 0;
  const slot = Math.floor((d.getUTCHours() * n) / 24);
  return Math.min(n - 1, Math.max(0, slot));
}
