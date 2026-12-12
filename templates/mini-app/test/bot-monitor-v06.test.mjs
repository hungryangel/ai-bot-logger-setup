// SPDX-License-Identifier: MIT
// v0.6 (2안) 시험 — 결론 한 줄 · 직전 기간 비교 · 스파크라인 · 출입 달력 · 봇별 작은 다중 · 샘플 상황 · 데모 동기화.
// node --test test/bot-monitor-v06.test.mjs   (외부 의존 0, 네트워크 0)
//
// 지키는 것(v0.5.4에서 이어받은 절대 원칙):
//   - 비교·결론은 '모두 마감된 날끼리'만. 마감되지 않은 날이 섞인 0을 '없었다'고 말하지 않는다.
//   - 응답 없는(503) 날은 달력·스파크라인·봇별 막대 어디서도 0건으로 그리지 않는다(미측정).
//   - 목적 3종은 합치지 않는다 — 결론 문장의 수는 AI 인용 하나에서만 온다.
//   - 공개 읽기는 추가 요청을 보내지 않는다(요청 1건). 파랑은 AI 인용에만.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

import { createApp } from '../../cloudflare-receiver/src/app.mjs';
import { createMemoryD1 } from '../../cloudflare-receiver/test/helpers/memory-d1.mjs';
import { createDom, textOf, fire } from './helpers/dom-shim.mjs';
import { demoFromTemplate, DEMO_PATH } from '../sync-demo.mjs';

const HTML = readFileSync(new URL('../bot-monitor.html', import.meta.url), 'utf8');

