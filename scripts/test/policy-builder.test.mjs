// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {catalog} from '../studio/analyze.mjs';
import {preview,selections,inspectRobots,modes} from '../studio/policy.mjs';
import {parseRobots,decide} from '../lib/robots_eval.mjs';

const path=fileURLToPath(new URL('../..',import.meta.url));
const cli=(...args)=>spawnSync(process.execPath,['scripts/robots.mjs',...args],{cwd:path,encoding:'utf8'});
const generate=(args,existing)=>preview(catalog,selections(catalog,args),existing);

test('all tokens map once to a known policy group, including the non-visit Google-Extended token',()=>{
  const tokens=catalog.flatMap(b=>b.tokens.map(t=>t.toLowerCase()));
  assert.equal(new Set(tokens).size,tokens.length);
  assert(catalog.every(b=>modes.includes(b.tier)));
  assert.equal(catalog.find(b=>b.name==='Google-Extended').tier,'robots_token');
  assert.deepEqual(modes.slice(0,4).map(k=>catalog.filter(b=>b.tier===k).length),[8,5,6,4]);
});
test('one command separates live and index from training without changing traditional search',()=>{
  const out=generate({allow:['ai_live','ai_index'],block:['ai_training']});
  assert(out.ok);assert.equal(out.checks.length,19);
  assert.doesNotMatch(out.snippet,/Googlebot|Yeti|Google-Extended/);
  const rules=parseRobots(out.snippet);
  for(const bot of catalog) for(const token of bot.tokens) {
    const d=decide(rules,token,'/services');
    assert.equal(d.allowed,bot.tier!=='ai_training');
    if(['ai_live','ai_index','ai_training'].includes(bot.tier))assert.equal(d.group,'specific');
  }
});
test('single-bot override or reset leaves other tokens alone',()=>{
  const choice=selections(catalog,{block:['ai_training']});
  choice.GPTBot='keep';choice.ClaudeBot='allow';
  const out=preview(catalog,choice);
  assert(out.ok);assert.doesNotMatch(out.snippet,/GPTBot/);
  assert.match(out.snippet,/User-agent: ClaudeBot\nAllow: \//);
  assert(!preview(catalog,{}).ok);
});
test('typos, conflicting actions, odd path and injected lines fail closed',()=>{
  assert.throws(()=>generate({allow:['GPTBot'],block:['ai_training']}),/conflicting_choice/);
  for (const text of ['GPTBot\nDisallow: /','UnknownAgent','constructor','__proto__','']) {
    assert.throws(()=>generate({block:[text]}),/unknown_choice/);
  }
  assert.throws(()=>preview(catalog,{GPTBot:'permit'}),/unknown_choice/);
  assert.throws(()=>preview(catalog,{},'','/ai?a=b'),/invalid_path/);
});
test('a named group collides even for a secondary alias, an empty rule or mixed case',()=>{
  for(const prior of ['User-agent: facebookBOT\nDisallow:','user-Agent: meta-externalagent\nAllow: /public']) {
    const result=generate({block:['Meta-ExternalAgent']},prior);
    assert(!result.ok);assert(result.warnings.some(w=>w.code==='existing_group'));
  }
});
test('wildcard loss blocks an apparent allow even for restrictions outside the preview path',()=>{
  const base='User-agent: *\nDisallow: /staff\nSitemap: https://orbit.example/map.xml\n';
  const r=generate({allow:['OAI-SearchBot']},base);
  assert(!r.ok);assert(r.warnings.some(w=>w.code==='wildcard_loss'));
  assert(generate({block:['GPTBot']},base).ok);
  assert(generate({allow:['ai_live']},'User-agent: *\nDisallow:\n').ok);
});
test('line parser rejects incomplete groups, invalid rule paths and unrecognized syntax',()=>{
  for(const bad of ['User-agent: *','Disallow: /','<html>blocked','User-agent: */','User-agent: bot\nAllow: abc',
    'User-agent: X\nDisallow: /this is not encoded','User-agent: *\nDeny: /']) {
    assert(inspectRobots(bad).problems.length>0,bad);
    assert(!generate({block:['GPTBot']},bad).ok);
  }
  assert.equal(inspectRobots('\uFEFFUser-agent: A\rUser-agent: B\rAllow: /\r').problems.length,0);
});
test('byte budget applies to pasted and combined files',()=>{
  assert.throws(()=>inspectRobots('한'.repeat(100000)),/robots_size/);
  const nearLimit='#'+' '.repeat(262138);
  assert(!generate({allow:['ai_live']},nearLimit).ok);
});
test('anchored and repeated wildcards do not backtrack or mis-handle path prefixes',()=>{
  for (const [pattern,url,allowed] of [['/a*b$','/a/b',false],['/a*b$','/a/bb/',true],['/a*a$','/a',true],
    ['/a*b','/ab/c',false],['/a*$','/abc',false],['/*/admin$','/a/admin',false],
    ['/a***z','/a—z',false],['/a*'.repeat(60)+'Z','/a'.repeat(150),true]]) {
    assert.equal(decide(parseRobots('User-agent: *\nDisallow: '+pattern),'GPTBot',url).allowed,allowed,pattern);
  }
});
test('CLI stdout contains only a safe snippet, validation conflicts exit 2 without printing file content',t=>{
  const dir=mkdtempSync(join(tmpdir(),'policy-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const out=cli('--block','GPTBot','--allow','ChatGPT-User');
  assert.equal(out.status,0);assert.match(out.stdout,/^User-agent: ChatGPT-User\nAllow: \//);
  assert.doesNotMatch(out.stdout,/checked/);
  const file=join(dir,'policy.txt');writeFileSync(file,out.stdout);
  const syntax=cli('--check',file,'--json');
  assert.equal(syntax.status,0);assert.equal(JSON.parse(syntax.stdout).groups,2);
  writeFileSync(file,'User-agent: *\nDisallow: /confidential');
  const clash=cli('--allow','ChatGPT-User','--existing',file);
  assert.equal(clash.status,2);assert.equal(clash.stdout,'');assert.doesNotMatch(clash.stderr,/confidential/);
  writeFileSync(file,'<html>invalid response</html>');
  assert.equal(cli('--check',file).status,2);
  assert.equal(cli('--block','ai_training','--allow','GPTBot').status,1);
  assert.equal(cli('--list','--json').status,0);
});

test('do not certify unmodelled extensions, broken maps or a truncated policy',()=>{
  for (const x of ['Crawl-delay: 12','Content-Signal: search=no','Sitemap: /not-absolute','Sitemap: https://a:b@x.example/']) {
    assert.equal(generate({allow:['GPTBot']},'User-agent: *\nAllow: /\n'+x).ok,false);
  }
  assert.throws(()=>generate({allow:['GPTBot']},'#'.repeat(262145)+'\nUser-agent: GPTBot\nDisallow: /'),/robots_size/);
});

test('file extension notices survive both CLI modes without exposing a private directive or approving an overwrite',t=>{
  const dir=mkdtempSync(join(tmpdir(),'policy-ext-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'robots.txt');
  writeFileSync(file,'User-agent: *\nAllow: /\nClean-param: private_term\n');
  const syntax=cli('--check',file,'--json');
  const value=JSON.parse(syntax.stdout);
  assert.equal(syntax.status,2);assert.equal(value.groups,1);
  assert.deepEqual(value.problems,[]);assert.equal(value.extensions[0].code,'review_extensions');
  const preview=cli('--existing',file,'--block','GPTBot','--json');
  assert.equal(preview.status,2);
  const output=JSON.parse(preview.stdout);
  assert.equal(output.ok,false);assert.equal(output.checks[0].ok,true);
  assert.match(output.snippet,/Disallow: \//);
  assert.doesNotMatch(preview.stdout+syntax.stdout,/private_term/);
});
