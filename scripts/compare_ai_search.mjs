#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// compare_ai_search.mjs — AI 봇 방문(선행 지표, 이 수신기)과 구글 생성형 AI 검색 노출·클릭(후행 성과,
// Search Console / GA4)을 날짜별로 '옆에 놓고' 보는 로컬 비교표. 옵트인 — 사용자가 내보낸 파일만 읽는다.
//
// 지키는 것
//   · 두 출처를 더하거나 나누지 않는다(sum_across_sources:false). '봇 방문당 클릭' 같은 파생 지표를 만들지 않는다.
//   · 상관·인과를 말하지 않는다. 봇 방문은 인용이 아니고, 구글 AI 노출은 다른 AI 서비스의 방문과 무관할 수 있다.
//   · 없는 값은 0이 아니라 미측정(null + 상태)이다:
//       bot_logger:  complete 가 아닌 날은 값과 함께 상태를 그대로 적는다(확정 0은 complete 인 날만)
//       google_ai:   measured · pending(지연 안 — 48시간은 보수적 가정) · before_available(2026-05-18 전) · not_provided(파일에 없음)
//   · 시간대가 다르다 — 수신기는 Asia/Seoul, Search Console 날짜는 미국 태평양 시간. 하루 단위 맞대기는 어긋난다.
//   · Google 쪽 값은 사용자의 내보내기 파일 그대로다. 이 스크립트는 Google에 접속하지 않는다.
//   · 하루치만 받는다: 수신기 응답의 window.days>1·start≠end·사이트 혼합·날짜 중복, GSC의 date 외 차원·날짜 중복,
//     GA4의 빈 CSV·날짜 열 없는 내보내기·날짜 중복은 모두 오류로 멈춘다(기간 합계를 하루 값으로 쓰지 않는다).
//
// 사용
//   node scripts/compare_ai_search.mjs --activity-dir DIR --gsc gsc-generative-ai.json [--ga4 export.csv]
//        [--available-since 2026-05-18] [--delay-hours 48] [--now ISO] [--out compare.local.json] [--md F] [--html F]
//
// 입력
//   --activity-dir  수신기 읽기 API 응답(days=1&date=D) *.json — bot_alert.mjs 와 같은 모양
//   --gsc           references/ai-search-compare.schema.json 의 google_export 래퍼만. request.body 에
//                   {"type":"web","scope":"generativeAi","dimensions":["date"]} 가 그대로 있어야 한다
//                   (scope 미지정 = 기본값 overall = AI 아님 → 거부). 원본 응답만 든 파일은 AI로 표기하지 않고 거부.
//                   생성형 AI 스코프는 position 을 제공하지 않는다 — 있어도 쓰지 않는다.
//   --ga4           GA4 › (연결된) Search Console › 생성형 AI 보고서의 일별 CSV(열: Date/날짜, Impressions/노출수,
//                   Clicks/클릭수). # 주석 줄은 건너뛴다. 일별 CSV가 없으면 --gsc(API 일별 응답)를 쓴다
// 종료 코드: 0 · 2 사용법 오류

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDailyPayloads } from './lib/daily_window.mjs';

export const SCHEMA = 'velnoc.ai_search_compare.v1';
export const DEFAULT_AVAILABLE_SINCE = '2026-05-18';
export const DEFAULT_DELAY_HOURS = 48;

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const toYmd = (s) => {
  const v = String(s || '').trim().replace(/^"|"$/g, '');
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  return isYmd(v) ? v : null;
};
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

// ── 봇 로거 쪽 ───────────────────────────────────────────────────
export function botLoggerDays(payloads) {
  const out = new Map();
  // 기간 합계·start≠end·사이트 혼합·날짜 중복은 여기서 멈춘다(하루치로 오독하지 않게)
  for (const p of assertDailyPayloads(payloads)) {
    const date = p.window.end;
    const rec = (p.reconcile || []).find((r) => r.date === date) || {};
    const g = p.tiers.groups || {};
    out.set(date, {
      status: rec.status || 'unknown',
      ai_live_reads: g.ai_live?.total ?? null,
      ai_live_verified: g.ai_live?.verified_bot ?? null,
      ai_index_visits: g.ai_index?.total ?? null,
      site: p.site,
    });
  }
  return out;
}

