#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// evidence_lint.mjs — 문서·보고서에서 '결과 보장' 문구를 찾는다(references/evidence-rules.md §2).
// 부정문("순위를 보장하지 않는다", "does not guarantee")은 이 프로젝트가 한계를 적는 방식이므로 통과다.
// 같은 줄 끝에 <!-- evidence-lint: allow --> 를 붙이면 그 줄은 건너뛴다(인용·규칙 설명용).
//
//   node scripts/evidence_lint.mjs                # 저장소 문서 전체
//   node scripts/evidence_lint.mjs FILE...         # 지정 파일(생성된 보고서 등)
// 종료 코드: 0 · 1(위반) · 2 사용법 오류

import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const RULES = [
  { id: 'dark_attribution', re: /\b(?:recover|attribute|identify|recovering|recovered|track|detect)(?:s|ed)?\s+(?:all\s+)?(?:unmarked|unattributed|dark|anonymous)\s+(?:direct|traffic|visits?)\b/i, lang: 'en' },
  { id: 'proof_from_marker', re: /\b(?:[a-z-]*bot (?:visit|request)|referrer|referer|utm|shared link|header|manifest fetch|readability score)\s+(?:proves?|confirms?|verif(?:y|ies))\s+(?:(?:a|the|an|ai|unique|real|human|user|actual)\s+)*(?:recommendations?|clicks?|sales?|customers?|citations?|visitors?|conversions?|identit(?:y|ies))\b/i, lang: 'en' },
  { id: 'absolute_detection', re: /\b(?:detects?|identif(?:y|ies)|captures?|counts?|tracks?)\s+(?:100\s*%\s*(?:of\s*)?|all\s+|every\s+)(?:ai\s+)?(?:bots?|agents?|visits?|referrals?|traffic|crawlers?|clicks?)\b|\bzero\s+(?:false positives|false negatives)\b/i, lang:'en' },
  { id: 'ko_dark_attribution', re: /(?:표식\s*없는|무표식|다크)\s*(?:직접\s*유입|Direct|트래픽)(?:을|도|까지)?\s*(?:모두\s*)?(?:복원|식별|추적|판별)/i, lang:'ko' },
  { id: 'ko_proof_from_marker', re: /(?:봇\s*(?:방문|요청)|출처\s*헤더|공유\s*링크|UTM|가독성\s*점수)(?:만)?(?:으로|가|이|는|은)\s*(?:실제\s*)?(?:AI\s*)?(?:추천|전환|인용|클릭|구매)(?:을|를|이|가)?\s*(?:확정|증명|입증)/i, lang:'ko' },
  { id: 'ko_absolute_detection', re: /(?:모든\s*AI\s*(?:봇|유입|요청)(?:을|를)?\s*(?:식별|추적|탐지)|(?:오탐률\s*0|(?:탐지율|식별률)\s*100)\s*%)/, lang:'ko' },
  { id: 'guarantee', re: /\bguarantee(s|d)?\b|\bguaranteed\b/i, lang: 'en' },
  { id: 'promise_outcome', re: /\b(will|to)\s+(boost|increase|improve|grow)\s+(your\s+)?(seo|traffic|rankings?|citations?|visibility)\b/i, lang: 'en' },
  { id: 'rank_first', re: /\b(rank(ed|s)?\s+(#\s?1|first|number one)|top\s+of\s+(google|chatgpt|ai\s+answers))\b/i, lang: 'en' },
  { id: 'get_cited', re: /\bget\s+(you\s+|your\s+(site|page)\s+)?(cited|featured|ranked)\s+(in|by|on)\b/i, lang: 'en' },
  { id: 'ko_guarantee', re: /보장/, lang: 'ko' },
  { id: 'ko_top_exposure', re: /상위\s*노출/, lang: 'ko' },
  { id: 'ko_traffic_up', re: /트래픽\s*(이\s*)?(증가|상승|폭증|늘려|올려)/, lang: 'ko' },
  { id: 'ko_rank_first', re: /(검색|순위|구글|챗GPT|AI)\s*1위/, lang: 'ko' },
];

const NEG_EN = /\b(not|never|no|without|cannot|can't|doesn't|don't|won't|nor|neither)\b/i;
const NEG_KO = /(않|없|금지|배제|아니|못|말 것|말고|약속하지)/;
const ALLOW = /<!--\s*evidence-lint:\s*allow\s*-->/;
// 결과 약속이 아닌 줄(보안 표의 '무엇이 보장되는가' 열 제목)
const ALLOW_LINES = new Set(['| Situation | Where it lives | Guarantee |', '| 상황 | 두는 곳 | 보장 |']);

export function lintText(text, file = '') {
  const out = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ALLOW.test(line) || ALLOW_LINES.has(line.trim())) continue;
    // A disclaimer in another sentence must not cancel an unsupported promise.
    const claims=line.split(/[.!?。;]\s+|\s+(?:but|however|yet|하지만|그러나)\s+/i);
    for (const rule of RULES) {
      const negation=rule.lang==='en' ? NEG_EN : NEG_KO;
      if (!claims.some(part=>{
        if (!rule.re.test(part)) return false;
        const subject=rule.id==='ko_dark_attribution'?part.replace(/표식\s*없는/g,'표식 미상'):part;
        return !negation.test(subject);
      })) continue;
      out.push({ file, line: i + 1, rule: rule.id, text: line.trim().slice(0, 160) });
    }
  }
  return out;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.wrangler', 'dist', '.tmp', '.bot-logger', 'fixtures']);
const SKIP_FILES = new Set(['references/evidence-rules.md']);

export function defaultFiles(root = ROOT) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (/\.(md|txt)$/i.test(name) || ['docs/index.html','templates/studio/index.html',
        'scripts/studio/words.mjs','templates/studio/view.mjs','templates/studio/briefing.mjs','scripts/diagnose.mjs','templates/mini-app/bot-monitor.html']
          .includes(relative(root,p).split('\\').join('/'))) {
        const rel = relative(root, p);
        if (!SKIP_FILES.has(rel)) files.push(p);
      }
    }
  };
  walk(root);
  return files.sort();
}

export function main(argv = process.argv.slice(2), { stdout = process.stdout } = {}) {
  const files = argv.length ? argv.map((f) => resolve(f)) : defaultFiles();
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length) { stdout.write(`파일이 없습니다: ${missing.join(', ')}\n`); return 2; }
  const hits = files.flatMap((f) => lintText(readFileSync(f, 'utf8'), relative(ROOT, f)));
  if (process.env.GITHUB_ACTIONS === 'true') for (const h of hits) stdout.write(`::error file=${h.file},line=${h.line},title=evidence.${h.rule}::${h.text}\n`);
  stdout.write(`evidence_lint ${hits.length ? 'fail' : 'pass'}  files=${files.length} hits=${hits.length}\n`);
  for (const h of hits) stdout.write(`  ${h.file}:${h.line}  [${h.rule}]  ${h.text}\n`);
  return hits.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
