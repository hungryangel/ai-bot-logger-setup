// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeServer} from '../studio/server.mjs';
import {studioPage} from '../studio/page.mjs';
import {samplePages} from '../studio/sample.mjs';
import {initialize,readSettings,openLogger} from '../../templates/node/logger.mjs';

async function serve(t,opts={}) {
  const server=await makeServer(opts);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{const done=once(server,'close'); server.close();server.closeAllConnections();await done;});
  const {port}=server.address();
  const origin='http://127.0.0.1:'+port;
  const post=(urls=['orbit.example'],extra={})=>fetch(origin+'/api/diagnose',{method:'POST',
    headers:{'content-type':'application/json','x-diagnosis':'1',origin,...extra},body:JSON.stringify({urls})});
  return {origin,post,port};
}
function raw(port,path,options={}) {
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,...options},r=>{
      r.setEncoding('utf8');let text='';
      r.on('data',chunk=>text+=chunk);
      r.on('end',()=>resolve({status:r.statusCode,text}));
    });
    req.on('error',reject);req.end(options.body);
  });
}
function state(t) {
  const dir=mkdtempSync(join(tmpdir(),'http-test-'));
  initialize(dir,'https://orbit.example/ai');
  const logger=openLogger({dir});const cfg=readSettings(dir);
  t.after(()=>{logger.close();rmSync(dir,{recursive:true,force:true});});
  return {logger,cfg};
}

