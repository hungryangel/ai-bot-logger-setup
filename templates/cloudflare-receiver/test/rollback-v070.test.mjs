// SPDX-License-Identifier: MIT
// v0.7.0 복귀 회귀 — 실제 SQLite(node:sqlite), 한 DB에서 v0.7.0 스키마 → 현재 schema.sql → 1.2.0 수집 →
// 복귀(호환 판) → 재적용. 원본 v0.7.0은 '왜 금지인가'를 보여 주는 대조군으로만 돌린다.
// v0.7.0 입력은 이 저장소의 태그 커밋에서 읽는다(읽기 전용). 태그 없는 사본이면 ROLLBACK_V070_SOURCE로 폴더를 준다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createApp } from '../src/app.mjs';
import * as store from '../src/store.mjs';
import {
  applyCompat, buildCompat, verifyCompat, readBase, readBaseSchema, checkDbReady, EDITS, COMPAT_VERSION,
} from '../rollback/v070-compat.mjs';

const SOURCE = process.env.ROLLBACK_V070_SOURCE || null;
const NEW_SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const CLI = fileURLToPath(new URL('../rollback/v070-compat.mjs', import.meta.url));

let base = null, baseErr = null;
try { base = readBase({ source: SOURCE }); } catch (e) { baseErr = e; }
const skip = base ? false : `v0.7.0 source unavailable (${baseErr && baseErr.code}) — set ROLLBACK_V070_SOURCE`;

const work = mkdtempSync(join(tmpdir(), 'rollback-v070-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

async function loadApps() {
  const compatDir = join(work, 'compat-' + Math.random().toString(36).slice(2));
  buildCompat({ outDir: compatDir, source: SOURCE });
  const rawDir = join(work, 'raw-' + Math.random().toString(36).slice(2));
  mkdirSync(join(rawDir, 'src'), { recursive: true });
  for (const [rel, text] of Object.entries(base)) writeFileSync(join(rawDir, rel), text);
  const compat = await import(pathToFileURL(join(compatDir, 'src/app.mjs')).href);
  const raw = await import(pathToFileURL(join(rawDir, 'src/app.mjs')).href);
  return { compat, raw, compatDir };
}

function d1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const bound = (args) => ({
        async run() { const i = stmt.run(...args); return { success: true, results: [], meta: { changes: Number(i.changes) } }; },
        async all() { return { success: true, results: stmt.all(...args).map((r) => ({ ...r })), meta: { changes: 0 } }; },
        async first(col) { const r = stmt.get(...args); if (!r) return null; return col ? r[col] : { ...r }; },
      });
      return { bind: (...a) => bound(a), ...bound([]) };
    },
  };
}

async function world() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(readBaseSchema({ source: SOURCE }));
  raw.exec(NEW_SCHEMA);
  const DB = d1(raw);
  let clock = '2026-12-19T03:00:00Z';
  const opt = { now: () => new Date(clock), fetchImpl: async () => new Response('', { status: 503 }) };
  const apps = await loadApps();
  const app = { new: createApp(opt), compat: apps.compat.createApp(opt), raw: apps.raw.createApp(opt) };
  const env = { DB, INGEST_SECRET: 'rb-synthetic', READ_API_TOKEN: 'rb-read', RATE_LIMIT_PER_DAY: 100 };
  const beats = async (day) => { for (const h of ['00', '06', '12', '18']) await store.bumpHeartbeat(DB, { dateYmd: day, at: `${day}T${h}:00:00Z` }); };
  const send = async (which, site, extra = {}, e = env) => (await app[which].fetch(new Request('https://rb.invalid/api/ingest', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-logger-secret': 'rb-synthetic' },
    body: JSON.stringify({ schema: 'velnoc.bot_event.v1', ts: new Date(clock).toISOString(), host: site + '.example', source: 'cloudflare-worker', method: 'GET', status: 200, path: '/', ua: 'GPTBot/1.0', ip: '', ...extra }),
  }), e)).status;
  const cron = async (which, at) => { clock = at; return (await app[which].scheduled({ cron: '0 */6 * * *' }, env)).reconcile; };
  const day = async (which, site, date) => {
    const r = await app[which].fetch(new Request(`https://rb.invalid/v1/sites/${site}-example/bot-activity?days=8`, { headers: { authorization: 'Bearer rb-read' } }), env);
    assert.equal(r.status, 200, `${which} read ${site}`);
    return (await r.json()).reconcile.find((x) => x.date === date);
  };
  const stored = (site, date) => raw.prepare('SELECT status,stale_rejected_lines,rate_limited_lines FROM reconcile_daily WHERE site_slug=? AND date_ymd=?').get(site + '-example', date);
  const entry = (list, site, date) => list.find((x) => x.site === site + '-example' && x.date === date);
  return { raw, DB, app, env, beats, send, cron, day, stored, entry, setClock: (c) => { clock = c; }, compatDir: apps.compatDir };
}

