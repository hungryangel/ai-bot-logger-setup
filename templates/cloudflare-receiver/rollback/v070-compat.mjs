// SPDX-License-Identifier: MIT
// v0.7.0 수신기로 되돌릴 때 쓰는 유일한 경로 — 손실 인식 호환 판(1.1.0-rollback-compat.1)을 만든다.
//
// 왜 원본 v0.7.0 단독 복귀를 막는가:
//   v0.7.0 조회(GET /v1/sites/:slug/bot-activity)는 저장된 status를 쓰지 않고 stale·rate_limited·하트비트·
//   수집 증거로 매번 다시 계산한다. v0.7.1+ 수신기가 rate_scoped에 남긴 손실(unknown 표시, 사이트 한도,
//   legacy)은 그 계산에 들어가지 않으므로, 손실이 있는 날이 complete로 보인다(.tmp/iso7 사례: kappa 12-19).
//   DB 트리거는 저장 행을 지키지만 원본 조회의 재계산은 막지 못한다. 그래서 원본 단독 복귀는 금지다.
//
// 이 판이 바꾸는 것(수량은 바꾸지 않는다 — unknown을 rate_limited_lines·stale에 더하지 않는다):
//   1) 조회·마감 모두 rate_scoped의 비신호 손실(denied>0)이 있는 날을 partial_missing(scoped_loss_recorded)으로 본다.
//   2) 저장된 partial_missing을 다시 계산해 complete로 올리지 않는다(stored_partial_missing).
//   3) 마감 대상 사이트에 rate_scoped 손실만 남은 사이트도 넣는다.
//   4) rate_scoped를 못 읽으면 조회는 실패하고(500), 마감은 그 사이트를 쓰지 않고 건너뛴다(오류로 남김).
//   5) /health는 0.7.1 이관과 두 보호 트리거가 없으면 db: rollback_guard_missing, 503.
//
// 재현성: 입력은 v0.7.0 태그 커밋의 파일(해시 고정), 편집은 아래 EDITS(각 앵커 정확히 1회), 출력도 해시 고정.
// 어느 하나라도 다르면 만들지 않고 멈춘다. 태그·원본 파일은 읽기만 한다.
//
//   node rollback/v070-compat.mjs build --out <dir>            # 이 저장소의 v0.7.0 태그에서
//   node rollback/v070-compat.mjs build --out <dir> --source <v0.7.0 수신기 폴더>   # 태그 없는 사본에서
//   node rollback/v070-compat.mjs verify <dir>                 # 배포 직전 다시 확인
//   node rollback/v070-compat.mjs build --raw                  # 거부(원본 단독 복귀 금지)

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BASE = {
  tag: 'v0.7.0',
  commit: 'd2973a98b332594fb4ae15e39fd3001aa87d41e4',
  path: 'templates/cloudflare-receiver',
};
export const COMPAT_VERSION = '1.1.0-rollback-compat.1';
export const REQUIRED_TRIGGERS = ['guard_incomplete_close', 'guard_incomplete_insert'];

// v0.7.0 src/ 원본 sha256(앞 16자리). 입력이 하나라도 다르면 멈춘다.
export const INPUT_SHA = {
  'src/app.mjs': '0fd62ed04cb8911484c6f52de560fdbd904ed86ae128de84ce65035a98394f7a',
  'src/bots.mjs': '11f56791de819176405b1afa51d3f0fb630e6b8ff88ff61f3eacab7ce53481fb',
  'src/crypto.mjs': '6d60e5beb23c59679a53c24cbb19179eeac07df924ffa6a3c1867243ffc93009',
  'src/feeds.mjs': 'c5bf68ae1fc617c7d41520b40f6894c8a69e8fb9adc93cd62f1322e7fa6b454f',
  'src/index.js': '3896ca7b879e5a83badc762c5bfc0cbe68bf01647a05cce532a0a4b806f137be',
  'src/ip.mjs': '8bf4d407c7e321d1b65527b8fa6bcf6cf2a540ffae75473306ab34eb10bbd8bf',
  'src/ratelimit.mjs': 'a16d7483f507e469c4a8a2cfbebfebb8e1d9dff257dd1de3fc4f0b4ea12448f5',
  'src/signals.mjs': 'e24cebcf4e654b040fb17cf0aa6c6d8afe71ab7de466acc524de8b3ae6125da9',
  'src/sql.mjs': '76fe05dae2740b00b95d34ffb9ca36f91f8ea9c248b3ae4e21fdbfc36743a81b',
  'src/store.mjs': 'b8d12a685cfad04b64bf91da150859335adea20d4c96474ab0c1d82187993e39',
  'src/time.mjs': 'ab74908a7ef6fd20d26b12662c2ba62e0334a8b65c8ad2f0d66dfa67f1da4a39',
  'src/verify.mjs': '2bb5c3b2e81b8e1d0f16cd6de481de73ea0803b4b6bb28b7bbbfffcfd5ad9828',
};
// 편집 후 출력 sha256(앞 16자리). 편집하지 않은 파일은 입력과 같다.
export const OUTPUT_SHA = {
  'src/app.mjs': '6e08665d1a7dea1ec0f59e561777dc63886f4e45d1b4530e545457b9c79ba03a',
  'src/sql.mjs': 'fe8e56b12331228f3fc6ac103b6d23ec36e0dd7c5de7a615401a383edbc71b5e',
  'src/store.mjs': '6c76dd7ec50de8a40c3894429ba616e6265ceadef4b906e7eb99720af8a2628a',
};

