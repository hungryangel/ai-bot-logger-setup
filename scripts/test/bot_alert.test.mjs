// SPDX-License-Identifier: MIT
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  dailyRows, activityEvents, accessEvents, seenEvents, externalEvents, applyCooldown, commitState,
  detectFormat, webhookBody, renderText, fetchDaily, loadRules, main, isCovered,
} from '../bot_alert.mjs';
import { runGate } from '../ci_gate.mjs';
import { runReceiverDays, surgeScenario } from './helpers/receiver_days.mjs';
import { ROOT, tmpDir, cleanup, sink, publicLookup } from './helpers/tmp.mjs';

const rules = loadRules();
let sim;
let dir;
let dailyDir;

before(async () => {
  sim = await runReceiverDays(surgeScenario());
  dir = tmpDir('alert-');
  dailyDir = join(dir, 'daily');
  mkdirSync(dailyDir);
  for (const p of sim.payloads) writeFileSync(join(dailyDir, `${p.window.end}.json`), JSON.stringify(p));
});
after(() => { sim?.close(); if (dir) cleanup(dir); });

const NOW = new Date('2026-12-23T01:00:00Z');
const at = (h) => new Date(NOW.getTime() + h * 3600000);

test('실제 수신기 응답(가상 데이터 9일): 급증 P1·급감 0건 P1, 마감 안 된 날은 판정하지 않고 미측정으로 남긴다', () => {
  const rows = dailyRows(sim.payloads);
  assert.equal(rows.length, 10);
  const r = activityEvents(rows, rules, { measuredAt: NOW.toISOString() });
  assert.equal(r.target, '2026-12-21');
  assert.equal(r.baseline_days, 7);
  const by = Object.fromEntries(r.events.map((e) => [e.key, e]));
  assert.equal(by['alpha-example.surge.ai_live'].severity, 'P1');
  assert.match(by['alpha-example.surge.ai_live'].title, /60건 \(기준 중앙값 5/);
  assert.match(by['alpha-example.surge.ai_live.chatgpt_user'].title, /^ChatGPT-User 급증/);
  assert.equal(by['alpha-example.drop.ai_index'].severity, 'P1');
  // 학습·전통 검색은 평소와 같다 → 이벤트 없음
  assert.ok(!Object.keys(by).some((k) => k.includes('ai_training') || k.includes('search_engine')));
  assert.deepEqual(r.unmeasured.map((u) => u.status), ['partial_missing', 'not_closed']);
  for (const e of r.events) { assert.ok(e.source.includes('2026-12-21')); assert.equal(e.measured_at, NOW.toISOString()); }
});

test('기준일이 모자라면(마감일 3일 미만) 급증·급감을 말하지 않는다', () => {
  const rows = dailyRows(sim.payloads).slice(0, 3);
  const r = activityEvents(rows, rules, { measuredAt: NOW.toISOString() });
  assert.equal(r.events.length, 0);
  assert.equal(r.baseline_days, 2);
});

test('위장(spoofed_bot) 급증과 수신기 한도 손실', () => {
  const day = (date, spoofed, rate = 0) => ({ date, site: 's', status: 'complete', rate_limited: rate, tiers: { ai_live: { total: spoofed + 5, spoofed, by_bot: {} } } });
  const rows = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((d, i) => day(d, i === 3 ? 40 : 2, i === 1 ? 7 : 0));
  const keys = activityEvents(rows, rules, { measuredAt: 'x' }).events.map((e) => `${e.severity}:${e.key}`);
  assert.ok(keys.includes('P1:s.spoofed.ai_live'));
  assert.ok(keys.includes('P2:s.rate_limited.2026-12-02'));
});

test('손실은 마감되지 않은 날(partial_missing·not_closed)에서도 알린다', () => {
  const day = (date, status, rate) => ({ date, site: 's', status, rate_limited: rate, tiers: {} });
  const rows = [day('2026-12-01', 'complete', 0), day('2026-12-02', 'partial_missing', 9), day('2026-12-03', 'not_closed', 3)];
  const r = activityEvents(rows, rules, { measuredAt: 'x' });
  const by = Object.fromEntries(r.events.map((e) => [e.key, e]));
  assert.match(by['s.rate_limited.2026-12-02'].title, /9줄을 받지 못함 \(partial_missing\)/);
  assert.match(by['s.rate_limited.2026-12-03'].title, /3줄을 받지 못함 \(not_closed\)/);
  assert.equal(by['s.rate_limited.2026-12-01'], undefined);
});

test('해소는 다시 잰 키만: fetch 실패·빈 입력·다른 사이트로는 거짓 해소하지 않고 상태를 남긴다', () => {
  const strict = { ...rules, rate_limited: { ...rules.rate_limited, severity: 'P1' } };
  const day = (date, rate = 0, site = 's', status = 'complete') => ({ date, site, status, rate_limited: rate, tiers: { ai_live: { total: 5, spoofed: 0, by_bot: {} } } });
  const dates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
  const entry = (title) => ({ severity: 'P1', title, source: 'x', scope: 'activity', first_sent_at: NOW.toISOString(), last_sent_at: NOW.toISOString(), last_seen_at: NOW.toISOString(), suppressed: 0 });
  const state = { entries: { 's.rate_limited.2026-12-02': entry('loss'), 's.surge.ai_live': entry('surge'), 'other.surge.ai_live': entry('other') } };
  const scopes = new Set(['activity']);
  const resolve = (rows, failedDates = []) => {
    const a = activityEvents(rows, strict, { measuredAt: 'x', failedDates });
    const r = applyCooldown(a.events, state, strict, { now: at(9), scopes, coverage: { activity: (k) => isCovered(a.covered, k) } });
    return { r, keys: r.resolved.map((e) => e.key).sort(), kept: Object.keys(commitState(r, state, { now: at(9) }).entries).sort() };
  };
  // 빈 입력(받은 날 없음·모두 fetch 실패)
  assert.deepEqual(resolve([], dates).keys, []);
  // 손실이 있던 날을 받지 못함 → 그 손실도, 급증도 해소하지 않는다
  const failed = resolve(dates.filter((d) => d !== '2026-12-02').map((d) => day(d)), ['2026-12-02']);
  assert.deepEqual(failed.keys, []);
  assert.deepEqual(failed.kept, ['other.surge.ai_live', 's.rate_limited.2026-12-02', 's.surge.ai_live']);
  // 미마감 오늘은 실제로 받은 날이다 — 그날 손실이 아직 있으면 그대로 이벤트(해소 아님)
  const open = resolve([...dates.slice(0, 4).map((d) => day(d, d === '2026-12-02' ? 4 : 0)), day('2026-12-05', 0, 's', 'not_closed')]);
  assert.ok(!open.keys.includes('s.rate_limited.2026-12-02'));
  // 다른 사이트만 돌린 실행 → s 의 키는 그대로
  const otherRun = resolve(dates.map((d) => day(d, 0, 'zeta')));
  assert.deepEqual(otherRun.keys, []);
  // 같은 사이트를 빠짐없이 다시 잼 → s 만 해소, other 는 남는다
  const full = resolve(dates.map((d) => day(d)));
  assert.deepEqual(full.keys, ['s.rate_limited.2026-12-02', 's.surge.ai_live']);
  assert.deepEqual(full.kept, ['other.surge.ai_live']);
});

test('CLI: 하루를 받지 못한 실행은 그날 손실·급증 알림을 해소하지 않는다(상태 보존)', async () => {
  const d = tmpDir('alert-gap');
  const daysDir = join(d, 'days');
  mkdirSync(daysDir);
  const rulesFile = join(d, 'rules.json');
  writeFileSync(rulesFile, JSON.stringify({ ...rules, rate_limited: { ...rules.rate_limited, severity: 'P1' } }));
  const state = join(d, 'state.json');
  const prior = { severity: 'P1', title: 't', source: 'x', scope: 'activity', first_sent_at: NOW.toISOString(), last_sent_at: NOW.toISOString(), last_seen_at: NOW.toISOString(), suppressed: 0 };
  const lossDate = sim.payloads[0].window.end;
  writeFileSync(state, JSON.stringify({ entries: { [`${sim.site}.rate_limited.${lossDate}`]: prior, [`${sim.site}.spoofed.ai_live`]: prior } }));
  for (const p of sim.payloads.slice(1)) writeFileSync(join(daysDir, `${p.window.end}.json`), JSON.stringify(p));
  writeFileSync(join(daysDir, `${lossDate}.json`), JSON.stringify({ date: lossDate, error: 'http_503' }));
  const s = sink();
  assert.equal(await main(['--activity-dir', daysDir,'--rules', rulesFile, '--state', state, '--now', at(9).toISOString(), '--json'], { env: {}, stdout: s }), 0);
  const rep = JSON.parse(s.text());
  assert.ok(!rep.sent.some((e) => e.reason === 'resolved'));
  assert.ok(rep.activity.unmeasured_days.some((u) => u.date === lossDate && u.status === 'fetch_failed:http_503'));
  const kept = JSON.parse(readFileSync(state, 'utf8')).entries;
  assert.ok(kept[`${sim.site}.rate_limited.${lossDate}`] && kept[`${sim.site}.spoofed.ai_live`]);
  cleanup(d);
});

test('차단 입력: ci_gate 보고서(의도한 차단은 제외)·403/429 계수', () => {
  const gate = runGate({ robots: { text: 'User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n', status: 200 } }, { intentionally_blocked: ['ChatGPT-User'] });
  const ev = accessEvents({ ...gate, host: 'example.com' }, rules, { measuredAt: 'm' });
  const sev = Object.fromEntries(ev.map((e) => [e.key, e.severity]));
  assert.equal(sev['example.com.robots.OAI-SearchBot'], 'P0');
  assert.equal(sev['example.com.robots.GPTBot'], 'P3');
  assert.equal(sev['example.com.robots.ChatGPT-User'], undefined);
  assert.equal(sev['example.com.robots.Googlebot'], undefined);
  const lines = [];
  for (let i = 0; i < 6; i += 1) lines.push(JSON.stringify({ path: '/', status: 403, ua: 'Mozilla/5.0; compatible; ChatGPT-User/1.0' }));
  for (let i = 0; i < 4; i += 1) lines.push(JSON.stringify({ path: '/', status: 429, ua: 'GPTBot/1.2' }));
  lines.push('not json', JSON.stringify({ path: '/', status: 200, ua: 'ChatGPT-User' }));
  const seen = seenEvents(lines.join('\n'), rules, { measuredAt: 'm' });
  assert.deepEqual(seen.map((e) => `${e.severity}:${e.key}`), ['P1:http.403.ChatGPT-User']);
});

test('쿨다운: 같은 등급은 억제, 시간이 지나면 다시, 등급이 오르면 바로, 사라지면 해소 한 번', () => {
  const ev = (severity, key = 'k') => ({ key, severity, title: key, detail: '', source: 's', measured_at: 'm', scope: 'activity' });
  const scopes = new Set(['activity']);
  let state = null;
  let r = applyCooldown([ev('P2')], state, rules, { now: NOW, scopes });
  assert.equal(r.send.length, 1);
  state = commitState(r, state, { now: NOW });
  r = applyCooldown([ev('P2')], state, rules, { now: at(1), scopes });
  assert.equal(r.send.length, 0);
  assert.equal(r.suppressed[0].next_allowed_at, at(24).toISOString());
  state = commitState(r, state, { now: at(1) });
  assert.equal(state.entries.k.suppressed, 1);
  r = applyCooldown([ev('P1')], state, rules, { now: at(2), scopes });
  assert.equal(r.send[0].reason, 'escalated');
  state = commitState(r, state, { now: at(2) });
  r = applyCooldown([ev('P1')], state, rules, { now: at(2 + 6), scopes });
  assert.equal(r.send[0].reason, 'cooldown_elapsed');
  state = commitState(r, state, { now: at(8) });
  // 다른 입력 범위만 돌린 실행에서는 해소하지 않는다
  r = applyCooldown([], state, rules, { now: at(9), scopes: new Set(['access']) });
  assert.equal(r.resolved.length, 0);
  r = applyCooldown([], state, rules, { now: at(9), scopes });
  assert.equal(r.resolved.length, 1);
  state = commitState(r, state, { now: at(9) });
  assert.deepEqual(state.entries, {});
  // P3 는 기본 알림 문턱(P2) 아래
  r = applyCooldown([ev('P3', 'low')], state, rules, { now: at(10), scopes });
  assert.equal(r.send.length, 0);
  assert.equal(r.below.length, 1);
});

test('웹훅 형식: Slack·Discord 자동 인식, 멘션·HTML 무력화, 길이 제한, 나머지는 generic 명시 필요', () => {
  assert.equal(detectFormat('https://hooks.slack.com/services/T000/B000/XXXX'), 'slack');
  assert.equal(detectFormat('https://discord.com/api/webhooks/1/abc'), 'discord');
  assert.equal(detectFormat('https://example.com/hook'), null);
  assert.equal(detectFormat('https://example.com/hook', 'generic'), 'generic');
  assert.equal(webhookBody('slack', '<!channel> a & b', []).text, '&lt;!channel&gt; a &amp; b');
  const d = webhookBody('discord', `@everyone ${'x'.repeat(3000)}`, []);
  assert.deepEqual(d.allowed_mentions, { parse: [] });
  assert.ok(d.content.length <= 1990);
  const text = renderText([{ severity: 'P0', title: 't', detail: 'd', source: 'src', measured_at: 'when', suppressed_since_last: 2 }]);
  assert.match(text, /P0 critical · t \(suppressed 2× since last send\)/);
  assert.match(text, /source: src · measured_at: when/);
  assert.match(text, /nothing here predicts or guarantees rankings or traffic/);
});

test('CLI: 재실행해도 쿨다운 유지(상태 파일), --dry-run 은 기록하지 않음', async () => {
  const state = join(dir, 'cool.json');
  const run = async (h, extra = []) => { const s = sink(); const code = await main(['--activity-dir', dailyDir, '--state', state, '--now', at(h).toISOString(), ...extra], { env: {}, stdout: s }); return { code, out: s.text() }; };
  const dry = await run(0, ['--dry-run']);
  assert.match(dry.out, /sent=3 .*\(dry-run\)/);
  assert.equal(existsSync(state), false);
  assert.match((await run(0)).out, /sent=3 suppressed=0/);
  assert.match((await run(1)).out, /sent=0 suppressed=3/);
  assert.match((await run(2)).out, /sent=0 suppressed=3/);
  const later = await run(7);
  assert.match(later.out, /sent=3 suppressed=0/);
  assert.match(later.out, /suppressed 2× since last send/);
  assert.match(later.out, /unmeasured days \(not judged\): 2026-12-22=partial_missing, 2026-12-23=not_closed/);
});

test('CLI: 웹훅 전송(가짜 fetch) — Slack 본문, 주소는 출력·상태에 남지 않음, 실패하면 기록하지 않고 다음에 다시', async () => {
  const state = join(dir, 'hook.json');
  const url = 'https://hooks.slack.com/services/' + ['T00000000','B00000000','notarealsecretvalue'].join('/');
  const posts = [];
  let fail = true;
  const fetchImpl = async (u, init) => { posts.push({ u, init }); return new Response(fail ? 'no' : 'ok', { status: fail ? 500 : 200 }); };
  const opts = (s) => ({ env: { BOT_ALERT_WEBHOOK_URL: url }, stdout: s, fetchOpts: { fetchImpl, lookup: publicLookup } });
  const s1 = sink();
  assert.equal(await main(['--activity-dir', dailyDir, '--state', state, '--now', NOW.toISOString()], opts(s1)), 3);
  assert.equal(existsSync(state), false);
  assert.match(s1.text(), /FAILED\(http_500\)/);
  fail = false;
  const s2 = sink();
  assert.equal(await main(['--activity-dir', dailyDir, '--state', state, '--now', at(0.1).toISOString()], opts(s2)), 0);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].init.method, 'POST');
  assert.equal(posts[1].init.redirect, 'manual');
  assert.match(JSON.parse(posts[1].init.body).text, /live AI reads 급증/);
  const s3 = sink();
  await main(['--activity-dir', dailyDir, '--state', state, '--now', at(0.2).toISOString()], opts(s3));
  assert.equal(posts.length, 2, '쿨다운 안에서는 웹훅을 다시 부르지 않는다');
  for (const t of [s1.text(), s2.text(), s3.text(), readFileSync(state, 'utf8')]) assert.ok(!t.includes('notarealsecretvalue'));
});

