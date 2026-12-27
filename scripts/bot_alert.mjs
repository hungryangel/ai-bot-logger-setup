#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// bot_alert.mjs — 봇 급증·차단 이상을 4단계 심각도(P0~P3)로 판정하고, 쿨다운을 지켜 웹훅으로 보낸다.
//
// 입력 (하나 이상)
//   --activity-dir DIR   수신기 읽기 API 응답을 하루에 하나씩(days=1&date=YYYY-MM-DD) 저장한 *.json
//   --receiver URL --site SLUG [--days 8]   같은 응답을 직접 받는다. 읽기 토큰은 환경 변수
//                        BOT_LOGGER_READ_TOKEN 에서만 읽는다(인자·출력에 남기지 않는다)
//   --access FILE        check_access.sh --json 또는 ci_gate.mjs --json 결과 → robots 차단
//   --seen FILE          수집기 내보내기 NDJSON({"path","status","ua"}) → 403/429 차단 계수
//   --events FILE        이미 만들어진 이벤트(policy_watch.mjs --out 보고서 또는 이벤트 배열)
//
// 판정 (references/alert-rules.json, --rules 로 바꾼다)
//   급증    마지막 '마감된 날(complete)'을 그 앞 마감일들의 중앙값과 비교. 작은 수(min_count 미만)는 보지 않는다
//   위장    spoofed_bot(다른 회사 공식 대역에서 온 봇 UA) 급증
//   급감    AI 단 합계가 기준선 대비 0 또는 ratio 아래 — 차단을 의심할 근거일 뿐 차단의 증명은 아니다
//   손실    rate_limited_lines > 0 (수신기 한도로 받지 못한 줄) — 마감 여부와 상관없이 받은 모든 날
//   차단    robots 규칙상 막힘(단별 등급) · 실제 403/429 응답 계수
//   마감되지 않은 날(not_closed·receiver_alive·partial_missing)은 급증·급감 판정에 넣지 않고 '미측정'으로 보고한다.
//
// 쿨다운 (--state FILE, 재실행해도 유지)
//   같은 키·같은 등급은 cooldown_minutes 안에 다시 보내지 않는다(억제 횟수만 센다). 등급이 오르면 바로 보낸다.
//   P0·P1 이었던 키가 같은 입력 범위에서 사라지면 '해소' 한 번을 보내고 지운다. 활동 키는 이번에 실제로
//   다시 잰 것만 해소한다 — 받지 못한 날(fetch 실패)·빈 입력·다른 사이트의 키는 상태에 그대로 둔다.
//   웹훅 전송이 실패하면 보낸 것으로 기록하지 않는다(다음 실행에서 다시 시도).
//
// 웹훅 (선택) — 주소는 환경 변수 BOT_ALERT_WEBHOOK_URL 에서만 읽는다. 출력·상태 파일에 남기지 않는다.
//   hooks.slack.com → Slack, discord.com/api/webhooks → Discord, 그 밖은 --webhook-format generic 일 때만.
//   웹훅이 없으면 표준 출력이 알림 채널이다(쿨다운은 똑같이 기록). --dry-run 은 기록하지 않는다.
//
// 종료 코드: 0 · 1(--fail-on 이상 이벤트) · 2 사용법 오류 · 3 웹훅 전송 실패

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBots, BOT_REGISTRY } from './lib/bot_list.mjs';
import { safeFetch } from './lib/safe_fetch.mjs';
import { assertDailyPayloads } from './lib/daily_window.mjs';
import { SEVERITIES, SEVERITY_LABEL, atLeast, moreSevere, rank, normalizeSeverity } from './lib/severity.mjs';

export const SCHEMA = 'velnoc.bot_alert.v1';
export const RULES_JSON = fileURLToPath(new URL('../references/alert-rules.json', import.meta.url));
const BOT_NAME = new Map(BOT_REGISTRY.map((b) => [b.id, b.name]));
const AI_TIERS = ['ai_live', 'ai_index'];
const TIER_LABEL = { ai_live: 'live AI reads', ai_index: 'AI search indexing', ai_training: 'AI training', search_engine: 'traditional search' };

