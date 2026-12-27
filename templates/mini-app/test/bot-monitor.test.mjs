// SPDX-License-Identifier: MIT
// 모니터링 미니앱 템플릿 시험 — node --test test/bot-monitor.test.mjs
// 외부 의존 0 (jsdom 없음), 네트워크 0. 수신기 코드로 '진짜' schema_version 1.0 응답을 만들어
// 템플릿의 계산부(bot-monitor-model)에 그대로 먹인다 — 수신기 계약이 바뀌면 이 시험이 먼저 깨진다.
//
// 세 갈래로 본다.
//   A. 정적 — 외부 요청 0건·XSS 싱크 없음·플레이스홀더·반응형
//   B. 모델 — 실제 수신기 응답 → 요약/봇/추이/영수증 (목적 합산 금지 포함)
//   C. 경계 — 미연결(샘플)·스키마 불일치·HTTP 코드 매핑·적대 문자열

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { createApp } from '../../cloudflare-receiver/src/app.mjs';
import { createMemoryD1 } from '../../cloudflare-receiver/test/helpers/memory-d1.mjs';
import * as receiverStore from '../../cloudflare-receiver/src/store.mjs';
import { kstDate, addDaysYmd } from '../../cloudflare-receiver/src/time.mjs';
import { SQL } from '../../cloudflare-receiver/src/sql.mjs';

const TEMPLATE = new URL('../bot-monitor.html', import.meta.url);
const HTML = readFileSync(TEMPLATE, 'utf8');

const SECRET = 'ingest-secret-for-tests';
const TOKEN = 'read-token-for-tests';
const NOW = new Date('2026-12-10T03:00:00.000Z'); // 2026-12-10 12:00 KST
const TODAY = kstDate(NOW);

/** <script id="..."> 블록의 코드만 뽑는다. */
function scriptBlock(id) {
  const re = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`);
  const m = re.exec(HTML);
  assert.ok(m, `${id} 스크립트 블록이 있어야 한다`);
  return m[1];
}

/** 브라우저처럼 window·URL이 있는 샌드박스에서 모델 스크립트를 실행한다. */
function loadModel() {
  const sandbox = { console, URL };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(scriptBlock('bot-monitor-model'), sandbox, { filename: 'bot-monitor-model.js' });
  assert.ok(sandbox.window.BotMonitorModel, 'window.BotMonitorModel이 노출되어야 한다');
  return sandbox.window.BotMonitorModel;
}

const M = loadModel();

// ─────────────────────────────────────────────────────────────
// 수신기 픽스처 — 진짜 앱으로 이벤트를 넣고 진짜 응답을 받는다
// ─────────────────────────────────────────────────────────────
// 수신기 시험과 같은 오프라인 픽스처(2026-12-10에 받아 둔 실제 IP 대역 응답)
const RECEIVER_FIXTURES = {
  'openai.com/gptbot.json': 'openai-gptbot.json',
  'openai.com/searchbot.json': 'openai-searchbot.json',
  'openai.com/chatgpt-user.json': 'openai-chatgpt-user.json',
  'perplexity.ai/perplexitybot.json': 'perplexity-perplexitybot.json',
  'perplexity.ai/perplexity-user.json': 'perplexity-perplexity-user.json',
  'common-crawlers.json': 'google-common-crawlers.json',
  'bingbot.json': 'bing-bingbot.json',
  'naverbot.json': 'naver-yeti.json',
};

function receiverFixtureFile(name) {
  return readFileSync(new URL(`../../cloudflare-receiver/test/fixtures/${name}`, import.meta.url), 'utf8');
}

function fixtureFetch() {
  return async (url) => {
    const target = String(url);
    for (const [needle, file] of Object.entries(RECEIVER_FIXTURES)) {
      if (target.includes(needle)) return new Response(receiverFixtureFile(file), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

function makeEnv() {
  return { DB: createMemoryD1(), INGEST_SECRET: SECRET, READ_API_TOKEN: TOKEN, RATE_SALT: 'salt-for-tests' };
}

function event(overrides = {}) {
  return {
    schema: 'velnoc.bot_event.v1',
    ts: new Date(NOW.getTime() - 60_000).toISOString(),
    host: 'velnoc.com',
    ua: 'GPTBot/1.2',
    ip: '20.171.206.14',
    ...overrides,
  };
}

async function ingest(app, env, body) {
  return app.fetch(
    new Request('https://logger.example.com/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': SECRET },
      body: JSON.stringify(body),
    }),
    env,
  );
}

/** 실제 수신기가 만든 schema_version 1.0 응답 + 일별 응답 7개 */
async function receiverFixture() {
  const env = makeEnv();
  const app = createApp({ now: () => NOW, fetchImpl: fixtureFetch() });
  await app.scheduled({}, env); // IP 피드 적재 (검증 가능 상태)

  // 인용용 3 · 학습용 2 · 전통검색 1 · 미등록 1
  await ingest(app, env, event({ ua: 'OAI-SearchBot/1.0', ip: '104.210.140.130' }));
  await ingest(app, env, event({ ua: 'OAI-SearchBot/1.0', ip: '104.210.140.131' }));
  await ingest(app, env, event({ ua: 'PerplexityBot/1.0', ip: '104.18.0.1' }));
  await ingest(app, env, event({ ua: 'GPTBot/1.2' }));
  await ingest(app, env, event({ ua: 'ClaudeBot/1.0' }));
  await ingest(app, env, event({ ua: 'Googlebot/2.1', ip: '66.249.66.1' }));
  await ingest(app, env, event({ ua: 'something-else/1.0', ip: '203.0.113.9' }));

  const read = async (query) => {
    const res = await app.fetch(
      new Request(`https://logger.example.com/v1/sites/velnoc-com/bot-activity${query}`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
      env,
    );
    assert.equal(res.status, 200);
    return res.json();
  };

  const response = await read('?days=7');
  const dates = M.lastDates(response.window.end, 7);
  const dailies = [];
  for (const date of dates) dailies.push({ date, body: await read(`?days=1&date=${date}`) });
  return { response, dailies, app, env };
}

function config(overrides = {}) {
  return M.readConfig({
    site_name: '벨녹',
    site_slug: 'velnoc-com',
    api_base_url: 'https://logger.example.workers.dev/',
    window_days: 7,
    ...overrides,
  });
}

