// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { demoFromTemplate, versionProblems, TEMPLATE_PATH, DEMO_PATH } from '../sync-demo.mjs';
import { createDom, fire, textOf } from './helpers/dom-shim.mjs';

const template = readFileSync(TEMPLATE_PATH, 'utf8');
const demo = readFileSync(DEMO_PATH, 'utf8');
const now = new Date('2026-12-31T17:20:00Z'); // KST 2027-01-01

function script(html, id) {
  const block = html.match(new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`));
  assert.ok(block, id);
  return block[1];
}

const sandbox = vm.createContext({ window: {}, URL });
vm.runInContext(script(template, 'bot-monitor-model'), sandbox);
const M = sandbox.window.BotMonitorModel;
const sample = (scenario = 'pulse', days = 7) => M.exploreSample({}, now, scenario, days);
const sum = (items) => items.reduce((a, b) => a + b, 0);

test('표본의 목적별 방문 수와 봇·신원별 합계는 기간을 바꿔도 같은 일별 기록에서 나온다', () => {
  const history = sample('pulse', 28);
  for (const scenario of ['pulse', 'gap', 'quiet']) {
    for (const days of [7, 14, 28]) {
      const model = sample(scenario, days);
      assert.equal(model.state, 'sample');
      assert.equal(model.trend.length, days);
      assert.equal(model.window.end, '2027-01-01');
      assert.equal(model.trend.at(-1).status, 'not_closed');
      if (scenario === 'pulse') assert.deepEqual(model.trend, history.trend.slice(-days));
      for (const group of model.groups) {
        const rows = model.trend.filter(d => !d.missing).map(d => d.series[group.id]);
        assert.equal(sum(rows.map(r => r.total)), group.total, group.id);
        assert.equal(sum(group.bots.map(b => b.visits)), group.total, group.id);
        assert.equal(sum(Object.values(group.counts)), group.total, group.id);
        for (const bot of group.bots) {
          assert.equal(sum(rows.map(r => r.by_bot[bot.id] || 0)), bot.visits, bot.id);
        }
        for (const { id } of M.VERIFICATIONS) {
          assert.equal(sum(rows.map(r => r[id])), group.counts[id], id);
        }
      }
    }
  }
  assert.deepEqual(Array.from(sample().trend, d => d.ai_citation), [24, 39, 28, 61, 44, 78, 56]);
  assert.ok(sample().headline.bots >= 6);
});

test('수집 공백과 목적별 0건은 구별하고, 오늘은 마감일에서 뺀다', () => {
  const gap = sample('gap');
  assert.deepEqual(Array.from(gap.trend, d => d.status),
    ['pre_install', 'complete', 'missing', 'receiver_alive', 'partial_missing', 'complete', 'not_closed']);
  assert.equal(gap.trend[2].ai_citation, null);
  assert.equal(gap.trend[2].series, null);
  assert.ok(gap.trend[4].ai_citation > 0);
  assert.equal(gap.trend[5].ai_citation, 0);
  assert.equal(M.dayLedger(gap).target, 5);
  assert.equal(M.deltaFor(gap, 'ai_citation'), null);
  const quiet = sample('quiet');
  assert.equal(quiet.headline.visits, 0);
  assert.ok(quiet.trend.slice(0, -1).every(d => d.status === 'complete' && d.search_engine > 0));
  assert.equal(quiet.reconcile.confirmedZero, false, '검색 기록이 있어 전체 사이트 0건은 아니다');
  assert.equal(M.deltaFor(quiet, 'ai_citation').percent, null);
});

test('동일한 길이의 인접 마감 기간만 비교하고, 오늘 방문은 증감에서 제외한다', () => {
  assert.deepEqual({ ...M.deltaFor(sample(), 'ai_citation') }, {
    current: 274, previous: 251, percent: 9, days: 6,
    start: '2026-12-26', end: '2026-12-31', prevStart: '2026-12-20', prevEnd: '2026-12-25',
  });
  for (const days of [7, 14, 28]) {
    const model = sample('pulse', days);
    for (const { id } of model.groups) {
      const delta = M.deltaFor(model, id);
      assert.equal(delta.days, days - 1);
      assert.equal(delta.current, sum(model.trend.slice(0, -1).map(d => d.series[id].total)));
      assert.equal(delta.previous, model.prior.summary[id].total);
    }
  }
});

test('시계열 중복·누락·미마감·공개 읽기일 때는 비교를 제공하지 않는다', () => {
  for (const invalidate of [
    m => { m.trend[1].date = m.trend[0].date; },
    m => { m.trend[1].missing = true; },
    m => { m.trend[1].series = null; },
    m => { m.trend[1].status = 'partial_missing'; },
    m => { m.prior.reconcile[1].date = m.prior.reconcile[0].date; },
    m => { m.prior.reconcile.pop(); },
    m => { m.prior.reconcile[0].status = 'receiver_alive'; },
    m => { m.prior.window.end = m.window.start; },
    m => { m.prior.window_closed = false; },
    m => { m.prior.window.fixed = true; },
    m => { m.window.fixed = true; },
    m => { m.config.publicRead = true; },
    m => { m.prior = null; },
  ]) {
    const model = sample();
    invalidate(model);
    assert.equal(M.deltaFor(model, 'ai_citation'), null, String(invalidate));
  }
});

test('작은 기준값·변동 없음·반올림 0%는 건수만 남기고 실제 감소는 부호를 지킨다', () => {
  const model = sample();
  for (const [previous, percent] of [[0, null], [9, null], [274, null], [275, null], [300, -9]]) {
    model.prior.summary.ai_citation.total = previous;
    const delta = M.deltaFor(model, 'ai_citation');
    assert.equal(delta.current, 274);
    assert.equal(delta.previous, previous);
    assert.equal(delta.percent, percent);
  }
});

test('공개 데모는 템플릿에서 생성한 HTML과 일치한다', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(template.includes('<meta name="application-name" content="AI Bot Logger v' + version + '">'));
  assert.ok(template.includes('>AI Bot Logger v' + version + '</p>'));
  // v0.8.0: 미니앱 버전 표기 세 곳이 루트 package.json 과 같다(0.7.0 유물 방지)
  const root = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;
  assert.deepEqual(versionProblems(template, { version }, root), []);
  assert.equal(versionProblems(template.replace(/AI Bot Logger v[\d.]+</, 'AI Bot Logger v0.7.0<'), { version }, root).length, 1);
  assert.ok(demo === demoFromTemplate(template), 'node sync-demo.mjs 로 데모를 갱신하세요');
  assert.equal(JSON.parse(script(demo, 'bot-monitor-config')).demo_mode, true);
});

test('데모에서 시나리오·기간·목적을 바꾸면 차트와 방문 수가 바뀌며 토큰이나 네트워크를 쓰지 않는다', async () => {
  const requests = [];
  const token = 'demo-fragment-test';
  const dom = createDom({ lang: 'ko', hash: '#token=' + token, crypto: webcrypto,
    fetch: async url => { requests.push(String(url)); throw new Error('unexpected demo request'); } });
  const el = id => dom.document.getElementById(id);
  const { location, history } = dom.sandbox;
  history.replaceState = (_state, _title, url) => { location.hash = new URL(url, location.href).hash; };
  el('bot-monitor-config').textContent = script(demo, 'bot-monitor-config');
  const context = vm.createContext(dom.sandbox);
  for (const id of ['bot-monitor-model', 'bot-monitor-ui']) {
    vm.runInContext(script(demo, id), context, { filename: id + '.js' });
  }
  const select = value => {
    el('sceneSelect').value = value;
    fire(el('sceneSelect'), 'change');
  };
  const visits = () => {
    const value = textOf(el('heroVisits')).replaceAll(',', '');
    assert.match(value, /^\d+$/);
    return Number(value);
  };
  const checkPurpose = (id, model) => {
    const button = el('groupTable').querySelector(`[data-purpose="${id}"]`);
    assert.ok(button, id);
    fire(button);
    const group = model.groups.find(g => g.id === id);
    assert.equal(visits(), group.total);
    const bots = el('botList').querySelectorAll('[data-bot]');
    assert.ok(bots.length > 0);
    assert.ok(bots.every(b => group.bots.some(row => row.id === b.getAttribute('data-bot'))));
  };
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(location.hash, '');
  assert.equal(el('trendCard').querySelectorAll('.day').length, 7);
  for (const scenario of ['gap', 'quiet', 'pulse']) {
    select(scenario);
    assert.equal(visits(), sample(scenario).headline.visits, scenario);
  }
  const period = el('periods').querySelector('[data-period="28"]');
  assert.ok(period);
  fire(period);
  assert.equal(el('trendCard').querySelectorAll('.day').length, 28);
  assert.equal(el('calendar').querySelectorAll('.cell').length, 28);
  const model = sample('pulse', 28);
  checkPurpose('training', model);
  checkPurpose('search_engine', model);
  checkPurpose('ai_citation', model);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, []);
  assert.ok(!textOf(dom.document.body).includes(token));
  for (const storage of [dom.localStorage, dom.sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      assert.ok(!key.includes(token) && !storage.getItem(key).includes(token));
    }
  }
});

function interactiveDemo() {
  const dom = createDom({ lang: 'ko', crypto: webcrypto });
  const el = id => dom.document.getElementById(id);
  el('bot-monitor-config').textContent = script(demo, 'bot-monitor-config');
  const context = vm.createContext(dom.sandbox);
  for (const id of ['bot-monitor-model', 'bot-monitor-ui']) {
    vm.runInContext(script(demo, id), context, { filename: id + '.js' });
  }
  return el;
}

test('날짜 포커스는 같은 날 달력과 봇별 값만 강조하고, 해제하면 선택한 기간으로 복원한다', () => {
  const el = interactiveDemo();
  const day = el('trendCard').querySelector('.day');
  const date = day.getAttribute('data-date');
  const cell = el('calendar').querySelector('[data-date="' + date + '"]');
  const bot = el('botList').querySelector('[data-bot="oai_searchbot"]');
  const value = () => Number(textOf(bot.querySelector('b')));
  const before = value();
  fire(day, 'focus');
  assert.ok(cell.classList.contains('linked'));
  assert.equal(value(), sample().trend[0].series.ai_citation.by_bot.oai_searchbot);
  assert.equal(textOf(el('heroVisits')), '330');
  fire(day, 'blur');
  assert.ok(!cell.classList.contains('linked'));
  assert.equal(value(), before);
  fire(day);
  assert.match(textOf(el('inspector')), /AI 인용 신원 — 확인됨/);
  const checked = sample().trend[0].series.ai_citation.verified_bot;
  assert.ok(textOf(el('inspector')).includes('확인됨 ' + checked + ' ·'));
});

test('수집 공백 예시는 설치 전·503·마감 0·오늘을 시각적으로 구분하고 증감률을 숨긴다', () => {
  const el = interactiveDemo();
  el('sceneSelect').value = 'gap';
  fire(el('sceneSelect'), 'change');
  const cells = el('calendar').querySelectorAll('.cell').slice(-7);
  assert.ok(cells[0].classList.contains('pre'));
  assert.ok(cells[2].classList.contains('void'));
  assert.ok(cells[5].classList.contains('level0'));
  assert.ok(cells[6].classList.contains('pending'));
  assert.equal(el('heroPrev').hidden, true);
  fire(cells[2]);
  assert.match(textOf(el('inspector')), /AI 인용 미측정/);
  fire(cells[5]);
  assert.match(textOf(el('inspector')), /AI 인용 0건/);
  assert.doesNotMatch(textOf(el('inspector')), /AI 인용 미측정/);
});

test('판정 범위 검색은 등록 종수·검증 가능 종수·고유 피드 수를 방문 종수와 구분한다', () => {
  const el = interactiveDemo();
  fire(el('registryBtn'));
  const panel = el('inspector');
  assert.equal(panel.querySelectorAll('.catalogRow').length, M.REGISTRY_STATS.total);
  assert.match(textOf(panel), /25종 중 11종은 공식 IP 피드 8개/);
  const search = panel.querySelector('input');
  search.value = 'OAI-SearchBot';
  fire(search, 'input');
  assert.equal(panel.querySelectorAll('.catalogRow').length, 1);
  assert.match(textOf(panel), /openai-searchbot/);
});