// ── Google 쪽 ────────────────────────────────────────────────────
// Search Console searchAnalytics.query 에서 AI 검색 값은 POST body 에 scope:"generativeAi" 를 넣었을 때만 나온다.
// scope 를 빼면 기본값은 전체 웹 검색(overall)이라 AI 값이 아니다. 그래서 원본 응답만으로는 AI인지 알 수 없고,
// 보낸 요청(request.body)을 함께 적은 래퍼만 받는다. position 은 생성형 AI 스코프에서 제공되지 않으므로 쓰지 않는다.
export const GSC_REQUIRED_BODY = { type: 'web', scope: 'generativeAi', dimensions: ['date'] };
const GSC_API_HINT = 'Search Console API searchAnalytics.query 를 POST body {"type":"web","scope":"generativeAi","dimensions":["date"]} 로 호출해 일별 값을 받으세요(docs/ga4-search-console.md)';

export function parseGscExport(json) {
  if (!json || json.schema !== 'velnoc.google_ai_export.v1') {
    throw new Error(`Search Console 파일은 velnoc.google_ai_export.v1 래퍼여야 합니다 — 원본 응답만으로는 생성형 AI 스코프인지(기본값 overall은 AI가 아님) 확인할 수 없습니다. ${GSC_API_HINT}`);
  }
  const body = json.request?.body;
  if (!body || typeof body !== 'object') throw new Error(`래퍼에 request.body 가 없습니다. ${GSC_API_HINT}`);
  if (body.scope !== 'generativeAi') {
    throw new Error(`request.body.scope 가 "generativeAi" 가 아닙니다(${body.scope === undefined ? '미지정 → 기본값 overall' : JSON.stringify(body.scope)}) — AI 검색 값으로 표기하지 않습니다`);
  }
  if (body.type !== 'web') throw new Error(`request.body.type 이 "web" 이 아닙니다(${JSON.stringify(body.type)})`);
  if (!Array.isArray(body.dimensions) || body.dimensions.length !== 1 || body.dimensions[0] !== 'date') {
    throw new Error(`request.body.dimensions 는 ["date"] 여야 합니다(${JSON.stringify(body.dimensions)}) — 다른 차원은 하루 값으로 합칠 수 없습니다`);
  }
  const response = json.response;
  if (!response || typeof response !== 'object') throw new Error('래퍼에 response 가 없습니다');
  const rows = new Map();
  for (const r of response.rows || []) {
    if (!Array.isArray(r?.keys) || r.keys.length !== 1) throw new Error(`응답 행의 keys 가 [날짜] 하나가 아닙니다(${JSON.stringify(r?.keys)})`);
    const date = toYmd(r.keys[0]);
    if (!date) throw new Error(`응답 행의 날짜를 읽지 못했습니다(${JSON.stringify(r.keys[0])})`);
    if (rows.has(date)) throw new Error(`Search Console 응답에 날짜가 중복됩니다(${date})`);
    rows.set(date, { impressions: num(r.impressions), clicks: num(r.clicks), ctr: num(r.ctr) });
  }
  return {
    rows,
    meta: {
      kind: 'search_console_api',
      property: json.property || null,
      type: body.type,
      scope: body.scope,
      dimensions: body.dimensions,
      fetched_at: json.fetched_at || null,
      note: json.note || null,
    },
  };
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const GA4_DAILY_HINT = 'GA4(연결된 Search Console 보고서 › 생성형 AI)에서 날짜(일별) 행이 있는 CSV를 내보내세요. 일별 CSV를 받을 수 없으면 --gsc 로 Search Console API 일별 응답(scope:"generativeAi", dimensions:["date"])을 쓰세요';

export function parseGa4Csv(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const rows = new Map();
  if (lines.length < 2) throw new Error(`GA4 CSV에 데이터 행이 없습니다. ${GA4_DAILY_HINT}`);
  const head = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = (...names) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const di = col('date', '날짜');
  const ii = col('impressions', '노출수', 'organic google search impressions');
  const ci = col('clicks', '클릭수', 'organic google search clicks');
  const ti = col('ctr', '클릭률', 'organic google search click through rate');
  if (di < 0) throw new Error(`GA4 CSV에 날짜 열이 없습니다(일자 없는 기간 합계 내보내기는 하루 값으로 쓸 수 없습니다). ${GA4_DAILY_HINT}`);
  if (ii < 0 && ci < 0) throw new Error('GA4 CSV에서 노출수/클릭수 열을 찾지 못했습니다');
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const raw = String(cells[di] || '').trim();
    if (/^(grand )?total$|^합계$|^총계$/i.test(raw)) continue; // 합계 줄은 하루 값이 아니다
    const date = toYmd(raw);
    if (!date) throw new Error(`GA4 CSV의 날짜를 읽지 못했습니다(${JSON.stringify(raw)}) — YYYYMMDD 또는 YYYY-MM-DD 일별 행만 받습니다. ${GA4_DAILY_HINT}`);
    if (rows.has(date)) throw new Error(`GA4 CSV에 날짜가 중복됩니다(${date}) — 페이지·국가 등으로 나뉜 내보내기는 날짜만 남기고 받으세요`);
    let ctr = ti >= 0 ? num(cells[ti]) : null;
    if (ctr !== null && /%/.test(cells[ti])) ctr /= 100;
    const impressions = ii >= 0 ? num(cells[ii]) : null;
    const clicks = ci >= 0 ? num(cells[ci]) : null;
    if (impressions === null && clicks === null) continue; // 빈 줄은 0이 아니라 '파일에 없음'
    rows.set(date, { impressions, clicks, ctr });
  }
  if (!rows.size) throw new Error(`GA4 CSV에 값이 있는 일별 행이 없습니다. ${GA4_DAILY_HINT}`);
  return { rows, meta: { kind: 'ga4_csv', report: 'GA4 › Search Console (linked property) › Generative AI' } };
}

