// SPDX-License-Identifier: MIT
// 가상 데이터로 진짜 수신기(createApp + node:sqlite D1)를 며칠 돌리고,
// 날짜마다 읽기 API(days=1&date=D) 응답을 그대로 돌려준다. 네트워크는 쓰지 않는다(피드 조회는 503).
// 알림·비교 스크립트가 '흉내 낸 응답'이 아니라 수신기가 실제로 내는 모양을 입력으로 받는지 지키는 시험용.

import { fileURLToPath } from 'node:url';
import { createApp } from '../../../templates/cloudflare-receiver/src/app.mjs';
import { bumpHeartbeat } from '../../../templates/cloudflare-receiver/src/store.mjs';
import { createSqliteD1 } from '../../../templates/cloudflare-receiver/test/helpers/sqlite-d1.mjs';

const SCHEMA = fileURLToPath(new URL('../../../templates/cloudflare-receiver/schema.sql', import.meta.url));
const UA = {
  'ChatGPT-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
  'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot',
  GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot',
  'Perplexity-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
};
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * plan: [{ date:'YYYY-MM-DD', visits:{ 'ChatGPT-User': 5, ... }, beats?:4 }] — 날짜 오름차순.
 * 마지막 날 다음 날을 '오늘'(열린 날)로 두고 읽는다. → { payloads:[...], site, today, app, env, close }
 */
export async function runReceiverDays(plan, { host = 'alpha.example', rateLimit = 5000 } = {}) {
  const DB = await createSqliteD1(SCHEMA);
  const env = { DB, INGEST_SECRET: 'test-secret', READ_API_TOKEN: 'read-token', RATE_LIMIT_PER_DAY: rateLimit };
  let day = plan[0].date;
  const opt = { now: () => new Date(`${day}T03:00:00Z`), fetchImpl: async () => new Response('', { status: 503 }) };
  const app = createApp(opt);
  for (const step of plan) {
    day = step.date;
    const beats = step.beats ?? 4;
    for (const h of ['00', '06', '12', '18'].slice(0, beats)) await bumpHeartbeat(DB, { dateYmd: day, at: `${day}T${h}:00:00Z` });
    for (const [bot, n] of Object.entries(step.visits || {})) {
      for (let i = 0; i < n; i += 1) {
        const body = { schema: 'velnoc.bot_event.v1', ts: opt.now().toISOString(), host, source: 'cloudflare-worker', path: `/p${i % 7}`, method: 'GET', ua: UA[bot] || bot, ip: '' };
        const res = await app.fetch(new Request('https://receiver.test/api/ingest', { method: 'POST', headers: { 'x-bot-logger-secret': 'test-secret', 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
        if (res.status !== 202) throw new Error(`ingest ${res.status} on ${day}`);
      }
    }
    day = addDays(step.date, 1);
    await app.scheduled({ cron: '0 */6 * * *' }, env);
  }
  const today = day;
  const site = host.replace(/\./g, '-');
  const payloads = [];
  for (const step of [...plan, { date: today }]) {
    const res = await app.fetch(new Request(`https://receiver.test/v1/sites/${site}/bot-activity?days=1&date=${step.date}`, { headers: { authorization: 'Bearer read-token' } }), env);
    if (res.status !== 200) throw new Error(`read ${res.status} for ${step.date}`);
    payloads.push(await res.json());
  }
  const close = () => DB._raw?.().close?.();
  return { payloads, site, today, app, env, close };
}

/** 기본 가상 시나리오 — 7일 평소 + 급증·급감 하루 + 수신기가 덜 돈 하루 */
export function surgeScenario(start = '2026-12-14') {
  const plan = [];
  for (let i = 0; i < 7; i += 1) plan.push({ date: addDays(start, i), visits: { 'ChatGPT-User': 4 + (i % 3), 'OAI-SearchBot': 30, GPTBot: 10, Googlebot: 12 } });
  plan.push({ date: addDays(start, 7), visits: { 'ChatGPT-User': 60, GPTBot: 11, Googlebot: 12 } });
  plan.push({ date: addDays(start, 8), visits: { 'ChatGPT-User': 3 }, beats: 1 });
  return plan;
}