test('offline Studio is deterministic and its CSP permits only the exact bundled script and style',async()=>{
  const {html,csp}=await studioPage('offline');
  assert.equal(html,readFileSync(new URL('../../docs/demo/studio.html',import.meta.url),'utf8'));
  assert.match(csp,/connect-src 'none'/);
  for (const tag of ['script','style']) {
    const body=html.split(tag==='script'?'<script type="module">':'<style>')[1].split('</'+tag+'>')[0];
    const sha=createHash('sha256').update(body).digest('base64');
    assert(csp.includes(tag+"-src 'sha256-"+sha+"'"));
  }
  assert.doesNotMatch(html,/<script [^>]*src=|<img [^>]*src=|<iframe|unsafe-inline|unsafe-eval|innerHTML\s*=|localStorage\.|sessionStorage\./i);
});
test('local wizard accepts a same-origin bounded POST only, never an external page or absolute proxy request',async t=>{
  let count=0;
  const {origin,post,port}=await serve(t,{check:async urls=>{count++;return samplePages().slice(0,urls.length);}});
  const r=await fetch(origin);
  assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal(r.headers.get('cache-control'),'private, no-store');
  assert.equal((await fetch(origin+'/api/diagnose')).status,405);
  assert.equal((await post([],{'x-diagnosis':''})).status,403);
  assert.equal((await post([],{origin:'https://other.example'})).status,403);
  assert.equal((await post([],{'content-type':'text/plain'})).status,403);
  assert.equal((await raw(port,'/',{headers:{host:'other.example'}})).status,403);
  assert.equal((await raw(port,'https://other.example/')).status,400);
  assert.equal((await raw(port,'//other.example/')).status,400);
  assert.equal((await post(['a'.repeat(5000)])).status,413);
  const pair=await post(['orbit.example','ai.orbit.example']);
  assert.equal(pair.status,200);assert.equal((await pair.json()).reports.length,2);assert.equal(count,1);
});
test('untrusted inputs are rejected before DNS and the wizard never echoes a private query',async t=>{
  const {post}=await serve(t);
  for(const value of [['localhost'],['example.org/?token=sample-secret'],['https://u:p@host.example'],[],null]) {
    const r=await post(value);assert.equal(r.status,400);
    assert.deepEqual(await r.json(),{error:'invalid_address'});
  }
});
test('one active scan and ten attempts per minute protect a shared instance',async t=>{
  let release,mark;
  const ready=new Promise(res=>mark=res);
  const gate=new Promise(res=>release=res);
  const {post}=await serve(t,{check:async()=>{mark();await gate;return [];}});
  const busy=post();await ready;
  try{assert.equal((await post()).status,429);}finally{release();}
  assert.equal((await busy).status,200);
  for(let i=1;i<10;i++) assert.equal((await post()).status,200);
  assert.equal((await post()).status,429);
});
test('public diagnostic service is HTTPS-origin bound and cannot mount a receiver or local source files',async t=>{
  await assert.rejects(makeServer({publicOrigin:'http://insecure.example'}),/wizard_only/);
  await assert.rejects(makeServer({publicOrigin:'https://check.example',logger:{}}),/wizard_only/);
  const {port}=await serve(t,{publicOrigin:'https://check.example',check:async()=>[]});
  assert.equal((await raw(port,'/')).status,403);
  const headers={host:'check.example',origin:'https://check.example','x-diagnosis':'1','content-type':'application/json'};
  assert.equal((await raw(port,'/api/diagnose',{method:'POST',headers,body:'{"urls":["orbit.example"]}'})).status,200);
  for(const path of ['/api/ingest','/api/overview','/v1/sites/orbit-example/bot-activity','/.bot-logger/config.json','/server.mjs'])
    assert.equal((await raw(port,path,{headers})).status,404,path);
});
test('live self-host API is closed, bounded, host scoped and uncached',async t=>{
  const {logger,cfg}=state(t);
  const {origin}=await serve(t,{logger});
  const html=await (await fetch(origin)).text();
  assert(!html.includes(cfg.READ_API_TOKEN));assert(!html.includes(cfg.INGEST_SECRET));
  const read=async(path,token)=>fetch(origin+path,{headers:{authorization:token?'Bearer '+token:''}});
  assert.equal((await read('/api/overview')).status,401);
  assert.equal((await read(logger.activity)).status,401);
  assert.equal((await read(logger.activity,cfg.INGEST_SECRET)).status,403);
  assert.equal((await read('/v1/sites/missing/bot-activity',cfg.READ_API_TOKEN)).status,404);
  assert.equal((await read('/.bot-logger/config.json')).status,404);
  const event={schema:'velnoc.bot_event.v1',host:logger.host,ts:new Date().toISOString(),ua:'GPTBot'};
  const write=(v,key=cfg.INGEST_SECRET)=>fetch(origin+'/api/ingest',{method:'POST',
    headers:{'content-type':'application/json','x-bot-logger-secret':key},body:JSON.stringify(v)});
  assert.equal((await write(event,'bad')).status,401);
  assert.equal((await write({...event,host:'other.example'})).status,403);
  assert.equal((await write({...event,ua:'x'.repeat(16500)})).status,413);
  const self=await write({...event,self_test:true});
  assert.equal(self.status,200);assert.equal((await self.json()).stored,false);
  assert.equal((await write(event)).status,202);
  const r=await read('/api/overview',cfg.READ_API_TOKEN);
  assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');
  assert.equal(r.headers.get('access-control-allow-origin'),null);
  const summary=await r.json();assert.equal(summary.sample,false);assert.equal(summary.tiers.ai_training.total,1);
  const api=await read(logger.activity+'?days=7',cfg.READ_API_TOKEN);
  assert.equal(api.status,200);
  const raw=await api.json();
  assert.equal(raw.tiers.groups.ai_training.total,1);
  assert(!('activity_days' in raw || 'days' in raw));
  assert.equal(summary.days.length,7);
  assert.deepEqual(summary.days.map(({date,status})=>[date,status]),raw.reconcile.map(d=>[d.date,d.status]));
  assert.equal(summary.days.at(-1).counts.ai_training,1);
  assert.equal(summary.days.at(-1).counts.ai_live,null);
  for (const d of summary.days) {
    assert.deepEqual(Object.keys(d).sort(),['counts','date','status']);
    assert.deepEqual(Object.keys(d.counts).sort(),['ai_index','ai_live','ai_training','search_engine']);
  }
  assert(!JSON.stringify(summary.days).includes(cfg.READ_API_TOKEN));
});