const D1 = '2026-12-19', D2 = '2026-12-21', D3 = '2026-12-22';

test('compat build: reproducible, pinned, verify catches tampering, raw rollback refused', { skip }, () => {
  const a = join(work, 'repro-a'), b = join(work, 'repro-b');
  const ma = buildCompat({ outDir: a, source: SOURCE }), mb = buildCompat({ outDir: b, source: SOURCE });
  assert.deepEqual(ma, mb);
  assert.equal(ma.version, COMPAT_VERSION);
  assert.equal(ma.raw_v070_rollback, 'forbidden');
  for (const rel of Object.keys(ma.files)) assert.equal(readFileSync(join(a, rel), 'utf8'), readFileSync(join(b, rel), 'utf8'));
  assert.deepEqual(verifyCompat(a).files, ma.files);
  assert.throws(() => buildCompat({ outDir: a, source: SOURCE }), /out_not_empty/);
  // tampering with the built copy, or extra files, stops verify
  writeFileSync(join(b, 'src/app.mjs'), readFileSync(join(b, 'src/app.mjs'), 'utf8') + '\n');
  assert.throws(() => verifyCompat(b), /built_hash_mismatch:src\/app\.mjs/);
  writeFileSync(join(a, 'src/extra.mjs'), '');
  assert.throws(() => verifyCompat(a), /built_unexpected_files/);
  // a raw v0.7.0 tree is not a compat build
  const rawDir = join(work, 'raw-verify');
  mkdirSync(join(rawDir, 'src'), { recursive: true });
  for (const [rel, text] of Object.entries(base)) writeFileSync(join(rawDir, rel), text);
  assert.throws(() => verifyCompat(rawDir), /built_hash_mismatch/);
  // input tampering stops before any edit; every anchor occurs exactly once
  assert.throws(() => applyCompat({ ...base, 'src/sql.mjs': base['src/sql.mjs'].replace('SELECT 1 AS ok', 'SELECT 2 AS ok') }), /input_hash_mismatch:src\/sql\.mjs/);
  for (const e of EDITS) assert.equal(base[e.file].split(e.find).length - 1, 1, e.find.slice(0, 40));
  // the CLI refuses a raw rollback explicitly
  let failed = null;
  try { execFileSync(process.execPath, [CLI, 'build', '--raw', '--out', join(work, 'never')], { stdio: 'pipe' }); } catch (e) { failed = e; }
  assert.ok(failed, 'raw build must fail');
  assert.equal(failed.status, 2);
  assert.match(String(failed.stderr), /raw_v070_rollback_forbidden/);
  assert.throws(() => readFileSync(join(work, 'never', 'src/app.mjs')));
});