export function loadRules(path = RULES_JSON) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ── 일별 응답 → 날짜별 표 ──────────────────────────────────────────
// 기간 합계(days>1)를 하루치로 읽으면 급증 오탐이 난다. 하루 창·한 사이트·날짜 중복 없음만 받는다.
export function dailyRows(payloads) {
  const rows = [];
  for (const p of assertDailyPayloads(payloads)) {
    const date = p.window.end;
    const rec = (p.reconcile || []).find((r) => r.date === date) || {};
    const tiers = {};
    for (const [id, g] of Object.entries(p.tiers.groups || {})) {
      tiers[id] = { total: g.total || 0, spoofed: g.spoofed_bot || 0, by_bot: g.by_bot || {} };
    }
    rows.push({ date, site: p.site, status: rec.status || 'unknown', rate_limited: rec.rate_limited_lines || 0, generated_at: p.generated_at, tiers });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function ratioSeverity(ratio, table) {
  for (const s of SEVERITIES) if (table[s] !== undefined && ratio >= table[s]) return s;
  return null;
}

// covered: 이번 실행이 실제로 다시 잰 키. 여기 없는 키는 '해소'하지 않는다(받지 못한 날·빈 입력·다른 사이트).
export function activityEvents(rows, rules, { measuredAt, failedDates = [] }) {
  const events = [];
  const unmeasured = rows.filter((r) => r.status !== 'complete').map((r) => ({ date: r.date, status: r.status }));
  const closed = rows.filter((r) => r.status === 'complete');
  const target = closed[closed.length - 1];
  const site = rows[0]?.site || 'site';
  const known = Boolean(rows[0]?.site);
  const covered = { keys: [], prefixes: [] };
  const ev = (severity, key, title, detail, date) => events.push({ key: `${site}.${key}`, severity, title, detail, source: `receiver read API · ${site} · ${date}`, measured_at: measuredAt, scope: 'activity' });
  // 손실은 마감 여부와 상관없이 받은 모든 날에서 본다(partial_missing·not_closed 날의 손실도 실제 손실이다).
  for (const r of rows) {
    if (known) covered.keys.push(`${site}.rate_limited.${r.date}`);
    if (r.rate_limited >= rules.rate_limited.min_lines) {
      const open = r.status !== 'complete';
      ev(rules.rate_limited.severity, `rate_limited.${r.date}`, `${r.date}: 수신기 한도로 ${r.rate_limited}줄을 받지 못함${open ? ` (${r.status})` : ''}`, `그날 집계는 실제보다 적습니다. RATE_LIMIT_PER_DAY를 확인하세요.${open ? ' 아직 마감된 날이 아니라 손실이 더 늘 수 있습니다.' : ''}`, r.date);
    }
  }
  if (!target) return { events, unmeasured, target: null, baseline_days: 0, covered };
  const base = closed.slice(0, -1).slice(-rules.surge.baseline_days);
  if (base.length < rules.surge.min_baseline_days) return { events, unmeasured, target: target.date, baseline_days: base.length, covered };
  // 하루라도 받지 못했으면 대상일·기준선이 달라질 수 있다 → 급증·위장·급감 키는 해소하지 않는다.
  if (known && !failedDates.length) covered.prefixes.push(...['surge', 'spoofed', 'drop'].map((k) => `${site}.${k}.`));

  for (const tier of Object.keys(target.tiers)) {
    const now = target.tiers[tier];
    const hist = base.map((r) => r.tiers[tier]?.total || 0);
    const med = median(hist);
    // 급증 — 단 합계
    if (now.total >= rules.surge.min_count) {
      const ratio = now.total / Math.max(med, 1);
      const sev = ratioSeverity(ratio, rules.surge.ratio);
      if (sev) ev(sev, `surge.${tier}`, `${TIER_LABEL[tier] || tier} 급증: ${now.total}건 (기준 중앙값 ${med}, ×${ratio.toFixed(1)})`, `${target.date} 마감일과 앞선 마감일 ${base.length}일을 비교했습니다. 방문 증가는 인용·순위를 뜻하지 않습니다.`, target.date);
    }
    // 급증 — 봇별
    for (const [bot, count] of Object.entries(now.by_bot)) {
      if (count < rules.surge.min_count) continue;
      const bmed = median(base.map((r) => r.tiers[tier]?.by_bot?.[bot] || 0));
      const ratio = count / Math.max(bmed, 1);
      const sev = ratioSeverity(ratio, rules.surge.ratio);
      if (sev) ev(sev, `surge.${tier}.${bot}`, `${BOT_NAME.get(bot) || bot} 급증: ${count}건 (기준 중앙값 ${bmed}, ×${ratio.toFixed(1)})`, `${TIER_LABEL[tier] || tier} · ${target.date}.`, target.date);
    }
    // 위장 급증
    if (now.spoofed >= rules.spoofed.min_count) {
      const smed = median(base.map((r) => r.tiers[tier]?.spoofed || 0));
      const ratio = now.spoofed / Math.max(smed, 1);
      if (ratio >= rules.spoofed.ratio) ev(rules.spoofed.severity, `spoofed.${tier}`, `${TIER_LABEL[tier] || tier}: 다른 회사 공식 대역에서 온 봇 UA ${now.spoofed}건 (기준 ${smed})`, '봇을 사칭한 요청일 수 있습니다. 차단 규칙을 바꾸기 전에 공식 대역 갱신 상태(feed_status)를 먼저 확인하세요.', target.date);
    }
    // 급감 — AI 단만
    if (AI_TIERS.includes(tier) && med !== null && med >= rules.drop.min_baseline) {
      if (now.total === 0) ev(rules.drop.zero_severity, `drop.${tier}`, `${TIER_LABEL[tier]} 0건 (기준 중앙값 ${med})`, '마감된 날의 확정 0입니다. robots.txt·WAF·호스팅 변경으로 막혔는지 확인하세요. 차단의 증명은 아닙니다.', target.date);
      else if (now.total / med <= rules.drop.ratio) ev(rules.drop.ratio_severity, `drop.${tier}`, `${TIER_LABEL[tier]} 급감: ${now.total}건 (기준 중앙값 ${med})`, '차단을 의심할 근거일 뿐입니다. 같은 날 robots·403 기록과 함께 보세요.', target.date);
    }
  }
  return { events, unmeasured, target: target.date, baseline_days: base.length, covered };
}

export const isCovered = (covered, key) => Boolean(covered) && (covered.keys.includes(key) || covered.prefixes.some((p) => key.startsWith(p)));

export function accessEvents(report, rules, { measuredAt, bots = loadBots() }) {
  const tierOf = new Map(bots.map((b) => [b.name.toLowerCase(), b.tier]));
  const events = [];
  const host = report.host || 'site';
  // ci_gate 보고서에서 intentionally_blocked 로 적힌 봇은 알리지 않는다
  const intentional = new Set((report.findings || []).filter((f) => f.id === 'robots.intentional_block').map((f) => String(f.message).split(' (')[0].toLowerCase()));
  for (const b of report.bots || []) {
    if (b.verdict === 'allowed' || intentional.has(String(b.name).toLowerCase())) continue;
    const tier = b.tier || tierOf.get(String(b.name).toLowerCase()) || 'watchlist';
    const sev = normalizeSeverity(rules.robots_block[tier]) || 'P3';
    events.push({ key: `${host}.robots.${b.name}`, severity: sev, title: `robots.txt가 ${b.name}(${tier})를 ${b.verdict === 'partial' ? '일부' : '전부'} 막음`, detail: b.blocked_paths?.length ? `막힌 경로: ${b.blocked_paths.join(', ')}` : '지정 경로에서 막힙니다.', source: `${report.schema || 'access report'} · ${host}`, measured_at: report.measured_at || measuredAt, scope: 'access' });
  }
  return events;
}

export function seenEvents(text, rules, { measuredAt, bots = loadBots(), label = 'collector export' }) {
  const counts = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const status = Number(row.status);
    if (status !== 403 && status !== 429) continue;
    const ua = String(row.ua || '').toLowerCase();
    const bot = bots.find((b) => b.kind !== 'token' && b.tokens.some((t) => ua.includes(t.toLowerCase())));
    if (!bot) continue;
    const k = `${bot.name}@${status}`;
    counts.set(k, { bot, status, n: (counts.get(k)?.n || 0) + 1 });
  }
  const events = [];
  for (const { bot, status, n } of counts.values()) {
    if (n < rules.http_block.min_count) continue;
    const sev = normalizeSeverity(rules.http_block[bot.tier]) || 'P3';
    events.push({ key: `http.${status}.${bot.name}`, severity: sev, title: `${bot.name}(${bot.tier}) ${status} 응답 ${n}건`, detail: status === 429 ? '사이트·CDN의 속도 제한이 봇을 돌려보내고 있습니다.' : '사이트·WAF가 이 봇을 거절하고 있습니다. 의도한 차단인지 확인하세요.', source: label, measured_at: measuredAt, scope: 'seen' });
  }
  return events;
}

export function externalEvents(json, { measuredAt }) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.events) ? json.events : [];
  return list
    .map((e) => ({ key: String(e.key || ''), severity: normalizeSeverity(e.severity), title: String(e.title || e.key || ''), detail: String(e.detail || ''), source: String(e.source || 'events'), measured_at: e.measured_at || measuredAt, scope: 'events' }))
    .filter((e) => e.key && e.severity);
}