function scriptBlock(id, html = HTML) {
  const m = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`).exec(html);
  assert.ok(m, `${id} 스크립트 블록이 있어야 한다`);
  return m[1];
}
const MODEL_SRC = scriptBlock('bot-monitor-model');
const UI_SRC = scriptBlock('bot-monitor-ui');

function loadModel() {
  const sandbox = { console, URL };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MODEL_SRC, sandbox, { filename: 'bot-monitor-model.js' });
  return sandbox.window.BotMonitorModel;
}
const M = loadModel();

// ─────────────────────────────────────────────────────────────
// 합성 응답 — 수신기 schema_version 1.0 모양 그대로
// ─────────────────────────────────────────────────────────────
const NOW = new Date('2026-12-12T03:00:00.000Z'); // 2026-12-12 12:00 KST
const TODAY = '2026-12-12';
const DATES = M.lastDates(TODAY, 7); // 12-06 … 12-12(오늘)

function group(total, byBot = {}) {
  return { total, verified_bot: total, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: byBot };
}
function summary(cite, train = 2, search = 3) {
  return {
    ai_citation: group(cite, cite ? { oai_searchbot: cite } : {}),
    training: group(train, train ? { gptbot: train } : {}),
    search_engine: group(search, search ? { googlebot: search } : {}),
  };
}
function daily(date, cite = 1, train = 2, search = 3) {
  return { schema_version: '1.0', window: { days: 1, start: date, end: date, timezone: 'Asia/Seoul' }, summary: summary(cite, train, search) };
}
function rows(dates, statuses) {
  return dates.map((date, i) => ({ date, status: statuses[i], reason: '', coverage: 'full' }));
}
function counts(statuses) {
  const c = { complete: 0, receiver_alive: 0, partial_missing: 0, not_closed: 0, target: statuses.length - 1 };
  statuses.forEach((s) => { if (s in c) c[s] += 1; });
  return c;
}
/** 7일 본 응답. statuses는 DATES 순서(마지막=오늘). */
function period(statuses, { cite = 6, train = 14, search = 21, fixed = false, end = TODAY } = {}) {
  const dates = M.lastDates(end, 7);
  return {
    schema_version: '1.0',
    site: 'example-com',
    generated_at: NOW.toISOString(),
    window: { days: 7, start: dates[0], end, timezone: 'Asia/Seoul', fixed },
    summary: summary(cite, train, search),
    feed_status: 'fresh',
    feeds: [],
    reconcile_status: 'complete',
    confirmed_zero: false,
    reconcile_days: counts(statuses),
    reconcile: fixed ? [] : rows(dates, statuses),
  };
}
/** 직전 6일 응답(days=6&date=prevEnd) — 수신기는 요청한 창을 그대로 돌려준다. */
function previous(span, cite, statuses = Array(6).fill('complete'), windowOver = {}) {
  const dates = M.lastDates(span.prevEnd, 6);
  return {
    schema_version: '1.0',
    window: Object.assign({ days: 6, start: dates[0], end: span.prevEnd, timezone: 'Asia/Seoul', fixed: false }, windowOver),
    summary: summary(cite),
    reconcile: rows(dates, statuses),
  };
}
/** 4주 응답(days=28&date=end). */
function calendar(end, statuses28) {
  const dates = M.lastDates(end, 28);
  return {
    schema_version: '1.0',
    window: { days: 28, start: dates[0], end, timezone: 'Asia/Seoul', fixed: false },
    summary: summary(0),
    reconcile: rows(dates, statuses28),
  };
}
function cfg(over = {}) {
  return Object.assign({ siteName: 'Example', siteSlug: 'example-com', apiBaseUrl: 'https://receiver.example.com', configured: true, publicRead: false, windowDays: 7, problems: [], demo: false, coverage: 'all' }, over);
}
const CLOSED6 = ['complete', 'complete', 'complete', 'complete', 'complete', 'complete', 'not_closed'];
const SPAN = M.compareSpan(TODAY, TODAY);
function dailies(fn) { return DATES.map((date, i) => ({ date, body: fn(date, i) })); }
function build({ statuses = CLOSED6, main = {}, day = (d, i) => (i === 6 ? daily(d, 0, 0, 0) : daily(d)), prev = null, cal = null, config = cfg() } = {}) {
  return M.buildModel({ config, response: period(statuses, main), dailies: config.publicRead ? [] : dailies(day), previous: prev, calendar: cal, now: NOW });
}
function inLang(lang, fn) {
  const was = M.getLang();
  try { M.setLang(lang); return fn(); } finally { M.setLang(was); }
}

// ─────────────────────────────────────────────────────────────
// 1. 비교 구간과 직전 기간 비교 — 마감된 날끼리만
// ─────────────────────────────────────────────────────────────
test('v0.6 비교 구간: 창 끝이 오늘이면 어제까지 6일 vs 그 앞 6일, 화면이 요청하는 날짜와 모델이 비교하는 날짜가 같다', () => {
  assert.deepEqual({ ...SPAN }, { days: 6, curStart: '2026-12-06', curEnd: '2026-12-11', prevStart: '2026-11-30', prevEnd: '2026-12-05' });
  const past = M.compareSpan('2026-12-10', TODAY);
  assert.deepEqual({ ...past }, { days: 6, curStart: '2026-12-05', curEnd: '2026-12-10', prevStart: '2026-11-29', prevEnd: '2026-12-04' }, '지난 창은 창 끝까지가 이번 기간');
  assert.equal(M.compareSpan('not-a-date', TODAY), null);
  // 화면(load)은 같은 함수로 직전 기간·달력을 요청한다 — 토큰 조회에서만.
  assert.match(UI_SRC, /M\.compareSpan\(end, M\.kstStamp\(now\)\.slice\(0, 10\)\)/);
  assert.match(UI_SRC, /extra\(span\.days, span\.prevEnd\)/);
  assert.match(UI_SRC, /cfg\.publicRead \? Promise\.resolve\(null\) : extra\(M\.CALENDAR_DAYS, end\)/);
});

test('v0.6 결론: 직전 6일이 모두 마감이고 기준 5건 이상이면 증감률, 문장의 수는 AI 인용 하나에서만 온다', () => {
  const up = build({ prev: previous(SPAN, 5) });
  assert.equal(up.compare.available, true);
  assert.equal(up.compare.cur, 6, '이번 6일 = 일별 응답의 AI 인용(1건×6일), 열린 오늘은 뺀다');
  assert.equal(up.compare.prev, 5);
  assert.equal(up.compare.pct, 20);
  const ko = M.conclusion(up, 'ko');
  assert.equal(ko.tone, 'up');
  assert.equal(ko.text, 'AI 인용 봇 방문이 직전 6일보다 20% 늘었어요');
  assert.equal(ko.detail, '마감된 날끼리 비교 — 12/06–12/11 6건 · 직전 11/30–12/05 5건');
  assert.equal(M.conclusion(up, 'en').text, 'AI citation bot visits are up 20% on the previous 6 days');
  // 학습용 14·전통 검색 21이 문장에 섞이지 않는다(합산 금지).
  assert.equal(/14|21|35|41/.test(ko.text + ko.detail), false, '다른 목적의 수가 결론에 들어가지 않는다');

  const down = M.conclusion(build({ prev: previous(SPAN, 8) }), 'ko');
  assert.equal(down.tone, 'down');
  assert.match(down.text, /25% 줄었어요/);
  const flat = M.conclusion(build({ prev: previous(SPAN, 6) }), 'ko');
  assert.equal(flat.tone, 'flat');
  assert.match(flat.text, /같은 6건이에요/);
});

test('v0.6 결론: 직전 기간이 5건 미만이면 %를 만들지 않고 건수로만 말한다 (1→2를 +100%라 부르지 않는다)', () => {
  const m = build({ prev: previous(SPAN, 3) });
  assert.equal(m.compare.available, true);
  assert.equal(m.compare.pct, null);
  const ko = M.conclusion(m, 'ko');
  assert.equal(ko.text, 'AI 인용 봇 방문이 직전 6일 3건에서 6건으로 늘었어요');
  assert.match(ko.detail, /기준이 5건 미만이라 %는 만들지 않았어요/);
  assert.equal(/\d+%/.test(ko.text), false);
  const en = M.conclusion(m, 'en');
  assert.match(en.text, /rose from 3 to 6/);
  assert.match(en.detail, /fewer than 5 in the base period/);
});

test('v0.6 결론: 이번 6일에 마감되지 않은 날(503·일부 누락)이 있으면 비교하지 않고 그 이유를 적는다', () => {
  const miss = build({ day: (d, i) => (i === 2 ? null : (i === 6 ? daily(d, 0, 0, 0) : daily(d))), prev: previous(SPAN, 5) });
  assert.equal(miss.compare.available, false);
  assert.equal(miss.compare.reason, 'current_incomplete');
  assert.equal(miss.compare.bad, 1);
  const ko = M.conclusion(miss, 'ko');
  assert.equal(ko.tone, 'visit');
  assert.equal(ko.text, '최근 7일, AI 인용 봇이 6번 다녀갔어요');
  assert.match(ko.detail, /최근 6일 중 1일이 온전히 마감되지 않아 증감률을 만들지 않았어요/);
  assert.equal(/%/.test(ko.text), false);

  const partial = build({ statuses: ['complete', 'partial_missing', 'complete', 'complete', 'complete', 'complete', 'not_closed'], prev: previous(SPAN, 5) });
  assert.equal(partial.compare.reason, 'current_incomplete', '일부 누락도 비교 대상이 아니다');
});

test('v0.6 결론: 직전 기간을 읽지 못했거나(다른 창·고정 창·없음) 온전하지 않으면 비교하지 않는다', () => {
  assert.equal(build({ prev: null }).compare.reason, 'previous_missing');
  assert.equal(build({ prev: daily(SPAN.prevEnd, 9) }).compare.reason, 'previous_missing', '일별(1일) 응답을 직전 6일이라 부르지 않는다');
  assert.equal(build({ prev: previous(SPAN, 9, undefined, { end: '2026-12-04' }) }).compare.reason, 'previous_missing', '창 끝이 다르면 읽지 못함');
  assert.equal(build({ prev: previous(SPAN, 9, undefined, { fixed: true }) }).compare.reason, 'previous_missing', '고정 창(공개 읽기)은 직전 기간이 아니다');
  const pre = build({ prev: previous(SPAN, 0, ['not_closed', 'not_closed', 'complete', 'complete', 'complete', 'complete']) });
  assert.equal(pre.compare.reason, 'previous_incomplete', '설치 전·누락이 섞인 직전 기간은 기준이 아니다');
  assert.match(M.conclusion(pre, 'ko').detail, /직전 6일 기록이 온전하지 않아/);
  assert.match(M.conclusion(build({ prev: null }), 'en').detail, /could not be read/);
});

test('v0.6 결론: 공개 읽기(고정 창)는 비교하지 않고, 그렇다고 말한다', () => {
  const m = build({ statuses: CLOSED6, main: { fixed: true, cite: 2 }, config: cfg({ publicRead: true }) });
  assert.equal(m.compare.reason, 'public');
  const ko = M.conclusion(m, 'ko');
  assert.equal(ko.text, '최근 7일, AI 인용 봇이 2번 다녀갔어요');
  assert.match(ko.detail, /공개 읽기는 기간이 고정이라 직전 기간과 비교하지 않아요/);
});

test('v0.6 결론: 0건은 마감된 0일 때만 "오지 않았다", 마감 안 된 날이 섞이면 "아직 모름", 기록이 하나도 없으면 "0건이 아니다"', () => {
  const zeroDay = (d) => daily(d, 0, 0, 0);
  const closedZero = build({ main: { cite: 0, train: 0, search: 0 }, day: zeroDay });
  const a = M.conclusion(closedZero, 'ko');
  assert.equal(a.tone, 'zero');
  assert.equal(a.text, '마감된 6일 동안 AI 인용 봇은 한 번도 오지 않았어요.');

  const install = ['not_closed', 'not_closed', 'not_closed', 'not_closed', 'complete', 'complete', 'not_closed'];
  const unsure = M.conclusion(build({ statuses: install, main: { cite: 0, train: 0, search: 0 }, day: zeroDay }), 'ko');
  assert.equal(unsure.tone, 'wait');
  assert.equal(unsure.text, '아직 AI 인용 봇 방문이 확인되지 않았어요 — 4일은 기록이 온전하지 않아 0건으로 단정하지 않아요.');
  assert.equal(/오지 않았어요/.test(unsure.text), false, '마감 안 된 날이 섞인 0을 "없었다"고 말하지 않는다');

  const none = M.conclusion(build({ statuses: Array(7).fill('not_closed'), main: { cite: 0, train: 0, search: 0 }, day: zeroDay }), 'ko');
  assert.equal(none.tone, 'wait');
  assert.match(none.text, /수신 기록이 도착하지 않았어요 — 0건이 아니라 아직 모름입니다/);
  assert.match(M.conclusion(build({ statuses: Array(7).fill('not_closed'), main: { cite: 0, train: 0, search: 0 }, day: zeroDay }), 'en').text, /not 0 visits/);
});

// ─────────────────────────────────────────────────────────────
// 2. 스파크라인 · 출입 달력 · 봇별 작은 다중 — 모르는 날을 0으로 그리지 않는다
// ─────────────────────────────────────────────────────────────
test('v0.6 스파크라인: 7일 막대와 같은 값, 503 날은 끊김(null), 오늘은 열린 점, 공개 읽기는 그리지 않는다', () => {
  const m = build({ day: (d, i) => (i === 2 ? null : (i === 6 ? daily(d, 2) : daily(d, i))) });
  const s = M.sparkSeries(m, 'ai_citation', 'ko');
  assert.equal(s.points.length, 7);
  assert.deepEqual([...s.points.map((p) => p.value)], [0, 1, null, 3, 4, 5, 2], '503(12-08)은 0이 아니라 null');
  assert.equal(s.points[6].open, true, '오늘은 열린 날');
  assert.equal(s.max, 5);
  const train = M.sparkSeries(m, 'training', 'ko');
  assert.deepEqual([...train.points.map((p) => p.value)], [2, 2, null, 2, 2, 2, 2]);
  assert.equal(M.sparkSeries(m, 'excluded', 'ko'), null, '세 목적 밖은 선을 그리지 않는다');
  const pub = build({ main: { fixed: true }, config: cfg({ publicRead: true }) });
  assert.equal(M.sparkSeries(pub, 'ai_citation', 'ko'), null, '고정 창을 일별로 나눈 척하지 않는다');
});

test('v0.6 달력: 503 날은 빗금(미측정)이고 0단계가 아니다, 4주 앞날은 기록만(파랑 없음), 마감된 0만 0단계', () => {
  const cal28 = calendar(TODAY, [...Array(21).fill('complete'), ...CLOSED6]);
  const m = build({ day: (d, i) => (i === 2 ? null : (i === 1 ? daily(d, 0) : (i === 6 ? daily(d, 0, 0, 0) : daily(d, 3)))), cal: cal28 });
  const cv = m.calendar;
  assert.equal(cv.available, true);
  assert.equal(cv.source, 'calendar');
  assert.equal(cv.cells.length, 28);
  const by = Object.fromEntries(cv.cells.map((c) => [c.date, c]));
  const failed = by[DATES[2]];
  assert.equal(failed.dailyMissing, true);
  assert.equal(failed.cite, null, '응답 없는 날의 인용 수는 없다');
  assert.equal(failed.level, null, '503 날을 0단계(0건)로 칠하지 않는다');
  assert.match(M.calendarTag(failed, 'ko'), /일별 조회 실패\(미측정\)/);
  assert.equal(/0건/.test(M.calendarTag(failed, 'ko')), false);
  assert.equal(by[DATES[1]].level, 0, '마감된 0건 날만 0단계');
  assert.equal(by[DATES[3]].level, 4, '가장 많은 날이 가장 진하다');
  const older = by['2026-11-20'];
  assert.equal(older.state, 'seen');
  assert.equal(older.cite, null, '일별 수가 없는 지난 날은 0건으로도 파랑으로도 칠하지 않는다');
  assert.equal(older.level, null);
  assert.equal(by[TODAY].state, 'open');
  assert.equal(cv.cells[0].dow, (new Date(cv.cells[0].date + 'T00:00:00Z').getUTCDay() + 6) % 7, '월요일=0');
  assert.equal(cv.summary.streak, 3, '도착을 확인한 날만 잇는다 — 503(12-08)에서 멈춘다');
  assert.equal(cv.summary.seen, 26, '503 날은 기록 도착으로 세지 않는다(dayLedger와 같은 규칙)');
  assert.equal(cv.summary.miss, 1);
  assert.equal(cv.summary.lastGap, null, '미측정은 끊김(기록 없음)이 아니다');
});

test('v0.6 달력: 기록 없는 날(지난 not_closed)의 0은 인용 수를 붙이지 않는다 · 끊긴 날과 연속 수신을 센다', () => {
  const install = ['not_closed', 'not_closed', 'not_closed', 'not_closed', 'complete', 'complete', 'not_closed'];
  const m = build({ statuses: install, main: { cite: 0 }, day: (d) => daily(d, 0, 0, 0), cal: calendar(TODAY, [...Array(21).fill('receiver_alive'), ...install]) });
  const by = Object.fromEntries(m.calendar.cells.map((c) => [c.date, c]));
  assert.equal(by[DATES[0]].state, 'gone');
  assert.equal(by[DATES[0]].cite, null, '기록이 없는 날의 0은 "AI 인용 0건"이 아니다');
  assert.equal(/AI 인용/.test(M.calendarTag(by[DATES[0]], 'ko')), false);
  assert.equal(by['2026-11-20'].state, 'none', '수신기만 살아 있던 날은 수집 증거 없음');
  const s = m.calendar.summary;
  assert.equal(s.streak, 2, '마지막 두 날만 연속 수신');
  assert.equal(s.lastGap.date, DATES[3]);
  assert.equal(s.gap, 25);
  assert.equal(s.first.date, DATES[4], '이 화면의 첫 기록');
});

test('v0.6 달력: 4주 조회가 없거나 다른 창이면 이 창의 판정만 그린다, 판정이 하나도 없으면 그리지 않는다', () => {
  const none = build({ cal: null });
  assert.equal(none.calendar.source, 'window');
  assert.equal(none.calendar.cells.length, 7);
  const wrong = build({ cal: calendar('2026-12-11', Array(28).fill('complete')) });
  assert.equal(wrong.calendar.source, 'window', '창 끝이 다른 4주 응답은 쓰지 않는다');
  const dailyAsCal = build({ cal: daily(TODAY, 5) });
  assert.equal(dailyAsCal.calendar.source, 'window', '판정 행이 없는 응답은 달력이 아니다');
  const pub = build({ main: { fixed: true }, config: cfg({ publicRead: true }) });
  assert.equal(pub.calendar.available, false);
  assert.equal(pub.calendar.reason, 'public');
  assert.match(inLang('ko', () => M.t('cal.public')), /고정 7일 창/);
});

test('v0.6 봇별 작은 다중: 인용·학습 봇만, 모든 칸 같은 눈금, 503 날은 null(미측정), 공개 읽기는 그리지 않는다', () => {
  const m = build({ day: (d, i) => (i === 2 ? null : daily(d, i + 1, 1, 9)) });
  const bt = M.botTrends(m, 6);
  assert.equal(bt.available, true);
  assert.deepEqual([...bt.tiles.map((x) => x.id)].sort(), ['gptbot', 'oai_searchbot'], '전통 검색(googlebot)은 넣지 않는다');
  const oai = bt.tiles.find((x) => x.id === 'oai_searchbot');
  assert.deepEqual([...oai.days.map((d) => d.value)], [1, 2, null, 4, 5, 6, 7]);
  assert.equal(bt.max, 7, '모든 칸이 한 눈금(가장 큰 값)을 쓴다');
  assert.equal(bt.tiles.find((x) => x.id === 'gptbot').days[2].value, null);
  const pub = M.botTrends(build({ main: { fixed: true }, config: cfg({ publicRead: true }) }), 6);
  assert.equal(pub.available, false);
  assert.equal(pub.reason, 'public');
});

// ─────────────────────────────────────────────────────────────
// 3. 실제 수신기 계약 — 새 조회 두 개(days=6&date, days=28&date)를 수신기가 그대로 돌려준다
// ─────────────────────────────────────────────────────────────
test('v0.6 수신기 계약: 진짜 수신기의 직전 6일·4주 응답을 모델이 받아들인다(창 길이·끝 날짜 일치)', async () => {
  const now = new Date('2026-12-10T03:00:00.000Z');
  const env = { DB: createMemoryD1(), INGEST_SECRET: 's', READ_API_TOKEN: 't', RATE_SALT: 'x' };
  const app = createApp({ now: () => now, fetchImpl: async () => new Response('nf', { status: 404 }) });
  await app.scheduled({}, env);
  await app.fetch(new Request('https://logger.example.com/api/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bot-logger-secret': 's' },
    body: JSON.stringify({ schema: 'velnoc.bot_event.v1', ts: new Date(now.getTime() - 60_000).toISOString(), host: 'example.com', ua: 'OAI-SearchBot/1.0', ip: '104.210.140.130' }),
  }), env);
  const read = async (q) => {
    const res = await app.fetch(new Request(`https://logger.example.com/v1/sites/example-com/bot-activity${q}`, { headers: { authorization: 'Bearer t' } }), env);
    assert.equal(res.status, 200);
    return res.json();
  };
  const main = await read('?days=7');
  const end = main.window.end;
  const span = M.compareSpan(end, '2026-12-10');
  const prev = await read(`?days=${span.days}&date=${span.prevEnd}`);
  const cal = await read(`?days=${M.CALENDAR_DAYS}&date=${end}`);
  assert.equal(prev.window.days, 6);
  assert.equal(prev.window.end, span.prevEnd);
  assert.equal(cal.window.days, 28);
  assert.equal(cal.reconcile.length, 28);
  const ds = [];
  for (const d of M.lastDates(end, 7)) ds.push({ date: d, body: await read(`?days=1&date=${d}`) });
  const model = M.buildModel({ config: cfg({ siteSlug: 'example-com' }), response: main, dailies: ds, previous: prev, calendar: cal, now });
  assert.equal(model.compare.reason, 'current_incomplete', '하트비트가 없는 새 수신기 — 이번 기간부터 마감 전');
  assert.equal(model.calendar.source, 'calendar', '4주 응답을 달력으로 쓴다');
  assert.equal(model.calendar.cells.length, 28);
  assert.equal(model.calendar.cells[27].state, 'open', '오늘은 열린 날');
  assert.equal(model.calendar.cells[0].state, 'gone', '수집 증거 없는 지난 날은 기록 없음');
  assert.equal(M.conclusion(model, 'ko').text, '최근 7일, AI 인용 봇이 1번 다녀갔어요');
});