test('CLI: 모르는 웹훅 호스트는 generic 명시 필요, http 웹훅은 SSRF 가드가 거부', async () => {
  assert.equal(await main(['--activity-dir', dailyDir, '--now', NOW.toISOString(), '--dry-run'], { env: { BOT_ALERT_WEBHOOK_URL: 'https://example.com/h' }, stdout: sink() }), 2);
  const s = sink();
  const code = await main(['--activity-dir', dailyDir, '--now', NOW.toISOString(), '--webhook-format', 'generic'], { env: { BOT_ALERT_WEBHOOK_URL: 'http://example.com/h' }, stdout: s, fetchOpts: { lookup: publicLookup, fetchImpl: async () => { throw new Error('must not be called'); } } });
  assert.equal(code, 3);
  assert.match(s.text(), /https_only/);
});

test('CLI --receiver: 토큰은 환경 변수에서만, 날짜별 8회 읽기를 진짜 수신기에 대고 판정', async () => {
  assert.equal(await main(['--receiver', 'https://receiver.example', '--site', sim.site], { env: {}, stdout: sink() }), 2);
  const seen = [];
  const fetchImpl = async (u, init) => { seen.push(u); return sim.app.fetch(new Request(u.replace('https://receiver.example', 'https://receiver.test'), { headers: init.headers }), sim.env); };
  const now = new Date(`${sim.today}T03:00:00Z`);
  const payloads = await fetchDaily({ receiver: 'https://receiver.example/', site: sim.site, days: 8, token: 'read-token', now, fetchOpts: { fetchImpl, lookup: publicLookup } });
  assert.equal(seen.length, 8);
  assert.ok(seen.every((u) => /bot-activity\?days=1&date=\d{4}-\d{2}-\d{2}$/.test(u)));
  assert.equal(payloads.filter((p) => p.error).length, 0);
  const s = sink();
  const code = await main(['--receiver', 'https://receiver.example', '--site', sim.site, '--days', '9', '--now', now.toISOString(), '--json', '--fail-on', 'P1'], { env: { BOT_LOGGER_READ_TOKEN: 'read-token' }, stdout: s, fetchOpts: { fetchImpl, lookup: publicLookup } });
  assert.equal(code, 1);
  const rep = JSON.parse(s.text());
  assert.ok(rep.sent.some((e) => e.key === 'alpha-example.surge.ai_live'));
  assert.ok(!s.text().includes('read-token'));
  // 잘못된 토큰 → 날짜마다 fetch 실패로 기록되고, 판정은 하지 않는다
  const bad = sink();
  await main(['--receiver', 'https://receiver.example', '--site', sim.site, '--now', now.toISOString(), '--json'], { env: { BOT_LOGGER_READ_TOKEN: 'wrong' }, stdout: bad, fetchOpts: { fetchImpl, lookup: publicLookup } });
  const br = JSON.parse(bad.text());
  assert.equal(br.sent.length, 0);
  assert.equal(br.activity.unmeasured_days.length, 8);
  assert.match(br.activity.unmeasured_days[0].status, /^fetch_failed:http_40[13]$/);
});

