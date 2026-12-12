// SPDX-License-Identifier: MIT
// 화면 실실행 회귀 시험 — bot-monitor.html의 실제 <script id="bot-monitor-ui">를 경량 DOM 대역에서 돌려
// 화면이 스스로 그린 글자를 읽는다. node --test test/bot-monitor-dom.test.mjs
//
// 왜 화면을 실제로 돌리는가: 모델 함수만 부르는 시험은 세 번 통과했는데 화면에서 결함이 나왔다
// (2026-12-12 Codex 21 · Claude 22 — §19 해제 조건 4). 차트 막대·영수증 카드·복사 칸은 화면 스크립트가
// 모델 값을 받아 스스로 만드는 노드라, 모델 시험으로는 그 글자가 실제로 맞는지 알 수 없다.
//
// 시나리오의 날짜는 시험을 도는 '오늘(KST)'을 기준으로 만든다 — 날짜가 지나도 같은 뜻이 유지된다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

import { createDom, textOf, fire } from './helpers/dom-shim.mjs';

const HTML = readFileSync(new URL('../bot-monitor.html', import.meta.url), 'utf8');

function scriptBlock(id) {
  const re = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`);
  const m = re.exec(HTML);
  assert.ok(m, `${id} 스크립트 블록이 있어야 한다`);
  return m[1];
}

const MODEL_SRC = scriptBlock('bot-monitor-model');
const UI_SRC = scriptBlock('bot-monitor-ui');

/** 오늘(KST) — 화면은 실행 시각으로 오늘을 정한다. */
function kstToday(now = new Date()) {
  const t = new Date(now.getTime() + 9 * 3600000);
  return t.toISOString().slice(0, 10);
}

/** 모델의 lastDates와 같은 계산(시험 픽스처용). */
function lastDates(endYmd, n) {
  const base = Date.parse(`${endYmd}T00:00:00.000Z`);
  const out = [];
  for (let i = n - 1; i >= 0; i -= 1) out.push(new Date(base - i * 86400000).toISOString().slice(0, 10));
  return out;
}

const END = kstToday();
const DATES = lastDates(END, 7); // [0..5] 지난 6일 · [6] 오늘

/** 목적 3종 방문 수가 0인 일별 응답(마감된 0건 날). */
function zeroDaily(date) {
  return {
    schema_version: '1.0',
    window: { days: 1, start: date, end: date, timezone: 'Asia/Seoul' },
    summary: {
      ai_citation: { total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      training: { total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      search_engine: { total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
    },
  };
}

/** 방문이 있는 일별 응답. */
function visitDaily(date) {
  const body = zeroDaily(date);
  body.summary.ai_citation = { total: 1, verified_bot: 1, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { oai_searchbot: 1 } };
  body.summary.training = { total: 2, verified_bot: 2, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { gptbot: 2 } };
  body.summary.search_engine = { total: 3, verified_bot: 3, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { googlebot: 3 } };
  return body;
}

function reconcileRows(statuses) {
  return statuses.map((status, i) => ({ date: DATES[i], status, reason: '', coverage: 'full', stale_rejected_lines: 0, rate_limited_lines: 0 }));
}

function periodBody({ rows, days, fixed = false, extra = {} }) {
  return Object.assign({
    schema_version: '1.0',
    site: 'example-com',
    generated_at: new Date().toISOString(),
    window: { days: 7, start: DATES[0], end: END, timezone: 'Asia/Seoul', fixed },
    purpose_separation: { sum_across_purposes: false, headline: 'ai_citation', rule: 'x' },
    summary: {
      ai_citation: { total: 1, verified_bot: 1, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { oai_searchbot: 1 } },
      training: { total: 2, verified_bot: 2, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { gptbot: 2 } },
      search_engine: { total: 3, verified_bot: 3, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: { googlebot: 3 } },
    },
    feed_status: 'fresh',
    feeds: [],
    reconcile_status: 'complete',
    window_closed: false,
    confirmed_zero: false,
    confirmed_zero_reason: '',
    reconcile_days: days,
    reconcile: rows,
  }, extra);
}

/**
 * 화면 하나를 실제로 띄운다 — index.html이 하는 순서 그대로(설정 JSON → 모델 스크립트 → 화면 스크립트).
 * fetch는 이 시험 안의 가짜 수신기다(외부 요청 0).
 */
async function openScreen({ config, route, mobile = false }) {
  const requests = [];
  const dom = createDom({
    lang: 'ko',
    hash: config.public_read ? '' : '#token=screen-test-token',
    crypto: webcrypto,
    fetch: async (url) => {
      const target = String(url);
      requests.push(target);
      const reply = await route(target);
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body };
    },
  });
  if (mobile) {
    // 화면 분기만 모의한다. 실제 레이아웃·색상은 브라우저에서 별도로 측정한다.
    dom.sandbox.innerWidth = 390;
    dom.sandbox.innerHeight = 844;
    dom.sandbox.matchMedia = media => ({
      media,
      matches: ['(max-width: 650px)', '(prefers-color-scheme: dark)'].includes(media),
      addEventListener() {},
    });
  }
  const { location, history } = dom.sandbox;
  history.replaceState = (_state, _title, url) => { location.hash = new URL(url, location.href).hash; };
  dom.document.getElementById('bot-monitor-config').textContent = JSON.stringify(config);

  const context = vm.createContext(dom.sandbox);
  vm.runInContext(MODEL_SRC, context, { filename: 'bot-monitor-model.js' });
  vm.runInContext(UI_SRC, context, { filename: 'bot-monitor-ui.js' });

  const screen = {
    document: dom.document,
    location,
    requests,
    el: (id) => dom.document.getElementById(id),
    text: (id) => textOf(dom.document.getElementById(id)),
    badge: () => dom.document.getElementById('stateBadgeText').textContent,
    days: () => dom.document.getElementById('trendCard').querySelectorAll('.day'),
    day: (date) => dom.document.getElementById('trendCard').querySelectorAll('.day').find((n) => n.getAttribute('data-date') === date) || null,
    copyText: () => dom.document.getElementById('receiptCard').querySelectorAll('textarea').map((n) => n.value).join('\n'),
  };

  // load()는 비동기다 — 화면이 실측 배지로 바뀔 때까지 기다린다(기다리지 않으면 샘플 화면을 읽는다).
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (/실측/.test(screen.badge())) return screen;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`화면이 실측으로 바뀌지 않았다(배지: ${screen.badge()}, 요청 ${requests.length}건)`);
}

function screenConfig({ publicRead }) {
    return {
    site_name: 'Example',
    site_slug: 'example-com',
    api_base_url: 'https://receiver.test',
    window_days: 7,
    public_read: publicRead,
    lang: 'ko',
  };
}

/** 수신기 한 대 — 7일 응답 1회 + (토큰 조회면) 일별 응답 7회. */
function receiver({ period, daily, origin = 'https://receiver.test' }) {
  return async (url) => {
    const u = new URL(url);
    assert.equal(u.origin, origin, '요청은 설정한 수신기로만 나간다');
    assert.equal(u.pathname, '/v1/sites/example-com/bot-activity');
    const days = u.searchParams.get('days');
    const date = u.searchParams.get('date');
    if (date) {
      const body = daily(date);
      return body ? { status: 200, body } : { status: 503, body: { error: 'unavailable' } };
    }
    return { status: 200, body: period };
  };
}

// 지난 7일 중 첫 6일은 개별 조회 실패, 마지막 날은 부분 수신이다.
// 기간 합계와 마지막 하루의 관측값을 다르게 둬서 두 숫자를 뒤바꾸면 바로 검출한다.
async function mobileScreen() {
  const dates = lastDates(DATES[5], 7);
  const end = dates.at(-1);
  const config = { ...screenConfig({ publicRead: false }),
    site_name: '벨녹', api_base_url: 'https://mobile-mock-logger-testsite.invalid' };
  const summary = (ai, excluded) => ({
    ai_citation: { total: ai, not_checked: ai, by_bot: { oai_searchbot: ai } },
    training: { total: 10, not_checked: 10, by_bot: { gptbot: 10 } },
    search_engine: { total: 0, by_bot: {} },
    excluded: { total: excluded, not_checked: excluded, by_bot: { ads_naver: excluded } },
    unknown: { total: 0, by_bot: {} },
  });
  const period = periodBody({
    rows: [{ date: end, status: 'partial_missing' }],
    days: { target: 7, partial_missing: 1 },
    extra: {
      window: { start: dates[0], end, days: 7, timezone: 'Asia/Seoul' },
      summary: summary(8, 287), reconcile_status: 'partial_missing',
    },
  });
  const daily = date => date === end ? { ...zeroDaily(date), summary: summary(5, 158) } : null;
  const screen = await openScreen({ config, mobile: true, route: receiver({ period, daily, origin: config.api_base_url }) });
  assert.deepEqual(screen.requests.map(url => new URL(url).searchParams.get('date')), [null, ...dates]);
  assert.ok(screen.requests.every(url => new URL(url).origin === config.api_base_url));
  return screen;
}

test('모바일 실측 · 18건 안내는 한 번만 표시하고 집계 제외 그룹과 선택 목적을 구별한다', async () => {
  const s = await mobileScreen();
  assert.equal(s.location.hash, '');
  assert.equal(s.text('heroVisits'), '8');
  assert.equal(s.text('measureScope'), '조회 기간 합계');
  assert.match(s.text('heroSide'), /기록 도착 1\/7 · 미측정 6일/);
  assert.equal(s.el('banner').hidden, true);
  assert.equal(s.el('idChip').hidden, false);
  assert.match(s.text('idChipText'), /전체 신원 미확인 18건/);
  assert.match(s.copyText(), /신원 미확인 18건/);
  const toggle = s.el('identityToggle');
  assert.equal(s.text('identityAction'), '자세히');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(s.el('identityDetail').hidden, true);
  fire(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(s.text('identityAction'), '접기');
  assert.equal(s.el('identityDetail').hidden, false);
  assert.match(s.text('identityDetail'), /집계 제외/);
  fire(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(s.el('identityDetail').hidden, true);
  fire(s.el('groupTable').querySelector('[data-purpose="excluded"]'));
  assert.equal(s.text('heroVisits'), '287');
  assert.match(s.text('idChipText'), /전체 신원 미확인 18건/);
  fire(s.days().at(-1));
  assert.match(s.text('inspector'), /해당 날짜 관측값 · 미마감/);
  assert.match(s.text('inspector'), /158건/);
});

test('모바일 실측 · 도구를 닫으면 포커스가 돌아오고 28일 조회와 판정 범위가 중복되지 않는다', async () => {
  const s = await mobileScreen();
  const btn = s.el('toolsBtn');
  assert.equal(s.el('toolsPanel').hidden, true);
  assert.equal(btn.hidden, false);
  fire(btn);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(s.el('toolsPanel').hidden, false);
  assert.match(s.text('modeLiveBtn'), /mobile-mock-logger-testsite\.invalid/);
  s.el('langBtn').focus();
  s.el('sourceBar').dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(s.el('toolsPanel').hidden, true);
  assert.ok(s.document.activeElement === btn);
  assert.equal(s.el('periods').hidden, false);
  assert.ok(s.el('periods').querySelector('[data-period="28"]'));
  assert.doesNotMatch(s.text('calLegend'), /4주 조회/);
  assert.doesNotMatch(HTML, /id="compactRegistry"/);
  assert.match(s.text('registryBtn'), /25종.*11종/);
});

test('모바일 실측 · 언어와 샘플을 바꿔도 추가 요청 없이 도구를 닫고 기존 실측 안내를 정리한다', async () => {
  const s = await mobileScreen();
  const btn = s.el('toolsBtn');
  fire(btn);
  fire(s.el('langBtn'));
  assert.equal(s.el('toolsPanel').hidden, true);
  assert.ok(s.document.activeElement === btn);
  assert.equal(s.text('measureScope'), 'Period total');
  assert.equal(s.text('heroVisits'), '8');
  assert.match(s.text('idChipText'), /18/);
  assert.equal(s.el('banner').hidden, true);
  fire(btn);
  fire(s.el('modeSampleBtn'));
  assert.equal(s.el('toolsPanel').hidden, true);
  assert.ok(s.document.activeElement === btn);
  assert.equal(s.el('idChip').hidden, true);
  assert.equal(s.el('heroFlag').hidden, false);
  assert.equal(s.requests.length, 8);
});

test('모바일 실측 · 6일 미측정과 1일 부분 수신이 차트·달력·범례·상세에서 일치한다', async () => {
  const s = await mobileScreen();
  const cells = s.el('calendar').querySelectorAll('.cell');
  assert.equal(cells.length, 7);
  assert.equal(s.days().length, 7);
  assert.equal(s.el('trendCard').querySelector('.curve').querySelectorAll('path').length, 0,
    '관측점이 하나이면 결측일에 선이나 면을 그리지 않는다');
  for (const cell of cells.slice(0, 6)) {
    const day = s.day(cell.getAttribute('data-date'));
    assert.ok(day.querySelector('i.void'));
    assert.ok(cell.classList.contains('void'));
    assert.equal(textOf(cell.querySelector('b')), '—');
    assert.match(cell.getAttribute('aria-label'), /미측정/);
    assert.match(day.getAttribute('aria-label'), /미측정/);
  }
  fire(cells[0]);
  assert.match(s.text('inspector'), /AI 인용 미측정/);
  const last = cells.at(-1);
  assert.ok(last.classList.contains('pending'));
  assert.ok(s.days().at(-1).querySelector('i.pending'));
  assert.equal(textOf(last.querySelector('b')), '5');
  fire(last);
  assert.match(s.text('inspector'), /AI 인용 5건/);
  assert.match(s.text('inspector'), /AI 인용 신원 — 확인됨 0 · 신원 미확인 5 · 확인 불가 0 · 대역 밖 0/);
  assert.match(s.text('inspector'), /해당 날짜 관측값 · 미마감/);
  assert.match(s.text('calLegend'), /미측정/);
  assert.match(s.text('calLegend'), /미마감|부분/);
  assert.doesNotMatch(s.text('calLegend'), /설치 전|마감 0건/);

  // 같은 날 다른 목적에는 관측값이 없다. 부분 수신인 동안 확정 0을 만들지 않는다.
  fire(s.el('groupTable').querySelector('[data-purpose="search_engine"]'));
  const partial = s.el('calendar').querySelectorAll('.cell').at(-1);
  assert.ok(partial.classList.contains('pending'));
  assert.equal(textOf(partial.querySelector('b')), '—');
  assert.ok(s.days().at(-1).querySelector('i.unclosed'));
  fire(partial);
  assert.doesNotMatch(s.text('inspector'), /전통 검색\s*0건/);
  assert.doesNotMatch(s.text('calLegend'), /마감 0건/);
});

// ─────────────────────────────────────────────────────────────
// (가) 응답 없는(503) 날의 상세는 '0건'이 아니라 '미측정'
// ─────────────────────────────────────────────────────────────
test('화면 실실행: 503 날짜를 누르면 목적 3종·신원이 모두 ‘미측정’, 실제 0건 마감일은 ‘0건’', async () => {
  const failed = DATES[0];
  const closedZero = DATES[1];
  const period = periodBody({
    rows: reconcileRows(['complete', 'complete', 'complete', 'complete', 'complete', 'complete', 'not_closed']),
    days: { complete: 6, receiver_alive: 0, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const daily = (date) => {
    if (date === failed) return null;      // 12-06 상당: 일별 조회 503
    if (date === END) return null;         // 오늘: 열린 날은 판정 대상이 아니다
    return zeroDaily(date);
  };
  const screen = await openScreen({ config: screenConfig({ publicRead: false }), route: receiver({ period, daily }) });

  const failedDay = screen.day(failed);
  assert.ok(failedDay, '503 날짜도 차트에 있어야 한다(숨기지 않는다)');
  const closedCell = screen.el('calendar').querySelector('[data-date="' + closedZero + '"]');
  assert.ok(closedCell.classList.contains('level0'));
  assert.equal(textOf(closedCell.querySelector('b')), '0');
  assert.match(screen.text('calLegend'), /마감 0건/);
  assert.equal(screen.el('idChip').hidden, true, '신원 미확인 0건에는 안내가 없다');
  fire(failedDay, 'click');

  const detail = textOf(screen.el('trendCard'));
  assert.match(detail, /수집 — 응답 없음/, '503 날짜 상세의 수집 칸은 응답 없음');
  assert.match(detail, /AI 인용 미측정 · 학습용 미측정 · 전통 검색 미측정/, '503 날짜의 목적 3종은 미측정');
  assert.match(detail, /신원 — 미측정/, '503 날짜의 신원 칸도 미측정');
  assert.equal(/AI 인용 0건/.test(detail), false, '응답 없는 날을 0건으로 적지 않는다');

  // 같은 화면의 실제 0건 마감일 — 두 날이 같은 글자로 보이면 안 된다.
  fire(screen.day(closedZero), 'click');
  const closedDetail = textOf(screen.el('trendCard'));
  assert.match(closedDetail, /AI 인용 0건 · 학습용 0건 · 전통 검색 0건/, '마감된 0건 날은 0건으로 적는다');
  assert.equal(/미측정/.test(closedDetail.split('수집 —')[1] || ''), false, '마감일 상세에는 미측정이 없다');
});

// ─────────────────────────────────────────────────────────────
// (나) 오늘 일별 조회만 503 — 지난 6일 마감이면 화면 네 곳 모두 6/6
// ─────────────────────────────────────────────────────────────
test('화면 실실행: 오늘 일별 조회만 503이면 옆 칸·차트 주석·영수증 카드·복사 칸이 모두 6/6', async () => {
  const period = periodBody({
    rows: reconcileRows(['complete', 'complete', 'complete', 'complete', 'complete', 'complete', 'not_closed']),
    days: { complete: 6, receiver_alive: 0, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const daily = (date) => (date === END ? null : visitDaily(date));
  const screen = await openScreen({ config: screenConfig({ publicRead: false }), route: receiver({ period, daily }) });

  assert.match(screen.text('heroSide'), /기록 도착[\s\S]*6\/6/, '옆 칸 6/6');
  assert.match(screen.text('trendCard'), /기록 도착 6\/6일/, '차트 주석 6/6');
  assert.match(screen.text('receiptCard'), /기록 도착[\s\S]*6\/6/, '영수증 카드 6/6');
  assert.match(screen.copyText(), /기록 도착: 6\/6/, '복사 칸 6/6');
  assert.match(screen.text('trendCard'), /오늘 일별 조회: 응답 없음|오늘 일별 조회/, '오늘 실패는 따로 한 줄');
  assert.equal(/기록 도착[^\n]*[0-5]\/6/.test(textOf(screen.el('heroSide'))), false, '5/6으로 떨어지지 않는다');
});

// ─────────────────────────────────────────────────────────────
// L1 공개 읽기 · 빈 D1 — 수집 근거가 없으면 0/6 (Codex 21 재현)
// ─────────────────────────────────────────────────────────────
test('화면 실실행: L1 공개 읽기 · 빈 D1(크론 0·방문 0)은 0/6', async () => {
  const period = periodBody({
    rows: [],
    fixed: true,
    days: { complete: 0, receiver_alive: 0, partial_missing: 0, not_closed: 7, target: 6 },
  });
  const screen = await openScreen({ config: screenConfig({ publicRead: true }), route: receiver({ period, daily: () => null }) });

  assert.equal(screen.requests.length, 1, '공개 읽기는 일별 요청을 보내지 않는다');
  assert.match(screen.text('heroSide'), /기록 도착[\s\S]*0\/6/, '옆 칸 0/6');
  assert.match(screen.text('receiptCard'), /기록 도착[\s\S]*0\/6/, '영수증 카드 0/6');
  assert.match(screen.copyText(), /기록 도착: 0\/6/, '복사 칸 0/6');
  assert.equal(/6\/6/.test(screen.copyText()), false, '수집 근거 없는 창을 6/6이라 적지 않는다');
});

// ─────────────────────────────────────────────────────────────
// L2 공개 읽기 · 설치 이틀째 — 수집 근거가 있는 두 날만 2/6
// ─────────────────────────────────────────────────────────────
test('화면 실실행: L2 공개 읽기 · 설치 이틀째(방문은 마지막 두 날)는 2/6', async () => {
  // 설치 전 나흘은 수신기 하트비트가 없다(not_closed), 방문이 있는 마지막 두 날만 마감(complete).
  const period = periodBody({
    rows: [],
    fixed: true,
    days: { complete: 2, receiver_alive: 0, partial_missing: 0, not_closed: 5, target: 6 },
  });
  const screen = await openScreen({ config: screenConfig({ publicRead: true }), route: receiver({ period, daily: () => null }) });

  assert.match(screen.text('heroSide'), /기록 도착[\s\S]*2\/6/, '옆 칸 2/6');
  assert.match(screen.text('receiptCard'), /기록 도착[\s\S]*2\/6/, '영수증 카드 2/6');
  assert.match(screen.copyText(), /기록 도착: 2\/6/, '복사 칸 2/6 — 6/6이 아니다');
  assert.equal(/6\/6/.test(screen.copyText()), false, '설치 첫 주를 6/6이라 적지 않는다');
});

// ─────────────────────────────────────────────────────────────
// L3·L6 같은 수신기 기록은 공개 읽기와 토큰 조회에서 같은 2/6
// ─────────────────────────────────────────────────────────────
test('화면 실실행: L3(공개)·L6(토큰) 같은 기록이 모드에 따라 다른 수가 되지 않는다 — 모두 2/6', async () => {
  const fixed = periodBody({
    rows: [],
    fixed: true,
    days: { complete: 2, receiver_alive: 4, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const publicScreen = await openScreen({ config: screenConfig({ publicRead: true }), route: receiver({ period: fixed, daily: () => null }) });

  const tokenPeriod = periodBody({
    rows: reconcileRows(['receiver_alive', 'receiver_alive', 'receiver_alive', 'receiver_alive', 'complete', 'complete', 'not_closed']),
    days: { complete: 2, receiver_alive: 4, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const daily = (date) => (date === END ? null : zeroDaily(date));
  const tokenScreen = await openScreen({ config: screenConfig({ publicRead: false }), route: receiver({ period: tokenPeriod, daily }) });

  for (const [label, screen] of [['공개', publicScreen], ['토큰', tokenScreen]]) {
    assert.match(screen.text('heroSide'), /기록 도착[\s\S]*2\/6/, `${label} 읽기 옆 칸 2/6`);
    assert.match(screen.copyText(), /기록 도착: 2\/6/, `${label} 읽기 복사 칸 2/6`);
  }
  assert.match(tokenScreen.text('trendCard'), /기록 도착 2\/6일/, '토큰 조회 차트 주석 2/6');
});

// ─────────────────────────────────────────────────────────────
// L4·L5 토큰 조회 · 설치 이틀째 — '기록 도착 2/6'과 '수신 기록 없음 4'가 한 장에서 맞는다
// ─────────────────────────────────────────────────────────────
test('화면 실실행: L4·L5 토큰 조회 · 설치 이틀째는 2/6이고 수신 기록 없음 4와 모순되지 않는다', async () => {
  // 설치 전 나흘: 일별 응답은 200이지만 그날 수집 증거가 없다(지난 not_closed = 수신 기록 없음).
  const period = periodBody({
    rows: reconcileRows(['not_closed', 'not_closed', 'not_closed', 'not_closed', 'complete', 'complete', 'not_closed']),
    days: { complete: 2, receiver_alive: 0, partial_missing: 0, not_closed: 5, target: 6 },
  });
  const daily = (date) => (date === END ? null : zeroDaily(date));
  const screen = await openScreen({ config: screenConfig({ publicRead: false }), route: receiver({ period, daily }) });

  const hero = screen.text('heroSide');
  const copy = screen.copyText();
  assert.match(hero, /기록 도착[\s\S]*2\/6/, '옆 칸 2/6');
  assert.match(screen.text('trendCard'), /기록 도착 2\/6일/, '차트 주석 2/6');
  assert.match(screen.text('receiptCard'), /기록 도착[\s\S]*2\/6/, '영수증 카드 2/6');
  assert.match(copy, /기록 도착: 2\/6/, '복사 칸 2/6');

  // 한 장 안에서 6/6과 '수신 기록 없음 4'가 같이 적히지 않는다.
  assert.equal(/기록 도착: 6\/6/.test(copy), false, '복사 칸이 6/6을 적지 않는다');
  assert.match(copy, /수신 기록 없음\(설치 전·수신기 정지\): 4/, '수신 기록 없음 4일을 그대로 적는다');
  assert.match(hero, /2\/6/, '옆 칸과 복사 칸의 분자가 같은 식에서 나온다');

  // 그 나흘의 막대 상세도 '수신 기록 없음'으로 읽힌다 — 화면 안에서 말이 맞는다.
  fire(screen.day(DATES[0]), 'click');
  assert.match(textOf(screen.el('trendCard')), /수신 기록 없음/, '설치 전 날의 상세는 수신 기록 없음');
});