// ─────────────────────────────────────────────────────────────
// 4. 샘플 상황 · 정적 규칙 · 데모 동기화
// ─────────────────────────────────────────────────────────────
test('v0.6 샘플 상황 3종: 섞인 주(비교 안 함)·직전 대비(증감률)·설치 첫 주(아직 모름) — 영수증 모양은 그대로', () => {
  assert.deepEqual([...M.SAMPLE_SCENARIOS], ['mixed', 'steady', 'firstweek']);
  const mixed = M.sampleModel(cfg({ configured: false }), NOW);
  assert.equal(mixed.scenario, 'mixed', '기본은 섞인 주');
  assert.match(M.receiptText(mixed), /\[Citation\] 3 bots · 5 visits/);
  assert.equal(M.conclusion(mixed, 'ko').tone, 'visit');
  const steady = M.sampleModel(cfg({ configured: false }), NOW, 'steady');
  assert.equal(steady.compare.available, true);
  assert.match(M.conclusion(steady, 'ko').text, /^샘플 · AI 인용 봇 방문이 직전 6일보다 \d+% 늘었어요$/);
  const first = M.sampleModel(cfg({ configured: false }), NOW, 'firstweek');
  assert.equal(M.conclusion(first, 'ko').tone, 'wait');
  assert.equal(M.sampleModel(cfg({ configured: false }), NOW, 'nope').scenario, 'mixed', '모르는 상황 이름은 기본으로');
  for (const s of [mixed, steady, first]) {
    assert.equal(s.state, 'sample');
    assert.equal(s.calendar.available, true);
    assert.ok(M.conclusion(s, 'en').text.startsWith('Sample · '), '결론 문장도 샘플임을 밝힌다');
  }
});

