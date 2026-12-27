// SPDX-License-Identifier: MIT
// v0.7 회귀 시험 — 조회 시점 3단 보기(tiers) · 봇별 '주장 vs 공식 대역' · 신호 장부(signals).
// node --test test/bot-monitor-v07.test.mjs
//
// 진짜 수신기(메모리 D1)에 이벤트를 넣고 받은 응답을 그대로 모델·화면에 먹인다. 외부 의존 0, 네트워크 0.
// 세 가지를 지킨다.
//   1. 화면의 3단·봇별 수치는 수신기 응답과 같은 수다(화면이 새로 계산하지 않는다).
//   2. 신호는 봇 방문 수와 섞이지 않고, 꺼짐·관측 불가는 0이 아니라 '—'로 보인다.
//   3. 예전 수신기(tiers·signals 없음)에서도 화면이 깨지지 않고 '제공 안 함'으로 말한다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

import { createApp } from '../../cloudflare-receiver/src/app.mjs';
import { createMemoryD1 } from '../../cloudflare-receiver/test/helpers/memory-d1.mjs';
import { BOT_REGISTRY, TIERS as RECEIVER_TIERS, tierStats } from '../../cloudflare-receiver/src/bots.mjs';
import { AI_MANIFESTS } from '../../cloudflare-receiver/src/signals.mjs';
import { createDom, textOf, fire } from './helpers/dom-shim.mjs';

const HTML = readFileSync(new URL('../bot-monitor.html', import.meta.url), 'utf8');
const SECRET = 'ingest-secret-for-tests';
const TOKEN = 'screen-test-token';

function scriptBlock(id) {
  const m = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`).exec(HTML);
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
const plain = (v) => JSON.parse(JSON.stringify(v));
/** 요소의 맨 아래 글자 조각을 ' | '로 잇는다 — 붙어 있는 칸을 구분해 읽는다. */
function parts(node) {
  const out = [];
  const walk = (n) => {
    const kids = n.children || [];
    if (!kids.length) { const text = String(n.textContent || '').trim(); if (text) out.push(text); return; }
    kids.forEach(walk);
  };
  walk(node);
  return out.join(' | ');
}

// ── 수신기 픽스처 ──
const FEED_FIXTURES = {
  'openai.com/gptbot.json': 'openai-gptbot.json',
  'openai.com/searchbot.json': 'openai-searchbot.json',
  'openai.com/chatgpt-user.json': 'openai-chatgpt-user.json',
  'perplexity.ai/perplexitybot.json': 'perplexity-perplexitybot.json',
  'perplexity.ai/perplexity-user.json': 'perplexity-perplexity-user.json',
  'common-crawlers.json': 'google-common-crawlers.json',
  'bingbot.json': 'bing-bingbot.json',
  'naverbot.json': 'naver-yeti.json',
};
function fixtureFetch() {
  return async (url) => {
    const target = String(url);
    for (const [needle, file] of Object.entries(FEED_FIXTURES)) {
      if (target.includes(needle)) {
        return new Response(readFileSync(new URL(`../../cloudflare-receiver/test/fixtures/${file}`, import.meta.url), 'utf8'), { status: 200 });
      }
    }
    return new Response('not found', { status: 404 });
  };
}

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHATGPT_USER = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';
const CHATGPT_IP = '104.208.184.193'; // openai-chatgpt-user 픽스처 대역 안
const BING_IP = '157.55.39.10'; // 다른 운영사(bing-bingbot)의 공식 대역

/**
 * 수신기 한 대를 띄우고 v0.7 장면을 넣는다.
 * @param {{signals?: boolean, env?: object, now?: Date}} opts signals=false면 예전 수집기(signals.v 없음)처럼 보낸다
 */
async function receiverWithScene({ signals = true, env: extraEnv = {}, now = new Date() } = {}) {
  const env = { DB: createMemoryD1(), INGEST_SECRET: SECRET, READ_API_TOKEN: TOKEN, RATE_SALT: 'salt-for-tests', ...extraEnv };
  const app = createApp({ now: () => now, fetchImpl: fixtureFetch() });
  await app.scheduled({}, env); // 공식 IP 피드 적재

  const send = async (body) => {
    const res = await app.fetch(new Request('https://logger.example.com/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bot-logger-secret': SECRET },
      body: JSON.stringify({
        schema: 'velnoc.bot_event.v1', ts: new Date(now.getTime() - 60_000).toISOString(), host: 'example.com', path: '/',
        ...(signals ? { signals: { v: 1 } } : {}),
        ...body,
      }),
    }), env);
    assert.equal(res.status, 202);
    return res.json();
  };

  // 실시간 AI 읽기: ChatGPT-User 5건(확인 3 · 대역 밖 1 · 다른 운영사 대역 1) + Claude-User 1건(공식 대역 비공개)
  await send({ ua: CHATGPT_USER, ip: CHATGPT_IP });
  await send({ ua: CHATGPT_USER, ip: '104.208.184.194' });
  await send({ ua: CHATGPT_USER, ip: CHATGPT_IP, path: '/llms.txt' }); // 선언한 봇의 선언 파일 요청
  await send({ ua: CHATGPT_USER, ip: '8.8.8.8' });
  await send({ ua: CHATGPT_USER, ip: BING_IP });
  await send({ ua: 'Claude-User/1.0', ip: '8.8.4.4' });
  // AI 검색 색인 2 · AI 학습 1 · 전통 검색 1 · 미등록 1
  await send({ ua: 'OAI-SearchBot/1.0', ip: '104.210.140.130' });
  await send({ ua: 'OAI-SearchBot/1.0', ip: '104.210.140.131' });
  await send({ ua: 'GPTBot/1.2', ip: '20.171.206.14' });
  await send({ ua: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', ip: BING_IP });
  await send({ ua: 'something-else/1.0', ip: '203.0.113.9' });
  // 봇 UA가 아닌 에이전트의 흔적 — 봇으로 세지 않는다
  if (signals) {
    const agent = await send({ ua: CHROME, ip: '8.8.8.8', path: '/.well-known/poppy.json', signals: { v: 1, web_bot_auth: true, signature_agent: 'chatgpt.com' } });
    assert.equal(agent.signal_only, true);
    await send({ ua: CHROME, ip: '8.8.8.8', path: '/pricing', signals: { v: 1, web_bot_auth: true, signature_agent: 'agent.example' } });
  }

  const read = async (query = '?days=7', headers = { authorization: `Bearer ${TOKEN}` }) => {
    const res = await app.fetch(new Request(`https://logger.example.com/v1/sites/example-com/bot-activity${query}`, { headers }), env);
    return { status: res.status, body: await res.json() };
  };
  return { app, env, read };
}