function googleState(date, row, { availableSince, pendingAfter }) {
  if (date < availableSince) return 'before_available';
  if (date >= pendingAfter) return 'pending'; // 값이 있어도 지연 안의 날은 바뀔 수 있다
  return row ? 'measured' : 'not_provided';
}

/**
 * → velnoc.ai_search_compare.v1 문서. dates 는 두 쪽 날짜의 합집합(정렬).
 */
export function buildComparison({ bot, google, ga4 = null, now, availableSince = DEFAULT_AVAILABLE_SINCE, delayHours = DEFAULT_DELAY_HOURS }) {
  const pendingAfter = new Date(now.getTime() - delayHours * 3600000).toISOString().slice(0, 10);
  const dates = [...new Set([...bot.keys(), ...(google?.rows.keys() || []), ...(ga4?.rows.keys() || [])])].sort();
  const rows = dates.map((date) => {
    const b = bot.get(date) || null;
    const g = google ? google.rows.get(date) || null : null;
    const a = ga4 ? ga4.rows.get(date) || null : null;
    const side = (src, row) => (src ? { state: googleState(date, row, { availableSince, pendingAfter }), impressions: row?.impressions ?? null, clicks: row?.clicks ?? null, ctr: row?.ctr ?? (row && row.impressions ? row.clicks / row.impressions : null) } : null);
    return {
      date,
      bot_logger: b
        ? { status: b.status, final: b.status === 'complete', ai_live_reads: b.ai_live_reads, ai_live_verified: b.ai_live_verified, ai_index_visits: b.ai_index_visits }
        : { status: 'no_response', final: false, ai_live_reads: null, ai_live_verified: null, ai_index_visits: null },
      google_ai_search_console: side(google, g),
      google_ai_ga4: side(ga4, a),
    };
  });
  return {
    schema: SCHEMA,
    generated_at: now.toISOString(),
    sum_across_sources: false,
    derived_metrics: false,
    site: [...bot.values()][0]?.site || null,
    sources: {
      bot_logger: { what: 'Server-side AI crawler visits recorded by your receiver (leading indicator). ai_live = user-triggered reads, ai_index = AI search indexing.', timezone: 'Asia/Seoul', final_only_when: 'status == complete' },
      google_ai_search_console: google ? { what: 'Google generative AI search impressions, clicks and CTR from a Search Console searchAnalytics.query export whose request body set type:"web", scope:"generativeAi", dimensions:["date"] (lagging outcome). Position is not provided for this scope.', timezone: 'America/Los_Angeles (Search Console reporting days)', ...google.meta, available_since: availableSince, delay_hours: delayHours, delay_note: 'conservative assumption, not a Google guarantee', pending_from: pendingAfter } : null,
      google_ai_ga4: ga4 ? { what: 'Daily CSV of the GA4 Generative AI report, which shows data from the linked Search Console property.', timezone: 'as exported (GA4 property / Search Console)', ...ga4.meta, available_since: availableSince, delay_hours: delayHours, delay_note: 'conservative assumption, not a Google guarantee', pending_from: pendingAfter } : null,
    },
    rows,
    notes: [
      'The columns are never summed, divided or merged into one score. A bot visit is not a citation, and Google AI impressions say nothing about other AI services.',
      'Days use different time zones (receiver Asia/Seoul, Search Console Pacific Time). Compare weekly shapes, not single days.',
      'null means not measured. Only a complete receiver day can show a final zero. Google days inside the reporting delay are pending (the 48-hour delay is a conservative assumption).',
      'Search Console values count as Google AI only because the saved request body set scope:"generativeAi". Without that scope the API returns overall web search, which is not AI.',
      'Google values are copied from your own export file. This tool does not contact Google and does not check the export against Google.',
    ],
  };
}