// ─────────────────────────────────────────────────────────────
// A. 정적 — 이 파일 하나로 끝나는가
// ─────────────────────────────────────────────────────────────
test('정적: 한 파일이고 doctype·언어·모바일 뷰포트가 있다', () => {
  assert.match(HTML, /^<!doctype html>/i);
  assert.match(HTML, /<html lang="en"/);
  assert.match(HTML, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
  assert.match(HTML, /data-wide/);
  assert.ok(HTML.length > 20000, '템플릿이 비어 있지 않아야 한다');
});

test('정적: 치환 자리 3개가 설정 블록에 정확히 한 번씩 있다', () => {
  for (const key of ['{{SITE_NAME}}', '{{SITE_SLUG}}', '{{API_BASE_URL}}']) {
    const n = HTML.split(key).length - 1;
    assert.ok(n >= 1, `${key} 자리가 있어야 한다`);
  }
  const cfg = JSON.parse(scriptBlock('bot-monitor-config'));
  assert.equal(cfg.site_name, '{{SITE_NAME}}');
  assert.equal(cfg.site_slug, '{{SITE_SLUG}}');
  assert.equal(cfg.api_base_url, '{{API_BASE_URL}}');
});

test('정적: 외부 리소스 0건, 브라우저의 기본 아이콘 요청도 막는 내장 SVG 한 개', () => {
  assert.equal(/https?:\/\//i.test(HTML), false, 'http(s):// 문자열이 있으면 외부 요청 경로가 생긴다');
  // Browsers request /favicon.ico over HTTP if the document omits its icon.
  // Only the embedded rectangle and path are allowed. No external stylesheet,
  // nested URL, script, or other active SVG content.
  const links = HTML.match(/<link\b[^>]*>/gi) || [];
  assert.equal(links.length, 1);
  const icon = /^<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,([^"]+)">$/.exec(links[0]);
  assert.ok(icon);
  assert.match(decodeURIComponent(icon[1]), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-\d ]+"><rect x="-?\d+" y="-?\d+" width="\d+" height="\d+" rx="\d+" fill="#[\da-f]{6}"\/><path fill="white" d="[MLHVZmlhvz\d .-]+"\/><\/svg>$/);
  assert.equal(/<img\b/i.test(HTML), false);
  assert.equal(/@import|url\(\s*['"]?https?:/i.test(HTML), false);
  assert.equal(/\bsrc\s*=\s*["']/i.test(HTML), false);
});

test('정적: 네트워크 출구는 fetch 한 곳뿐이고 주소는 API_BASE_URL에서만 만든다', () => {
  const calls = HTML.match(/\bfetch\s*\(/g) || [];
  assert.equal(calls.length, 1, 'fetch 호출은 한 곳이어야 한다');
  assert.equal(/XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts/.test(HTML), false);
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /fetch\(url,/);
  assert.match(ui, /accept: 'application\/json'/);
  assert.match(ui, /credentials: 'omit'/);
});

test('정적: XSS 싱크(innerHTML·eval·document.write)를 쓰지 않고 textContent로만 넣는다', () => {
  for (const sink of [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function/, /srcdoc/, /javascript:/i]) {
    assert.equal(sink.test(HTML), false, `${sink} 가 있으면 안 된다`);
  }
  const texts = HTML.match(/textContent/g) || [];
  assert.ok(texts.length >= 20, `textContent 사용이 ${texts.length}회뿐이다`);
  assert.match(scriptBlock('bot-monitor-ui'), /n\.textContent\s*=\s*String\(o\.text\)/);
});

test('정적: 목적 5그룹과 검증 5상태의 이름이 수신기와 같다', () => {
  // vm 샌드박스에서 만든 배열은 프로토타입이 달라 [...arr]로 이쪽 렐름에 복사해 비교한다
  assert.deepEqual([...M.GROUPS.map((g) => g.id)], ['ai_citation', 'training', 'search_engine', 'excluded', 'unknown']);
  assert.deepEqual([...M.GROUPS.map((g) => g.label)], ['Citation', 'Training', 'Traditional Search', 'Non-AI visits', 'Unregistered bots']);
  assert.deepEqual([...M.VERIFICATIONS.map((v) => v.id)], ['verified_bot', 'not_checked', 'not_verifiable', 'unverified', 'mismatch'],
    '수신기 4상태 + 대역 위조(mismatch) 한 칸');
  assert.equal(M.SCHEMA_VERSION, '1.0');
});

test('정적: 연결 전 표시(샘플·미연결 배지)와 반응형·다크모드가 들어 있다', () => {
  assert.match(HTML, /Sample · Not connected/);
  assert.match(HTML, /Not connected/);
  assert.match(HTML, /class="flag"/);
  assert.match(HTML, /@media \(max-width|@media \(min-width/);
  assert.match(HTML, /prefers-color-scheme: dark/);
  assert.match(HTML, /env\(safe-area-inset-bottom\)/);
  assert.match(HTML, /prefers-reduced-motion|aria-live|role=/);
});

test('모바일 실측 · 피클 상단 여백, 도구와 신원 안내의 접근성 연결, 미측정 셀의 가독성', () => {
  const css = HTML.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\s+/g, '');
  assert.ok(css.includes('--top-inset:max(env(safe-area-inset-top,0px),var(--host-top-inset,0px))'));
  assert.ok(css.includes('scroll-padding-block-start:var(--top-inset)'));
  assert.ok(css.includes('grid-template-columns:minmax(0,1fr)autoauto'));
  assert.match(css, /prefers-color-scheme:dark\)\{:root\{[^}]*--light:#202329/);
  assert.match(css, /\.cell\.void\{[^}]*background:var\(--light\)/);
  assert.match(css, /\.cellspan\{[^}]*font-size:12px/);
  assert.doesNotMatch(css, /--hatch/);
  for (const [button, panel] of [['identityToggle', 'identityDetail'], ['toolsBtn', 'toolsPanel']]) {
    const tag = HTML.match(new RegExp('<button [^>]*id="' + button + '"[^>]*>'))[0];
    assert.ok(tag.includes('aria-controls="' + panel + '"'));
    assert.ok(tag.includes('aria-expanded="false"'));
    assert.equal(HTML.split('id="' + panel + '"').length - 1, 1);
  }
});

test('정적: 시크릿을 파일에 심지 않는다 (토큰은 이름만, 입력으로 받는다)', () => {
  assert.equal(/[0-9a-f]{32,}/i.test(HTML), false, '긴 16진수 문자열(토큰·시크릿)이 파일에 있으면 안 된다');
  const ui = scriptBlock('bot-monitor-ui');
  const model = scriptBlock('bot-monitor-model');
  assert.match(model, /TOKEN_PREFIX = 'bot-monitor:token:'/, '토큰은 주소별 키로만 저장한다');
  assert.match(ui, /createTokenVault\(window\.sessionStorage\)/, '공용 localStorage가 아니라 sessionStorage를 쓴다');
  // v0.5.1의 localStorage 사본은 남기지 않는다 — 열쇠 이름만 훑어 지우고 값은 읽지 않는다.
  assert.equal(/localStorage\.(getItem|setItem)/.test(HTML), false, 'localStorage에서 토큰을 읽거나 새로 쓰지 않는다');
  assert.match(HTML, /removeItem\(/, 'v0.5.1이 남긴 localStorage 열쇠를 지우는 경로가 있어야 한다');
  assert.match(model, /LEGACY_KEYS = \['bot-monitor:read-token', 'bot-monitor:local'\]/, 'v0.5.1 열쇠 두 개를 지정한다');
  assert.match(ui, /M\.purgeLegacyStorage\(window\)/, '화면을 열 때마다 먼저 지운다');
  assert.match(ui, /type = 'password'|tokenInput/);
  assert.match(HTML, /The token is never printed in the receipt or shared copy\./);
});

// ─────────────────────────────────────────────────────────────
// B. API 스키마 호환 — 실제 수신기 응답을 그대로 읽는다
// ─────────────────────────────────────────────────────────────
test('스키마: 수신기 응답의 필드를 전부 읽는다 (계약 드리프트 감지)', async () => {
  const { response } = await receiverFixture();
  assert.equal(response.schema_version, '1.0');
  for (const key of ['window', 'summary', 'feed_status', 'feeds', 'reconcile_status', 'reconcile', 'stale_rejected_attempt_lines', 'purpose_separation']) {
    assert.ok(key in response, `응답에 ${key} 가 있어야 한다`);
  }
  for (const g of ['ai_citation', 'training', 'search_engine', 'excluded', 'unknown']) {
    for (const f of ['total', 'verified_bot', 'unverified', 'not_checked', 'not_verifiable', 'by_bot']) {
      assert.ok(f in response.summary[g], `summary.${g}.${f} 가 있어야 한다`);
    }
  }
  assert.equal(M.validateResponse(response).ok, true);
});

test('모델: 실제 응답 → 그룹 합계·헤드라인·봇 목록이 응답과 일치한다', async () => {
  const { response, dailies } = await receiverFixture();
  const model = M.buildModel({ config: config(), response, dailies, now: NOW });

  assert.equal(model.state, 'live');
  assert.equal(model.site, 'velnoc-com');
  assert.equal(model.window.days, 7);
  assert.equal(model.window.timezone, 'Asia/Seoul');
  assert.equal(model.groups.length, 5);

  const byId = Object.fromEntries(model.groups.map((g) => [g.id, g]));
  assert.equal(byId.ai_citation.total, response.summary.ai_citation.total);
  assert.equal(byId.training.total, response.summary.training.total);
  assert.equal(byId.search_engine.total, response.summary.search_engine.total);
  assert.equal(byId.ai_citation.counts.verified_bot, response.summary.ai_citation.verified_bot);

  assert.equal(model.headline.visits, response.summary.ai_citation.total);
  assert.equal(model.headline.bots, 2, '인용용은 OAI-SearchBot·PerplexityBot 2종');
  // 방문 1위는 인용용 OAI-SearchBot 2건, 같은 수는 이름순
  assert.equal(model.bots[0].name, 'OAI-SearchBot');
  assert.equal(model.bots[0].visits, 2);
  assert.equal(model.bots[0].group, 'ai_citation');
  const citeBots = [...model.groups[0].bots].map((b) => b.id).sort();
  assert.deepEqual(citeBots, ['oai_searchbot', 'perplexitybot']);
  assert.ok(model.bots.every((b) => typeof b.name === 'string' && b.name.length > 0));
  assert.equal(model.feed.status, 'fresh', '픽스처 피드가 8종 모두 신선해야 검증이 가능하다');
  // 목적 합계는 만들지 않는다
  assert.equal(model.total, undefined);
  assert.equal(model.aiTotal, undefined);
});

test('모델: 인용용·학습용·검색은 서로 다른 칸으로만 존재한다', async () => {
  const { response, dailies } = await receiverFixture();
  const model = M.buildModel({ config: config(), response, dailies, now: NOW });
  const sums = model.groups.map((g) => g.total);
  assert.notEqual(sums[0], sums[1], '인용용과 학습용은 다른 값이어야 한다');
  assert.ok(model.others.every((g) => g.id !== 'ai_citation'), 'others에 헤드라인이 섞이면 안 된다');
});

test('모델: 7일 추이가 날짜별로 채워지고 구멍은 0이 아니라 missing이다', async () => {
  const { response, dailies } = await receiverFixture();
  const full = M.buildModel({ config: config(), response, dailies, now: NOW });
  assert.equal(full.trend.length, 7);
  assert.equal(full.trend.filter((d) => d.missing).length, 0);
  assert.equal(full.trend[6].date, TODAY);
  assert.ok(full.trendMax >= 1);

  const holed = M.buildModel({
    config: config(),
    response,
    dailies: dailies.map((d, i) => (i === 3 ? { date: d.date, body: null } : d)),
    now: NOW,
  });
  assert.equal(holed.trend[3].missing, true);
  assert.equal(holed.trend[3].ai_citation, null, '못 받은 날은 0이 아니라 null이어야 한다');
});

test('모델: 피드가 낡으면 stale로 남고 0으로 숨기지 않는다', async () => {
  const { response, dailies } = await receiverFixture();
  const stale = { ...response, feed_status: 'stale_not_checked', feeds: [{ provider: 'openai-gptbot', state: 'expired' }] };
  const model = M.buildModel({ config: config(), response: stale, dailies, now: NOW });
  assert.equal(model.feed.status, 'stale_not_checked');
  assert.equal(model.feed.stale, 1);
});

test('영수증: 복사용 문장이 목적별로 갈라져 있고 합산 표기가 없다', async () => {
  const { response, dailies } = await receiverFixture();
  const model = M.buildModel({ config: config(), response, dailies, now: NOW });
  const text = M.receiptText(model);

  assert.match(text, /AI bot activity receipt — velnoc-com/);
  assert.match(text, /Summary only: unsigned, not an official certificate/, '영수증은 서명 없는 참고용 요약임을 문장으로 밝힌다');
  assert.match(text, /Period 2026-12-04 ~ 2026-12-10 \(7 days · Asia\/Seoul\)/);
  assert.match(text, /\[Citation\] 2 bots · 3 visits/);
  assert.match(text, /Training 2 bots · 2 visits/);
  assert.match(text, /Traditional Search 1 bot · 1 visit/);
  assert.equal(/AI visits \d+/.test(text), false, '합산한 "AI visits N" 표기를 만들면 안 된다');
  assert.equal(/Total \d+ visits|Grand total/.test(text), false);
  assert.equal(/read-token-for-tests/.test(text), false, '영수증에 조회 토큰이 들어가면 안 된다');
  assert.match(text, /Raw IP addresses, user agents, and paths are not stored\./);
  assert.match(text, /Issued \d{4}-\d{2}-\d{2} \d{2}:\d{2} KST/);
});

test('영수증: KST로 찍는다 (기기 시간대와 무관)', () => {
  const stamp = M.kstStamp(new Date('2026-12-10T03:05:00.000Z'));
  assert.equal(stamp, '2026-12-10 12:05 KST');
});

// ─────────────────────────────────────────────────────────────
// C. 경계 — 미연결·스키마·HTTP·적대 문자열(XSS)
// ─────────────────────────────────────────────────────────────
test('경계: 치환 전 설정은 미연결로 판정한다 (가짜 실측을 만들지 않는다)', () => {
  const raw = M.readConfig({ site_name: '{{SITE_NAME}}', site_slug: '{{SITE_SLUG}}', api_base_url: '{{API_BASE_URL}}' });
  assert.equal(raw.configured, false);
  assert.deepEqual([...raw.problems].sort(), ['api_base_url', 'site_name', 'site_slug']);

  const half = M.readConfig({ site_name: '벨녹', site_slug: 'velnoc-com', api_base_url: '{{API_BASE_URL}}' });
  assert.equal(half.configured, false);
  assert.deepEqual([...half.problems], ['api_base_url']);

  const ok = config();
  assert.equal(ok.configured, true);
  assert.equal(ok.apiBaseUrl, 'https://logger.example.workers.dev', '끝 슬래시는 떼어 낸다');
  assert.equal(M.activityUrl(ok, 7), 'https://logger.example.workers.dev/v1/sites/velnoc-com/bot-activity?days=7');
  assert.equal(M.activityUrl(ok, 1, '2026-12-09'), 'https://logger.example.workers.dev/v1/sites/velnoc-com/bot-activity?days=1&date=2026-12-09');

  // 브라우저 로컬 연결 — 파일이 비워 둔 자리만 채우고, 공개 읽기 표시를 그대로 옮긴다.
  // 파일에 토큰·주소를 심지 않고도 'Sample / Live (host)'를 오가는 경로가 여기다.
  const local = M.withLocal(raw, { endpoint: 'https://velnoc.example.org', slug: 'velnoc-com', public: true });
  assert.equal(local.configured, true);
  assert.equal(local.publicRead, true);
  assert.equal(local.apiBaseUrl, 'https://velnoc.example.org');
  assert.equal(M.activityUrl(local, 7), 'https://velnoc.example.org/v1/sites/velnoc-com/bot-activity?days=7');
  assert.equal(M.liveLabel(local), 'Live (velnoc.example.org)');
  assert.equal(M.liveLabel(M.readConfig({})), 'Live', '주소가 없으면 호스트 이름을 만들지 않는다');
  const kept = M.withLocal(ok, {});
  assert.equal(kept.apiBaseUrl, ok.apiBaseUrl, '로컬 값이 없으면 파일 값이 그대로 남는다');
  assert.equal(kept.publicRead, false, '공개 읽기는 명시했을 때만 켜진다');
  const badLocal = M.withLocal(raw, { endpoint: 'ftp://nope.example', slug: 'velnoc-com' });
  assert.equal(badLocal.configured, false, 'http(s)가 아닌 주소는 요청을 만들지 않는다');
});

test('경계: 이상한 입력은 slug·주소를 비워 요청을 만들지 않는다', () => {
  assert.equal(M.readConfig('not json').configured, false);
  assert.equal(M.readConfig({ site_name: 'x', site_slug: 'Bad Slug!', api_base_url: 'https://a.example' }).configured, false);
  assert.equal(M.readConfig({ site_name: 'x', site_slug: 'ok', api_base_url: 'ftp://a.example' }).configured, false);
  assert.equal(M.readConfig({ site_name: 'x', site_slug: 'ok', api_base_url: 'javascript:alert(1)' }).configured, false);
  assert.equal(M.activityUrl({ siteSlug: '', apiBaseUrl: '' }, 7), '');
});

test('경계: 스키마가 다르면 읽지 않고 이유를 돌려준다', () => {
  assert.equal(M.validateResponse({ schema_version: '2.0', summary: {} }).code, 'schema');
  assert.equal(M.validateResponse({ schema_version: '1.0' }).code, 'schema');
  assert.equal(M.validateResponse(null).ok, false);
  assert.equal(M.validateResponse({ schema_version: '1.0', summary: { ai_citation: {} }, window: {} }).ok, false);
});

test('경계: HTTP 상태를 사용자 말로 옮긴다', () => {
  assert.equal(M.httpCode(0), 'offline');
  assert.equal(M.httpCode(401), 'unauthorized');
  assert.equal(M.httpCode(403), 'forbidden');
  assert.equal(M.httpCode(404), 'not_found');
  assert.equal(M.httpCode(503), 'server');
  assert.match(M.codeInfo('forbidden').text, /token/);
});

test('경계: 샘플은 state=sample이고 모든 숫자가 실제 기록이 아님을 문장으로 밝힌다', () => {
  const sample = M.sampleModel(config(), NOW);
  assert.equal(sample.state, 'sample');
  assert.equal(sample.groups.length, 5);
  assert.ok(sample.headline.visits > 0, '샘플은 0이 아니어야 화면 모양이 보인다');
  assert.equal(sample.trend.length, 7);
  const text = M.receiptText(sample);
  assert.match(text, /This is a sample screen\./);
  assert.match(text, /\[Citation\] 3 bots · 5 visits/, '샘플은 확장 봇(Shap-User·DeepSeek·Bytespider)까지 화면 모양을 보여 준다');
  assert.match(text, /Shap-User 1/, '중계형도 샘플에 나온다');
});

test('경계: 빈 기록은 0으로 답하고 "아직 안 옴"으로 남는다', async () => {
  const { response, dailies } = await receiverFixture();
  const empty = {
    ...response,
    summary: {
      ai_citation: { label: 'Citation', total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      training: { label: 'Training', total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      search_engine: { label: 'Traditional Search', total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      excluded: { label: 'Excluded', total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      unknown: { label: 'Unknown', total: 0, verified_bot: 0, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
    },
  };
  const model = M.buildModel({ config: config(), response: empty, dailies: [], now: NOW });
  assert.equal(model.state, 'live_empty');
  assert.equal(model.headline.visits, 0);
  assert.equal(model.bots.length, 0);
});

test('XSS: 적대 봇 id·사이트 이름이 문자열 그대로 남고 HTML이 되지 않는다', async () => {
  const { response, dailies } = await receiverFixture();
  const hostile = '<img src=x onerror=window.__pwned=1>';
  const poisoned = {
    ...response,
    summary: {
      ...response.summary,
      ai_citation: {
        ...response.summary.ai_citation,
        by_bot: { [hostile]: 2, 'perplexitybot': 1 },
      },
    },
  };
  const model = M.buildModel({ config: config({ site_name: '<script>alert(1)</script>' }), response: poisoned, dailies, now: NOW });

  const first = model.bots.find((b) => b.visits === 2);
  assert.equal(first.name, hostile, '모델은 원문을 보존한다(이스케이프는 화면의 textContent 몫)');
  const text = M.receiptText(model);
  assert.ok(text.includes(hostile), '영수증도 원문을 그대로 담는다');
  // 파일 어디에도 이 문자열을 HTML로 해석하는 경로가 없어야 한다
  assert.equal(/\.innerHTML\b/.test(HTML), false);
  assert.equal(HTML.includes('onerror='), false, '템플릿 자체에 이벤트 핸들러 문자열이 있으면 안 된다');
});

test('XSS: 화면 코드는 값을 createElement+textContent로만 붙인다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /document\.createElement\(tag\)/);
  assert.equal(/createElement\([^)]*text/.test(ui), false, 'createElement에 HTML 문자열을 넘기면 안 된다');
  assert.equal(/insertAdjacent|outerHTML|write\(/.test(ui), false);
  // 사용자·외부 값이 닿는 노드는 전부 node() 헬퍼를 거친다
  const dyn = ui.match(/textContent\s*=\s*[^;]+/g) || [];
  assert.ok(dyn.length >= 10, 'textContent 대입이 충분히 있어야 한다');
  assert.ok(dyn.every((line) => !/<|innerHTML/.test(line.split('=').slice(1).join('='))), 'textContent에는 HTML 조각을 넣지 않는다');
});

// ─────────────────────────────────────────────────────────────
// D. 레지스트리 산출값 · EN/KO · 토큰 결박 · 새 마감 상태 (v0.5.2)
// ─────────────────────────────────────────────────────────────
test('레지스트리: 화면 숫자는 코드에서 계산하고, 수신기 목록과 같다 (25·11·14·8)', async () => {
  const stats = M.REGISTRY_STATS;
  assert.equal(stats.total, 25, '판정 25종');
  assert.equal(stats.verifiable, 11, '공식 IP 검증 11종');
  assert.equal(stats.unlinked, 14, '미연결 14종');
  assert.equal(stats.feeds, 8, '고유 피드 8개');
  assert.equal(stats.watchlist, 1, '참고 CCBot 1종');

  const { BOT_REGISTRY } = await import('../../cloudflare-receiver/src/bots.mjs');
  const mine = JSON.parse(JSON.stringify(M.REGISTRY)).map((b) => ({ id: b.id, group: b.group, feed: b.feed, watchlist: b.watchlist === true }));
  const theirs = BOT_REGISTRY.map((b) => ({ id: b.id, group: b.group, feed: b.feed, watchlist: b.watchlist === true }));
  assert.deepEqual(mine, theirs, '미니앱 레지스트리가 수신기 bots.mjs와 갈라졌다');
  // Yeti는 인용용이 아니라 전통 검색
  assert.equal(mine.find((b) => b.id === 'naver_yeti').group, 'search_engine');
});

test('문구: 25·11·14·8이 EN·KO 양쪽에서 같은 값이고 “8종” 같은 옛 표기가 없다', () => {
  const vars = { total: M.REGISTRY_STATS.total, verifiable: M.REGISTRY_STATS.verifiable, unlinked: M.REGISTRY_STATS.unlinked, unlinkedNames: M.REGISTRY_STATS.unlinkedNames.join(', '), feeds: M.REGISTRY_STATS.feeds };
  try {
    M.setLang('en');
    assert.equal(M.t('audit.ip.s', vars), '11 of 25');
    assert.match(M.t('audit.ip.b', vars), /11 of the 25/);
    assert.match(M.t('audit.ip.b', vars), /14/);
    assert.match(M.t('footer.readB', vars), /11 of the 25/);
    M.setLang('ko');
    assert.equal(M.t('audit.ip.s', vars), '25종 중 11종');
    assert.match(M.t('audit.ip.b', vars), /14종/);
    assert.match(M.t('footer.readB', vars), /11종\/25종/);
  } finally {
    M.setLang('en');
  }
  assert.equal(/8 types with no feed/.test(HTML), false, '옛 “8종” 문구가 남아 있으면 안 된다');
  assert.equal(/11 of the 25/.test(HTML) && /8 types/.test(HTML), false);
});

test('언어: EN/KO 키가 같고, 문장 안의 치환 자리도 같다', () => {
  const en = Object.keys(M.STRINGS.en).sort();
  const ko = Object.keys(M.STRINGS.ko).sort();
  assert.deepEqual(ko, en, '한쪽 언어에만 있는 키가 있다');
  const vars = (s) => [...String(s).matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]).sort();
  for (const key of en) {
    assert.deepEqual(vars(M.STRINGS.ko[key]), vars(M.STRINGS.en[key]), `${key} 의 치환 자리가 다르다`);
  }
  // 언어 전환은 실제로 문장을 바꾼다
  try {
    M.setLang('ko');
    assert.match(M.t('badge.live'), /실측/);
    assert.match(M.t('hero.kicker'), /AI 인용/);
    M.setLang('en');
    assert.match(M.t('badge.live'), /Live/);
  } finally {
    M.setLang('en');
  }
});

test('영수증: 한국어도 목적별로 갈라지고 합산 표기가 없다', async () => {
  const { response, dailies } = await receiverFixture();
  const model = M.buildModel({ config: config(), response, dailies, now: NOW });
  const text = M.receiptText(model, 'ko');
  assert.match(text, /AI 봇 활동 요약 — velnoc-com/);
  assert.match(text, /\[AI 인용\] 2종 · 3건/);
  assert.match(text, /학습용 2종 · 2건/);
  assert.match(text, /전통 검색 1종 · 1건/);
  assert.match(text, /기록 도착: \d+\/6/);
  assert.equal(/확정 0:/.test(text), false, '방문이 있으면 확정 0 줄을 쓰지 않는다');
  assert.equal(/AI 방문 \d+/.test(text), false, '합산 표기를 만들면 안 된다');
  assert.equal(/read-token-for-tests/.test(text), false);
  // 기본(인자 없음)은 화면 언어를 따른다
  assert.match(M.receiptText(model), /AI bot activity receipt/);
});

test('토큰: 정확한 HTTPS origin에만 저장하고, 주소 변경·해제 시 사본을 지운다', () => {
  const fake = {
    data: new Map(),
    getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
    setItem(k, v) { this.data.set(k, String(v)); },
    removeItem(k) { this.data.delete(k); },
    key(i) { return [...this.data.keys()][i] ?? null; },
    get length() { return this.data.size; }
  };
  const vault = M.createTokenVault(fake);

  // 평문 HTTP 주소에는 저장하지 않는다
  assert.equal(vault.save('http://a.example', 'T1'), false);
  assert.equal(fake.length, 0);

  assert.equal(vault.save('https://a.example', 'T1'), true);
  assert.equal(vault.load('https://a.example'), 'T1');
  assert.equal(vault.load('https://b.example'), '', '다른 주소의 토큰을 읽지 않는다');
  assert.equal(M.tokenKeyFor('http://a.example'), '', 'HTTP 주소에는 키 자체가 없다');

  assert.equal(vault.save('https://b.example', 'T2'), true);
  vault.clearOrigin('https://a.example');
  assert.equal(vault.load('https://a.example'), '');
  assert.equal(vault.load('https://b.example'), 'T2');

  vault.clearAll();
  assert.equal(fake.length, 0, 'clearAll은 저장된 사본을 전부 지운다');
});

test('토큰: 공개 모드에는 Authorization 헤더를 만들지 않는다', () => {
  assert.equal('authorization' in M.authHeaders('TOKEN', true), false);
  assert.equal(M.authHeaders('TOKEN', true).authorization, undefined);
  assert.equal(M.authHeaders('', false).authorization, undefined);
  assert.equal(M.authHeaders('TOKEN', false).authorization, 'Bearer TOKEN');
});

test('주소: 평문 HTTP는 설정되지 않고 이유(insecureScheme)를 남긴다', () => {
  const http = M.readConfig({ site_name: 'x', site_slug: 'velnoc-com', api_base_url: 'http://logger.example.com' });
  assert.equal(http.configured, false);
  assert.equal(http.insecureScheme, true);
  const https = M.readConfig({ site_name: 'x', site_slug: 'velnoc-com', api_base_url: 'https://logger.example.com' });
  assert.equal(https.configured, true);
  const local = M.withLocal(M.readConfig({}), { endpoint: 'http://127.0.0.1:8787', slug: 'velnoc-com' });
  assert.equal(local.configured, false, '로컬 테스트도 평문 HTTP는 받지 않는다');
});

test('데모: demo_mode는 실측이 아니라 샘플로 남는다', () => {
  const demo = M.readConfig({
    site_name: 'Example site',
    site_slug: '{{SITE_SLUG}}',
    api_base_url: '{{API_BASE_URL}}',
    demo_mode: true
  });
  assert.equal(demo.demo, true);
  assert.equal(demo.configured, false);
  assert.match(HTML, /demoNote/);
  assert.match(scriptBlock('bot-monitor-ui'), /cfg\.demo/);
});

test('마감: not_closed 날이 섞이면 확정 0이 아니고, 닫힌 날만 0을 확정한다', async () => {
  const { response, dailies } = await receiverFixture();
  const open = M.buildModel({ config: config(), response, dailies, now: NOW });
  assert.equal(open.reconcile.status, 'not_closed');
  assert.equal(open.reconcile.confirmedZero, false);
  assert.equal(open.reconcile.days.target, 6, '오늘을 뺀 지난 날이 마감 대상이다');
  assert.equal(open.reconcile.days.not_closed >= 1, true);

  const dates = M.lastDates(response.window.end, 7);
  const closedBody = {
    ...response,
    reconcile_status: 'complete',
    window_closed: true,
    confirmed_zero: true,
    reconcile_days: { complete: 6, partial_missing: 0, not_closed: 1 },
    reconcile: dates.map((d, i) => ({
      date: d,
      status: i === 6 ? 'not_closed' : 'complete',
      reason: i === 6 ? 'day_open' : 'closed',
      coverage: i === 6 ? 'partial' : 'full',
      stale_rejected_lines: 0,
      rate_limited_lines: 0
    }))
  };
  const closed = M.buildModel({ config: config(), response: closedBody, dailies, now: NOW });
  assert.equal(closed.reconcile.status, 'complete');
  assert.equal(closed.reconcile.windowClosed, true);
  assert.equal(closed.reconcile.confirmedZero, true);
  assert.equal(closed.reconcile.days.complete, 6);
  assert.equal(/confirmed zero: yes/.test(M.receiptText(closed, 'en')), false, '방문이 있으면 확정 0 줄은 숨긴다');
  assert.match(M.receiptText(closed, 'en'), /Records arrived: \d+\/6/);
});

test('토큰: v0.5.1이 남긴 localStorage 열쇠를 값 없이 지운다', () => {
  const fake = {
    data: new Map([
      ['bot-monitor:read-token', 'legacy-token-value'],
      ['bot-monitor:local', '{"endpoint":"https://a.example"}'],
      ['unrelated-key', 'keep-me']
    ]),
    removed: [],
    getItem() { throw new Error('legacy values must not be read'); },
    setItem() { throw new Error('legacy storage must not be written'); },
    removeItem(k) { this.removed.push(k); this.data.delete(k); },
    key(i) { return [...this.data.keys()][i] ?? null; },
    get length() { return this.data.size; }
  };
  const removed = M.purgeLegacyStorage({ localStorage: fake });
  assert.equal(removed, 2, 'v0.5.1 열쇠 두 개를 지운다');
  assert.deepEqual(fake.removed.sort(), ['bot-monitor:local', 'bot-monitor:read-token']);
  assert.equal(fake.data.has('bot-monitor:read-token'), false);
  assert.equal(fake.data.has('bot-monitor:local'), false);
  assert.equal(fake.data.get('unrelated-key'), 'keep-me', '다른 열쇠는 건드리지 않는다');
  // 저장소가 막혔거나 없으면 조용히 0
  assert.equal(M.purgeLegacyStorage({}), 0);
  assert.equal(M.purgeLegacyStorage(null), 0);
});

test('마감: 수집 증거가 없는 날(receiver_alive)은 확정 0도 마감도 아니다', async () => {
  const { response, dailies } = await receiverFixture();
  const body = {
    ...response,
    reconcile_status: 'receiver_alive',
    window_closed: false,
    confirmed_zero: false,
    confirmed_zero_reason: 'no_site_collection_evidence',
    window: { ...response.window, closed_until: '2026-12-09', closed_days: 6, includes_open_day: true },
    reconcile_days: { complete: 0, receiver_alive: 6, partial_missing: 0, not_closed: 1, target: 6 },
    reconcile: M.lastDates(response.window.end, 7).map((d, i) => ({
      date: d,
      status: i === 6 ? 'not_closed' : 'receiver_alive',
      reason: i === 6 ? 'day_open' : 'no_site_collection_evidence',
      coverage: i === 6 ? 'none' : 'full',
      site_collection_evidence: false,
      stale_rejected_lines: 0,
      rate_limited_lines: 0
    }))
  };
  const model = M.buildModel({ config: config(), response: body, dailies, now: NOW });
  assert.equal(model.reconcile.status, 'receiver_alive');
  assert.equal(model.reconcile.windowClosed, false);
  assert.equal(model.reconcile.confirmedZero, false);
  assert.equal(model.reconcile.confirmedZeroReason, 'no_site_collection_evidence');
  assert.equal(model.reconcile.closedUntil, '2026-12-09');
  assert.equal(model.reconcile.days.receiver_alive, 6);
  assert.equal(model.reconcile.days.target, 6);
  const text = M.receiptText(model, 'ko');
  assert.match(text, /기록 도착: \d+\/6/);
  assert.match(text, /기록 없음: 6/);
  assert.equal(/확정 0:/.test(text), false, '방문이 있으면 확정 0 줄은 숨긴다');
  const en = M.receiptText(model, 'en');
  assert.equal(/confirmed zero:/.test(en), false, '방문이 있으면 확정 0 줄은 숨긴다');
});

test('마감: 부분 누락·미마감이면 이유를 영수증에 적고 확정 0을 만들지 않는다', async () => {
  const { response, dailies } = await receiverFixture();
  const partial = {
    ...response,
    reconcile_status: 'partial_missing',
    window_closed: false,
    confirmed_zero: false,
    confirmed_zero_reason: 'partial_missing',
    reconcile_days: { complete: 4, receiver_alive: 1, partial_missing: 1, not_closed: 1, target: 6 }
  };
  const model = M.buildModel({ config: config(), response: partial, dailies, now: NOW });
  assert.equal(/confirmed zero: no/.test(M.receiptText(model, 'en')), false, '방문이 있으면 확정 0 줄은 숨긴다');
  assert.match(M.receiptText(model, 'en'), /Partially arrived: 1/);
  assert.match(M.receiptText(model, 'en'), /No records: 1/);
  // 영수증은 'yes'를 만들지 않는다
  assert.equal(/confirmed zero: yes/.test(M.receiptText(model, 'en')), false);
});

test('커버리지: www_only 설정은 영수증에 apex 미수집을 적는다', async () => {
  const { response, dailies } = await receiverFixture();
  const cfg = config({ coverage: 'www_only' });
  assert.equal(cfg.coverage, 'www_only');
  assert.equal(config().coverage, 'all', '기본은 전체 수집' );
  const model = M.buildModel({ config: cfg, response, dailies, now: NOW });
  const text = M.receiptText(model, 'ko');
  assert.match(text, /커버리지: www만 수집 — apex 방문은 미수집\(0이 아님\)/, 'apex의 0을 0으로 읽지 않게 적는다');
  assert.match(M.receiptText(model, 'en'), /Coverage: www only/);
  assert.equal(/Coverage: www only/.test(M.receiptText(M.buildModel({ config: config(), response, dailies, now: NOW }), 'en')), false, '전체 수집이면 이 줄이 없다');
  // 로컬 연결로 설정을 덮어써도 커버리지 설정은 남는다
  const local = M.withLocal(cfg, { endpoint: 'https://other.example', slug: 'example-com' });
  assert.equal(local.coverage, 'www_only');
});

test('API→영수증: 하트비트만 있는 6일은 "미확인"으로 적고 확정 0을 만들지 않는다', async () => {
  // 실제 수신기를 띄우고(Cron 하트비트만) 응답을 그대로 화면 모델에 넣는다 — 계약 드리프트까지 한 번에 본다.
  const env = makeEnv();
  const app = createApp({ now: () => NOW, fetchImpl: fixtureFetch() });
  for (let i = 1; i <= 6; i += 1) {
    const date = addDaysYmd(TODAY, -i);
    for (const hour of ['00', '06', '12', '18']) {
      await receiverStore.bumpHeartbeat(env.DB, { dateYmd: date, at: `${date}T${hour}:00:00.000Z` });
    }
  }
  const res = await app.fetch(
    new Request('https://logger.example.com/v1/sites/velnoc-com/bot-activity?days=7', {
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
    env,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reconcile_status, 'receiver_alive');
  assert.equal(body.window_closed, false);
  assert.equal(body.confirmed_zero, false);
  assert.equal(body.confirmed_zero_reason, 'no_site_collection_evidence');

  const model = M.buildModel({ config: config(), response: body, dailies: [], now: NOW });
  assert.equal(model.reconcile.days.receiver_alive, 6);
  assert.equal(model.reconcile.days.complete, 0);
  assert.equal(model.reconcile.confirmedZero, false);
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 없음: 6/);
  assert.match(ko, /확정 0: 아니오 \(수집 증거 없음\)/);
  assert.equal(/확정 0: 예/.test(ko), false, '수집 증거가 없으면 확정 0을 만들지 않는다');
});

test('API→영수증: 조회 중 첫 수집이 끼어들어도 영수증이 확정 0을 만들지 않는다 (rc3 사례 E)', async () => {
  // 전날 4칸 수신·수집 0에서 조회하는 순간 첫 이벤트가 저장되는 경합을 실제 수신기 응답으로 만든다.
  const env = makeEnv();
  const app = createApp({ now: () => NOW, fetchImpl: fixtureFetch() });
  for (const hour of ['00', '06', '12', '18']) {
    await receiverStore.bumpHeartbeat(env.DB, { dateYmd: addDaysYmd(TODAY, -1), at: `${addDaysYmd(TODAY, -1)}T${hour}:00:00.000Z` });
  }
  env.DB._hookOnce(SQL.sumCountsByDateAndGroup, 'after', () =>
    receiverStore.bumpCount(env.DB, {
      dateYmd: addDaysYmd(TODAY, -1), siteSlug: 'velnoc-com', botId: 'gptbot', purpose: 'training', verificationStatus: 'verified_bot',
    }),
  );
  const read = async () => {
    const res = await app.fetch(
      new Request('https://logger.example.com/v1/sites/velnoc-com/bot-activity?days=2', {
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
      env,
    );
    assert.equal(res.status, 200);
    return res.json();
  };

  // ① 수집 전 스냅샷 — 영수증은 '미확인'이고 확정 0이 아니다.
  const before = M.buildModel({ config: config(), response: await read(), dailies: [], now: NOW });
  assert.equal(before.reconcile.status, 'receiver_alive');
  assert.equal(before.reconcile.confirmedZero, false);
  const beforeText = M.receiptText(before, 'ko');
  assert.match(beforeText, /확정 0: 아니오 \(수집 증거 없음\)/);
  assert.equal(/확정 0: 예/.test(beforeText), false);

  // ② 수집 후 — 완전 마감 + 총계 1, 역시 확정 0이 아니다. 영수증 숫자가 응답과 같다.
  const after = M.buildModel({ config: config(), response: await read(), dailies: [], now: NOW });
  assert.equal(after.reconcile.status, 'complete');
  assert.equal(after.reconcile.windowClosed, true);
  assert.equal(after.reconcile.confirmedZero, false);
  assert.equal(after.groups.find((g) => g.id === 'training').total, 1, 'summary 총계 1건이 영수증까지 온다');
  const afterText = M.receiptText(after, 'ko');
  assert.equal(/확정 0:/.test(afterText), false, '방문이 있으면 확정 0 줄은 숨긴다');
  assert.match(afterText, /학습용[^\n]*1건/);
  assert.equal(/확정 0: 예/.test(afterText), false);
});

test('공개 읽기: 고정 창이면 일별 막대를 그리지 않고, 화면이 그 이유를 말한다', async () => {
  const { response, dailies } = await receiverFixture();
  const fixed = { ...response, window: { ...response.window, fixed: true } };
  const model = M.buildModel({ config: config(), response: fixed, dailies, now: NOW });
  assert.equal(model.trendAvailable, false);
  assert.equal(model.trend.length, 0, '공개 창을 일별로 나눈 척하지 않는다');
  assert.match(M.t('trend.publicFixed'), /fixed 7-day total/);
  // 공개 모드에서는 일별 요청 자체를 보내지 않는다(보내도 같은 합계가 온다).
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /cfg\.publicRead \? \[\] : M\.lastDates\(end, 7\)/);
  try {
    M.setLang('ko');
    assert.match(M.t('trend.publicFixed'), /공개 읽기/);
  } finally {
    M.setLang('en');
  }
});

test('수집기: 설정한 목록 밖의 봇은 0이 아니라 “미수집”으로 표시한다', () => {
  const cfg = config({ collector_bots: ['gptbot', 'oai_searchbot'] });
  const model = M.buildModel({
    config: cfg,
    response: { schema_version: '1.0', window: { days: 7, end: TODAY }, summary: {} },
    dailies: [],
    now: NOW
  });
  assert.equal(model.collector.configured, true);
  assert.equal(model.collector.notCollected.length, 23);
  assert.ok(model.collector.notCollected.includes('claude_bot'));
  assert.equal(model.collector.notCollected.includes('gptbot'), false);
  // 목록을 안 적으면 전부 수집 대상이다(기본: 문서의 25종 정규식)
  const all = M.buildModel({ config: config(), response: { schema_version: '1.0', window: { days: 7, end: TODAY }, summary: {} }, dailies: [], now: NOW });
  assert.equal(all.collector.notCollected.length, 0);
});

// ─────────────────────────────────────────────────────────────
// D. 7일 차트 — 그날의 0이 '0건'인지 '미확인'인지 (v0.5.3)
// ─────────────────────────────────────────────────────────────
/** 날짜별 상태·방문 수를 지정해 7일 응답과 일별 응답을 만든다(수신기 판정 값을 그대로 넣는다). */
function trendFixture(response, plan) {
  const dates = M.lastDates(response.window.end, 7);
  const dailies = dates.map((date, i) => {
    const p = plan[i] || {};
    const body = {
      schema_version: '1.0',
      window: { days: 1, start: date, end: date, timezone: 'Asia/Seoul' },
      summary: {
        ai_citation: { total: p.cite || 0 },
        training: { total: p.train || 0 },
        search_engine: { total: 0 },
        excluded: { total: 0 },
        unknown: { total: 0 },
      },
    };
    return { date, body: p.missing ? null : body };
  });
  const reconcile = dates.map((date, i) => ({
    date,
    status: (plan[i] || {}).status || 'complete',
    reason: '',
    coverage: 'full',
    stale_rejected_lines: 0,
    rate_limited_lines: 0,
  }));
  const count = (s) => reconcile.filter((r) => r.status === s).length;
  return {
    response: {
      ...response,
      reconcile_status: 'partial_missing',
      window_closed: false,
      confirmed_zero: false,
      confirmed_zero_reason: 'partial_missing',
      reconcile_days: { complete: count('complete'), receiver_alive: count('receiver_alive'), partial_missing: count('partial_missing'), not_closed: count('not_closed'), target: 6 },
      reconcile,
    },
    dailies,
  };
}

// 12/04 마감(0) · 12/05 미마감(0) · 12/06 수집 미확인(0) · 12/07 일부 누락(인용 2) · 12/08 마감(1) · 12/09 일별 응답 누락 · 12/10 미마감(0)
const MIXED_PLAN = [
  { status: 'complete' },
  { status: 'not_closed' },
  { status: 'receiver_alive' },
  { status: 'partial_missing', cite: 2 },
  { status: 'complete', cite: 1 },
  { status: 'complete', missing: true },
  { status: 'not_closed' },
];

async function mixedModel() {
  const { response } = await receiverFixture();
  const { response: body, dailies } = trendFixture(response, MIXED_PLAN);
  return M.buildModel({ config: config(), response: body, dailies, now: NOW });
}

test('7일 차트: 마감된 날의 0만 “0건”이고 나머지는 수신 상태를 보여 준다', async () => {
  const model = await mixedModel();
  const d = model.trend;
  assert.deepEqual([...d.map((x) => M.trendDayReading(x, 'ko').state)], ['complete', 'not_closed_past', 'receiver_alive', 'partial_missing', 'complete', 'missing', 'not_closed'],
    '지난 날의 not_closed는 not_closed_past, 열린 오늘만 not_closed');
  assert.deepEqual(Object.keys(M.TREND_DAY_STATES).sort(),
    ['not_closed', 'not_closed_past', 'partial_missing', 'pending_identity', 'pre_install', 'receiver_alive', 'unknown'],
    'complete만 확정 0이고 나머지는 다른 상태다');

  const ko = (i, v) => M.trendBarView(d[i], v, 'p', 'ko');

  // 마감된 날의 0 — 그대로 0건
  assert.equal(ko(0, d[0].ai_citation).isVoid, false, '마감된 날의 0은 측정값이다');
  assert.match(ko(0, d[0].ai_citation).tooltip, /0건$/, '마감된 날의 0은 0건이다');

  // 지난 날의 not_closed — '오늘 · 집계 중'이 아니라 '수신 기록 없음'이다(Claude 16 P0)
  const past = ko(1, d[1].ai_citation);
  assert.equal(past.isVoid, true, '지난날 기록 없음은 미확정이다');
  assert.match(past.tooltip, /수신 기록 없음/);
  assert.equal(/오늘 · 집계 중/.test(past.tooltip), false, '지난 날을 오늘이라 부르지 않는다');

  // 열린 오늘(not_closed)의 0 — 오늘 · 집계 중
  const open = ko(6, d[6].ai_citation);
  assert.equal(open.isVoid, false, '오늘은 집계 중이다');
  assert.match(open.tooltip, /오늘 · 집계 중/);
  assert.equal(/0건/.test(open.tooltip), false, '집계 중인 날의 0을 0건이라 부르지 않는다');

  // 수집 증거 없음(receiver_alive)의 0 — 기록 없음
  const alive = ko(2, d[2].ai_citation);
  assert.equal(alive.isVoid, true);
  assert.match(alive.tooltip, /기록 없음$/);
  assert.equal(/0건/.test(alive.tooltip), false);

  // 일부 도착(partial_missing) — 양수는 N건 · 일부 도착, 0은 일부 도착
  const partialPositive = ko(3, d[3].ai_citation);
  assert.equal(partialPositive.isVoid, false, '도착한 방문은 관측값으로 그린다');
  assert.equal(partialPositive.showValue, true);
  assert.match(partialPositive.tooltip, /2건 · 일부 도착/);
  const partialZero = ko(3, d[3].training);
  assert.equal(partialZero.isVoid, true);
  assert.match(partialZero.tooltip, /일부 도착/);
  assert.equal(/0건/.test(partialZero.tooltip), false);

  // 일별 응답 자체가 없는 날 — 응답 없음
  const holed = ko(5, 0);
  assert.equal(holed.isVoid, true);
  assert.match(holed.tooltip, /응답 없음/);
  assert.equal(/0건/.test(holed.tooltip), false);

  // 설치 전 날
  const pre = M.trendBarView({ date: '2026-12-09', status: 'pre_install', missing: false }, 0, 'p', 'ko');
  assert.equal(pre.isEmpty, true);
  assert.equal(pre.isVoid, false);
  assert.match(pre.tooltip, /설치 전/);

  // 영어도 같은 판정을 같은 말로 한다
  assert.match(M.trendBarView(d[0], 0, 'p', 'en').tooltip, /0 visits$/);
  assert.match(M.trendBarView(d[1], 0, 'p', 'en').tooltip, /No records$/, '지난 날의 not_closed는 No records');
  assert.match(M.trendBarView(d[6], 0, 'p', 'en').tooltip, /Today \(collecting\)/, '열린 오늘만 Today (collecting)');
  assert.match(M.trendBarView(d[2], 0, 'p', 'en').tooltip, /No records$/);
  assert.match(M.trendBarView(d[3], 2, 'p', 'en').tooltip, /2 visits · partially arrived/);
  assert.match(M.trendBarView(d[3], 0, 'p', 'en').tooltip, /Partially arrived/);
  assert.equal(M.trendBarView(d[6], 0, 'p', 'en').isVoid, false);
  assert.equal(/0 visits/.test(M.trendBarView(d[6], 0, 'p', 'en').tooltip), false);
  assert.equal(M.trendBarView(d[1], 0, 'p', 'en').isVoid, true, '지난날 기록 없음은 미확정이다');
});

test('일별 표시 · 마감일의 목적 값 누락, 확정 0, 일부 도착 0과 수집 증거 없음은 구별된다', () => {
  for (const missing of [null, undefined]) {
    const day = { status: 'complete' };
    const absent = M.trendBarView(day, missing, 'AI 인용', 'ko');
    assert.equal(absent.kind, 'void');
    assert.equal(absent.observed, null);
    assert.match(absent.tooltip, /미측정/);
    assert.doesNotMatch(absent.tooltip, /0건/);
    assert.match(M.trendBarView(day, missing, 'AI citation', 'en').tooltip, /Not measured/);
  }
  for (const [status, value, kind, observed] of [
    ['complete', 0, 'level0', 0],
    ['partial_missing', 0, 'pending', null],
    ['partial_missing', 2, 'pending', 2],
    ['receiver_alive', 0, 'void', null],
    ['pre_install', null, 'pre', null],
  ]) {
    const view = M.trendBarView({ status }, value, 'AI 인용', 'ko');
    assert.equal(view.kind, kind, status);
    assert.equal(view.observed, observed, status);
    assert.equal(view.tooltip.includes('0건'), kind === 'level0', status);
  }
});

test('7일 차트: 화면은 그날의 판정을 모델에서 받아 그리고, 안내문이 미확인·일부 누락을 설명한다', async () => {
  const ui = scriptBlock('bot-monitor-ui');
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  assert.match(ui, /M\.trendBarView\(/, '화면은 모델의 관측값과 일별 상태를 함께 받는다');
  assert.match(trendFn, /dayView\(d, purpose\)/, '차트는 선택한 목적의 관측값을 읽는다');
  assert.match(ui, /legend\('void', t\('trend\.legendVoid'\)\)/, '미측정 범례가 있다');
  assert.equal(/0건|0 visits/.test(trendFn), false, '차트가 0을 직접 문자열로 만들지 않는다');
  assert.match(trendFn, /trend\.unconfirmed/, '미확인 안내문');
  assert.match(trendFn, /trend\.partial/, '일부 누락 안내문');
  assert.match(HTML, /\.day \.pair i\.void[^{]*\{[^}]*height:(?:[89]|1[0-2])px/, '미측정 표식은 8~12px');
  assert.doesNotMatch(HTML, /\.day \.pair i\.void[^{]*\{[^}]*height:100%/, '미측정이 최대 높이의 막대로 보이지 않는다');
  assert.match(HTML, /\.legend i\.void\{/, '범례에도 미측정 표식이 있다');

  const model = await mixedModel();
  try {
    M.setLang('ko');
    assert.match(M.t('trend.unconfirmed', { n: 2 }), /2일.*확정할 수 없/);
    assert.doesNotMatch(M.t('trend.unconfirmed', { n: 2 }), /빗금/);
    assert.match(M.t('trend.partial', { n: 1 }), /1일은 일부만 도착했습니다/);
    M.setLang('en');
    assert.match(M.t('trend.unconfirmed', { n: 2 }), /2 day.*unconfirmed/);
    assert.doesNotMatch(M.t('trend.unconfirmed', { n: 2 }), /hatch/i);
    assert.match(M.t('trend.partial', { n: 1 }), /1 day\(s\) arrived only in part/);
  } finally {
    M.setLang('en');
  }
  assert.equal(model.trend.filter((d) => !d.missing && d.status !== 'complete' && d.status !== 'partial_missing').length, 3, '미확인·미마감 날 3일(12/05·12/06·12/10)');
});

test('영수증·내보내기: 차트와 같은 날 목록을 같은 말로 적고, 모든 날 마감일 때만 확정 0이라 적는다', async () => {
  const model = await mixedModel();
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /아직 모르는 날: /, '차트의 미확정 날을 내보내기 문장에도 적는다');
  assert.match(ko, /12\/05 \(수신 기록 없음\)/, '지난 날은 오늘로 부르지 않는다');
  assert.match(ko, /12\/10 \(오늘 · 집계 중\)/, '열린 오늘만 집계 중이다');
  assert.match(ko, /12\/06 \(기록 없음\)/);
  assert.match(ko, /12\/07 \(일부 도착\)/);
  assert.match(ko, /12\/09 \(응답 없음\)/);
  assert.equal(/12\/04 \(/.test(ko), false, '마감된 날은 이 목록에 없다');
  assert.equal(/확정 0:/.test(ko), false, '방문이 있으면 확정 0 줄은 숨긴다');

  const en = M.receiptText(model, 'en');
  assert.match(en, /Days not fully known: /);
  assert.match(en, /12\/05 \(No records\)/, '지난 날은 Today (collecting)이 아니다');
  assert.match(en, /12\/10 \(Today \(collecting\)\)/, '열린 오늘만 집계 중이다');
  assert.match(en, /12\/07 \(Partially arrived\)/);

  // 차트 툴팁의 태그와 내보내기 문장의 태그가 글자까지 같다
  for (const i of [1, 2, 3, 5]) {
    const tag = M.trendDayReading(model.trend[i], 'ko').tag;
    assert.ok(ko.includes('(' + tag + ')'), `차트와 같은 태그 “${tag}”`);
  }

  // 모든 날이 마감이면 그때만 '0은 확정 0'
  const { response, dailies } = await receiverFixture();
  const dates = M.lastDates(response.window.end, 7);
  const closed = M.buildModel({
    config: config(),
    response: {
      ...response,
      reconcile_status: 'complete',
      window_closed: true,
      confirmed_zero: true,
      confirmed_zero_reason: '',
      reconcile_days: { complete: 6, receiver_alive: 0, partial_missing: 0, not_closed: 1, target: 6 },
      reconcile: dates.map((date) => ({ date, status: 'complete', reason: 'closed', coverage: 'full', stale_rejected_lines: 0, rate_limited_lines: 0 })),
    },
    dailies,
    now: NOW,
  });
  const closedKo = M.receiptText(closed, 'ko');
  assert.match(closedKo, /모든 날 마감 — 0은 확정 0입니다\./);
  assert.equal(/0이 확정 0이 아닌 날/.test(closedKo), false);
  assert.match(M.receiptText(closed, 'en'), /Every day closed — a 0 is a confirmed zero\./);
});

test('영수증·내보내기: 마감되지 않은 날이 있으면 빈 기록의 0도 확정 0으로 읽지 않게 적는다', async () => {  const dates = M.lastDates(TODAY, 7);
  const plan = dates.map((date, i) => ({ status: i === 6 ? 'not_closed' : 'receiver_alive' }));
  const body = {
    schema_version: '1.0',
    site: 'velnoc-com',
    generated_at: NOW.toISOString(),
    window: { days: 7, start: dates[0], end: TODAY, timezone: 'Asia/Seoul' },
    purpose_separation: { sum_across_purposes: false, headline: 'ai_citation', rule: 'x' },
    summary: {},
    feed_status: 'fresh',
    feeds: [],
    reconcile_status: 'receiver_alive',
    window_closed: false,
    confirmed_zero: false,
    confirmed_zero_reason: 'no_site_collection_evidence',
    reconcile_days: { complete: 0, receiver_alive: 6, partial_missing: 0, not_closed: 1, target: 6 },
    reconcile: dates.map((date, i) => ({ date, status: plan[i].status, reason: 'no_site_collection_evidence', coverage: 'full', stale_rejected_lines: 0, rate_limited_lines: 0 })),
  };
  const model = M.buildModel({ config: config(), response: body, dailies: [], now: NOW });
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /이 기간에 기록된 봇 방문이 없습니다/);
  assert.match(ko, /마감되지 않은 날이 있어 이 0은 확정 0이 아닙니다/, '빈 기록도 확정 0으로 읽히지 않는다');
  assert.match(M.receiptText(model, 'en'), /Some days are not closed, so this 0 is not a confirmed zero/);
  assert.equal(/확정 0: 예/.test(ko), false);
});

test('7일 차트: 날짜별 판정을 안 보내는 예전 수신기도 0을 확정 0으로 부르지 않는다 (마감 판정 미수신)', async () => {
  // v0.5.2 이전 수신기 — 응답에 reconcile 배열이 없다. 막대는 숨기지 않고 그리되, 0을 확정 0이라 부르지 않는다.
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date, i) => ({
    date,
    body: {
      schema_version: '1.0',
      window: { days: 1, start: date, end: date, timezone: 'Asia/Seoul' },
      summary: { ai_citation: { total: i === 2 ? 2 : 0 }, training: { total: 0 } },
    },
  }));
  const body = {
    schema_version: '1.0',
    site: 'velnoc-com',
    generated_at: NOW.toISOString(),
    window: { days: 7, start: dates[0], end: TODAY, timezone: 'Asia/Seoul' },
    summary: { ai_citation: { total: 2, by_bot: { oai_searchbot: 2 } } },
  };
  const model = M.buildModel({ config: config(), response: body, dailies, now: NOW });
  assert.equal(model.reconcile.dayStatusAvailable, false);
  assert.equal(model.trend.length, 7);
  assert.equal(model.trend.every((d) => d.status === 'legacy'), true, '날짜별 판정이 없으면 legacy');

  const zero = M.trendBarView(model.trend[0], 0, 'p', 'ko');
  assert.equal(zero.isVoid, false, '레거시 상태 미수신은 별도로 표시한다');
  assert.match(zero.tooltip, /0건 · 상태 미수신/);
  assert.equal(/확정/.test(zero.tooltip), false);
  assert.match(M.trendBarView(model.trend[0], 0, 'p', 'en').tooltip, /0 visits · day status unavailable/);

  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /아직 모르는 날: .*\(상태 미수신\)/, '영수증도 확정 0을 만들지 않는다');
  assert.equal(/확정 0: 예/.test(ko), false);

  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /trend\.noDayStatus/, '화면이 판정을 안 보내는 수신기라고 말한다');
  assert.match(M.t('trend.noDayStatus'), /day status unavailable/, '판정을 모를 때의 안내');
  assert.match(M.t('trend.noDayStatus', null, 'ko'), /상태 미수신/);
});

// ─────────────────────────────────────────────────────────────
// E. P0 UX — 설치 전·신원 확인 중·모바일 탭·토큰 기억 (2026-12-12)
// ─────────────────────────────────────────────────────────────
// ── v0.5.4 P0: 설치일 추정 금지 · 분모 · 고정 창 · 어휘 (Codex 재검토) ──────────
function ossConfig() {
  return {
    siteName: 'Example', siteSlug: 'example-com', apiBaseUrl: 'https://receiver.example.com',
    configured: true, publicRead: false, windowDays: 7, problems: [], demo: false, coverage: 'all'
  };
}
function dailyBody(date) {
  return {
    schema_version: '1.0',
    window: { days: 1, start: date, end: date, timezone: 'Asia/Seoul' },
    summary: {
      ai_citation: { total: 1, verified_bot: 1, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      training: { total: 2, verified_bot: 2, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      search_engine: { total: 3, verified_bot: 3, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
    },
  };
}
function periodBody(dates, reconcile, extra) {
  return Object.assign({
    schema_version: '1.0',
    window: { days: 7, start: dates[0], end: TODAY, timezone: 'Asia/Seoul' },
    summary: {
      ai_citation: { total: 4, verified_bot: 3, unverified: 1, not_checked: 0, not_verifiable: 0, by_bot: {} },
      training: { total: 8, verified_bot: 8, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
      search_engine: { total: 12, verified_bot: 12, unverified: 0, not_checked: 0, not_verifiable: 0, by_bot: {} },
    },
    feed_status: 'fresh',
    feeds: [],
    reconcile_status: 'partial_missing',
    confirmed_zero: false,
    reconcile,
  }, extra || {});
}

test('설치일 없음 + 앞 3일 조회 실패: 실패일을 설치 전으로 지우지 않고 분모에 남긴다 (Codex P0)', () => {
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date, i) => ({ date, body: i >= 3 ? dailyBody(date) : null }));
  const body = periodBody(dates, dates.map((d, i) => ({ date: d, status: i < 3 ? 'partial_missing' : 'complete', reason: 'heartbeat_gap', coverage: 'partial' })));
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.equal(model.installStart, '', '첫 성공 응답을 설치일로 추정하지 않는다');
  assert.deepEqual([...model.trend.slice(0, 3).map((d) => d.status)], ['missing', 'missing', 'missing'], '응답 못 받은 날은 missing(응답 없음)이다');
  assert.ok(!model.trend.some((d) => d.status === 'pre_install'), '설치 전으로 지워진 날이 없다');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: \d+\/6/);
  assert.ok(!/설치 전/.test(ko), '영수증에 설치 전이 찍히지 않는다');
  const miss = M.trendBarView(model.trend[0], 0, 'p', 'ko');
  assert.equal(miss.isVoid, true, '응답 없는 날은 미측정이다');
});

test('설치 전: 서버가 명시한 install_start·pre_install 판정만 분모에서 뺀다', () => {
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date, i) => ({ date, body: i >= 3 ? dailyBody(date) : null }));
  const body = periodBody(
    dates,
    dates.map((d, i) => ({ date: d, status: i < 3 ? 'pre_install' : 'complete', reason: i < 3 ? 'before_install' : 'closed', coverage: 'full' })),
    { install_start: dates[3], reconcile_status: 'complete' }
  );
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.equal(model.installStart, dates[3], '서버가 준 install_start를 쓴다');
  assert.deepEqual([...model.trend.slice(0, 3).map((d) => d.status)], ['pre_install', 'pre_install', 'pre_install']);
  assert.equal(model.trend[3].status, 'complete');
  const pre = M.trendBarView(model.trend[0], 0, 'p', 'ko');
  assert.equal(pre.isEmpty, true, '설치 전은 막대를 그리지 않는다');
  assert.equal(pre.isVoid, false, '설치 전은 별도로 표시한다');
  assert.match(pre.tooltip, /설치 전/);
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /설치 전: 3/, '영수증도 설치 전 날을 센다');
  assert.match(ko, /기록 도착: 3\/3/);
});

test('전부 설치 전이면 분모 0을 "미측정"으로 적는다 (0/0 금지)', () => {
  const dates = M.lastDates(TODAY, 7);
  const body = periodBody(
    dates,
    dates.map((d) => ({ date: d, status: 'pre_install', reason: 'before_install', coverage: 'full' })),
    { install_start: dates[6], summary: {} }
  );
  const model = M.buildModel({ config: ossConfig(), response: body, dailies: dates.map((d) => ({ date: d, body: null })), now: NOW });
  assert.equal(model.reconcile.days.target, 0);
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /미측정/);
  assert.ok(!/기록 도착: 0\/0/.test(ko), '0/0을 찍지 않는다');
  assert.match(M.t('trend.closedUnmeasured'), /not measured/);
  assert.match(M.t('hero.closedUnmeasured', null, 'ko'), /미측정/);
});

test('고정 창(공개 읽기): 서버가 준 판정 대상 일수를 분모로 쓴다 (6/0 금지)', () => {
  const dates = M.lastDates(TODAY, 7);
  const body = periodBody(dates, [], {
    window: { days: 7, start: dates[0], end: TODAY, timezone: 'Asia/Seoul', fixed: true },
    reconcile_days: { complete: 6, receiver_alive: 0, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const model = M.buildModel({ config: ossConfig(), response: body, dailies: [], now: NOW });
  assert.equal(model.trendAvailable, false);
  assert.equal(model.reconcile.days.target, 6, '서버가 준 분모를 유지한다');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 6\/6/);
  assert.ok(!/6\/0/.test(ko), '분모가 0으로 떨어지지 않는다');
});

test('renderTrend: 화면 범위에 없는 str()을 부르지 않는다 (ReferenceError 회귀 방지)', () => {
  const ui = scriptBlock('bot-monitor-ui');
  // 'M.str(' 은 되지만 스코프 밖 'str(' 직접 호출은 금지 — 모델 블록에만 있는 함수다.
  const codeOnly = ui.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  const bare = [...codeOnly.matchAll(/[^.\w$]str\(/g)].map((m) => m[0]);
  assert.deepEqual(bare, [], 'UI 블록에서 str() 직접 호출 0건');
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  assert.match(trendFn, /safeStr\(model\.installStart\)/, '설치일은 지역 헬퍼로 읽는다');
});

test('모바일 상세: 목적 3종(전통 검색 포함)과 신원 4칸 수치를 모두 적는다', () => {
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date) => ({ date, body: dailyBody(date) }));
  const body = periodBody(dates, dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: '', coverage: 'full' })), { reconcile_status: 'complete', window_closed: false });
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.deepEqual({ ...model.trend[0].verif }, { verified_bot: 6, not_checked: 0, not_verifiable: 0, unverified: 0, mismatch: 0 }, '그날 응답의 신원 상태를 모델이 들고 있다');
  const ui = scriptBlock('bot-monitor-ui');
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  assert.match(trendFn, /groupLabel\('search_engine'/, '상세 카드에 전통 검색 건수');
  assert.match(trendFn, /M\.VERIFICATIONS\.filter/, '상세 카드에 신원 칸(0인 신원 다름은 숨김)');
  assert.match(trendFn, /M\.identityCounts\(row\)/, '선택한 목적의 신원을 읽는다');
  assert.match(trendFn, /identity\[v\.id\]/, '칸마다 수치를 채운다');
});

test('어휘: 판정이 끝난 unverified는 "대역 밖", 실제 불일치만 "신원 다름"', () => {
  assert.equal(M.t('ver.unverified', null, 'ko'), '대역 밖');
  assert.equal(M.t('ver.mismatch', null, 'ko'), '신원 다름');
  assert.equal(M.t('ver.unverified', null, 'en'), 'Outside official range');
  assert.equal(M.t('ver.mismatch', null, 'en'), 'Different network');
  const footer = M.t('footer.readB', { verifiable: 11, total: 25 }, 'ko');
  assert.match(footer, /신원 미확인/);
  assert.match(footer, /spoofed_bot/);
});

test('연결 필요: 설정된 주소에 토큰이 없으면 "샘플 · 미연결"이 아니라 "연결 필요"로 말한다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /t\('badge\.needToken'\)/);
  assert.match(ui, /t\('banner\.needToken'\)/);
  assert.equal(M.t('badge.needToken', null, 'ko'), '연결 필요');
  assert.match(M.t('banner.needToken', null, 'ko'), /토큰이 없어 연결 대기 중/);
  const setupFn = ui.slice(ui.indexOf('function renderSetup'), ui.indexOf('function renderError'));
  assert.match(setupFn, /var needToken = !cfg\.demo && cfg\.configured && !cfg\.publicRead && !state\.token/, '설정됨·토큰 없음 판정');
  const modelFn = ui.slice(ui.indexOf('function renderModel'), ui.indexOf('async function load'));
  assert.match(modelFn, /if \(needToken\) \{/, '샘플 분기에서 연결 필요로 갈라진다');
});

test('기억 해제: 체크를 끄는 즉시 영구 사본(localStorage)을 지운다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /el\.rememberChk\.addEventListener\('change'/, '독립 change 처리기');
  const handler = ui.slice(ui.indexOf("el.rememberChk.addEventListener('change'"));
  const body = handler.slice(0, handler.indexOf('});'));
  assert.match(body, /vaultPersist\.clearAll\(\)/, '영구 사본을 그 자리에서 지운다');
  assert.match(body, /storeSet\(REMEMBER_KEY/, '해제 상태를 저장해 새로고침에도 체크가 되살아나지 않는다');
  assert.match(body, /vault\.save\(/, '남은 토큰은 이 탭(세션)에만 둔다');
});

test('오류 전환: 직전 모델을 버려 이전 숫자가 되살아나지 않는다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  const errFn = ui.slice(ui.indexOf('function renderError'), ui.indexOf('function flagOf'));
  assert.match(errFn, /state\.model = null;/, '오류 화면에서 직전 모델을 비운다');
});

test('토큰 기억: 체크했을 때만 localStorage 보관소에 주소별 키로 남긴다', () => {
  const fake = {
    data: new Map(),
    getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
    setItem(k, v) { this.data.set(k, String(v)); },
    removeItem(k) { this.data.delete(k); },
    key(i) { return [...this.data.keys()][i] ?? null; },
    get length() { return this.data.size; }
  };
  const persist = M.createTokenVault(fake);
  assert.equal(persist.save('https://a.example', 'T1'), true);
  assert.equal(fake.data.get('bot-monitor:token:https://a.example'), 'T1', '기억한 토큰은 이 브라우저에 남는다');
  assert.equal(persist.load('https://b.example'), '', '다른 주소에는 쓰지 않는다');
  assert.equal(persist.save('http://a.example', 'T2'), false, '평문 HTTP에는 기억하지 않는다');

  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /rememberChk/, '기억 체크 상자가 있다');
  assert.match(ui, /vaultPersist/, '기억 전용 보관소를 따로 둔다');
  assert.match(ui, /remember \? vaultPersist\.save/, '체크한 경우에만 기억 보관소에 쓴다');
  assert.match(HTML, /data-i18n="setup\.shareWarn"/, '보기 링크 공유 전 토큰 지우기 안내가 있다');
});

test('#token= 원클릭 링크: 읽자마자 주소창에서 지운다 (히스토리·스크린샷에 남기지 않음)', () => {
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /location\.hash/);
  assert.match(ui, /replaceState\(null, '', window\.location\.pathname \+ window\.location\.search\)/);
  assert.match(ui, /HASH_TOKEN/);
  assert.match(ui, /state\.token = HASH_TOKEN \|\| sessToken \|\| keptToken/, '해시 토큰이 있으면 바로 읽는다');
});

test('모바일: 막대를 탭하면 그 날의 상세가 바로 아래에 뜬다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  assert.match(trendFn, /daydetail/);
  assert.match(trendFn, /addEventListener\('click'/);
  assert.match(trendFn, /role: 'button'/);
  assert.match(HTML, /\.daydetail\{/, '상세 카드 스타일');
  assert.match(HTML, /\.day \.pair i\.pre\{/, '설치 전 막대 스타일');
});

test('미연결(설정됨·토큰 없음): 샘플 숫자를 실측처럼 그리지 않는다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  assert.match(ui, /tokenBlocked/, '토큰이 없으면 모델 숫자를 숨긴다');
  assert.match(ui, /!state\.config\.publicRead && !state\.token/);
  assert.match(ui, /view !== 'error' && !tokenBlocked/);
});

// ── v0.5.4 P0 (Claude 교차 검증 16) — 저장소 차단 · 지난날 · 신원 수 일치 · 토큰 지우기 ──
test('#token 소거는 저장소 접근보다 먼저 온다 (sessionStorage SecurityError에도 주소에 토큰이 남지 않는다)', () => {
  const ui = scriptBlock('bot-monitor-ui');
  const hashAt = ui.indexOf('var HASH_TOKEN');
  const vaultAt = ui.indexOf('createTokenVault(window.sessionStorage)');
  assert.ok(hashAt > 0 && vaultAt > 0);
  assert.ok(hashAt < vaultAt, 'HASH_TOKEN(주소 소거)이 세션 보관소 생성보다 먼저다');
  assert.match(ui, /try \{ return M\.createTokenVault\(window\.sessionStorage\); \} catch \(e\) \{ return M\.createTokenVault\(null\); \}/,
    'sessionStorage 생성도 try/catch로 감싼다');
  assert.match(ui, /try \{ return M\.createTokenVault\(window\.localStorage\); \} catch \(e\)/);
  assert.match(ui, /replaceState\(null, '', window\.location\.pathname \+ window\.location\.search\)/);
});

test('신원: not_checked는 "신원 미확인", unverified는 "대역 밖", mismatch만 "신원 다름"', () => {
  assert.equal(M.t('ver.not_checked', null, 'ko'), '신원 미확인');
  assert.equal(M.t('ver.unverified', null, 'ko'), '대역 밖');
  assert.equal(M.t('ver.mismatch', null, 'ko'), '신원 다름');
  assert.equal(M.t('ver.not_checked', null, 'en'), 'Not confirmed');
  assert.equal(M.t('ver.unverified', null, 'en'), 'Outside official range');
  assert.equal(M.t('ver.mismatch', null, 'en'), 'Different network');
  assert.equal(M.t('trend.pendingNote', { range: '12/05' }, 'ko').indexOf('확인하는 단계'), -1, '재검증이 없는 곳에 "확인하는 단계"를 쓰지 않는다');
});

test('신원: 칩·영수증·상세가 같은 수를 센다 (model.identity 한 곳)', () => {
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date) => ({ date, body: dailyBody(date) }));
  const body = periodBody(dates, dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: '', coverage: 'full' })), { reconcile_status: 'complete' });
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  const sum = model.groups.filter((g) => g.id !== 'excluded').reduce((n, g) => n + g.counts.not_checked, 0);
  assert.equal(model.identity.not_checked, sum, '합계는 그룹 검증 칸에서만 센다');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, new RegExp('신원 미확인 ' + model.identity.not_checked + '건'), '영수증 줄이 같은 수');
  const ui = scriptBlock('bot-monitor-ui');
  const chipFn = ui.slice(ui.indexOf('function renderLiveNotice'), ui.indexOf('function renderModel'));
  assert.match(chipFn, /model\.identity\.not_checked/, '칩도 같은 출처');
  assert.match(chipFn, /신원 미확인/, '칩 문구도 신원 미확인');
});

test('지난날 기록 없음(A 설치 전)과 수신기 정지(B)를 다른 말로 적는다', () => {
  const dates = M.lastDates(TODAY, 7);
  // A — 12-10 설치: 앞 3일은 서버가 pre_install로 명시
  const bodyA = periodBody(dates, dates.map((d, i) => ({ date: d, status: i < 3 ? 'pre_install' : (i === 6 ? 'not_closed' : 'complete'), reason: '', coverage: 'full' })), { install_start: dates[3], reconcile_status: 'complete' });
  const modelA = M.buildModel({ config: ossConfig(), response: bodyA, dailies: dates.map((d, i) => ({ date: d, body: i >= 3 ? dailyBody(d) : null })), now: NOW });
  const koA = M.receiptText(modelA, 'ko');
  // B — 설치 전 표시가 없고 4일이 수신기 정지(기록 없음)
  const bodyB = periodBody(dates, dates.map((d, i) => ({ date: d, status: i >= 2 && i <= 5 ? 'receiver_alive' : (i === 6 ? 'not_closed' : 'complete'), reason: 'no_site_collection_evidence', coverage: 'none' })), { reconcile_status: 'partial_missing' });
  const modelB = M.buildModel({ config: ossConfig(), response: bodyB, dailies: dates.map((d, i) => ({ date: d, body: (i < 2 || i === 6) ? dailyBody(d) : null })), now: NOW });
  const koB = M.receiptText(modelB, 'ko');
  assert.match(koA, /설치 전: 3/);
  assert.equal(/설치 전:/.test(koB), false, 'B에는 설치 전이 없다');
  assert.match(koB, /기록 없음: 4/);
  assert.notEqual(koA, koB, 'A와 B의 영수증이 글자까지 같지 않다');
  // 지난 날 not_closed(본문 없는 날)는 '오늘 · 집계 중'이라 부르지 않는다
  const pastClosed = M.trendDayReading({ date: '2026-12-09', status: 'not_closed', isToday: false }, 'ko');
  assert.equal(pastClosed.state, 'not_closed_past');
  assert.match(pastClosed.tag, /수신 기록 없음/);
  const todayClosed = M.trendDayReading({ date: '2026-12-10', status: 'not_closed', isToday: true }, 'ko');
  assert.match(todayClosed.tag, /오늘 · 집계 중/);
});

test('토큰 지우기는 기억 표시(bot-monitor:remember)까지 지운다', () => {
  const ui = scriptBlock('bot-monitor-ui');
  const purgeFn = ui.slice(ui.indexOf('function purgeToken'), ui.indexOf('function applyConfig'));
  assert.match(purgeFn, /clearRemember/, '기억 표시까지 지우는 분기');
  assert.match(purgeFn, /storeSet\(REMEMBER_KEY, ''\)/, 'remember 표시를 삭제한다');
  const clickFn = ui.slice(ui.indexOf("el.tokenClear.addEventListener('click'"));
  assert.match(clickFn.slice(0, 300), /purgeToken\(true\)/, "'토큰 지우기'가 그 분기를 쓴다");
});

// ─────────────────────────────────────────────────────────────
// F. v0.5.4 Codex 18) — 오늘만 503 · reconcile 행 누락 · 503 상세 · 별칭 정규화 (2026-12-12)
// ─────────────────────────────────────────────────────────────
function ledgerOf(model) { return M.dayLedger(model); }

test('분모: 오늘 일별 조회만 503이면 지난 6일 마감이 6/6을 유지한다 (오늘은 판정 대상 아님)', () => {
  const dates = M.lastDates(TODAY, 7);
  const rows = dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: i === 6 ? 'day_open' : 'closed', coverage: 'full' }));
  const dailies = dates.map((date, i) => ({ date, body: i === 6 ? null : dailyBody(date) }));
  const body = periodBody(dates, rows, {
    reconcile_status: 'complete',
    reconcile_days: { complete: 6, receiver_alive: 0, partial_missing: 0, not_closed: 1, target: 6 },
  });
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.equal(model.trend[6].isToday, true);
  assert.equal(model.trend[6].missing, true, '오늘 일별 조회는 503(응답 없음)이다');
  const L = ledgerOf(model);
  assert.equal(L.target, 6, '분모는 수신기가 준 판정 대상 6일');
  assert.equal(L.arrived, 6, '오늘의 실패로 분자를 깎지 않는다');
  const ko = M.receiptText(model, 'ko');
  const en = M.receiptText(model, 'en');
  assert.match(ko, /기록 도착: 6\/6/, '복사 영수증도 6/6');
  assert.match(en, /Records arrived: 6\/6/);
  assert.match(ko, /오늘 일별 조회: 응답 없음/, '오늘 실패는 따로 한 줄로 적는다');
  assert.equal(/기록 도착: [0-5]\/6/.test(ko), false, '5/6으로 떨어지지 않는다');

  // 네 곳이 한 함수(dayLedger)를 쓴다 — 각자 세면 6/6과 5/6이 갈린다.
  const ui = scriptBlock('bot-monitor-ui');
  const heroFn = ui.slice(ui.indexOf('function renderHero'), ui.indexOf('function renderGroups'));
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  const receiptFn = ui.slice(ui.indexOf('function renderReceipt'), ui.indexOf('function renderLiveNotice'));
  assert.match(heroFn, /M\.dayLedger\(/, '화면 옆 칸');
  assert.match(trendFn, /M\.dayLedger\(/, '차트 주석');
  assert.match(receiptFn, /M\.dayLedger\(/, '영수증 카드');
  const receiptTextFn = scriptBlock('bot-monitor-model').slice(scriptBlock('bot-monitor-model').indexOf('function receiptText'));
  assert.match(receiptTextFn, /dayLedger\(/, '복사 영수증');
  assert.equal(/target - miss\.length/.test(ui), false, '화면이 분자를 따로 세지 않는다');
});

test('분모: 지난 날 reconcile 행이 빠져도 화면·영수증이 같은 6/6을 쓴다 (같은 대상 날짜 집합)', () => {
  const dates = M.lastDates(TODAY, 7);
  const rows = dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: '', coverage: 'full' }))
    .filter((r) => r.date !== dates[2]); // 12-06 행만 누락 (일별 응답은 200)
  const dailies = dates.map((date, i) => ({ date, body: i === 6 ? null : dailyBody(date) }));
  const model = M.buildModel({ config: ossConfig(), response: periodBody(dates, rows), dailies, now: NOW });
  assert.equal(model.trend[2].status, 'unknown', '응답은 왔지만 그날 판정 행이 없다');
  assert.equal(model.trend[2].missing, false, '기록은 도착한 날이다');
  const L = ledgerOf(model);
  assert.equal(L.target, 6, '행이 하나 빠져도 분모는 창의 지난 날 6일');
  assert.equal(L.arrived, 6, '기록은 도착했으므로 분자도 6');
  assert.equal(L.unknown.length, 1, '0이 확정 0이 아닌 날로 따로 센다');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 6\/6/);
  assert.match(ko, /아직 모르는 날: 12\/06 \(상태 확인 중\)/, '판정 모르는 날은 같은 태그로 적는다');
  assert.equal(L.arrived, L.target, '분자·분모가 같은 식에서 나온다');
});

test('모바일 상세: 응답 없는(503) 날의 목적 3종은 0건이 아니라 미측정이다', () => {
  const dates = M.lastDates(TODAY, 7);
  const dailies = dates.map((date, i) => ({ date, body: i === 0 ? null : dailyBody(date) }));
  const body = periodBody(dates, dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: '', coverage: 'full' })));
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.equal(model.trend[0].ai_citation, null, '응답 없는 날의 목적 값은 null(0이 아니다)');
  const ui = scriptBlock('bot-monitor-ui');
  const trendFn = ui.slice(ui.indexOf('function renderTrend'), ui.indexOf('function renderReceipt'));
  assert.match(trendFn, /t\('day\.notMeasured'\)/, '상세가 미측정 문구로 적는다');
  assert.equal(/M\.visitsText\(M\.num\(d\.ai_citation\)/.test(trendFn), false, 'null을 0건으로 바꾸지 않는다');
  assert.equal(M.t('day.notMeasured', null, 'ko'), '미측정');
  assert.equal(M.t('day.notMeasured', null, 'en'), 'Not measured');
});

test('신원: 모바일 상세도 groupRow와 같은 정규화로 spoofed_bot을 신원 다름으로 센다', () => {
  const dates = M.lastDates(TODAY, 7);
  const spoofDaily = (date) => {
    const b = dailyBody(date);
    b.summary.ai_citation.spoofed_bot = 1;
    return b;
  };
  const dailies = dates.map((date, i) => ({ date, body: i === 6 ? null : spoofDaily(date) }));
  const body = periodBody(dates, dates.map((d, i) => ({ date: d, status: i === 6 ? 'not_closed' : 'complete', reason: '', coverage: 'full' })));
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW });
  assert.equal(model.trend[0].verif.mismatch, 1, '그날 spoofed_bot 1건이 신원 다름 1건으로 온다');
  const verLine = M.verLabel('mismatch', 'ko') + ' ' + model.trend[0].verif.mismatch;
  assert.match(verLine, /신원 다름 1/);

  // 표준 이름(spoofed_bot)과 계약 이름(mismatch)이 같이 오면 같은 수를 두 번 세지 않는다.
  const both = dailyBody(dates[1]);
  both.summary.ai_citation.mismatch = 2;
  both.summary.ai_citation.spoofed_bot = 1;
  const model2 = M.buildModel({
    config: ossConfig(),
    response: periodBody(dates, dates.map((d, i) => ({ date: d, status: 'complete', reason: '', coverage: 'full' }))),
    dailies: dates.map((date, i) => ({ date, body: i === 1 ? both : dailyBody(date) })),
    now: NOW,
  });
  assert.equal(model2.trend[1].verif.mismatch, 2, '별칭은 표준 이름이 없을 때만 센다');
});

