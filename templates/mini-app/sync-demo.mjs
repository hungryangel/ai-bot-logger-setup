#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// 템플릿 → 공개 데모 동기화. 데모는 템플릿과 네 곳만 다르다(제목·머리 주석·h1·설정 블록).
// 화면 코드(마크업·CSS·모델·UI)는 한 글자도 따로 고치지 않는다 — 고칠 곳은 템플릿 하나뿐이다.
//   node sync-demo.mjs          → docs/demo/bot-monitor.html 을 다시 쓴다
//   node sync-demo.mjs --check  → 다르면 종료 코드 1 (테스트도 같은 함수를 쓴다)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TEMPLATE_PATH = fileURLToPath(new URL('./bot-monitor.html', import.meta.url));
export const DEMO_PATH = fileURLToPath(new URL('../../docs/demo/bot-monitor.html', import.meta.url));

const HEAD_TEMPLATE = `  AI Bot Monitor — a one-page view over the receiver (Cloudflare Worker + D1) read API.
  Zero external CDN, fonts, or images. Requests go to the configured API address only.
  Placeholders: {{SITE_NAME}} · {{SITE_SLUG}} · {{API_BASE_URL}}
  Rules: numbers come from the receiver response only. Before connection, never remove
  the 'Sample' badge. Values are inserted with textContent only — no innerHTML, no eval.`;
const HEAD_DEMO = `  Public demo — sample data only. 'demo_mode: true' in the config block below disables the
  connection and token fields, so a visitor can never leave a read token in this origin's
  storage. Nothing is fetched: the screen stays 'Sample · Not connected' and the language
  switch (EN/KO) works. The template is templates/mini-app/bot-monitor.html.`;

const SWAPS = [
  ['<title>{{SITE_NAME}} · AI Bot Monitor</title>', '<title>Example site · AI Bot Monitor</title>'],
  [HEAD_TEMPLATE, HEAD_DEMO],
  ['<h1 id="siteName">{{SITE_NAME}}</h1>', '<h1 id="siteName">Example site</h1>'],
  ['"site_name": "{{SITE_NAME}}",', '"site_name": "Example site",'],
  ['"public_read": false\n', '"public_read": false,\n  "demo_mode": true\n'],
];

/** 템플릿 HTML에서 데모 HTML을 만든다. 바꿀 자리가 정확히 한 번씩 있어야 한다. */
export function demoFromTemplate(html) {
  let out = String(html);
  for (const [from, to] of SWAPS) {
    const n = out.split(from).length - 1;
    if (n !== 1) throw new Error(`sync-demo: "${from.slice(0, 48)}…" 자리가 ${n}번 있다(1번이어야 한다)`);
    out = out.replace(from, () => to);
  }
  return out;
}

export const MINI_PKG_PATH = fileURLToPath(new URL('./package.json', import.meta.url));
export const ROOT_PKG_PATH = fileURLToPath(new URL('../../package.json', import.meta.url));

/** 버전 표기 세 곳(미니앱 package.json · application-name 메타 · 바닥글)이 기대 버전과 같은지. → 어긋난 곳 목록 */
export function versionProblems(html, miniPkg, want) {
  const problems = [];
  if (miniPkg.version !== want) problems.push(`templates/mini-app/package.json version ${miniPkg.version} ≠ ${want}`);
  const meta = /<meta name="application-name" content="AI Bot Logger v([^"]+)">/.exec(html);
  if (!meta || meta[1] !== want) problems.push(`application-name 메타 ${meta ? meta[1] : '없음'} ≠ ${want}`);
  const foot = [...html.matchAll(/>AI Bot Logger v(\d+\.\d+\.\d+)</g)].map((m) => m[1]);
  if (!foot.length || foot.some((v) => v !== want)) problems.push(`바닥글 버전 ${foot.join(',') || '없음'} ≠ ${want}`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  const want = demoFromTemplate(template);
  const rootVersion = JSON.parse(readFileSync(ROOT_PKG_PATH, 'utf8')).version;
  const vp = versionProblems(template, JSON.parse(readFileSync(MINI_PKG_PATH, 'utf8')), rootVersion);
  if (vp.length) { console.error(`버전 표기가 루트(${rootVersion})와 다르다:\n  ${vp.join('\n  ')}`); process.exit(1); }
  if (process.argv.includes('--check')) {
    const have = readFileSync(DEMO_PATH, 'utf8');
    if (have !== want) { console.error('docs/demo/bot-monitor.html 이 템플릿과 어긋났다 — node sync-demo.mjs 로 다시 만든다'); process.exit(1); }
    console.log('demo in sync');
  } else {
    writeFileSync(DEMO_PATH, want);
    console.log('wrote ' + DEMO_PATH);
  }
}