// ── 쿨다운 ───────────────────────────────────────────────────────
// coverage: { scope: (key) => bool } — 주어진 범위는 이번 실행이 다시 잰 키만 해소한다.
export function applyCooldown(events, state, rules, { now, scopes, coverage = {} }) {
  const entries = { ...(state?.entries || {}) };
  const minutes = rules.cooldown_minutes;
  const minSev = normalizeSeverity(rules.notify_min_severity) || 'P2';
  const send = [];
  const suppressed = [];
  const below = [];
  const seenKeys = new Set();
  // 같은 키가 한 실행에 여러 번 오면 가장 심각한 것 하나만
  const best = new Map();
  for (const e of events) {
    const cur = best.get(e.key);
    if (!cur || moreSevere(e.severity, cur.severity)) best.set(e.key, e);
  }
  for (const e of [...best.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || a.key.localeCompare(b.key))) {
    seenKeys.add(e.key);
    if (!atLeast(e.severity, minSev)) { below.push(e); continue; }
    const prev = entries[e.key];
    const since = prev ? (now.getTime() - Date.parse(prev.last_sent_at)) / 60000 : Infinity;
    if (!prev || moreSevere(e.severity, prev.severity) || since >= (minutes[e.severity] ?? 60)) {
      send.push({ ...e, reason: !prev ? 'new' : moreSevere(e.severity, prev.severity) ? 'escalated' : 'cooldown_elapsed', suppressed_since_last: prev?.suppressed || 0 });
    } else {
      suppressed.push({ ...e, next_allowed_at: new Date(Date.parse(prev.last_sent_at) + (minutes[e.severity] ?? 60) * 60000).toISOString() });
    }
  }
  const resolved = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (seenKeys.has(key) || !scopes.has(entry.scope)) continue;
    if (coverage[entry.scope] && !coverage[entry.scope](key)) continue;
    if (atLeast(entry.severity, 'P1')) resolved.push({ key, severity: entry.severity, title: `해소: ${entry.title}`, detail: '이번 실행의 같은 입력 범위에서 다시 나타나지 않았습니다.', source: entry.source, measured_at: now.toISOString(), scope: entry.scope, reason: 'resolved' });
  }
  return { send, suppressed, below, resolved, entries };
}