function modelOf(response, extra = {}) {
  return M.buildModel({
    config: M.readConfig({ site_name: 'Example', site_slug: 'example-com', api_base_url: 'https://logger.example.workers.dev' }),
    response, dailies: [], now: new Date(), ...extra,
  });
}

// ─────────────────────────────────────────────────────────────
// A. 계약 — 미니앱의 3단·선언 파일 목록이 수신기와 같다
// ─────────────────────────────────────────────────────────────
test('v0.7 계약: 미니앱의 3단(TIERS)·봇별 mode·선언 파일 목록이 수신기와 같다', () => {
  assert.deepEqual(plain(M.TIERS).map((t) => [t.id, t.mode]), RECEIVER_TIERS.map((t) => [t.id, t.mode]));
  assert.deepEqual(plain(M.TIERS).map((t) => t.ko), RECEIVER_TIERS.map((t) => t.label), '한국어 이름은 수신기 label과 같다');
  assert.deepEqual(plain(M.TIERS).map((t) => t.label), ['Live AI reads', 'AI search indexing', 'AI training', 'Traditional search']);
  assert.deepEqual(
    plain(M.REGISTRY).map((b) => [b.id, b.mode]),
    BOT_REGISTRY.map((b) => [b.id, b.mode]),
    '봇별 mode가 수신기 bots.mjs와 갈라졌다',
  );
  // 실시간 5 · 색인 6 · 학습 8 · 전통 검색 4 — 레지스트리에서 센다
  const stats = tierStats();
  const mine = Object.fromEntries(plain(M.TIERS).map((t) => [t.id, plain(M.REGISTRY).filter((b) => !b.watchlist && b.mode === t.mode).length]));
  assert.deepEqual(mine, { ai_live: 5, ai_index: 6, ai_training: 8, search_engine: 4 });
  for (const t of RECEIVER_TIERS) assert.equal(mine[t.id], stats[t.id].bots);
  assert.deepEqual(plain(M.MANIFESTS), AI_MANIFESTS.map((m) => ({ id: m.id, path: m.path })));
  // 저장 분류(GROUPS)와 검증 5칸은 그대로다 — 3단은 그 위에 얹은 보기다
  assert.deepEqual(plain(M.GROUPS).map((g) => g.id), ['ai_citation', 'training', 'search_engine', 'excluded', 'unknown']);
  assert.deepEqual(plain(M.VERIFICATIONS).map((v) => v.id), ['verified_bot', 'not_checked', 'not_verifiable', 'unverified', 'mismatch']);
  assert.equal(M.SCHEMA_VERSION, '1.0');
  assert.match(HTML, /AI Bot Logger v1\.0\.0/); // v1.0.0: 버전 표기만 올렸다(화면 동작은 v0.7과 같다)
});