// ─────────────────────────────────────────────────────────────
// G. v0.5.4 '기록 도착' 분자 — 수신 증거가 있는 지난 대상일만 도착 (2026-12-12 Codex 21 · Claude 22 L1~L6)
// ─────────────────────────────────────────────────────────────
// 정답 정의: '기록 도착' = 지난 판정 대상일 가운데 수신 증거가 있는 날 수.
//   증거 있음 complete · partial_missing · pending_identity
//   증거 없음 not_closed_past(설치 전·수신기 정지) · receiver_alive(사이트 수집 증거 없음) · 응답 없음
//   판정 행이 없는 날(unknown)은 그날 응답에 방문이 있을 때만 증거로 인정한다.
// 사례 날짜는 12-12(오늘) 기준 12-06~12-11(지난 6일)이다.
const NOW_L = new Date('2026-12-12T03:00:00.000Z');
const TODAY_L = '2026-12-12';
const L_DATES = M.lastDates(TODAY_L, 7);
function pubConfig() { return Object.assign(ossConfig(), { publicRead: true }); }
function lRows(statuses) { return L_DATES.map((date, i) => ({ date, status: statuses[i], reason: '', coverage: 'full' })); }
function periodBodyOn(end, reconcile, extra) {
  const body = periodBody(L_DATES, reconcile, extra);
  body.window = Object.assign({}, body.window, { end });
  return body;
}
function fixedBody(days) {
  return periodBodyOn(TODAY_L, [], {
    window: { days: 7, start: L_DATES[0], end: TODAY_L, timezone: 'Asia/Seoul', fixed: true },
    reconcile_days: days,
  });
}
function tokenBody(statuses, days) {
  return periodBodyOn(TODAY_L, lRows(statuses), { reconcile_days: days });
}
const L1_DAYS = { complete: 0, receiver_alive: 0, partial_missing: 0, not_closed: 7, target: 6 };
const L2_DAYS = { complete: 2, receiver_alive: 0, partial_missing: 0, not_closed: 5, target: 6 };
const L3_DAYS = { complete: 2, receiver_alive: 4, partial_missing: 0, not_closed: 1, target: 6 };