export function commitState(result, prevState, { now }) {
  const entries = { ...result.entries };
  const iso = now.toISOString();
  for (const e of result.send) entries[e.key] = { severity: e.severity, title: e.title, source: e.source, scope: e.scope, first_sent_at: entries[e.key]?.first_sent_at || iso, last_sent_at: iso, last_seen_at: iso, suppressed: 0 };
  for (const e of result.suppressed) {
    const cur = entries[e.key];
    if (cur) entries[e.key] = { ...cur, last_seen_at: iso, suppressed: (cur.suppressed || 0) + 1, severity: moreSevere(e.severity, cur.severity) ? e.severity : cur.severity };
  }
  for (const e of result.resolved) delete entries[e.key];
  // 30일 넘게 다시 보이지 않은 기록은 정리한다(해소 알림 대상이 아닌 P2·P3 포함)
  for (const [k, v] of Object.entries(entries)) if (now.getTime() - Date.parse(v.last_seen_at || v.last_sent_at) > 30 * 86400000) delete entries[k];
  return { schema: 'velnoc.bot_alert_state.v1', updated_at: iso, runs: (prevState?.runs || 0) + 1, entries };
}

// ── 메시지 ──────────────────────────────────────────────────────
export function detectFormat(url, forced) {
  if (forced) return forced;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname === 'hooks.slack.com') return 'slack';
  if ((u.hostname === 'discord.com' || u.hostname === 'discordapp.com') && u.pathname.startsWith('/api/webhooks/')) return 'discord';
  return null;
}

