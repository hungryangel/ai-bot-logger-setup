// SPDX-License-Identifier: MIT
// Optional real binaries. Exactly three processes: this Node receiver, Nginx
// (single process, no daemon), and Vector. No real site, token, or cloud DB.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {createServer,request} from 'node:http';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';
import {makeServer} from '../studio/server.mjs';
import {initialize,openLogger,readSettings} from '../../templates/node/logger.mjs';

const dir=mkdtempSync(join(tmpdir(),'local-bots-'));
const nginx=process.env.NGINX_BIN || 'nginx',vector=process.env.VECTOR_BIN || 'vector';
const guide=readFileSync(resolve('references/guides.md'),'utf8');
const proxy=readFileSync(resolve('templates/node/README.md'),'utf8');
const snippet=(doc,type)=>doc.split('```'+type+'\n')[1].split('```')[0];
const children=[];
let serviceLog='';
let logger,server;
const start=async server=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
};
function run(bin,args,env) {
  const child=spawn(bin,args,{cwd:dir,env,stdio:['ignore','pipe','pipe']});
  const ended=once(child,'exit').catch(()=>null);
  let info='';
  for (const output of [child.stderr,child.stdout]) output.on('data',s=>{info=(info+s).slice(-3000); serviceLog=(serviceLog+s).slice(-3000);});
  children.push({child,ended});
  return ()=>{ if (child.exitCode!==null || child.signalCode || !child.pid) {
    throw Error('Integration process stopped. '+info.replace(/[a-f0-9]{64}/gi,'[redacted]'));
  }};
}
function hit(port,path,ua,extra={},method='GET',host='example.com') {
  return new Promise((ok,fail)=>{
    const req=request({hostname:'127.0.0.1',port,path,method,agent:false,signal:AbortSignal.timeout(2000),
      headers:{host,'user-agent':ua,...extra}},res=>{
      res.on('end',()=>ok(res.statusCode));res.resume();
    });
    req.on('error',fail);
    req.end(method==='POST'?'{}':undefined);
  });
}
try {
  for(const part of ['logs','data'])mkdirSync(join(dir,part));
  initialize(join(dir,'private'),'https://example.com/');
  const auth=readSettings(join(dir,'private'));
  logger=openLogger({dir:join(dir,'private')});
  const seen=[];
  server=await makeServer({logger:{api:async req=>{
    assert(!req.headers.has('cookie')&&!req.headers.has('authorization'));
    const res=await logger.api(req);
    seen.push(res.status);
    return res;
  }}});
  const dst=await start(server);
  const socket=createServer(),port=await start(socket);
  await new Promise(done=>socket.close(done));
  const log=join(dir,'nginx.jsonl');
  const [maps,access]=snippet(guide,'nginx').split('# location only\n');
  const route=snippet(proxy,'nginx').replaceAll('127.0.0.1:8787','127.0.0.1:'+dst);
  const source=`daemon off;
master_process off;
worker_processes 1;
pid logs/nginx.pid;
error_log logs/error.log error;
events {worker_connections 64;}
http {
  access_log off;
  ${maps}
  server {
    listen 127.0.0.1:${port};
    server_name example.com;
    default_type text/html;
    location / {
      ${access.replace('/var/log/nginx/bot.jsonl',log)}
      return 200 'public';
    }
    location = /not-found {return 404;}
  }
  server {
    listen 127.0.0.1:${port};
    server_name collector.example;
    ${route}
  }
}`;
  const sink='http://127.0.0.1:'+port+'/api/ingest';
  const keys=join(dir,'keys');mkdirSync(keys,{mode:0o700});
  writeFileSync(join(keys,'ingest'),auth.INGEST_SECRET,{mode:0o600});
  const config=snippet(guide,'toml').replace('/run/secrets/bot-logger',keys).replace('/var/log/nginx/bot.jsonl',log)
    .replace('https://collector.example/api/ingest',sink).replace('method = "post"','method = "post"\nrequest.headers.Host = "collector.example"');
  assert(!/https:\/\//.test(config));
  assert(config.includes('uri = "'+sink+'"'));
  const env={PATH:process.env.PATH, HOME:dir, VECTOR_THREADS:'1', VECTOR_LOG:'error', DO_NOT_TRACK:'1'};
  writeFileSync(join(dir,'nginx.conf'),source);
  writeFileSync(join(dir,'vector.toml'),'data_dir = "'+join(dir,'data')+'"\n'+config);
  const args=['-p',dir+'/','-c','nginx.conf'];
  const cli={cwd:dir,env,timeout:8000,stdio:'pipe'};
  execFileSync(nginx,[...args,'-t'],cli);
  execFileSync(vector,['validate','--no-environment','vector.toml'],cli);
  const nginxRunning=run(nginx,args,env);
  let ready=false;
  for(let i=0;i<50 && !ready;i++){
    await pause(100);nginxRunning();
    ready=await hit(port,'/','Mozilla/5.0').then(r=>r===200).catch(()=>false);
  }
  assert(ready);
  assert.equal(await hit(port,'/api/ingest','QA',{'content-type':'application/json',cookie:'discard',authorization:'discard'},'POST','collector.example'),401);
  assert.equal(await hit(port,'/api/ingest','QA',{'content-type':'application/json','x-bot-logger-secret':auth.INGEST_SECRET},'POST','collector.example'),403);
  assert.equal(seen.pop(),403);
  assert.equal(await hit(port,'/api/overview','QA',{},'GET','collector.example'),404);
  for (const [path,agent,more,method] of [
    ['/pricing?token=private','Mozilla/5.0'],['/','GPTBot/1.0 self-test'],['/','ngrok'],
    ['/','GPTBot',{dnt:'1'}],['/','GPTBot',{'sec-gpc':'1'}],['/','GPTBot',{authorization:'synthetic'}],
    ['/admin','GPTBot'],['/','GPTBot',{},'POST'],['/not-found','GPTBot']
  ]) await hit(port,path,agent,more,method);
  assert(!existsSync(log) || !readFileSync(log,'utf8').trim());
  for (const bot of ['GPTBot','OAI-SearchBot','ChatGPT-User']) {
    assert.equal(await hit(port,'/pricing?token=private','Mozilla/5.0 (compatible; '+bot+'/1.2; Synthetic)',
      {referer:'https://example.org/?secret=private',cookie:'private'}),200);
  }
  const lines=readFileSync(log,'utf8');
  assert(!/127\.0|private|pricing|Synthetic|Mozilla|token=|1\.2;/.test(lines));
  const rows=lines.trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(rows.map(r=>r.ua),['GPTBot','OAI-SearchBot','ChatGPT-User']);
  assert(rows.every(r=>r.ip==='' && r.path==='/' && r.host==='example.com'));
  const vectorRunning=run(vector,['--config','vector.toml','--threads','1'],env);
  for(let i=0;i<90 && seen.length<4;i++) {
    await pause(100);nginxRunning();vectorRunning();
  }
  await pause(250);
  if(seen.length!==4) console.error('delivery check',serviceLog.replace(/[a-f0-9]{64}/gi,'[redacted]'),readFileSync(join(dir,'logs/error.log'),'utf8').slice(-500));
  assert.deepEqual(seen,[401,202,202,202]);
  const r=await (await logger.overview('Bearer '+auth.READ_API_TOKEN)).json();
  for (const group of ['ai_live','ai_index','ai_training']) {
    assert.equal(r.tiers[group].total,1);
    assert.equal(r.tiers[group].not_checked,1);
  }
  assert.equal(r.referral.status,'disabled');
  console.log('Loopback Nginx → Vector → proxy → Node SQLite · 3/3 accepted · 9/9 controls omitted · IP absent · 401/404 · no attributed referrals');
} catch(err) {
  if(err.stderr) console.error(String(err.stderr).slice(-1000).replace(/[a-f0-9]{64}/gi,'[redacted]'));
  throw new Error(err.message.slice(0,1100).replace(/[a-f0-9]{64}/gi,'[redacted]'));
} finally {
  for (const {child,ended} of children.reverse()) {
    child.kill('SIGTERM');
    const deadline=setTimeout(()=>child.kill('SIGKILL'),3000);
    await ended;clearTimeout(deadline);
  }
  if (server) {
    server.closeAllConnections();await new Promise(done=>server.close(done));
  }
  logger?.close();
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