test("분자 L1: 공개 읽기 · 빈 D1(complete 0·receiver_alive 0·not_closed 7·target 6)은 0/6", () => {
  const model = M.buildModel({ config: pubConfig(), response: fixedBody(L1_DAYS), dailies: [], now: NOW_L });
  assert.equal(model.trendAvailable, false, '공개 읽기는 고정 창이다');
  const L = M.dayLedger(model);
  assert.equal(L.target, 6, '분모는 수신기가 준 판정 대상 6일');
  assert.equal(L.arrived, 0, '수집 근거가 없는 창은 도착 0일');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 0\/6/);
  assert.match(M.receiptText(model, 'en'), /Records arrived: 0\/6/);
  assert.equal(/기록 도착: 6\/6/.test(ko), false, '지난 not_closed를 도착으로 세지 않는다(Codex 21 재현)');
});

test("분자 L2: 공개 읽기 · 설치 이틀째(방문 12-10·11)는 2/6", () => {
  const model = M.buildModel({ config: pubConfig(), response: fixedBody(L2_DAYS), dailies: [], now: NOW_L });
  const L = M.dayLedger(model);
  assert.equal(L.target, 6);
  assert.equal(L.arrived, 2, '수신 증거가 있는 마지막 두 날만 도착');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 2\/6/);
  assert.equal(/기록 도착: 6\/6/.test(ko), false, '설치 첫 주를 6/6이라 적지 않는다');
});