// ─────────────────────────────────────────────────────────────
// B. 모델 — 수신기 응답과 같은 수
// ─────────────────────────────────────────────────────────────
test('v0.7 모델: 3단 합계·헤드라인·봇별 대조가 수신기 응답과 같고 spoofed_bot은 “신원 다름” 한 칸이다', async () => {
  const { read } = await receiverWithScene();
  const { body } = await read();
  assert.equal(M.validateResponse(body).ok, true, 'schema_version 1.0 그대로 읽는다');
  const model = modelOf(body);
  const tiers = model.tiers;
  assert.ok(tiers, 'tiers를 읽어야 한다');

  // 킬러 시그널 ① — 공식 IP로 확인된 실시간 AI 읽기
  assert.equal(tiers.headline.verified, body.tiers.headline_metric.value);
  assert.equal(tiers.headline.claimed, body.tiers.headline_metric.claimed);
  assert.equal(tiers.headline.verified, 3);
  assert.equal(tiers.headline.claimed, 6);
  assert.deepEqual(plain(tiers.headline.verifiable), ['chatgpt_user', 'perplexity_user']);

  const byId = Object.fromEntries(tiers.tiers.map((t) => [t.id, t]));
  for (const id of Object.keys(byId)) {
    const src = body.tiers.groups[id];
    assert.equal(byId[id].total, src.total, `${id} 합계`);
    assert.equal(byId[id].counts.verified_bot, src.verified_bot);
    assert.equal(byId[id].counts.unverified, src.unverified);
    assert.equal(byId[id].counts.mismatch, src.spoofed_bot, 'spoofed_bot → 신원 다름');
    assert.equal(byId[id].counts.not_checked, src.not_checked);
    assert.equal(byId[id].counts.not_verifiable, src.not_verifiable);
    const five = Object.values(plain(byId[id].counts)).reduce((a, b) => a + b, 0);
    assert.equal(five, src.total, `${id}: 다섯 칸의 합이 합계와 같다(두 번 세지 않는다)`);
  }
  assert.deepEqual(plain(tiers.tiers).map((t) => t.total), [6, 2, 1, 1]);

  // 킬러 시그널 ② — 봇별 '주장 vs 공식 대역'
  const chatgpt = byId.ai_live.bots.find((b) => b.id === 'chatgpt_user');
  assert.deepEqual(plain(chatgpt), {
    id: 'chatgpt_user', claimed: 5, feed: 'openai-chatgpt-user',
    counts: { verified_bot: 3, not_checked: 0, not_verifiable: 0, unverified: 1, mismatch: 1 },
  });
  const claude = byId.ai_live.bots.find((b) => b.id === 'claude_user');
  assert.equal(claude.claimed, 1);
  assert.equal(claude.feed, null);
  assert.equal(claude.counts.not_verifiable, 1, '공식 대역이 없는 봇은 확인 불가로만 남는다');
  assert.equal(byId.ai_live.bots[0].id, 'chatgpt_user', '주장 건수가 많은 봇이 위');

  // 저장 분류는 그대로다 — 실시간 + 색인 = 인용 목적 합계. 단끼리 합친 값은 만들지 않는다.
  assert.equal(byId.ai_live.total + byId.ai_index.total, body.summary.ai_citation.total);
  assert.equal(model.groups[0].total, body.summary.ai_citation.total);
  assert.equal(tiers.outside, body.tiers.outside_tiers.total);
  assert.equal(tiers.total, undefined);
});