test('rollback: unknown/site loss never reads complete via compat; INSERT and UPDATE guarded; normal days stay complete; re-apply', { skip }, async () => {
  const w = await world();
  const { raw, DB, app, env, beats, send, cron, day, stored, entry } = w;
  try {
    assert.deepEqual(await checkDbReady(DB), { ready: true, migration: true, triggers: 2 });

    // ── D1 on 1.2.0: kappa unknown marker, eps site cap loss, iota normal ──
    w.setClock(D1 + 'T03:00:00Z');
    await beats(D1);
    assert.equal(await send('new', 'kappa'), 202);
    await store.markLoss(DB, D1, 'kappa-example', 'unknown');
    const siteEnv = { ...env, RATE_SITE_PER_DAY: 1 };
    assert.equal(await send('new', 'eps', { ip: '198.51.100.10' }, siteEnv), 202);
    assert.equal(await send('new', 'eps', { ip: '198.51.100.11' }, siteEnv), 429);
    assert.equal(await send('new', 'iota'), 202);
    const nc = await cron('new', '2026-12-20T03:00:00Z');
    assert.equal(entry(nc, 'kappa', D1).status, 'partial_missing');
    assert.equal(entry(nc, 'eps', D1).status, 'partial_missing');
    assert.equal(entry(nc, 'iota', D1).status, 'complete');

    // ── raw v0.7.0 is the hazard (why it is forbidden): it recomputes and ignores rate_scoped ──
    assert.equal((await day('raw', 'kappa', D1)).status, 'complete', 'raw v0.7.0 hazard reproduced');

    // ── compat read: loss-aware, counts untouched ──
    const k = await day('compat', 'kappa', D1);
    assert.equal(k.status, 'partial_missing');
    assert.equal(k.reason, 'scoped_loss_recorded');
    assert.equal(k.scoped_loss, true);
    assert.equal(k.rate_limited_lines, 0, 'unknown must not be added to rate_limited_lines');
    assert.equal(k.stale_rejected_lines, 0, 'unknown must not be added to stale');
    assert.equal((await day('compat', 'eps', D1)).status, 'partial_missing');
    const i = await day('compat', 'iota', D1);
    assert.equal(i.status, 'complete');
    assert.equal(i.scoped_loss, false);

    // ── UPDATE guard (closing row exists): raw cron blocked and the row stays; compat cron writes nothing wrong ──
    w.setClock(D2 + 'T03:00:00Z');
    await beats(D2);
    const rc = await cron('raw', D2 + 'T03:00:00Z');
    assert.match(entry(rc, 'kappa', D1).error, /scoped_loss_requires_new_receiver/);
    assert.deepEqual({ ...stored('kappa', D1) }, { status: 'partial_missing', stale_rejected_lines: 0, rate_limited_lines: 0 });
    assert.throws(() => raw.prepare("UPDATE reconcile_daily SET status='complete' WHERE site_slug='kappa-example' AND date_ymd=?").run(D1), /scoped_loss_requires_new_receiver/);
    await assert.rejects(store.upsertReconcile(DB, { dateYmd: D1, siteSlug: 'kappa-example', status: 'complete', staleRejectedLines: 0, rateLimitedLines: 0, updatedAt: 'x' }), /scoped_loss_requires_new_receiver/);
    const cc = await cron('compat', D2 + 'T09:00:00Z');
    assert.equal(cc.filter((x) => x.error).length, 0);
    assert.equal(entry(cc, 'kappa', D1).status, 'partial_missing');
    assert.equal(entry(cc, 'kappa', D1).rate_limited_lines, 0);
    assert.equal(entry(cc, 'iota', D1).status, 'complete');
    assert.equal(stored('iota', D1).status, 'complete');

    // ── INSERT guard (no closing row yet): D2 losses recorded by 1.2.0 only in rate_scoped ──
    w.setClock(D2 + 'T04:00:00Z');
    assert.equal(await send('new', 'mu'), 202);
    await store.markLoss(DB, D2, 'mu-example', 'unknown');
    assert.equal(await send('new', 'lam', { ip: '198.51.100.50' }, siteEnv), 202);
    assert.equal(await send('new', 'lam', { ip: '198.51.100.51' }, siteEnv), 429);
    assert.equal(await send('new', 'nu'), 202);
    await store.markLoss(DB, D2, 'xi-example', 'unknown'); // loss only, no accepted line
    for (const s of ['mu', 'lam', 'nu', 'xi']) assert.equal(stored(s, D2), undefined);
    assert.throws(() => raw.prepare("INSERT INTO reconcile_daily(date_ymd,site_slug,status,updated_at) VALUES (?,'mu-example','complete','x')").run(D2), /scoped_loss_requires_new_receiver/);
    const rc2 = await cron('raw', D3 + 'T03:00:00Z');
    assert.match(entry(rc2, 'mu', D2).error, /scoped_loss_requires_new_receiver/);
    assert.match(entry(rc2, 'lam', D2).error, /scoped_loss_requires_new_receiver/);
    assert.equal(stored('mu', D2), undefined);
    assert.equal(stored('lam', D2), undefined);
    assert.equal(stored('nu', D2).status, 'complete');
    assert.equal((await day('raw', 'mu', D2)).status, 'complete', 'raw v0.7.0 hazard without a closing row');
    for (const s of ['mu', 'lam', 'xi']) assert.equal((await day('compat', s, D2)).status, 'partial_missing', s);
    assert.equal((await day('compat', 'nu', D2)).status, 'complete');
    const cc2 = await cron('compat', D3 + 'T09:00:00Z');
    assert.equal(cc2.filter((x) => x.error).length, 0);
    for (const s of ['mu', 'lam', 'xi']) {
      assert.equal(entry(cc2, s, D2).status, 'partial_missing', s);
      assert.equal(stored(s, D2).status, 'partial_missing', s);
      assert.equal(stored(s, D2).rate_limited_lines, 0, s);
    }

    // ── late loss on a day already closed complete: compat re-closes it partial (UPDATE away from complete is allowed) ──
    await store.markLoss(DB, D1, 'iota-example', 'unknown');
    assert.equal((await day('compat', 'iota', D1)).status, 'partial_missing');
    const cc3 = await cron('compat', D3 + 'T12:00:00Z');
    assert.equal(entry(cc3, 'iota', D1).status, 'partial_missing');
    assert.equal(stored('iota', D1).status, 'partial_missing');

    // ── compat ingest during rollback; normal day closes complete ──
    w.setClock(D3 + 'T04:00:00Z');
    await beats(D3);
    assert.equal(await send('compat', 'gamma'), 202);
    const cc4 = await cron('compat', '2026-12-23T03:00:00Z');
    assert.equal(entry(cc4, 'gamma', D3).status, 'complete');
    assert.equal(entry(cc4, 'nu', D2).status, 'complete');

    // ── health: compat reports itself and the guard ──
    const h = await (await app.compat.fetch(new Request('https://rb.invalid/health'), env)).json();
    assert.equal(h.version, COMPAT_VERSION);
    assert.deepEqual(h.rollback_compat, { base: 'v0.7.0', patch: 1 });
    assert.equal(h.db, 'ok');

    // ── re-apply the current schema twice: objects identical, data intact, 1.2.0 reads stay correct ──
    const objs = () => raw.prepare("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1,2").all().map((r) => r.type + ':' + r.name);
    const dump = () => JSON.stringify(['reconcile_daily', 'rate_scoped', 'bot_daily_counts'].map((t) => raw.prepare(`SELECT * FROM ${t} ORDER BY 1,2,3`).all()));
    const o0 = objs(), d0 = dump();
    raw.exec(NEW_SCHEMA); raw.exec(NEW_SCHEMA);
    assert.deepEqual(objs(), o0);
    assert.equal(dump(), d0);
    assert.equal(raw.prepare('SELECT COUNT(*) n FROM rate_migrations').get().n, 1);
    w.setClock('2026-12-23T04:00:00Z');
    const nc2 = await cron('new', '2026-12-23T04:00:00Z');
    assert.equal(nc2.filter((x) => x.error).length, 0);
    for (const [s, d] of [['kappa', D1], ['eps', D1], ['iota', D1], ['mu', D2], ['lam', D2], ['xi', D2]]) assert.equal((await day('new', s, d)).status, 'partial_missing', `${s} ${d}`);
    assert.equal((await day('new', 'lam', D2)).rate_limited_lines, 1);
    assert.equal((await day('new', 'kappa', D1)).rate_limited_lines, 0);
    for (const [s, d] of [['nu', D2], ['gamma', D3]]) assert.equal((await day('new', s, d)).status, 'complete', `${s} ${d}`);
  } finally {
    raw.close();
  }
});

