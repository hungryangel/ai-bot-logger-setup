// SPDX-License-Identifier: MIT
// Run both the actual distribution and the files named by Dockerfile COPY.
// The second check exercises Node only. The image itself gets a separate CI job.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {join,basename} from 'node:path';
import {copyFileSync,mkdirSync,readFileSync,globSync} from 'node:fs';
import {build,listZip} from '../build_agensi_zip.mjs';
import {cleanup,tmpDir} from './helpers/tmp.mjs';

function unpack(where) {
  const a=build({outDir:where});
  assert.equal(a.ok,true,a.problems.join(', '));
  const zip=join(where,a.zipName);
  for(const entry of listZip(readFileSync(zip))) {
    assert.match(entry.name,/^bot-logger-setup\//);
    assert(!entry.name.split('/').includes('..'));
  }
  execFileSync('unzip',['-q',zip,'-d',where]);
  const dir=join(where,'bot-logger-setup');
  for(const {path,sha256} of a.manifest) {
    assert.equal(createHash('sha256').update(readFileSync(join(dir,path))).digest('hex'),sha256,path);
  }
  return dir;
}
function dockerFiles(src,dst) {
  const docker=readFileSync(join(src,'Dockerfile'),'utf8');
  const ignore=readFileSync(join(src,'.dockerignore'),'utf8').split('\n');
  assert.match(docker,/^USER node$/m);assert.match(docker,/^FROM node:24-bookworm-slim@sha256:[a-f0-9]{64}$/m);
  assert.match(docker,/^ENTRYPOINT \["node","scripts\/serve.mjs"\]$/m);
  assert(ignore.includes('**') && ignore.includes('**/.bot-logger'));
  for (const line of docker.split('\n').filter(s=>s.startsWith('COPY '))) {
    const args=line.split(/\s+/).slice(1);
    const destination=join(dst,args.pop());
    mkdirSync(destination,{recursive:true});
    for (const pattern of args) {
      assert(ignore.includes('!'+pattern),pattern);
      const files=globSync(pattern,{cwd:src});
      assert(files.length,pattern);
      for(const name of files) copyFileSync(join(src,name),join(destination,basename(name)));
    }
  }
}
async function freePort() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=String(server.address().port);
  await new Promise(resolve=>server.close(resolve));
  return port;
}
async function smoke(cwd) {
  const options={cwd,env:{PATH:process.env.PATH,LOGGER_DIR:join(cwd,'.bot-logger')},encoding:'utf8',
    timeout:10000,stdio:['ignore','pipe','pipe']};
  const cli=(...args)=>execFileSync(process.execPath,args,options);
  const report=JSON.parse(cli('scripts/diagnose.mjs','--sample','--json'));
  assert.equal(report.reports[1].score.found,8);
  assert.match(cli('scripts/robots.mjs','--block','GPTBot'),/Disallow: \//);
  assert.match(cli('scripts/serve.mjs','init','https://orbit.example/ai'),/Created private/);
  const port=await freePort();
  const receiver=spawn(process.execPath,['scripts/serve.mjs','--live','--port',port],{cwd,env:options.env,stdio:options.stdio});
  const closed=once(receiver,'exit');
  try {
    const first=await Promise.race([once(receiver.stdout,'data',{signal:AbortSignal.timeout(8000)}),closed]);
    assert.match(String(first[0]),/local receiver/);
    const origin='http://127.0.0.1:'+port;
    const page=await fetch(origin,{signal:AbortSignal.timeout(3000)});
    assert.equal(page.status,200);
    assert.match(await page.text(),/"mode":"live"/);
    const self=cli('scripts/serve.mjs','verify','--port',port);
    assert.match(self,/200 · stored=false · counted=false/);
    assert.doesNotMatch(self,/[a-f0-9]{64}/);
    const auth=JSON.parse(readFileSync(join(options.env.LOGGER_DIR,'config.json'),'utf8'));
    const response=await fetch(origin+'/api/overview',{headers:{authorization:'Bearer '+auth.READ_API_TOKEN},
      signal:AbortSignal.timeout(3000)});
    assert.equal(response.status,200);
    const r=await response.json();
    assert.equal(r.sample,false);assert.equal(r.confirmed_zero,false);
    assert.equal(r.tiers.ai_training.total,0);
    assert.equal(r.referral.status,'disabled');
  } finally {
    if (receiver.exitCode===null) receiver.kill('SIGTERM');
    const deadline=setTimeout(()=>receiver.kill('SIGKILL'),4000);
    const [code]=await closed;clearTimeout(deadline);assert.equal(code,0);
  }
}

test('fresh Agensi ZIP unpacks, every entry hashes correctly, diagnosis and live self-test run with no npm install',async t=>{
  const dir=tmpDir('unpack-');t.after(()=>cleanup(dir));
  await smoke(unpack(dir));
});
test('minimal Docker COPY set from the runtime ZIP starts without source-tree files',async t=>{
  const dir=tmpDir('image-files-');t.after(()=>cleanup(dir));
  const dst=join(dir,'image');dockerFiles(unpack(dir),dst);await smoke(dst);
});
