// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync,writeFileSync,symlinkSync} from 'node:fs';
import {join,resolve,dirname,relative} from 'node:path';
import {readFrontmatter,collectFiles,scanSecrets,FORBIDDEN_PATH} from '../build_agensi_zip.mjs';
import {lintText,defaultFiles} from '../evidence_lint.mjs';
import {ROOT,tmpDir,cleanup} from './helpers/tmp.mjs';
import {trial} from '../studio/trial.mjs';
import {samplePages} from '../studio/sample.mjs';
const text=path=>readFileSync(join(ROOT,path),'utf8');
const json=path=>JSON.parse(text(path));
const spec=json('agensi/package.json');
const pkg=json('package.json');

test('release metadata and both demos use one version, preserving independent receiver version',()=>{
  assert.equal(pkg.version,'1.0.0');
  assert.equal(pkg.version,spec.version);
  assert.equal(readFrontmatter(text('SKILL.md')).version,pkg.version);
  assert.equal(json('templates/mini-app/package.json').version,pkg.version);
  assert.equal(json('templates/cloudflare-receiver/package.json').version,'1.2.0');
  for (const file of ['README.md','README.ko.md','CHANGELOG.md','CHANGELOG.ko.md','docs/index.html',
    'templates/mini-app/bot-monitor.html','docs/demo/bot-monitor.html']) {
    assert(text(file).includes('v'+pkg.version),file);
    assert.doesNotMatch(text(file),/releases\/tag\/v(?:0\.[89]|1\.0)\.0|@v0\.[89]\.0/);
  }
  assert(text('docs/demo/studio.html').includes('"version":"'+pkg.version+'"'));
});
test('every landing sample value can be reproduced from the two ledgers and public page check',async()=>{
  const landing=text('docs/index.html');
  const actual=Object.fromEntries(Array.from(landing.matchAll(/data-result="(\w+)">([0-9/]+)</g),m=>[m[1],m[2]]));
  const {tiers,referral}=await trial();
  const [before,after]=samplePages().map(r=>r.score.found+'/'+r.score.total);
  const count=(kind,source)=>String(referral.rows.find(row=>row.kind===kind && row.source===source).n);
  assert.deepEqual(actual,{
    before,after,matched:String(tiers.ai_live.verified_bot),claims:String(tiers.ai_live.total),
    index:String(tiers.ai_index.total),training:String(tiers.ai_training.total),search:String(tiers.search_engine.total),
    referrer:count('referrer','chatgpt'),campaign:count('utm_claim','perplexity'),arrival:count('arrival','none'),
  });
  assert(landing.includes('flex:'+tiers.ai_live.verified_bot+';'));
  assert(landing.includes('flex:'+(tiers.ai_live.total-tiers.ai_live.verified_bot)+';'));
  assert(landing.includes('id="wizardCmd"'));
  assert.doesNotMatch(landing,/Vercel Log Drain|npx wrangler|no code changes|cannot make later|5 minutes to deploy/i);
  for(const tab of ['visits','check','policy'])assert(landing.includes('href="demo/studio.html#'+tab+'"'));
});

test('wording lint catches unsupported English and Korean attribution even after a disclaimer',()=>{
  for (const [claim,id] of [
    ['No account needed. We recover unmarked Direct.','dark_attribution'],
    ['We offer no analytics, but a bot visit proves AI recommendations.','proof_from_marker'],
    ['A shared link confirms a sale.','proof_from_marker'],
    ['Detects every AI agent.','absolute_detection'],
    ['표식 없는 직접 유입을 복원합니다.','ko_dark_attribution'],
    ['확인할 수 없습니다. 봇 요청만으로 실제 인용을 증명합니다.','ko_proof_from_marker'],
    ['AI 탐지율 100%','ko_absolute_detection'],
    ['No account required. This guarantees better rankings.','guarantee'],
  ]) assert(lintText(claim).some(r=>r.rule===id),claim);
  for (const honest of ['We cannot recover unmarked Direct.','봇 요청만으로 실제 인용을 증명하지 않습니다.',
    '표식 없는 직접 유입을 추적하지 않습니다.','A referral alone does not show a sale.'])
    assert.deepEqual(lintText(honest),[]);
});
test('UI copy is linted, but credential files and test fixtures are not traversed',()=>{
  const files=defaultFiles();
  for (const name of ['templates/studio/view.mjs','scripts/studio/words.mjs','docs/index.html','templates/mini-app/bot-monitor.html']) {
    assert(files.includes(join(ROOT,name)),name);
  }
  const paths=files.map(p=>relative(ROOT,p));
  assert(!paths.some(p=>/(?:^|[\\/])(?:\.bot-logger|\.tmp|fixtures|node_modules)[\\/]/.test(p)));
});
test('runtime ZIP includes every local relative dependency needed by the new executables',()=>{
  const {kept}=collectFiles(spec);
  const files=new Set(kept);
  for (const cli of Object.values(pkg.bin)) assert(files.has(cli));
  for(const path of files) {
    if(!path.endsWith('.mjs'))continue;
    const code=text(path);
    for(const [,ref] of code.matchAll(/(?:from\s*|import\s*\()\s*['"](\.[^'"]+)['"]/g)) {
      const target=relative(ROOT,resolve(ROOT,dirname(path),ref));
      assert(files.has(target),path+' depends on '+target);
    }
  }
  for (const path of ['scripts/vendor/parse5.LICENSE','scripts/vendor/entities.LICENSE','scripts/vendor/NOTICE.md']) {
    assert(files.has(path));assert(text(path).length>200);
  }
});
test('user paths, credentials and SQLite state are never deliverables',()=>{
  for(const path of ['scripts/.bot-logger/origin','templates/node/.bot-logger/bots.sqlite',
    'scripts/saved/referrals.sqlite-wal','scripts/file.db','examples/config.json','examples/cert.pem']) {
    assert(FORBIDDEN_PATH.some(re=>re.test(path)),path);
  }
  const fixture=JSON.stringify({SLOT_SECRET:createHash('sha256').update('synthetic').digest('hex')});
  assert.deepEqual(scanSecrets('fixture',Buffer.from(fixture)).map(x=>x.pattern),['local_config']);
});
test('packaging refuses unexpected symlinks and paths outside the source root',t=>{
  const dir=tmpDir('link-');t.after(()=>cleanup(dir));
  mkdirSync(join(dir,'src'));writeFileSync(join(dir,'sensitive'),'sample');
  symlinkSync('../sensitive',join(dir,'src/link'));
  assert.throws(()=>collectFiles({include:['src']},dir),/symlink/);
  assert.throws(()=>collectFiles({include:['../file']},dir),/Out-of-tree/);
});
test('all primary quickstart links resolve in the source tree and runtime distribution',()=>{
  const files=new Set(collectFiles(spec).kept);
  for (const name of ['README.md','README.ko.md','SKILL.md','references/report.md','references/monitor-setup.md','references/guides.md','docs/diagnosis.md','templates/node/README.md','docs/release/v1.0.0.md']) {
    for (const [,link] of text(name).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:\/\//.test(link))continue;
      const full=resolve(ROOT,dirname(name),link);
      assert(existsSync(full),name+' → '+link);
      assert(files.has(relative(ROOT,full)),name+' ZIP → '+link);
    }
  }
});