test('compat fails closed without the 0.7.1 migration or the guards', { skip }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { compat } = await loadApps();
  const opt = { now: () => new Date('2026-12-20T03:00:00Z'), fetchImpl: async () => new Response('', { status: 503 }) };
  // old schema only: health 503, read fails, cron skips writes with an error
  const oldOnly = new DatabaseSync(':memory:');
  oldOnly.exec(readBaseSchema({ source: SOURCE }));
  const env = { DB: d1(oldOnly), INGEST_SECRET: 's', READ_API_TOKEN: 'r' };
  const app = compat.createApp(opt);
  const hr = await app.fetch(new Request('https://rb.invalid/health'), env);
  assert.equal(hr.status, 503);
  assert.equal((await hr.json()).db, 'rollback_guard_missing');
  // v0.7.0 returns handleActivity() un-awaited, so a DB error rejects (Worker 5xx) instead of a JSON 500.
  // Either way it must never be a 200 that could carry complete.
  const rr = await app.fetch(new Request('https://rb.invalid/v1/sites/kappa-example/bot-activity?days=2', { headers: { authorization: 'Bearer r' } }), env).catch((e) => e);
  assert.ok(rr instanceof Error ? /no such table: rate_scoped/.test(rr.message) : rr.status >= 500, 'read must fail closed');
  const cr = await app.scheduled({ cron: '0 */6 * * *' }, env);
  assert.ok(cr.reconcile.every((x) => x.error || x.status !== 'complete'));
  assert.equal(oldOnly.prepare('SELECT COUNT(*) n FROM reconcile_daily').get().n, 0);
  assert.deepEqual(await checkDbReady(env.DB).catch(() => 'throws'), 'throws');
  oldOnly.close();
  // migrated but the INSERT guard missing: not ready
  const partial = new DatabaseSync(':memory:');
  partial.exec(readBaseSchema({ source: SOURCE }));
  partial.exec(NEW_SCHEMA);
  partial.exec('DROP TRIGGER guard_incomplete_insert');
  const env2 = { DB: d1(partial), INGEST_SECRET: 's', READ_API_TOKEN: 'r' };
  assert.equal((await checkDbReady(env2.DB)).ready, false);
  assert.equal((await (await app.fetch(new Request('https://rb.invalid/health'), env2)).json()).db, 'rollback_guard_missing');
  partial.close();
});