test('dailyRows: 기간 합계·start≠end·사이트 혼합·날짜 중복은 거부(하루치로 오독 금지)', async () => {
  const base = sim.payloads[0];
  const clone = (patch) => ({ ...structuredClone(base), ...patch });
  assert.throws(() => dailyRows([clone({ window: { ...base.window, days: 7 } })]), /window\.days=7/);
  assert.throws(() => dailyRows([clone({ window: { ...base.window, start: '2026-12-01' } })]), /start=2026-12-01/);
  assert.throws(() => dailyRows([base, clone({ site: 'other-site', window: { ...base.window, start: '2026-12-30', end: '2026-12-30' } })]), /사이트가 섞였습니다/);
  assert.throws(() => dailyRows([base, clone({})]), /날짜가 중복됩니다/);
  const d = tmpDir('alert-mixed');
  writeFileSync(join(d, 'a.json'), JSON.stringify(base));
  writeFileSync(join(d, 'b.json'), JSON.stringify(base));
  const s = sink();
  assert.equal(await main(['--activity-dir', d, '--now', NOW.toISOString()], { env: {}, stdout: s }), 2);
  assert.match(s.text(), /날짜가 중복됩니다/);
  cleanup(d);
});

test('fetchDaily: 인증 GET은 리다이렉트를 따라가지 않고, 큰 응답은 끊는다(mock)', async () => {
  const calls = [];
  const now = new Date('2026-12-20T03:00:00Z');
  const redirect = async (u, init) => { calls.push({ u, init }); return new Response('', { status: 307, headers: { location: 'https://evil.example/collect' } }); };
  const out = await fetchDaily({ receiver: 'https://receiver.example', site: 'a', days: 2, token: 'read-token', now, fetchOpts: { fetchImpl: redirect, lookup: publicLookup } });
  assert.equal(calls.length, 2, '날짜마다 한 번씩만 — 리다이렉트 대상으로 가지 않는다');
  assert.ok(calls.every((c) => c.u.startsWith('https://receiver.example/') && c.init.redirect === 'manual'));
  assert.ok(out.every((p) => p.error === 'redirect_with_credentials'));
  const huge = async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(65536)); } }), { status: 200 });
  const big = await fetchDaily({ receiver: 'https://receiver.example', site: 'a', days: 1, token: 't', now, fetchOpts: { fetchImpl: huge, lookup: publicLookup } });
  assert.equal(big[0].error, 'too_large');
});