export const EDITS = [
  {
    file: 'src/app.mjs',
    find: "export const VERSION = '1.1.0';\n",
    replace:
      `export const VERSION = '${COMPAT_VERSION}';\n` +
      '// 복귀 전용 판(v0.7.0 + 손실 인식 호환 패치). 원본 v0.7.0 단독 복귀는 금지 — rollback/v070-compat.mjs.\n' +
      "export const ROLLBACK_COMPAT = { base: 'v0.7.0', patch: 1 };\n",
  },
  {
    file: 'src/app.mjs',
    find:
      'export function reconcileStatusOf({ date, todayYmd, coverage, stale, rateLimited, siteEvidence }) {\n' +
      "  if (!todayYmd || date >= todayYmd) return { status: 'not_closed', reason: 'day_open' };\n",
    replace:
      'export function reconcileStatusOf({ date, todayYmd, coverage, stale, rateLimited, siteEvidence, scopedLoss, storedStatus }) {\n' +
      "  if (!todayYmd || date >= todayYmd) return { status: 'not_closed', reason: 'day_open' };\n" +
      '  // rollback-compat: rate_scoped 손실(unknown·site·legacy)은 수량에 더하지 않고 그날 손실 있음으로만 본다.\n' +
      "  if (scopedLoss === true) return { status: 'partial_missing', reason: 'scoped_loss_recorded' };\n" +
      '  // rollback-compat: 저장된 부분 누락을 다시 계산해 올리지 않는다.\n' +
      "  if (storedStatus === 'partial_missing') return { status: 'partial_missing', reason: 'stored_partial_missing' };\n",
  },
  {
    file: 'src/app.mjs',
    find: '  const [countRows, reconcileRows, heartbeatRows, feedState, signalRead] = await Promise.all([\n',
    replace: '  const [countRows, reconcileRows, heartbeatRows, feedState, signalRead, scopedLoss] = await Promise.all([\n',
  },
  {
    file: 'src/app.mjs',
    find: "      : Promise.resolve({ ledger: 'off', rows: [] }),\n  ]);\n",
    replace:
      "      : Promise.resolve({ ledger: 'off', rows: [] }),\n" +
      '    // rollback-compat: 손실 표를 못 읽으면 응답 전체가 실패한다(손실을 모른 채 complete를 내지 않는다).\n' +
      '    store.scopedLossDates(db, slug, start, end),\n' +
      '  ]);\n',
  },
  {
    file: 'src/app.mjs',
    find: '      rateLimited,\n      siteEvidence: evidenceDates.has(date),\n    });\n',
    replace:
      '      rateLimited,\n      siteEvidence: evidenceDates.has(date),\n' +
      '      scopedLoss: scopedLoss.has(date),\n' +
      '      storedStatus: row ? row.status : null,\n' +
      '    });\n',
  },
  {
    file: 'src/app.mjs',
    find: '      rate_limited_lines: rateLimited,\n      updated_at: row ? row.updated_at : null,\n',
    replace:
      '      rate_limited_lines: rateLimited,\n' +
      '      scoped_loss: scopedLoss.has(date),\n' +
      '      updated_at: row ? row.updated_at : null,\n',
  },
  {
    file: 'src/app.mjs',
    find: "  const ok = dbState === 'ok';\n",
    replace:
      '  // rollback-compat: 0.7.1 이관과 두 보호 트리거가 없는 DB에서는 이 판을 정상으로 보고하지 않는다.\n' +
      "  if (dbState === 'ok') {\n" +
      '    try {\n' +
      "      if (!(await store.compatReady(env.DB))) dbState = 'rollback_guard_missing';\n" +
      '    } catch {\n' +
      "      dbState = 'rollback_guard_missing';\n" +
      '    }\n' +
      '  }\n' +
      "  const ok = dbState === 'ok';\n",
  },
  {
    file: 'src/app.mjs',
    find: '      version: VERSION,\n      schema_version: SCHEMA_VERSION,\n      db: dbState,\n',
    replace:
      '      version: VERSION,\n      schema_version: SCHEMA_VERSION,\n' +
      '      rollback_compat: ROLLBACK_COMPAT,\n' +
      '      db: dbState,\n',
  },
  {
    file: 'src/app.mjs',
    find: '    let evidenceDates = new Set();\n',
    replace: '    let evidenceDates = new Set();\n    let lossDates = new Set();\n',
  },
  {
    file: 'src/app.mjs',
    find: '      evidenceDates = new Set(byDate.filter((r) => Number(r.count) > 0).map((r) => r.date_ymd));\n',
    replace:
      '      evidenceDates = new Set(byDate.filter((r) => Number(r.count) > 0).map((r) => r.date_ymd));\n' +
      '      // rollback-compat: 손실 표를 못 읽으면 이 사이트는 쓰지 않고 오류로 남긴다.\n' +
      '      lossDates = await store.scopedLossDates(db, site, start, end);\n',
  },
  {
    file: 'src/app.mjs',
    find: '        rateLimited,\n        siteEvidence: evidenceDates.has(date),\n      });\n',
    replace:
      '        rateLimited,\n        siteEvidence: evidenceDates.has(date),\n' +
      '        scopedLoss: lossDates.has(date),\n' +
      '        storedStatus: row ? row.status : null,\n' +
      '      });\n',
  },
  {
    file: 'src/app.mjs',
    find: '        rate_limited_lines: rateLimited,\n      });\n    }\n  }\n  return closed;\n',
    replace:
      '        rate_limited_lines: rateLimited,\n' +
      '        scoped_loss: lossDates.has(date),\n' +
      '      });\n    }\n  }\n  return closed;\n',
  },
  {
    file: 'src/sql.mjs',
    find: '    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?\n    ORDER BY date_ymd ASC`,\n',
    replace:
      '    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ?\n    ORDER BY date_ymd ASC`,\n\n' +
      '  // rollback-compat: v0.7.1+ 수신기가 남긴 비신호 손실이 있는 날짜만 읽는다(수량은 쓰지 않는다).\n' +
      '  scopedLossDates: `\n' +
      '    SELECT date_ymd FROM rate_scoped\n' +
      "    WHERE site_slug = ? AND date_ymd BETWEEN ? AND ? AND denied > 0 AND kind NOT LIKE 'signal%'\n" +
      '    GROUP BY date_ymd`,\n\n' +
      '  // rollback-compat: 0.7.1 이관 1 + 보호 트리거 2 = 3이어야 이 판이 정상이다.\n' +
      '  compatReady: `\n' +
      "    SELECT (SELECT COUNT(*) FROM rate_migrations WHERE version = '0.7.1')\n" +
      "         + (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger'\n" +
      "            AND name IN ('guard_incomplete_close', 'guard_incomplete_insert')) AS n`,\n",
  },
  {
    file: 'src/sql.mjs',
    find:
      '    SELECT site_slug FROM bot_daily_counts WHERE date_ymd = ?\n' +
      '    UNION\n' +
      '    SELECT site_slug FROM reconcile_daily WHERE date_ymd = ?`,\n',
    replace:
      '    SELECT site_slug FROM bot_daily_counts WHERE date_ymd = ?\n' +
      '    UNION\n' +
      '    SELECT site_slug FROM reconcile_daily WHERE date_ymd = ?\n' +
      '    UNION\n' +
      "    SELECT site_slug FROM rate_scoped WHERE date_ymd = ? AND site_slug <> '' AND denied > 0 AND kind NOT LIKE 'signal%'`,\n",
  },
  {
    file: 'src/store.mjs',
    find: '  const { results = [] } = await db.prepare(SQL.distinctSitesOnDate).bind(dateYmd, dateYmd).all();\n',
    replace:
      '  // rollback-compat: 손실만 남은 사이트(그날 받은 줄 0)도 마감 대상이다.\n' +
      '  const { results = [] } = await db.prepare(SQL.distinctSitesOnDate).bind(dateYmd, dateYmd, dateYmd).all();\n',
  },
  {
    file: 'src/store.mjs',
    find:
      'export async function getReconcile(db, siteSlug, fromYmd, toYmd) {\n' +
      '  const { results = [] } = await db.prepare(SQL.getReconcile).bind(siteSlug, fromYmd, toYmd).all();\n' +
      '  return results;\n}\n',
    replace:
      'export async function getReconcile(db, siteSlug, fromYmd, toYmd) {\n' +
      '  const { results = [] } = await db.prepare(SQL.getReconcile).bind(siteSlug, fromYmd, toYmd).all();\n' +
      '  return results;\n}\n\n' +
      '// rollback-compat: 오류는 그대로 던진다(손실 표를 못 읽은 채 진행하지 않는다).\n' +
      'export async function scopedLossDates(db, siteSlug, fromYmd, toYmd) {\n' +
      '  const { results = [] } = await db.prepare(SQL.scopedLossDates).bind(siteSlug, fromYmd, toYmd).all();\n' +
      '  return new Set(results.map((r) => String(r.date_ymd)));\n}\n\n' +
      'export async function compatReady(db) {\n' +
      '  const row = await db.prepare(SQL.compatReady).first();\n' +
      '  return Number(row && row.n) === 3;\n}\n',
  },
];