test("분자 L3: 공개 읽기 · 크론 매일·방문 12-10·11(나머지 나흘 receiver_alive)은 2/6", () => {
  const model = M.buildModel({ config: pubConfig(), response: fixedBody(L3_DAYS), dailies: [], now: NOW_L });
  const L = M.dayLedger(model);
  assert.equal(L.target, 6);
  assert.equal(L.arrived, 2, 'receiver_alive(사이트 수집 증거 없음)는 도착이 아니다');
  assert.match(M.receiptText(model, 'ko'), /기록 도착: 2\/6/);
});

test("분자 L4: 토큰 조회 · 설치 이틀째는 2/6이고 '수신 기록 없음 4'와 한 장에서 맞는다", () => {
  const statuses = ['not_closed', 'not_closed', 'not_closed', 'not_closed', 'complete', 'complete', 'not_closed'];
  const body = tokenBody(statuses, L2_DAYS);
  const dailies = L_DATES.map((date, i) => ({ date, body: i === 6 ? null : dailyBody(date) }));
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW_L });
  const L = M.dayLedger(model);
  assert.equal(L.target, 6, '분모는 지난 판정 대상 6일');
  assert.equal(L.arrived, 2, '수신 기록이 없는 지난 not_closed 4일은 도착이 아니다');
  assert.equal(L.counts.gone, 4, '그 나흘은 수신 기록 없음으로 따로 센다');
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 2\/6/);
  assert.match(ko, /수신 기록 없음\(설치 전·수신기 정지\): 4/, '같은 장의 다른 줄과 수가 맞는다');
  assert.equal(/기록 도착: 6\/6/.test(ko), false, '6/6과 수신 기록 없음 4를 함께 적지 않는다');
});