test('v0.6 정적: 파랑(#2563EB 계열)은 AI 인용에만 — 버튼·선택·포커스는 잉크색, 외부 요청·fetch 출구는 그대로', () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(HTML)[1];
  assert.match(css, /--cite:#2563eb;/);
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--cite\)|var\(--bar-cite/.test(m[2]));
  const allowed = /cite|\.cc\.lv|\.cc\.sw|\.kicker|\.legend i\b|\.day \.pair i|--cite|:root/;
  for (const [, sel] of rules) assert.match(sel.trim(), allowed, `파랑을 인용이 아닌 곳에 쓴다: ${sel.trim()}`);
  assert.equal(/\.ghost\.pri\{[^}]*--cite/.test(css), false, '주 버튼은 파랑이 아니다');
  assert.equal(/aria-pressed="true"\]\{[^}]*--cite/.test(css), false, '선택된 스위치는 파랑이 아니다');
  assert.equal(/:focus-visible\{[^}]*--cite/.test(css), false);
  assert.equal((HTML.match(/\bfetch\s*\(/g) || []).length, 1, 'fetch 출구는 여전히 한 곳');
  assert.equal(/https?:\/\//i.test(HTML), false);
  assert.match(UI_SRC, /document\.createElementNS\(SVG_NS, tag\)/, 'SVG는 createElementNS로만 만든다');
  // 달력은 7일 차트 카드 밖의 다른 섹션이다(.day 막대와 섞이지 않는다).
  assert.match(HTML, /<section id="calSection" hidden>[\s\S]*?<div class="card cal" id="calCard"><\/div>/);
  assert.equal(/id="trendCard"[^>]*>[\s\S]{0,40}calCard/.test(HTML), false);
});