export const sha256hex = (text) => createHash('sha256').update(text).digest('hex');
const sha16 = sha256hex;
const HERE = dirname(fileURLToPath(import.meta.url));
const RECEIVER = resolve(HERE, '..');

function stop(code, detail = '') {
  const err = new Error(`rollback_compat_stop:${code}${detail ? ':' + detail : ''}`);
  err.code = code;
  throw err;
}

/** v0.7.0 입력 파일을 읽는다 — 태그 커밋(git show, 읽기 전용) 또는 태그 없는 사본 폴더. */
export function readBase({ source = null, repoDir = RECEIVER } = {}) {
  const files = {};
  if (source) {
    for (const rel of Object.keys(INPUT_SHA)) {
      const p = join(source, rel);
      if (!existsSync(p)) stop('source_file_missing', rel);
      files[rel] = readFileSync(p, 'utf8');
    }
    const extra = readdirSync(join(source, 'src')).filter((f) => !(('src/' + f) in INPUT_SHA));
    if (extra.length) stop('source_unexpected_files', extra.join(','));
    return files;
  }
  const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
  let tagCommit = null;
  try {
    tagCommit = git('rev-parse', '--verify', '--quiet', `${BASE.tag}^{commit}`).trim();
  } catch {
    tagCommit = null;
  }
  if (tagCommit && tagCommit !== BASE.commit) stop('tag_moved', BASE.tag);
  try {
    git('cat-file', '-e', `${BASE.commit}^{commit}`);
  } catch {
    stop('base_commit_unavailable', 'use --source <v0.7.0 receiver dir>');
  }
  for (const rel of Object.keys(INPUT_SHA)) files[rel] = git('show', `${BASE.commit}:${BASE.path}/${rel}`);
  return files;
}