test('v0.7 모델: 신호는 봇 방문 수와 따로 세고, 수신기 응답과 같은 수다', async () => {
  const { read } = await receiverWithScene();
  const { body } = await read();
  const model = modelOf(body);
  const s = model.signals;
  assert.ok(s);
  assert.equal(s.ledger, 'ok');
  assert.equal(s.collector, true);

  assert.equal(s.manifest.state, 'measured');
  assert.equal(s.manifest.total, body.signals.ai_manifest_fetch.total);
  assert.equal(s.manifest.total, 2);
  assert.equal(s.manifest.declared, 1);
  assert.equal(s.manifest.undeclared, 1);
  assert.deepEqual(plain(s.manifest.files).map((f) => [f.path, f.count]).sort(), [['/.well-known/poppy.json', 1], ['/llms.txt', 1]]);

  assert.equal(s.wba.state, 'measured');
  assert.equal(s.wba.total, 2);
  assert.equal(s.wba.chatgpt, 1);
  assert.equal(s.wba.other, 1);

  assert.equal(s.poppy.state, 'off', 'Poppy 관측은 기본 꺼짐');
  assert.equal(s.poppy.sessions, null, '꺼짐은 0이 아니다');

  // 신호만 실어 온 요청 2건은 어느 목적·어느 단에도 들어가지 않았다
  const visits = model.groups.reduce((a, g) => a + g.total, 0);
  assert.equal(visits, 11);
  assert.equal(model.groups.find((g) => g.id === 'unknown').total, 1, '미등록 봇 1건뿐 — 크롬 UA는 봇이 아니다');
  assert.equal(model.tiers.tiers.reduce((a, t) => a + t.total, 0) + model.tiers.outside, 11);

  // 신원 미확인 사유 — 수신기가 적은 그대로
  assert.equal(model.incomplete.total, body.verification_incomplete.total);
  assert.ok(Array.isArray(plain(model.incomplete.reasons)));
});

test('v0.7 모델: 꺼짐·관측 불가·공개 읽기는 0이 아니라 상태로 남는다', async () => {
  // ① 예전 수집기 — signals.v를 보내지 않는다
  const old = await receiverWithScene({ signals: false });
  const oldModel = modelOf((await old.read()).body);
  assert.equal(oldModel.signals.collector, false);
  assert.equal(oldModel.signals.wba.state, 'unobservable');
  assert.equal(oldModel.signals.wba.total, null, '서명 헤더는 0이 아니라 모름');
  assert.equal(oldModel.signals.manifest.state, 'partial');
  assert.equal(oldModel.signals.manifest.declared, 1, '선언한 봇의 요청은 예전 수집기로도 센다');
  assert.equal(oldModel.signals.manifest.undeclared, null, '봇 UA가 아닌 요청은 모름');
  assert.ok(oldModel.tiers, '3단 보기는 수집기와 무관하게 나온다');

  // ② 신호 장부를 끔
  const off = await receiverWithScene({ env: { SIGNAL_LEDGER: 'off' } });
  const offModel = modelOf((await off.read()).body);
  assert.equal(offModel.signals.ledger, 'off');
  for (const key of ['manifest', 'wba']) {
    assert.equal(offModel.signals[key].state, 'off');
    assert.equal(offModel.signals[key].total, null);
  }
  assert.equal(offModel.tiers.headline.verified, 3, '장부를 꺼도 봇 집계·3단은 그대로다');

  // ③ Poppy를 켰지만 수집기가 관측을 켜지 않음 → 미측정
  const poppyOn = await receiverWithScene({ env: { POPPY_SIGNALS: 'on', PUBLIC_READ_SITES: 'example-com' } });
  const tokenModel = modelOf((await poppyOn.read()).body);
  assert.equal(tokenModel.signals.poppy.state, 'unobservable');
  assert.equal(tokenModel.signals.poppy.sessions, null);
  // ④ 같은 수신기의 공개 읽기 — Poppy 관측은 내보내지 않는다
  const pub = await poppyOn.read('', {});
  assert.equal(pub.status, 200);
  const pubModel = modelOf(pub.body);
  assert.equal(pubModel.signals.poppy.state, 'hidden');
  assert.equal(pubModel.signals.manifest.total, 2, '선언 파일 요청 수는 공개 읽기에도 나온다');
});