// ── 표시 ────────────────────────────────────────────────────────
const cell = (v) => (v === null || v === undefined ? '—' : String(v));
const pct = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`);
const LABEL = { measured: '', pending: ' (pending)', before_available: ' (n/a: before data start)', not_provided: ' (not in export)' };

function displayRow(r) {
  const b = r.bot_logger;
  const g = r.google_ai_search_console;
  const ga = r.google_ai_ga4;
  const bFlag = b.final ? '' : ` (${b.status})`;
  const gCells = (s) => (s ? [`${cell(s.impressions)}${LABEL[s.state]}`, cell(s.clicks), pct(s.ctr)] : []);
  return [r.date, `${cell(b.ai_live_reads)}${bFlag}`, `${cell(b.ai_live_verified)}${bFlag}`, `${cell(b.ai_index_visits)}${bFlag}`, ...gCells(g), ...gCells(ga)];
}

function headers(doc) {
  const h = ['date', 'AI live reads (bot logger)', 'of which verified IP', 'AI index visits (bot logger)'];
  if (doc.sources.google_ai_search_console) h.push('Google AI impressions (GSC)', 'Google AI clicks (GSC)', 'CTR (GSC)');
  if (doc.sources.google_ai_ga4) h.push('Google AI impressions (GA4)', 'Google AI clicks (GA4)', 'CTR (GA4)');
  return h;
}

export function toMarkdown(doc) {
  const h = headers(doc);
  const lines = [`# AI crawler visits beside Google AI search — ${doc.site || ''}`, '', `generated ${doc.generated_at} · sum_across_sources: false`, '', `| ${h.join(' | ')} |`, `|${h.map(() => '---').join('|')}|`];
  for (const r of doc.rows) lines.push(`| ${displayRow(r).join(' | ')} |`);
  lines.push('', ...doc.notes.map((n) => `- ${n}`));
  return lines.join('\n');
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toHtml(doc) {
  const h = headers(doc);
  const body = doc.rows.map((r) => `<tr>${displayRow(r).map((c, i) => `<${i === 0 ? 'th scope="row"' : 'td'}>${esc(c)}</${i === 0 ? 'th' : 'td'}>`).join('')}</tr>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>AI crawler visits beside Google AI search</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 8px;text-align:right;white-space:nowrap}th[scope=row],thead th{text-align:left;background:#f6f6f6}.wrap{overflow-x:auto}.note{color:#555;font-size:13px}.split td:nth-child(5),.split th:nth-child(5){border-left:3px solid #888}</style>
</head><body>
<h1>AI crawler visits beside Google AI search</h1>
<p class="note">Local file · ${esc(doc.site || '')} · generated ${esc(doc.generated_at)}. Two different sources side by side — never summed or combined.</p>
<div class="wrap"><table class="split"><thead><tr>${h.map((x) => `<th scope="col">${esc(x)}</th>`).join('')}</tr></thead><tbody>
${body}
</tbody></table></div>
<ul class="note">${doc.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
</body></html>
`;
}

function parseArgs(argv) {
  const a = { availableSince: DEFAULT_AVAILABLE_SINCE, delayHours: DEFAULT_DELAY_HOURS };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Error(`${k} 값이 없습니다`); i += 1; return argv[i]; };
    if (k === '--activity-dir') a.activityDir = v();
    else if (k === '--gsc') a.gsc = v();
    else if (k === '--ga4') a.ga4 = v();
    else if (k === '--available-since') a.availableSince = v();
    else if (k === '--delay-hours') a.delayHours = Number(v());
    else if (k === '--now') a.now = v();
    else if (k === '--out') a.out = v();
    else if (k === '--md') a.md = v();
    else if (k === '--html') a.html = v();
    else if (k === '--json') a.json = true;
    else throw new Error(`모르는 옵션: ${k}`);
  }
  if (!a.activityDir) throw new Error('--activity-dir 가 필요합니다');
  if (!a.gsc && !a.ga4) throw new Error('--gsc 또는 --ga4 중 하나가 필요합니다(옵트인 — 내보낸 파일이 있을 때만 비교합니다)');
  if (!isYmd(a.availableSince)) throw new Error('--available-since 는 YYYY-MM-DD');
  if (!Number.isFinite(a.delayHours) || a.delayHours < 0) throw new Error('--delay-hours 는 0 이상');
  return a;
}