test('v0.6 데모 동기화: docs/demo/bot-monitor.html 은 템플릿과 네 자리(제목·머리 주석·h1·설정)만 다르다', () => {
  const demo = readFileSync(DEMO_PATH, 'utf8');
  assert.equal(demo, demoFromTemplate(HTML), 'node sync-demo.mjs 로 다시 만든다');
  assert.equal(scriptBlock('bot-monitor-ui', demo), UI_SRC, '화면 코드는 한 글자도 다르지 않다');
  assert.equal(scriptBlock('bot-monitor-model', demo), MODEL_SRC);
  const conf = JSON.parse(scriptBlock('bot-monitor-config', demo));
  assert.equal(conf.demo_mode, true);
  assert.equal(conf.public_read, false);
});

// ─────────────────────────────────────────────────────────────
// 5. 화면 실실행 — 실제 bot-monitor-ui를 DOM 대역에서 돌린다
// ─────────────────────────────────────────────────────────────
function kstToday(now = new Date()) { return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10); }
const END = kstToday();
const SDATES = M.lastDates(END, 7);
const SSPAN = M.compareSpan(END, END);

function screenPeriod(statuses, { fixed = false, cite = 6 } = {}) {
  const b = period(statuses, { fixed, cite, end: END });
  b.generated_at = new Date().toISOString();
  return b;
}