test("분자 L5: 토큰 조회 · 설치 이틀째 — 네 곳(옆 칸·차트 주석·카드·복사)이 같은 함수에서 같은 2/6", () => {
  const body = tokenBody(['not_closed', 'not_closed', 'not_closed', 'not_closed', 'complete', 'complete', 'not_closed'], L2_DAYS);
  const dailies = L_DATES.map((date, i) => ({ date, body: i === 6 ? null : dailyBody(date) }));
  const model = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW_L });
  const L = M.dayLedger(model);
  assert.equal(L.arrived, 2);
  assert.equal(L.target, 6);
  // 복사 영수증(모델 문구)과 화면 함수는 모두 dayLedger를 부른다 — 화면 쪽 실제 렌더는 bot-monitor-dom.test.mjs가 실행해 본다.
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /기록 도착: 2\/6/);
  const ui = scriptBlock('bot-monitor-ui');
  ['renderHero', 'renderTrend', 'renderReceipt'].forEach((fn) => {
    const src = ui.slice(ui.indexOf('function ' + fn));
    assert.match(src.slice(0, src.indexOf('\n  function ')), /M\.dayLedger\(/, fn + '가 dayLedger를 쓴다');
  });
  assert.equal(/target - [A-Za-z]+\.length/.test(ui), false, '화면이 분자를 따로 세지 않는다');
  assert.equal(L.arrived + L.counts.gone, L.target, '도착 2 + 수신 기록 없음 4 = 대상 6 — 한 장이 스스로 맞는다');
});

