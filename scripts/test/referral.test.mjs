// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {createSqliteD1} from '../../templates/cloudflare-receiver/test/helpers/sqlite-d1.mjs';
import {withReferral, mcpLink, daily, prune} from '../../templates/referral/index.mjs';

const origin='https://site.example', landing=origin+'/ai';
const date='2026-12-26', now=new Date(date+'T14:50Z');
const nav={'user-agent':'Mozilla/5.0 (iPhone) Safari/605.1','sec-fetch-mode':'navigate',
  'sec-fetch-user':'?1','sec-fetch-site':'cross-site','sec-fetch-dest':'document'};
const schema=new URL('../../templates/referral/schema.sql',import.meta.url);
const secret=webcrypto.randomUUID();
async function db(t) {
  const REFERRAL_DB=await createSqliteD1(schema);
  REFERRAL_DB._raw().exec(readFileSync(schema,'utf8'));
  t.after(()=>REFERRAL_DB._raw().close());
  return {AI_REFERRALS:'on',AI_SLOTS:'on',PUBLIC_ORIGIN:origin,PUBLIC_LANDING:'/ai',SLOT_SECRET:secret,REFERRAL_DB};
}
const html=()=>new Response('public',{headers:{'content-type':'text/html; charset=utf-8'}});
const visit=(env,url,headers={},at=now,response=html(),method='GET')=>
  withReferral(new Request(url,{headers:{...nav,...headers},method}),response,env,at);
async function offer(env,path='/llms.txt',headers={}) {
  const body=path.endsWith('json')?'{"apis":[]}':'# Example';
  const res=await withReferral(new Request(origin+path,{headers}),
    new Response(body,{headers:{'content-type':path.endsWith('json')?'application/json':'text/plain'}}),env,now);
  assert.equal(await res.text(),body);
  return res.headers.get('link')?.match(/<([^>]+)>/)[1];
}
const report=async env=>(await daily(env,date)).rows;

test('referral: AI host, explicit claim and concordant pair each count once',async t=>{
  const e=await db(t);
  for(const [host,source] of [['chatgpt.com','chatgpt'],['claude.ai','claude'],['gemini.google.com','gemini'],['www.perplexity.ai','perplexity']]){
    const referer='https://'+host+'/private?name=hidden';
    await visit(e,landing,{referer});
    await visit(e,landing+'?utm_source='+host);
    await visit(e,landing+'?utm_source='+host,{referer});
    const list=(await report(e)).filter(x=>x.source===source);
    assert.deepEqual(list.map(x=>[x.kind,x.n]),[['both',1],['referrer',1],['utm_claim',1]]);
  }
});