/** v0.7.0 schema.sql(시험·연습용, 읽기 전용). 복귀 배포에는 쓰지 않는다 — DB는 현재 schema.sql 그대로 둔다. */
export const BASE_SCHEMA_SHA = '836531f58ff1af3f9623eebb5d81195cb7771261baa9c5e497366d5ac0c5b04b';
export function readBaseSchema({ source = null, repoDir = RECEIVER } = {}) {
  const text = source
    ? readFileSync(join(source, 'schema.sql'), 'utf8')
    : execFileSync('git', ['show', `${BASE.commit}:${BASE.path}/schema.sql`], { cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (sha16(text) !== BASE_SCHEMA_SHA) stop('base_schema_hash_mismatch');
  return text;
}

/** 입력 해시 확인 → 편집(앵커 정확히 1회) → 출력 해시 확인. 파일 내용 맵을 돌려준다. */
export function applyCompat(files) {
  for (const [rel, want] of Object.entries(INPUT_SHA)) {
    if (!(rel in files)) stop('input_missing', rel);
    if (sha16(files[rel]) !== want) stop('input_hash_mismatch', rel);
  }
  const out = { ...files };
  for (const e of EDITS) {
    const n = out[e.file].split(e.find).length - 1;
    if (n !== 1) stop('anchor_count', `${e.file}:${n}`);
    out[e.file] = out[e.file].replace(e.find, () => e.replace);
  }
  for (const [rel, text] of Object.entries(out)) {
    const want = OUTPUT_SHA[rel] || INPUT_SHA[rel];
    if (sha16(text) !== want) stop('output_hash_mismatch', rel);
  }
  return out;
}

export function manifestOf(out) {
  return {
    kind: 'velnoc-receiver-rollback-compat',
    version: COMPAT_VERSION,
    base: BASE,
    raw_v070_rollback: 'forbidden',
    requires: { rate_migrations: '0.7.1', triggers: REQUIRED_TRIGGERS },
    files: Object.fromEntries(Object.keys(out).sort().map((rel) => [rel, sha16(out[rel])])),
  };
}

export function buildCompat({ outDir, source = null, repoDir = RECEIVER }) {
  if (!outDir) stop('out_required');
  const out = applyCompat(readBase({ source, repoDir }));
  if (existsSync(outDir) && readdirSync(outDir).length) stop('out_not_empty');
  mkdirSync(join(outDir, 'src'), { recursive: true });
  for (const [rel, text] of Object.entries(out)) writeFileSync(join(outDir, rel), text);
  const manifest = manifestOf(out);
  writeFileSync(join(outDir, 'ROLLBACK-COMPAT.json'), JSON.stringify(manifest, null, 1) + '\n');
  return manifest;
}

/** 만든 폴더를 배포 직전에 다시 확인한다. src/에 고정 목록 밖 파일이 있어도 멈춘다. */
export function verifyCompat(dir) {
  const files = {};
  for (const rel of Object.keys(INPUT_SHA)) {
    const p = join(dir, rel);
    if (!existsSync(p)) stop('built_file_missing', rel);
    files[rel] = readFileSync(p, 'utf8');
  }
  const extra = readdirSync(join(dir, 'src')).filter((f) => !(('src/' + f) in INPUT_SHA));
  if (extra.length) stop('built_unexpected_files', extra.join(','));
  for (const [rel, text] of Object.entries(files)) {
    const want = OUTPUT_SHA[rel] || INPUT_SHA[rel];
    if (sha16(text) !== want) stop('built_hash_mismatch', rel);
  }
  if (!files['src/app.mjs'].includes(`'${COMPAT_VERSION}'`)) stop('not_compat_build');
  return manifestOf(files);
}

/** 대상 DB가 복귀를 받을 준비가 됐는지 — 0.7.1 이관과 두 트리거. D1 바인딩 모양(prepare().first())이면 된다. */
export async function checkDbReady(db) {
  const row = await db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM rate_migrations WHERE version='0.7.1') AS mig, " +
        "(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('guard_incomplete_close','guard_incomplete_insert')) AS trig",
    )
    .first();
  return { ready: Number(row && row.mig) === 1 && Number(row && row.trig) === 2, migration: Number(row && row.mig) === 1, triggers: Number(row && row.trig) };
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : null;
  };
  if (rest.includes('--raw') || cmd === 'raw') {
    stop('raw_v070_rollback_forbidden', 'v0.7.0 원본 단독 복귀는 rate_scoped 손실을 complete로 보여 줍니다. 이 호환 판만 쓰세요.');
  }
  if (cmd === 'build') {
    const m = buildCompat({ outDir: resolve(opt('--out') || ''), source: opt('--source') ? resolve(opt('--source')) : null });
    console.log(JSON.stringify({ built: m.version, files: Object.keys(m.files).length, raw_v070_rollback: m.raw_v070_rollback }));
    return;
  }
  if (cmd === 'verify') {
    const m = verifyCompat(resolve(rest[0] || ''));
    console.log(JSON.stringify({ verified: m.version, files: Object.keys(m.files).length }));
    return;
  }
  if (cmd === 'pins') {
    // 관리자용: 고정값을 새로 뽑을 때만 쓴다(해시 확인 없이 계산만).
    const files = readBase({ source: opt('--source') });
    const out = { ...files };
    for (const e of EDITS) out[e.file] = out[e.file].replace(e.find, () => e.replace);
    console.log(JSON.stringify({ input: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha16(v)])), output: Object.fromEntries(Object.keys(OUTPUT_SHA).map((k) => [k, sha16(out[k])])) }, null, 1));
    return;
  }
  stop('usage', 'build --out <dir> [--source <dir>] | verify <dir>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(String(err && err.message));
    process.exit(2);
  });
}