async function openScreen({ config, route, hash, wait = true }) {
  const requests = [];
  const dom = createDom({
    lang: 'ko',
    hash: hash === undefined ? (config.public_read ? '' : '#token=screen-test-token') : hash,
    crypto: webcrypto,
    fetch: async (url) => {
      requests.push(String(url));
      const reply = await route(String(url));
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body };
    },
  });
  dom.document.getElementById('bot-monitor-config').textContent = JSON.stringify(config);
  const context = vm.createContext(dom.sandbox);
  vm.runInContext(MODEL_SRC, context, { filename: 'bot-monitor-model.js' });
  vm.runInContext(UI_SRC, context, { filename: 'bot-monitor-ui.js' });
  const el = (id) => dom.document.getElementById(id);
  const screen = { dom, requests, el, text: (id) => textOf(el(id)) };
  if (!wait) return screen;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (/실측/.test(el('stateBadgeText').textContent)) return screen;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`실측으로 바뀌지 않았다(요청 ${requests.length}건)`);
}
function screenConfig(over = {}) {
  return Object.assign({ site_name: 'Example', site_slug: 'example-com', api_base_url: 'https://receiver.test', window_days: 7, public_read: false, lang: 'ko' }, over);
}
/** 수신기 한 대: 7일 본 응답, 직전 6일, 4주, 일별. */
function receiver({ main, prev = null, cal = null, day }) {
  return async (url) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://receiver.test', '요청은 설정한 수신기로만');
    const days = u.searchParams.get('days');
    const date = u.searchParams.get('date');
    if (days === '6') return prev ? { status: 200, body: prev } : { status: 503, body: {} };
    if (days === '28') return cal ? { status: 200, body: cal } : { status: 503, body: {} };
    if (date) { const b = day(date); return b ? { status: 200, body: b } : { status: 503, body: {} }; }
    return { status: 200, body: main };
  };
}
const cells = (screen) => screen.el('calCard').querySelectorAll('[role="listitem"]');
const cellOf = (screen, date) => cells(screen).find((n) => n.getAttribute('aria-label').startsWith(date)) || null;