const ICON = { P0: '🔴', P1: '🟠', P2: '🟡', P3: '⚪' };
const FOOTER = 'Counts come from your own receiver and checks. A visit is not a citation; nothing here predicts or guarantees rankings or traffic.';

export function renderText(items, { max = 20, site = '' } = {}) {
  const lines = [`AI bot logger alert${site ? ` · ${site}` : ''}`];
  for (const e of items.slice(0, max)) {
    const tag = e.reason === 'resolved' ? '✅ resolved' : `${ICON[e.severity] || ''} ${e.severity} ${SEVERITY_LABEL[e.severity]}`;
    const extra = e.suppressed_since_last ? ` (suppressed ${e.suppressed_since_last}× since last send)` : '';
    lines.push(`${tag} · ${e.title}${extra}`);
    if (e.detail) lines.push(`    ${e.detail}`);
    lines.push(`    source: ${e.source} · measured_at: ${e.measured_at}`);
  }
  if (items.length > max) lines.push(`… ${items.length - max} more in the run report`);
  lines.push(FOOTER);
  return lines.join('\n');
}

export function webhookBody(format, text, items) {
  if (format === 'slack') {
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return { text: esc };
  }
  if (format === 'discord') {
    const clipped = text.length > 1990 ? `${text.slice(0, 1985)}\n…` : text;
    return { content: clipped, allowed_mentions: { parse: [] } };
  }
  return { schema: SCHEMA, text, events: items.map(({ key, severity, title, detail, source, measured_at, reason }) => ({ key, severity, title, detail, source, measured_at, reason })) };
}

export async function deliver({ webhookUrl, format, text, items, fetchOpts = {} }) {
  const body = JSON.stringify(webhookBody(format, text, items));
  const res = await safeFetch(webhookUrl, { ...fetchOpts, method: 'POST', headers: { 'content-type': 'application/json' }, body, followRedirects: false, maxBytes: 65536, timeoutMs: 10000 });
  if (!res.ok) return { ok: false, reason: res.reason };
  if (res.status < 200 || res.status >= 300) return { ok: false, reason: `http_${res.status}` };
  return { ok: true, status: res.status };
}

// ── 수신기에서 직접 받기 ─────────────────────────────────────────
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const kstToday = (now) => new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);

