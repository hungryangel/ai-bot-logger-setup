#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {diagnose} from './studio/diagnose.mjs';
import {samplePages} from './studio/sample.mjs';
import {actionFor,label,title} from './studio/words.mjs';
import {parseArgs} from 'node:util';

const help='diagnose <public HTTPS page> [--compare URL] [--json] [--lang en|ko] [--drafts NEW_DIRECTORY]\n'+
  'diagnose --sample   (offline, invented comparison)\n';
function render(r,lang) {
  const ko=lang==='ko', s=r.score;
  const lines=[r.host+r.path+'   '+(ko?'기본 단서':'Core checks')+' '+(s.unknown?'—':s.found)+'/'+s.total+
    (s.unknown?' · '+label('unknown',lang)+' '+s.unknown:' · '+s.percent+'%')];
  for (const [key,res] of Object.entries(r.resources)) {
    lines.push('  '+key+'  '+(res.status || '—')+(res.reason?' '+label(res.reason,lang):''));
  }
  let last;
  for (const c of r.checks) {
    if (last!==c.lane) lines.push('\n'+title(last=c.lane,lang));
    lines.push((c.core?' * ':'   ')+title(c.key,lang)+'  '+label(c.status,lang)+' · '+label(c.evidence,lang));
    if (c.status!=='found') lines.push('     '+actionFor(c,lang));
  }
  const restrictions=r.policy.rules?.filter(b=>b.access!=='allowed');
  if (restrictions?.length) lines.push('\nrobots.txt  '+restrictions.map(b=>b.name+' ('+label(b.access,lang)+')').join(', '));
  return lines.join('\n');
}
try {
  const {values:v,positionals:p}=parseArgs({allowPositionals:true,options:{
    lang:{type:'string',default:'en'},compare:{type:'string'},json:{type:'boolean'},
    sample:{type:'boolean'},drafts:{type:'string'},help:{type:'boolean',short:'h'},
  }});
  if (v.help) console.log(help);
  else {
    if (!['en','ko'].includes(v.lang) || (v.sample ? p.length || v.compare : p.length!==1)) throw Error('usage');
    const start=performance.now();
    const reports=v.sample?samplePages():await diagnose(v.compare?[p[0],v.compare]:p);
    if (v.drafts!==undefined) {
      mkdirSync(v.drafts,{mode:0o700});
      for (const [i,report] of reports.entries()) {
        for (const [file,text] of [['llms.txt',report.drafts.llms],['poppy.json',report.drafts.poppy]]) {
          writeFileSync(join(v.drafts,(i+1)+'-'+file+'.draft'),text,{flag:'wx',mode:0o600});
        }
      }
    }
    const ms=Math.round(performance.now()-start);
    if (v.json) console.log(JSON.stringify({schema:'diagnosis.v1',sample:!!v.sample,elapsed_ms:ms,reports},null,2));
    else {
      const ko=v.lang==='ko';
      console.log((v.sample?(ko?'예시 · ':'Sample · '):'')+(ko?'초기 HTML · 스크립트 미실행':'Initial HTML · no site scripts')+' · '+ms+' ms');
      console.log(reports.map(r=>render(r,v.lang)).join('\n\n'));
      console.log(ko?'\n* 기본 8항목의 관측 결과입니다. 실제 봇 방문·추천·순위는 알 수 없습니다.':'\n* Eight core observations. Actual visits, recommendations and ranking remain unknown.');
      console.log(ko?'초안 저장은 --drafts 새폴더 · 정책과 계측은 node scripts/serve.mjs':'Use --drafts NEW_DIRECTORY for drafts. For policy and visits run node scripts/serve.mjs');
    }
    if (reports.some(r=>r.score.unknown)) process.exitCode=2;
  }
} catch (error) {
  console.error(error.code==='EEXIST'?'Draft directory already exists. Choose a new directory.':
    error.message==='invalid_address'?label('invalid_address',process.argv.includes('--lang=ko') || process.argv.includes('ko')?'ko':'en'):help);
  process.exitCode=1;
}