test('화면 v0.6: 토큰 조회는 직전 6일·4주를 함께 읽고, 503 날의 달력 칸은 빗금(미측정)이며 0건이 아니다', async () => {
  const failed = SDATES[2];
  const screen = await openScreen({
    config: screenConfig(),
    route: receiver({
      main: screenPeriod(CLOSED6),
      prev: previous(SSPAN, 5),
      cal: calendar(END, [...Array(21).fill('complete'), ...CLOSED6]),
      day: (d) => (d === failed || d === END ? null : (d === SDATES[1] ? daily(d, 0) : daily(d, 1))),
    }),
  });
  const q = screen.requests.map((u) => new URL(u).search);
  assert.ok(q.includes(`?days=6&date=${SSPAN.prevEnd}`), '직전 6일 조회');
  assert.ok(q.includes(`?days=28&date=${END}`), '4주 조회');
  assert.equal(screen.requests.length, 1 + 7 + 2, '본 응답 1 + 일별 7 + 추가 2');

  assert.equal(screen.el('trendCard').querySelectorAll('.day').length, 7, '7일 막대는 그대로 7개');
  assert.equal(screen.el('calCard').querySelectorAll('.day').length, 0, '달력은 막대 카드와 섞이지 않는다');
  assert.equal(cells(screen).length, 28);
  const miss = cellOf(screen, failed);
  assert.ok(miss.className.split(' ').includes('miss'), '503 칸은 빗금');
  assert.match(miss.getAttribute('aria-label'), /일별 조회 실패\(미측정\)/);
  assert.equal(/AI 인용 0건/.test(miss.getAttribute('aria-label')), false, '503 칸을 0건이라 읽지 않는다');
  const zero = cellOf(screen, SDATES[1]);
  assert.ok(zero.className.split(' ').includes('lv0'), '마감된 0건 날은 0단계');
  assert.match(zero.getAttribute('aria-label'), /AI 인용 0건/);
  assert.ok(cellOf(screen, END).className.split(' ').includes('open'), '오늘은 테두리만');

  // 이번 6일에 503이 있으니 비교하지 않는다 — 결론은 방문 수와 그 이유.
  assert.equal(screen.text('heroConcl'), '최근 7일, AI 인용 봇이 6번 다녀갔어요');
  assert.match(screen.text('heroPrev'), /온전히 마감되지 않아 증감률을 만들지 않았어요/);
  // v0.5.4 분자 규칙 그대로: 응답 없는 지난 날은 도착으로 세지 않는다 — 옆 칸 5/6, 달력도 같은 규칙(미측정 1일 따로).
  assert.match(screen.text('heroSide'), /기록 도착[\s\S]*5\/6/);
  assert.match(screen.text('calCard'), /기록 도착 26일 · 일부 도착 0일 · 기록 없음 0일 · 미측정 1일\(일별 조회 실패\)/);
  assert.match(screen.text('calCard'), /최근 3일 연속 수신/, '연속 수신은 미측정 날에서 멈춘다');
});

test('화면 v0.6: 이번 6일·직전 6일이 모두 마감이면 결론 한 줄이 증감을 말하고, 근거 줄에 두 기간을 적는다', async () => {
  const route = (prevCite) => receiver({
    main: screenPeriod(CLOSED6),
    prev: previous(SSPAN, prevCite),
    cal: calendar(END, [...Array(21).fill('complete'), ...CLOSED6]),
    day: (d) => (d === END ? daily(d, 0, 0, 0) : daily(d, 1)),
  });
  const big = await openScreen({ config: screenConfig(), route: route(5) });
  assert.equal(big.text('heroConcl'), 'AI 인용 봇 방문이 직전 6일보다 20% 늘었어요');
  assert.ok(big.el('heroConcl').className.split(' ').includes('up'));
  assert.match(big.text('heroPrev'), /마감된 날끼리 비교 — .* 6건 · 직전 .* 5건/);
  const small = await openScreen({ config: screenConfig(), route: route(3) });
  assert.equal(small.text('heroConcl'), 'AI 인용 봇 방문이 직전 6일 3건에서 6건으로 늘었어요');
  assert.match(small.text('heroPrev'), /%는 만들지 않았어요/);
  // 스파크라인·작은 다중은 SVG 노드로 그려진다(문자열 마크업 없음).
  const spark = big.el('heroSpark').querySelectorAll('svg');
  assert.equal(spark.length, 1);
  assert.ok(spark[0].getAttribute('class').includes('cite'), '히어로 선은 파랑(인용)');
  assert.match(spark[0].getAttribute('aria-label'), /AI 인용, 최근 7일/);
  const tiles = big.el('botTiles').querySelectorAll('.tile');
  assert.equal(tiles.length, 2, 'OAI-SearchBot(인용)·GPTBot(학습)');
  assert.equal(big.el('groupTable').querySelectorAll('svg').length, 3, '목적 3종이 각자 선을 갖는다(합치지 않는다)');
});