test('v0.7 모델: 예전 수신기(tiers·signals 없음) 응답도 그대로 읽고 없는 값을 0으로 꾸미지 않는다', async () => {
  const { read } = await receiverWithScene();
  const { body } = await read();
  const legacy = { ...body };
  for (const key of ['tiers', 'signals', 'verification_incomplete', 'verification_policy']) delete legacy[key];
  for (const g of Object.values(legacy.summary)) delete g.spoofed_bot;
  assert.equal(M.validateResponse(legacy).ok, true);
  const model = modelOf(legacy);
  assert.equal(model.tiers, null);
  assert.equal(model.signals, null);
  assert.equal(model.incomplete, null);
  assert.equal(model.groups[0].total, body.summary.ai_citation.total, '기존 화면의 수치는 그대로');
  const text = M.receiptText(model, 'en');
  assert.equal(/Live AI reads|manifest|Signature headers/.test(text), false, '받지 않은 값으로 영수증 줄을 만들지 않는다');
  // 모양이 깨진 tiers·signals도 예외 없이 null
  assert.equal(M.tierView({ tiers: 'x' }), null);
  assert.equal(M.tierView({ tiers: { groups: null } }), null);
  assert.equal(M.signalView({ signals: [] }), null);
  assert.equal(M.incompleteView({ verification_incomplete: 3 }), null);
});

test('v0.7 영수증: 3단과 신호를 따로 적고, 합친 수를 만들지 않는다 (EN·KO)', async () => {
  const { read } = await receiverWithScene();
  const model = modelOf((await read()).body);
  const en = M.receiptText(model, 'en');
  assert.match(en, /Live AI reads confirmed by official IP: 3 of 6 claimed/);
  assert.match(en, /Live AI reads 6 · AI search indexing 2 · AI training 1 · Traditional search 1 \(never summed\)/);
  assert.match(en, /AI manifest fetches: 2 requests/);
  assert.match(en, /Signature headers seen \(unverified\): 2 requests/);
  assert.match(en, /Signals are counted apart from bot visits\./);
  assert.equal(/Total \d+ visits|Grand total|AI visits \d+/.test(en), false);
  const ko = M.receiptText(model, 'ko');
  assert.match(ko, /실시간 AI 읽기 · 공식 IP 확인: 3건 \(그 봇이라고 주장한 방문 6건 중\)/);
  assert.match(ko, /\(서로 더하지 않음\)/);
  assert.match(ko, /서명 헤더 감지\(미검증\): 2건/);

  const old = await receiverWithScene({ signals: false });
  const oldText = M.receiptText(modelOf((await old.read()).body), 'ko');
  assert.match(oldText, /서명 헤더 감지\(미검증\): 미측정/, '관측 불가는 0건이 아니라 미측정');
  assert.match(oldText, /AI 선언 파일 요청: 1건 \(선언한 봇만 — 그 밖은 미측정\)/);
});

test('v0.7 샘플: 3단은 같은 일별 기록에서 나오고 목적별 합계와 어긋나지 않는다', () => {
  const now = new Date('2026-12-31T17:20:00Z');
  for (const scenario of ['pulse', 'gap', 'quiet']) {
    for (const days of [7, 14, 28]) {
      const model = M.exploreSample({}, now, scenario, days);
      assert.equal(model.state, 'sample');
      const tiers = Object.fromEntries(model.tiers.tiers.map((t) => [t.id, t]));
      const groups = Object.fromEntries(model.groups.map((g) => [g.id, g]));
      const where = `${scenario}/${days}`;
      assert.equal(tiers.ai_live.total + tiers.ai_index.total, groups.ai_citation.total, `${where}: 실시간+색인 = 인용 목적`);
      assert.equal(tiers.ai_training.total, groups.training.total, `${where}: 학습`);
      assert.equal(tiers.search_engine.total, groups.search_engine.total, `${where}: 전통 검색`);
      assert.equal(model.tiers.outside, groups.excluded.total + groups.unknown.total, `${where}: 단 밖`);
      const mismatch = model.tiers.tiers.reduce((a, t) => a + t.counts.mismatch, 0);
      assert.equal(mismatch, model.groups.reduce((a, g) => a + g.counts.mismatch, 0), `${where}: 신원 다름`);
      assert.ok(model.tiers.headline.verified <= model.tiers.headline.claimed);
      for (const tier of model.tiers.tiers) {
        for (const bot of tier.bots) {
          const five = Object.values(plain(bot.counts)).reduce((a, b) => a + b, 0);
          assert.equal(five, bot.claimed, `${where}: ${bot.id} 다섯 칸 = 주장 건수`);
        }
      }
      assert.equal(model.signals.poppy.state, 'off', '샘플도 Poppy 관측은 기본 꺼짐');
      assert.equal(model.signals.manifest.state, 'measured');
    }
  }
  assert.ok(M.exploreSample({}, now, 'pulse', 28).tiers.tiers[0].counts.mismatch > 0, '샘플에 “신원 다름” 예시가 있다');
  // 예전 수신기 모양의 샘플(영수증 예시)은 tiers 없이도 그려진다
  assert.equal(M.sampleModel({}, now).tiers, null);
});

