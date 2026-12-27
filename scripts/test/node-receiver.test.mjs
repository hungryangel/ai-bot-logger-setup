// SPDX-License-Identifier: MIT
// Synthetic public pages, temporary SQLite only. No DNS or third-party requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,chmodSync,rmSync,readFileSync,writeFileSync,lstatSync,readdirSync,unlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initialize,openLogger,readSettings,settings} from '../../templates/node/logger.mjs';
import {botEvent,forwardBot} from '../../templates/node/collector.mjs';
import {BOT_REGISTRY} from '../../templates/cloudflare-receiver/src/bots.mjs';
import {trial} from '../studio/trial.mjs';

const site='https://orbit.example';
const home=site+'/ai';
const nav={'user-agent':'Mozilla/5.0 Safari','sec-fetch-site':'cross-site','sec-fetch-mode':'navigate',
  'sec-fetch-user':'?1','sec-fetch-dest':'document'};
const req=(url=home,headers=nav)=>new Request(url,{headers});
const html=(headers={})=>new Response('public',{headers:{'content-type':'text/html; charset=utf-8',...headers}});
const bot=(ua='GPTBot/1.0')=>req(home,{'user-agent':ua});
const now=()=>new Date('2026-12-26T09:00:00.000Z');

function setup(t,edits={}) {
  const dir=mkdtempSync(join(tmpdir(),'site-ledgers-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  initialize(dir,home);
  const path=join(dir,'config.json');
  const cfg={...readSettings(dir),...edits};
  writeFileSync(path,JSON.stringify(cfg));
  return {cfg,dir,path,auth:'Bearer '+cfg.READ_API_TOKEN};
}
function connect(t,edits={},opts={}) {
  const state=setup(t,edits);
  const app=openLogger({dir:state.dir,now,...opts});
  t.after(()=>app.close());
  return {...state,app,report:async()=>await (await app.overview(state.auth)).json()};
}
const query=(dir,db,sql)=>{
  const d=new DatabaseSync(join(dir,db+'.sqlite'),{readOnly:true});
  try {return d.prepare(sql).all().map(r=>({...r}));} finally {d.close();}
};
test('init generates four distinct random keys and a private, non-overwriting config',t=>{
  const {dir,path,cfg}=setup(t);
  assert.equal(cfg.AI_REFERRALS,'off');assert.equal(cfg.AI_SLOTS,'off');assert.equal(cfg.REFRESH_FEEDS,false);
  assert.equal(new Set([cfg.READ_API_TOKEN,cfg.INGEST_SECRET,cfg.RATE_SALT,cfg.SLOT_SECRET]).size,4);
  assert.throws(()=>initialize(dir,home),{code:'EEXIST'});
  assert.equal(readSettings(dir).READ_API_TOKEN,cfg.READ_API_TOKEN);
  if (process.platform!=='win32') {
    assert.equal(lstatSync(path).mode&0o777,0o600);
    chmodSync(path,0o644);assert.throws(()=>readSettings(dir),/unsafe_permissions/);
  }
});
test('config rejects invalid locations, duplicate keys and half-enabled handoffs',t=>{
  for (const v of ['http://orbit.example','https://user@orbit.example','https://orbit.example/foo?t=1',
    'https://orbit.example/../site','https://localhost','https://127.0.0.1','https://orbit.example/#private']) {
    assert.throws(()=>settings(v));
  }
  const {dir,path,cfg}=setup(t);
  for(const edit of [{RATE_SALT:cfg.INGEST_SECRET},{AI_SLOTS:'on'},{REFRESH_FEEDS:'true'},{READ_API_TOKEN:''}]) {
    writeFileSync(path,JSON.stringify({...cfg,...edit}));assert.throws(()=>readSettings(dir),/invalid_config/);
  }
});
test('SQLite refuses to rebind a destination or silently recover a missing ownership file',t=>{
  const {dir,path,cfg}=setup(t);
  openLogger({dir}).close();
  for(const change of [{PUBLIC_ORIGIN:'https://other.example'},{PUBLIC_LANDING:'/other'}]) {
    writeFileSync(path,JSON.stringify({...cfg,...change}));assert.throws(()=>openLogger({dir}),/origin_mismatch/);
  }
  writeFileSync(path,JSON.stringify(cfg));unlinkSync(join(dir,'origin'));
  assert.throws(()=>openLogger({dir}),/origin_mismatch/);
  assert.throws(()=>initialize(dir,home),/existing_database/);
});
test('different store names may not alias a single file',t=>{
  const {dir}=setup(t);
  openLogger({dir}).close();
  unlinkSync(join(dir,'referrals.sqlite'));linkSync(join(dir,'bots.sqlite'),join(dir,'referrals.sqlite'));
  assert.throws(()=>openLogger({dir}),/unsafe_database/);
});
test('edge adapter normalizes bot labels for every default crawler and discards forwarded headers',()=>{
  for(const b of BOT_REGISTRY.filter(b=>!b.watchlist)) {
    const event=botEvent(req(home+'?patient=private',{'user-agent':b.name+'/1.0 with private suffix','x-forwarded-for':'203.0.113.73'}),html(),site);
    assert.equal(event?.ua,b.name,b.id);assert.equal(event.ip,'');
    assert.doesNotMatch(JSON.stringify(event),/private|patient|203\.0\.113/);
    assert.equal(event.path,'/');
  }
  assert.equal(botEvent(bot(),html(),site,{trustedIp:'garbage'}).ip,'');
  assert.equal(botEvent(bot('FalseGPTBot123'),html(),site),null);
});
test('collector drops general visits, non-public pages, redirects, assets and client privacy opt-outs',()=>{
  const ua={'user-agent':'GPTBot'};
  for (const [request,response] of [[req(),html()],[bot(),html({'cache-control':'private'})],[bot(),html({'set-cookie':'session=fake'})],
    [new Request(home,{method:'POST',headers:ua}),html()],[req(site+'/llms.txt'),html()],
    [req('https://other.example',ua),html()],[bot(),new Response('',{status:302})],[bot(),html({'content-type':'image/png'})],
    ...['authorization','sec-gpc','dnt','purpose','sec-purpose','range'].map(k=>[req(home,{...ua,[k]:'1'}),html()])]) {
    assert.equal(botEvent(request,response,site),null);
  }
  const m=botEvent(req(site+'/llms.txt?secret=1'),new Response('# OK',{headers:{'content-type':'text/plain'}}),site,{trustedIp:'203.0.113.42'});
  assert.equal(m.ip,'');assert.equal(m.path,'/llms.txt');assert.equal(m.ua,'');
});
test('Vercel-style forwarding pins a TLS receiver, refuses redirects and sends no general browser events',async()=>{
  let calls=0;
  const config={site,receiver:'https://receiver.example',secret:'test-fixture',send:async(url,opts)=>{
    calls++;assert.equal(url,'https://receiver.example/api/ingest');assert.equal(opts.redirect,'error');
    assert.equal(opts.headers['x-bot-logger-secret'],'test-fixture');
    assert.equal(JSON.parse(opts.body).ua,'GPTBot');
    return new Response('',{status:202});
  }};
  assert.equal(await forwardBot(bot(),html(),config),'accepted');
  assert.equal(await forwardBot(req(),html(),config),'ignored');
  await assert.rejects(forwardBot(bot(),html(),{...config,receiver:'http://other.example'}),/check_receiver/);
  assert.equal(calls,1);
});
test('no auth crossover, site confusion, bogus self-test rows, or false confirmed zeros',async t=>{
  const {app,cfg,auth,report}=connect(t);
  const read=authorization=>app.api(new Request(site+app.activity,{headers:{authorization}}));
  const ingest=(key,host)=>app.api(new Request(site+'/api/ingest',{method:'POST',headers:{
    'content-type':'application/json','x-bot-logger-secret':key},body:JSON.stringify({
      schema:'velnoc.bot_event.v1',self_test:true,ts:now().toISOString(),host})}));
  assert.equal((await read('')).status,401);
  assert.equal((await read('Bearer '+cfg.INGEST_SECRET)).status,403);
  assert.equal((await app.overview('Bearer '+cfg.INGEST_SECRET)).status,401);
  assert.equal((await ingest(cfg.READ_API_TOKEN,app.host)).status,401);
  assert.equal((await ingest(cfg.INGEST_SECRET,'www.orbit.example')).status,403);
  const data=await (await ingest(cfg.INGEST_SECRET,app.host)).json();
  assert.equal(data.stored,false);assert.equal(data.counted,false);
  const result=await (await read(auth)).json();
  assert.equal(result.schema_version,'1.0');assert.equal(result.confirmed_zero,false);
  assert.equal((await report()).referral.status,'disabled');
});
test('real SQLite survives restart and concurrent counts with no raw IP, UA, query, email or credentials',async t=>{
  const {dir,cfg,auth}=setup(t);
  const app=openLogger({dir,now});
  try {
    await Promise.all(Array.from({length:20},()=>app.observe(req(home+'?source=not-stored',{
      'user-agent':'GPTBot/1.0 not-stored','cookie':'contact=private@example.com'}),html(),'192.0.2.83')));
  } finally {app.close();}
  const again=openLogger({dir,now});
  const r=await (await again.overview(auth)).json();again.close();
  assert.equal(r.tiers.ai_training.total,20);
  assert.equal(r.tiers.ai_training.not_checked,20);
  assert.equal(r.tiers.ai_live.total,0);
  assert.equal(r.confirmed_zero,false);
  for(const file of readdirSync(dir).filter(n=>n.includes('sqlite'))){
    const bytes=readFileSync(join(dir,file));
    for (const term of ['192.0.2.83','not-stored','private@example.com',cfg.READ_API_TOKEN,cfg.RATE_SALT,cfg.INGEST_SECRET,cfg.SLOT_SECRET]) {
      assert(!bytes.includes(term));assert(!JSON.stringify(r).includes(term));
    }
  }
});
test('separate SQLite ledgers carry a real document handoff, never a person or deterministic Direct attribution',async t=>{
  const {dir,app,report}=connect(t,{AI_REFERRALS:'on',AI_SLOTS:'on'});
  for(const headers of [nav,{...nav,referer:'https://www.google.com/'},{...nav,referer:'https://chatgpt.com.evil.example/'},
    {...nav,referer:'https://chatgpt.com/',dnt:'1'}]) await app.observe(req(home,headers),html());
  assert.equal((await report()).referral.status,'no_evidence');
  const doc=await app.observe(req(site+'/llms.txt',{'poppy-version':'1.0','poppy-session':'not-stored'}),new Response('# Orbit',{headers:{'content-type':'text/plain'}}));
  assert.equal(doc.headers.get('cache-control'),'private, no-store');
  const link=doc.headers.get('link').match(/<([^>]+)>/)[1];
  await app.observe(req(link),html());
  await app.observe(req(home,{...nav,referer:'https://chatgpt.com/'}),html());
  await app.observe(req(home+'?utm_source=perplexity.ai'),html());
  const r=await report();
  assert.equal(r.sample,false);
  assert.deepEqual(r.referral.rows.map(x=>x.kind),['arrival','offered','referrer','utm_claim']);
  assert.equal(r.referral.rows[0].hint,'poppy');
  assert.equal(query(dir,'bots','SELECT * FROM bot_daily_counts').length,0);
  assert.equal(query(dir,'bots','SELECT * FROM signal_daily_counts').length,1);
  assert.equal(r.confirmed_zero,false);
  assert.equal(query(dir,'referrals',"SELECT name FROM sqlite_master WHERE name='bot_daily_counts'").length,0);
  assert.equal(query(dir,'bots',"SELECT name FROM sqlite_master WHERE name='referral_daily'").length,0);
  assert(!readFileSync(join(dir,'referrals.sqlite')).includes('not-stored'));
});
test('maintenance uses UTC slots, repeated same-slot attempts do not close a gap',async t=>{
  let date=new Date('2026-12-25T16:00:00Z');
  const {app,report}=connect(t,{}, {now:()=>date});
  for(let i=0;i<4;i++) await app.maintain();
  await app.observe(bot(),html());
  date=new Date('2026-12-26T16:00:00Z');
  await app.maintain();
  const r=await report();
  assert.equal(r.coverage.complete,0);assert(r.coverage.partial_missing>=1);assert.equal(r.confirmed_zero,false);
});
test('a full local day requires site evidence in addition to the receiver heartbeats',async t=>{
  let date;
  const {app,report}=connect(t,{}, {now:()=>date});
  for (let d=21;d<=22;d++) {
    for(const h of [18,0,6,12]) {
      date=new Date(Date.UTC(2026,11,h===18?d-1:d,h));await app.maintain();
    }
    if(d===22) await app.observe(bot(),html());
  }
  date=new Date('2026-12-22T16:00:00Z');await app.maintain();
  const r=await report();
  assert.equal(r.coverage.complete,1);assert.equal(r.coverage.receiver_alive,1);assert.equal(r.confirmed_zero,false);
});
test('MCP slot is opt-in, distinct from a visit, and a receiver fault does not replace a public response',async t=>{
  const {app,report}=connect(t,{AI_REFERRALS:'on',AI_SLOTS:'on'});
  const url=await app.offer();assert.equal(new URL(url).origin,site);
  assert.equal((await report()).referral.rows[0].kind,'offered');
  const other=openLogger({sample:true,now});
  other.close();
  const response=html();
  assert.equal(await other.observe(bot(),response),response);
});
test('self-contained dashboard fixture is generated through the real count and source code paths',async()=>{
  const r=await trial();
  assert.equal(r.sample,true);assert.equal(r.site,'orbit.example');
  assert.deepEqual(['ai_live','ai_index','ai_training','search_engine'].map(k=>r.tiers[k].total),[18,7,14,7]);
  assert.equal(r.tiers.ai_live.verified_bot,14);
  assert.equal(r.referral.rows.find(x=>x.source==='chatgpt').n,2);
  assert.equal(r.coverage.target,6);
});

test('the diagnosis, watch loop and tagged QA create no visit, manifest signal or shared-link offer',async t=>{
  const {app,dir,report}=connect(t,{AI_REFERRALS:'on',AI_SLOTS:'on'});
  for (const ua of ['AI-Bot-Logger-Diagnose/1.0','ai-bot-logger-policy-watch/0.8',
    'velnoc-poppy-check/0.1','velnoc-stack-detect/0.1','velnoc-access-check/0.1','GPTBot/1.0 self-test']) {
    const doc=req(site+'/llms.txt',{'user-agent':ua});
    const res=new Response('# Orbit',{headers:{'content-type':'text/plain'}});
    assert.equal(botEvent(doc,res,site),null);
    assert.equal((await app.observe(doc,res)).headers.get('link'),null);
    await app.observe(req(home,{...nav,'user-agent':ua,referer:'https://chatgpt.com/'}),html());
  }
  const r=await report();
  assert.equal(r.tiers.ai_training.total,0);
  assert.equal(r.referral.status,'no_evidence');
  assert.equal(query(dir,'bots','SELECT count(*) AS n FROM signal_daily_counts')[0].n,0);
});

test('a similar compound UA is not silently converted to a registered bot label',()=>{
  for (const ua of ['GPTBot-ish scraper','Test-GPTBot','GPTBot_fork','similarGPTBot']) {
    assert.equal(botEvent(bot(ua),html(),site),null);
  }
  assert.equal(botEvent(bot('Agent (compatible; GPTBot/1.0)'),html(),site).ua,'GPTBot');
});