test('화면 v0.6: 공개 읽기는 요청 1건 그대로 — 비교·달력·봇별 추이는 그리지 않는다고 말한다', async () => {
  const screen = await openScreen({
    config: screenConfig({ public_read: true }),
    route: receiver({ main: screenPeriod(CLOSED6, { fixed: true, cite: 2 }), day: () => null }),
  });
  assert.equal(screen.requests.length, 1, '공개 읽기는 추가 요청을 보내지 않는다');
  assert.equal(screen.text('heroConcl'), '최근 7일, AI 인용 봇이 2번 다녀갔어요');
  assert.match(screen.text('heroPrev'), /공개 읽기는 기간이 고정이라 직전 기간과 비교하지 않아요/);
  assert.match(screen.text('calCard'), /공개 읽기는 고정 7일 창/);
  assert.match(screen.text('botTiles'), /공개 읽기는 일별로 나뉘지 않아/);
  assert.equal(screen.el('heroSpark').hidden, true, '고정 창은 선을 그리지 않는다');
});

test('화면 v0.6: 조회가 실패로 바뀌면 결론·선·달력·봇별 칸도 비운다(직전 숫자가 남지 않는다)', async () => {
  let down = false;
  const ok = receiver({ main: screenPeriod(CLOSED6), prev: previous(SSPAN, 5), cal: calendar(END, Array(28).fill('complete')), day: (d) => daily(d, 1) });
  const screen = await openScreen({ config: screenConfig(), route: async (url) => (down ? { status: 500, body: {} } : ok(url)) });
  assert.ok(cells(screen).length > 0);
  down = true;
  fire(screen.el('refreshBtn'), 'click');
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && screen.el('errorPanel').hidden) await new Promise((r) => setTimeout(r, 5));
  assert.equal(screen.el('errorPanel').hidden, false);
  assert.equal(screen.text('heroConcl'), '');
  assert.equal(screen.el('heroSpark').childNodes.length, 0);
  assert.equal(screen.el('calCard').childNodes.length, 0);
  assert.equal(screen.el('botTiles').childNodes.length, 0);
  assert.equal(screen.el('calSection').hidden, true);
});

test('화면 v0.6 데모: 요청 0건, 연결 안내판은 접혀 있다가 버튼으로 열리고, 샘플 상황·언어 전환이 결론 문장을 바꾼다', async () => {
  const conf = JSON.parse(scriptBlock('bot-monitor-config', readFileSync(DEMO_PATH, 'utf8')));
  const screen = await openScreen({ config: conf, route: async () => { throw new Error('데모는 요청하지 않는다'); }, hash: '', wait: false });
  assert.equal(screen.requests.length, 0);
  assert.equal(screen.el('setupPanel').hidden, true, '데모 첫 화면은 숫자부터');
  assert.equal(screen.el('heroPanel').hidden, false);
  assert.equal(screen.el('calSection').hidden, false);
  fire(screen.el('connToggle'), 'click');
  assert.equal(screen.el('setupPanel').hidden, false, '연결 버튼으로 연다');
  fire(screen.el('connToggle'), 'click');
  assert.equal(screen.el('setupPanel').hidden, true);

  assert.equal(screen.el('sceneWrap').hidden, false, '샘플 화면에서만 상황 선택이 보인다');
  assert.match(screen.text('heroConcl'), /^샘플 · 최근 7일, AI 인용 봇이 5번 다녀갔어요$/);
  screen.el('sceneSelect').value = 'steady';
  fire(screen.el('sceneSelect'), 'change');
  assert.match(screen.text('heroConcl'), /^샘플 · AI 인용 봇 방문이 직전 6일보다 \d+% 늘었어요$/);
  screen.el('sceneSelect').value = 'firstweek';
  fire(screen.el('sceneSelect'), 'change');
  assert.match(screen.text('heroConcl'), /0건으로 단정하지 않아요/);
  assert.equal(screen.el('setupPanel').hidden, true, '상황을 바꿔도 안내판이 다시 열리지 않는다');

  fire(screen.el('langBtn'), 'click');
  assert.match(screen.text('heroConcl'), /^Sample · No AI citation visit confirmed yet/);
  assert.equal(/[가-힣]/.test(screen.text('heroConcl') + screen.text('heroPrev') + screen.text('calCard')), false, 'EN 화면에 한국어가 남지 않는다');
  assert.equal(screen.requests.length, 0);
});