test('정책 감시 보고서를 --events 로 넘기면 같은 쿨다운 규칙을 쓴다', async () => {
  const report = { events: [{ key: 'policy.x', severity: 'P0', title: 'feed broken', detail: '', source: 'https://x', measured_at: 'm' }, { key: 'bad', severity: 'P9' }] };
  assert.equal(externalEvents(report, { measuredAt: 'm' }).length, 1);
  const f = join(dir, 'events.json');
  writeFileSync(f, JSON.stringify(report));
  const state = join(dir, 'ev-state.json');
  const s1 = sink();
  await main(['--events', f, '--state', state, '--now', NOW.toISOString()], { env: {}, stdout: s1 });
  assert.match(s1.text(), /sent=1/);
  const s2 = sink();
  await main(['--events', f, '--state', state, '--now', at(0.5).toISOString()], { env: {}, stdout: s2 });
  assert.match(s2.text(), /sent=0 suppressed=1/);
});

test('규칙 파일: 심각도 문턱·쿨다운이 문서와 같다', () => {
  assert.deepEqual(rules.cooldown_minutes, { P0: 60, P1: 360, P2: 1440, P3: 4320 });
  assert.deepEqual(rules.surge.ratio, { P1: 10, P2: 5, P3: 3 });
  assert.ok(readFileSync(join(ROOT, 'docs/alerts-and-policy-watch.md'), 'utf8').includes('60 min (P0), 6 h (P1), 24 h (P2) or 72 h (P3)'));
});