export async function fetchDaily({ receiver, site, days, token, now, fetchOpts = {} }) {
  const out = [];
  const today = kstToday(now);
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = addDays(today, -i);
    const url = `${receiver.replace(/\/+$/, '')}/v1/sites/${encodeURIComponent(site)}/bot-activity?days=1&date=${date}`;
    // 인증 GET: 리다이렉트는 따라가지 않는다(토큰이 다른 호스트로 새지 않게). 응답은 1 MiB에서 끊는다.
    const res = await safeFetch(url, { ...fetchOpts, headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, followRedirects: false, maxBytes: 1024 * 1024 });
    if (!res.ok || res.status !== 200) { out.push({ date, error: res.ok ? `http_${res.status}` : res.reason }); continue; }
    try { out.push(JSON.parse(res.text)); } catch { out.push({ date, error: 'invalid_json' }); }
  }
  return out;
}

// ── 실행 ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const a = { days: 8, failOn: 'none' };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Error(`${k} 값이 없습니다`); i += 1; return argv[i]; };
    if (k === '--activity-dir') a.activityDir = v();
    else if (k === '--receiver') a.receiver = v();
    else if (k === '--site') a.site = v();
    else if (k === '--days') a.days = Number(v());
    else if (k === '--access') a.access = v();
    else if (k === '--seen') a.seen = v();
    else if (k === '--events') a.events = v();
    else if (k === '--rules') a.rules = v();
    else if (k === '--state') a.state = v();
    else if (k === '--now') a.now = v();
    else if (k === '--webhook-format') a.format = v();
    else if (k === '--dry-run') a.dryRun = true;
    else if (k === '--json') a.json = true;
    else if (k === '--out') a.out = v();
    else if (k === '--fail-on') a.failOn = v();
    else throw new Error(`모르는 옵션: ${k}`);
  }
  if (!Number.isInteger(a.days) || a.days < 4 || a.days > 31) throw new Error('--days 는 4~31');
  if (a.format && !['slack', 'discord', 'generic'].includes(a.format)) throw new Error('--webhook-format 은 slack·discord·generic');
  if (a.failOn !== 'none' && !SEVERITIES.includes(a.failOn)) throw new Error('--fail-on 은 P0·P1·P2·P3·none');
  if (a.receiver && !a.site) throw new Error('--receiver 에는 --site 가 필요합니다');
  if (!a.activityDir && !a.receiver && !a.access && !a.seen && !a.events) throw new Error('입력이 없습니다(--activity-dir · --receiver · --access · --seen · --events)');
  return a;
}