const ai={referer:'https://chatgpt.com/'};
const falseCases=[
 ['direct',{}],['search',{referer:'https://www.google.com/search?q=ai'}],
 ['bing',{referer:'https://www.bing.com/'}],['self',{referer:origin}],
 ['host suffix',{referer:'https://chatgpt.com.evil.example/'}],
 ['subdomain',{referer:'https://fake.claude.ai/'}],['http',{referer:'http://chatgpt.com'}],
 ['credentials',{referer:'https://evil@chatgpt.com/'}],['port',{referer:'https://chatgpt.com:1234/'}],
 ['malformed',{referer:'https://chatgpt.com, https://google.com/'}],
 ['ambiguous UTM',ai,'?utm_source=claude.ai'],['search plus UTM',{referer:'https://google.com/'},'?utm_source=chatgpt.com'],
 ['paid search',ai,'?gclid=1'],['duplicate',{},'?utm_source=claude.ai&UTM_SOURCE=claude.ai'],
 ['lookalike',{},'?utm_source=gemini.google.com.evil'],['unmarked carrier',{'poppy-version':'1.0'}],
 ...Object.entries({'sec-fetch-site':'same-origin','sec-fetch-user':'','sec-fetch-mode':'cors',
   'sec-fetch-dest':'iframe',purpose:'prefetch','sec-purpose':'prefetch;prerender','x-purpose':'preview',
   'signature-input':'test','signature-agent':'test','poppy-session':'test',authorization:'test',range:'bytes=0-99'})
   .map(([k,v])=>[k,{...ai,[k]:v}]),
 ...['Googlebot','GPTBot','Claude-User','Slackbot','HeadlessChrome','facebookexternalhit','Yeti','PerplexityBot']
    .map(bot=>[bot,{...ai,'user-agent':'Mozilla/5.0 '+bot}])
];
for(const [name,headers,suffix=''] of falseCases)test('reject: '+name,async t=>{
  const e=await db(t);await visit(e,landing+suffix,headers);
  assert.deepEqual(await daily(e,date),{day:date,status:'no_evidence',rows:null});
});
test('only approved public GET 200 HTML; never classify status, asset or endpoint',async t=>{
  const e=await db(t);
  for(const res of [new Response('',{status:503}),new Response('',{status:302}),new Response('text')])
    await visit(e,landing,ai,now,res);
  for(const u of [origin+'/private',landing+'/',origin+'/img.png','https://wrong.example/ai'])await visit(e,u,ai);
  await visit(e,landing,ai,now,html(),'POST');
  assert.equal(await report(e),null);
});
test('shared llms / Poppy / agent / MCP link connects to browser landing, not identity',async t=>{
  const e=await db(t);
  for(const [path,slot] of [['/llms.txt','llms'],['/llms-full.txt','llms_full'],['/.well-known/poppy.json','poppy'],['/.well-known/agent.json','agent'],[null,'mcp']]){
    const issue=()=>path?offer(e,path,{'poppy-version':'1.0','poppy-session':'unverified'}):mcpLink(e,now);
    const link=await issue();
    assert.ok(link.startsWith(landing+'?ai_slot='));
    assert.equal(link,await issue());
    await visit(e,link,{'sec-fetch-site':'none'});
    await visit(e,link,ai);
    await visit(e,link+'&utm_source=claude.ai');
    await visit(e,link,{'user-agent':'Mozilla/5.0 GPTBot'});
    const rows=(await report(e)).filter(r=>r.slot===slot);
    assert.deepEqual(rows.map(x=>[x.kind,x.source,x.n]),[['arrival','none',1],['arrival_referrer','chatgpt',1],['arrival_utm_claim','claude',1],['offered','none',2]]);
    assert.ok(rows.every(x=>x.hint===(path?'poppy':'none')));
  }
});
test('slot: no temporal guess, forged, duplicated, unissued, cross-site, expired, rotated',async t=>{
  const e=await db(t),other=await db(t), url=await offer(e);
  await visit(e,landing);
  await visit(e,url.replace('.llms.','.agent.'),ai);
  await visit(e,url+'&ai_slot=x');
  await visit(other,url);
  await visit({...e,PUBLIC_ORIGIN:'https://second.example'},url.replace(origin,'https://second.example'));
  await visit({...e,SLOT_SECRET:webcrypto.randomUUID()},url);
  await visit(e,url,{},new Date('2026-12-26T15:01Z'));
  await visit(e,url,{},new Date('2026-12-27T15:01Z'));
  assert.deepEqual((await report(e)).map(x=>x.kind),['offered']);
  assert.equal(await report(other),null);
  assert.equal((await daily(e,'2026-12-27')).rows[0].n,1);
  assert.equal((await daily(e,'2026-12-28')).rows,null);
});
test('no sensitive values reach D1 binds; only finite codes; bot DB unchanged',async t=>{
  const e=await db(t), log=[];
  const bot=await createSqliteD1(new URL('../../templates/cloudflare-receiver/schema.sql',import.meta.url));
  t.after(()=>bot._raw().close());e.DB=bot;
  const changes=()=>bot._raw().prepare('SELECT total_changes() n').get().n;
  const baseline=changes();
  const raw=e.REFERRAL_DB;
  e.REFERRAL_DB={prepare(sql){return {bind(...args){log.push(args);return raw.prepare(sql).bind(...args)}}}};
  const mark='personal-raw', req={'signature-agent':mark,'signature-input':mark,cookie:mark,'cf-connecting-ip':'192.0.2.55'};
  const link=await offer(e,'/llms.txt',req);
  await visit(e,link+'&name='+mark,{cookie:mark,referer:'https://claude.ai/'+mark,'user-agent':'Mozilla/5.0 '+mark});
  const rows=await report(e);
  assert.equal(rows[0].hint,'signature');
  const stored=JSON.stringify([log,rows]);
  for(const s of [mark,secret,'192.0.2.55','Mozilla','claude.ai','ai_slot',link.split('.').at(-1)])assert.ok(!stored.includes(s));
  assert.equal(changes(),baseline);
  for(const table of ['rate_scoped','reconcile_daily','bot_daily_counts','signal_daily_counts','receiver_heartbeats'])
    assert.equal(bot._raw().prepare('SELECT count(*) n FROM '+table).get().n,0);
});
test('off, alias DB, wrong schema, binding failure all preserve origin; unavailable is not zero',async t=>{
  const e=await db(t);
  for(const c of [{...e,DB:e.REFERRAL_DB},{...e,AI_REFERRALS:'off'},{...e,REFERRAL_DB:null}]){
    assert.equal((await daily(c,date)).status,'disabled');
    await visit(c,landing,ai);assert.equal(await offer(c),undefined);
  }
  assert.equal(await report(e),null);
  const broken={...e,REFERRAL_DB:{prepare(){throw Error('failure')}}};
  const res=html();assert.equal(await visit(broken,landing,ai,now,res),res);
  assert.equal(await mcpLink(broken,now),null);
  assert.equal((await daily(broken,date)).status,'unavailable');
});
test('parallel hits count page opens, not unique users; retention through day 28',async t=>{
  const e=await db(t);await Promise.all(Array.from({length:20},()=>visit(e,landing,ai)));
  assert.equal((await report(e))[0].n,20);
  await prune(e,new Date(+now+27*86400000));assert.equal((await report(e))[0].n,20);
  await prune(e,new Date(+now+28*86400000));assert.equal(await report(e),null);
});