export function main(argv = process.argv.slice(2), { stdout = process.stdout } = {}) {
  let a;
  try { a = parseArgs(argv); } catch (err) { stdout.write(`${err.message}\n`); return 2; }
  const now = a.now ? new Date(a.now) : new Date();
  if (Number.isNaN(now.getTime())) { stdout.write('--now 가 올바른 시각이 아닙니다\n'); return 2; }
  let doc;
  try {
    const payloads = readdirSync(a.activityDir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(a.activityDir, f), 'utf8')));
    const google = a.gsc ? parseGscExport(JSON.parse(readFileSync(a.gsc, 'utf8'))) : null;
    const ga4 = a.ga4 ? parseGa4Csv(readFileSync(a.ga4, 'utf8')) : null;
    doc = buildComparison({ bot: botLoggerDays(payloads), google, ga4, now, availableSince: a.availableSince, delayHours: a.delayHours });
  } catch (err) { stdout.write(`입력을 읽지 못했습니다: ${err.message}\n`); return 2; }
  const write = (p, s) => { mkdirSync(dirname(resolve(p)), { recursive: true }); writeFileSync(p, s); };
  if (a.out) write(a.out, `${JSON.stringify(doc, null, 2)}\n`);
  if (a.md) write(a.md, `${toMarkdown(doc)}\n`);
  if (a.html) write(a.html, toHtml(doc));
  stdout.write(a.json ? `${JSON.stringify(doc, null, 2)}\n` : `${toMarkdown(doc)}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