// ─────────────────────────────────────────────────────────────
// C. 화면 실실행 — 진짜 수신기 응답을 화면 스크립트가 직접 그린다
// ─────────────────────────────────────────────────────────────
async function openScreen(route, { publicRead = false } = {}) {
  const requests = [];
  const dom = createDom({
    lang: 'ko',
    hash: publicRead ? '' : `#token=${TOKEN}`,
    crypto: webcrypto,
    fetch: async (url, init) => {
      requests.push(String(url));
      const reply = await route(String(url), init);
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body };
    },
  });
  const { location, history } = dom.sandbox;
  history.replaceState = (_s, _t, url) => { location.hash = new URL(url, location.href).hash; };
  dom.document.getElementById('bot-monitor-config').textContent = JSON.stringify({
    site_name: 'Example', site_slug: 'example-com', api_base_url: 'https://receiver.test', window_days: 7, public_read: publicRead, lang: 'ko',
  });
  const context = vm.createContext(dom.sandbox);
  vm.runInContext(MODEL_SRC, context, { filename: 'bot-monitor-model.js' });
  vm.runInContext(UI_SRC, context, { filename: 'bot-monitor-ui.js' });
  const el = (id) => dom.document.getElementById(id);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (/실측/.test(el('stateBadgeText').textContent)) return { el, text: (id) => textOf(el(id)), requests, document: dom.document };
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`화면이 실측으로 바뀌지 않았다(배지: ${el('stateBadgeText').textContent})`);
}

/** 화면의 요청을 진짜 수신기 앱으로 넘긴다(외부 요청 0). */
function throughReceiver(read) {
  return async (url, init) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://receiver.test');
    const headers = (init && init.headers) || {};
    return read(u.search, headers);
  };
}

test('v0.7 화면: 3단 띠가 수신기와 같은 수를 그리고, 단을 누르면 봇별 “주장 vs 공식 대역”이 열린다', async () => {
  const { read } = await receiverWithScene();
  const { body } = await read();
  const screen = await openScreen(throughReceiver(read));

  assert.equal(screen.text('tierTitle'), '공식 IP로 확인된 실시간 AI 읽기');
  assert.equal(screen.text('tierValue'), String(body.tiers.headline_metric.value));
  assert.equal(screen.text('tierUnit'), '건 · 주장 6건 중');
  assert.match(screen.text('tierNote'), /ChatGPT-User, Perplexity-User/);
  assert.equal(screen.el('tierSection').hidden, false);
  assert.equal(screen.el('tierFlag').hidden, true, '실측에는 샘플 표시가 없다');

  const tiles = screen.el('tierList').querySelectorAll('[data-tier]');
  assert.deepEqual(tiles.map((n) => n.getAttribute('data-tier')), ['ai_live', 'ai_index', 'ai_training', 'search_engine']);
  assert.deepEqual(tiles.map((n) => parts(n)), [
    '실시간 AI 읽기 | 6 | 확인됨 3',
    'AI 검색 색인 | 2 | 확인됨 2',
    'AI 학습 | 1 | 확인됨 1',
    `전통 검색 | 1 | 확인됨 ${body.tiers.groups.search_engine.verified_bot}`,
  ]);
  assert.match(tiles[0].getAttribute('class'), /\blive\b/, '강조는 실시간 AI 읽기 한 칸뿐');
  assert.equal(tiles.slice(1).some((n) => /\blive\b/.test(n.getAttribute('class'))), false);

  // 기존 히어로(인용 목적 합계)는 그대로다 — 신호·3단이 섞이지 않는다
  assert.equal(screen.text('heroVisits'), String(body.summary.ai_citation.total));

  fire(tiles[0]);
  const drawer = screen.el('inspector');
  assert.equal(screen.text('inspectTitle'), '실시간 AI 읽기 · 주장 vs 공식 대역');
  const chatgpt = drawer.querySelector('[data-claim="chatgpt_user"]');
  assert.ok(chatgpt, 'ChatGPT-User 행');
  assert.equal(parts(chatgpt), 'ChatGPT-User | openai-chatgpt-user | 주장 5건 | 확인됨 3 · 대역 밖 1 · 신원 다름 1');
  assert.equal(parts(drawer.querySelector('[data-claim="claude_user"]')), 'Claude-User | 공식 대역 비공개 | 주장 1건 | 확인 불가 1');
  assert.match(textOf(drawer), /다른 운영사의 공식 대역에서 왔을 때만/);

  // 봇 순위의 봇을 눌러도 같은 대조 결과가 보인다(예전의 “개별 결과 없음” 문장 대신)
  fire(screen.el('groupTable').querySelector('[data-purpose="ai_citation"]'));
  fire(screen.el('botList').querySelector('[data-bot="chatgpt_user"]'));
  assert.match(parts(drawer), /그 봇이라고 주장한 방문 \| 5건/);
  assert.match(parts(drawer), /신원 다름 \| 1/);
  assert.equal(/개별 봇의 검증 결과는 제공되지 않아요/.test(textOf(drawer)), false);
});