test("분자 L6: 토큰 조회 · 크론 매일·방문 12-10·11도 2/6 — L3 공개 읽기와 같은 수", () => {
  const statuses = ['receiver_alive', 'receiver_alive', 'receiver_alive', 'receiver_alive', 'complete', 'complete', 'not_closed'];
  const body = tokenBody(statuses, L3_DAYS);
  const dailies = L_DATES.map((date, i) => ({ date, body: i === 6 ? null : dailyBody(date) }));
  const token = M.buildModel({ config: ossConfig(), response: body, dailies, now: NOW_L });
  const publicModel = M.buildModel({ config: pubConfig(), response: fixedBody(L3_DAYS), dailies: [], now: NOW_L });
  const Lt = M.dayLedger(token);
  const Lp = M.dayLedger(publicModel);
  assert.equal(Lt.target, 6);
  assert.equal(Lt.arrived, 2, 'receiver_alive 나흘은 도착이 아니다');
  assert.equal(Lt.counts.none, 4, '그 나흘은 기록 없음으로 따로 센다');
  assert.equal(Lp.arrived, Lt.arrived, '같은 수신기 기록이 모드에 따라 다른 수가 되지 않는다');
  assert.equal(Lp.target, Lt.target);
  const ko = M.receiptText(token, 'ko');
  assert.match(ko, /기록 도착: 2\/6/);
  assert.match(ko, /기록 없음: 4/);
  assert.equal(/기록 도착: 6\/6/.test(ko), false);
});