test('Worker: synthetic agent document response → Link → browser navigation, background accounting',async t=>{
  const {siteWorker}=await import('../../templates/referral/worker.mjs');
  const e=await db(t), pending=[], ctx={waitUntil:p=>pending.push(p)};
  let calls=0;
  const worker=siteWorker(async req=>{
    calls++;
    return req.url.startsWith(landing)?html():new Response('{"apis":[]}',{headers:{'content-type':'application/json','link':'</>; rel="canonical"'}});
  });
  const manifest=await worker.fetch(new Request(origin+'/.well-known/poppy.json',{headers:{'Poppy-Version':'1.0','Poppy-Session':'example'}}),e,ctx);
  assert.match(manifest.headers.get('link'),/canonical/);
  const link=manifest.headers.get('link').match(/<(https:[^>]+)>/)[1];
  const page=await worker.fetch(new Request(link,{headers:nav}),e,ctx);
  await Promise.all(pending);
  assert.equal(calls,2);assert.equal(await page.text(),'public');
  const rows=e.REFERRAL_DB._raw().prepare('select kind,slot,hint,n from referral_daily order by kind').all();
  assert.deepEqual(rows.map(r=>[r.kind,r.slot,r.hint,r.n]),[['arrival','poppy','poppy',1],['offered','poppy','poppy',1]]);
});
test('DNT and GPC opt out on both documents and HTML',async t=>{
  const e=await db(t);
  for(const key of ['dnt','sec-gpc']){
    const headers={...ai,[key]:'1'};
    assert.equal(await offer(e,'/llms.txt',headers),undefined);
    await visit(e,landing,headers);
  }
  assert.equal(await report(e),null);
});