test('v0.7 화면: 신호 구획은 봇 방문과 따로 보이고, 꺼진 관측은 0이 아니라 “—”다', async () => {
  const { read } = await receiverWithScene();
  const screen = await openScreen(throughReceiver(read));
  assert.equal(screen.el('signalSection').hidden, false);
  assert.equal(screen.text('signalTitle'), 'AI 에이전트 신호');
  assert.equal(screen.text('signalHint'), '봇 방문 수와 따로 셉니다');
  const tile = (id) => screen.el('signalList').querySelector(`[data-signal="${id}"]`);
  assert.equal(parts(tile('ai_manifest_fetch')), 'AI 선언 파일 요청 | 2 | 선언한 봇 1 · 그 밖 1');
  assert.equal(parts(tile('web_bot_auth_seen')), '서명 헤더 감지 | 2 | ChatGPT 1 · 그 밖 1 · 서명 미검증');
  assert.equal(parts(tile('poppy_header_seen')), 'Poppy 헤더 | — | 꺼짐 (기본값)');
  assert.match(tile('poppy_header_seen').getAttribute('class'), /unmeasured/);

  // 영수증 카드도 복사 영수증과 같은 줄을 적는다
  const card = (key) => parts(screen.el('receiptCard').querySelector(`[data-receipt="${key}"]`));
  assert.equal(card('live_reads'), '공식 IP로 확인된 실시간 AI 읽기 | 3건 · 주장 6건 중');
  assert.equal(card('ai_manifest_fetch'), 'AI 선언 파일 요청 | 2건');
  assert.equal(card('web_bot_auth_seen'), '서명 헤더 감지(미검증) | 2건');
  assert.match(textOf(screen.el('receiptCard')), /신호는 봇 방문 수와 따로 셉니다\./);

  fire(tile('ai_manifest_fetch'));
  const drawer = parts(screen.el('inspector'));
  assert.match(drawer, /읽어 갔다는 사실이지, 인용했다는 뜻이 아닙니다/);
  assert.match(drawer, /\/llms\.txt \| 1/);
  assert.match(drawer, /\/\.well-known\/poppy\.json \| 1/);
  fire(tile('web_bot_auth_seen'));
  assert.match(textOf(screen.el('inspector')), /서명이 맞는지는 검증하지 않습니다/);
  fire(tile('poppy_header_seen'));
  assert.match(textOf(screen.el('inspector')), /적용 증거로 쓰지 마세요/);

  // 예전 수집기 — 서명 헤더는 관측 불가
  const old = await receiverWithScene({ signals: false });
  const oldScreen = await openScreen(throughReceiver(old.read));
  const oldTile = (id) => oldScreen.el('signalList').querySelector(`[data-signal="${id}"]`);
  assert.equal(parts(oldTile('web_bot_auth_seen')), '서명 헤더 감지 | — | 수집기가 보내지 않음 · 0이 아니라 미측정');
  assert.equal(parts(oldTile('ai_manifest_fetch')), 'AI 선언 파일 요청 | 1 | 선언한 봇의 요청만 · 그 밖은 미측정');
  const oldCard = (key) => parts(oldScreen.el('receiptCard').querySelector(`[data-receipt="${key}"]`));
  assert.equal(oldCard('web_bot_auth_seen'), '서명 헤더 감지(미검증) | 미측정', '카드에서도 관측 불가는 0건이 아니다');
  assert.equal(oldCard('ai_manifest_fetch'), 'AI 선언 파일 요청 | 1건 (선언한 봇만)');
});