export async function main(argv = process.argv.slice(2), { env = process.env, stdout = process.stdout, fetchOpts = {} } = {}) {
  let a;
  try { a = parseArgs(argv); } catch (err) { stdout.write(`${err.message}\n`); return 2; }
  const now = a.now ? new Date(a.now) : new Date();
  if (Number.isNaN(now.getTime())) { stdout.write('--now 가 올바른 시각이 아닙니다\n'); return 2; }
  const measuredAt = now.toISOString();
  const rules = loadRules(a.rules || RULES_JSON);
  const events = [];
  const scopes = new Set();
  let activity = null;

  let payloads = null;
  if (a.activityDir) {
    payloads = readdirSync(a.activityDir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(a.activityDir, f), 'utf8')));
  } else if (a.receiver) {
    const token = env.BOT_LOGGER_READ_TOKEN;
    if (!token) { stdout.write('BOT_LOGGER_READ_TOKEN 환경 변수가 없습니다(토큰은 인자로 받지 않습니다)\n'); return 2; }
    payloads = await fetchDaily({ receiver: a.receiver, site: a.site, days: a.days, token, now, fetchOpts });
  }
  if (payloads) {
    scopes.add('activity');
    let rows;
    try { rows = dailyRows(payloads); } catch (err) { stdout.write(`${err.message}\n`); return 2; }
    const failedDays = payloads.filter((p) => p && p.error).map((p) => ({ date: p.date, status: `fetch_failed:${p.error}` }));
    activity = activityEvents(rows, rules, { measuredAt, failedDates: failedDays.map((f) => f.date) });
    activity.unmeasured.push(...failedDays);
    events.push(...activity.events);
  }
  if (a.access) { scopes.add('access'); events.push(...accessEvents(JSON.parse(readFileSync(a.access, 'utf8')), rules, { measuredAt })); }
  if (a.seen) { scopes.add('seen'); events.push(...seenEvents(readFileSync(a.seen, 'utf8'), rules, { measuredAt, label: `collector export ${a.seen.split('/').pop()}` })); }
  if (a.events) { scopes.add('events'); events.push(...externalEvents(JSON.parse(readFileSync(a.events, 'utf8')), { measuredAt })); }

  let state = null;
  if (a.state && existsSync(a.state)) {
    try { state = JSON.parse(readFileSync(a.state, 'utf8')); } catch { stdout.write('상태 파일이 깨졌습니다 — 쿨다운 없이 새로 시작합니다\n'); }
  }
  const coverage = activity ? { activity: (key) => isCovered(activity.covered, key) } : {};
  const result = applyCooldown(events, state, rules, { now, scopes, coverage });
  const outgoing = [...result.send, ...result.resolved];

  const webhookUrl = env.BOT_ALERT_WEBHOOK_URL || '';
  const format = webhookUrl ? detectFormat(webhookUrl, a.format) : null;
  if (webhookUrl && !format) { stdout.write('웹훅 주소 형식을 알 수 없습니다. Slack·Discord가 아니면 --webhook-format generic 을 주세요(주소는 출력하지 않습니다)\n'); return 2; }

  let delivery = { channel: webhookUrl ? format : 'stdout', ok: true, sent: outgoing.length };
  const text = outgoing.length ? renderText(outgoing, { max: rules.max_lines_per_message || 20 }) : '';
  if (outgoing.length) {
    if (webhookUrl && !a.dryRun) {
      const r = await deliver({ webhookUrl, format, text, items: outgoing, fetchOpts });
      delivery = { channel: format, ok: r.ok, sent: r.ok ? outgoing.length : 0, ...(r.ok ? {} : { reason: r.reason }) };
    }
  }
  // 실패한 전송은 기록하지 않는다. --dry-run 도 기록하지 않는다.
  if (a.state && delivery.ok && !a.dryRun) {
    mkdirSync(dirname(resolve(a.state)), { recursive: true });
    writeFileSync(a.state, `${JSON.stringify(commitState(result, state, { now }), null, 2)}\n`);
  }
  const report = {
    schema: SCHEMA,
    measured_at: measuredAt,
    dry_run: Boolean(a.dryRun),
    delivery,
    counts: Object.fromEntries(SEVERITIES.map((s) => [s, events.filter((e) => e.severity === s).length])),
    sent: outgoing,
    suppressed: result.suppressed,
    below_threshold: result.below,
    activity: activity ? { target_day: activity.target, baseline_days: activity.baseline_days, unmeasured_days: activity.unmeasured } : null,
    note: FOOTER,
  };
  if (a.out) { mkdirSync(dirname(resolve(a.out)), { recursive: true }); writeFileSync(a.out, `${JSON.stringify(report, null, 2)}\n`); }
  if (a.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    stdout.write(`bot_alert  sent=${outgoing.length} suppressed=${result.suppressed.length} below=${result.below.length} channel=${delivery.channel}${a.dryRun ? ' (dry-run)' : ''}${delivery.ok ? '' : ` FAILED(${delivery.reason})`}\n`);
    if (text && (!webhookUrl || a.dryRun)) stdout.write(`${text}\n`);
    for (const s of result.suppressed) stdout.write(`  [suppressed] ${s.severity} ${s.key} until ${s.next_allowed_at}\n`);
    if (activity?.unmeasured.length) stdout.write(`  unmeasured days (not judged): ${activity.unmeasured.map((u) => `${u.date}=${u.status}`).join(', ')}\n`);
  }
  if (!delivery.ok) return 3;
  if (a.failOn !== 'none' && events.some((e) => atLeast(e.severity, a.failOn))) return 1;
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