test('v0.7 화면: 예전 수신기에서는 3단·신호를 “제공 안 함”으로 말하고 나머지 화면은 그대로 그린다', async () => {
  const { read } = await receiverWithScene();
  const legacyRead = async (query, headers) => {
    const reply = await read(query, headers);
    for (const key of ['tiers', 'signals', 'verification_incomplete', 'verification_policy']) delete reply.body[key];
    return reply;
  };
  const screen = await openScreen(throughReceiver(legacyRead));
  assert.equal(screen.text('tierValue'), '—');
  assert.equal(screen.text('tierUnit'), '미측정');
  assert.match(screen.text('tierNote'), /1\.1\.0 이상/);
  assert.equal(screen.el('tierList').querySelectorAll('[data-tier]').length, 0);
  assert.equal(screen.el('signalList').querySelectorAll('[data-signal]').length, 0);
  assert.match(screen.text('signalNote'), /1\.1\.0 이상/);
  assert.equal(screen.text('heroVisits'), '8', '인용 목적 합계는 예전처럼 그린다');
  assert.equal(screen.el('receiptCard').querySelectorAll('[data-receipt]').length, 0, '받지 않은 값으로 영수증 카드 줄을 만들지 않는다');
  // 봇 상세는 예전 문장으로 돌아간다
  fire(screen.el('botList').querySelector('[data-bot="chatgpt_user"]'));
  assert.match(textOf(screen.el('inspector')), /개별 봇의 검증 결과는 제공되지 않아요/);
});

test('v0.7 화면: 기록이 없고 마감도 안 된 날뿐이면 실시간 AI 읽기를 0이 아니라 “—”로 그린다', async () => {
  const env = { DB: createMemoryD1(), INGEST_SECRET: SECRET, READ_API_TOKEN: TOKEN, RATE_SALT: 'salt-for-tests' };
  const app = createApp({ now: () => new Date(), fetchImpl: fixtureFetch() });
  const read = async (query, headers) => {
    const res = await app.fetch(new Request(`https://logger.example.com/v1/sites/example-com/bot-activity${query}`, { headers }), env);
    return { status: res.status, body: await res.json() };
  };
  const screen = await openScreen(throughReceiver(read));
  assert.equal(screen.text('heroVisits'), '—', '빈 수신기의 0은 확정 0이 아니다');
  assert.equal(screen.text('tierValue'), '—');
  assert.equal(screen.text('tierUnit'), '미측정');
  const tiles = screen.el('tierList').querySelectorAll('[data-tier]');
  assert.equal(tiles.length, 4);
  assert.ok(tiles.every((n) => parts(n).split(' | ')[1] === '—'), '단별 칸도 0이 아니라 —');
  // 영수증 카드와 복사 영수증도 그 0을 확정 0으로 적지 않는다
  assert.equal(parts(screen.el('receiptCard').querySelector('[data-receipt="live_reads"]')),
    '공식 IP로 확인된 실시간 AI 읽기 | 미측정');
  const text = M.receiptText(modelOf((await read('?days=7', { Authorization: `Bearer ${TOKEN}` })).body), 'en');
  assert.match(text, /Live AI reads confirmed by official IP: 0 of 0 claimed\n  Some days are not closed, so this 0 is not a confirmed zero\./);
});

test('v0.7 화면: 데모(샘플)도 3단·신호를 그리고 샘플 표시를 떼지 않는다', async () => {
  const dom = createDom({ lang: 'en', crypto: webcrypto, fetch: async () => { throw new Error('unexpected demo request'); } });
  const el = (id) => dom.document.getElementById(id);
  el('bot-monitor-config').textContent = JSON.stringify({ site_name: 'Example site', site_slug: '{{SITE_SLUG}}', api_base_url: '{{API_BASE_URL}}', window_days: 7, public_read: false, demo_mode: true });
  const context = vm.createContext(dom.sandbox);
  vm.runInContext(MODEL_SRC, context);
  vm.runInContext(UI_SRC, context);
  await new Promise((r) => setImmediate(r));
  const sample = M.exploreSample({}, new Date(), 'pulse', 7);
  assert.equal(textOf(el('tierTitle')), 'Live AI reads confirmed by official IP');
  assert.equal(textOf(el('tierValue')).replaceAll(',', ''), String(sample.tiers.headline.verified));
  assert.equal(textOf(el('tierUnit')), `of ${sample.tiers.headline.claimed} claimed`);
  assert.equal(el('tierFlag').hidden, false, '샘플 표시');
  assert.equal(el('signalFlag').hidden, false);
  assert.equal(el('tierList').querySelectorAll('[data-tier]').length, 4);
  assert.equal(el('signalList').querySelectorAll('[data-signal]').length, 3);
  assert.match(textOf(el('signalList').querySelector('[data-signal="poppy_header_seen"]')), /Off \(default\)/);
});
