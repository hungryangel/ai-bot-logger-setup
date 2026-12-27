// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryD1 } from './helpers/memory-d1.mjs';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';
import { createApp } from '../src/app.mjs';
import * as store from '../src/store.mjs';
import { SQL } from '../src/sql.mjs';

const schema = new URL('../schema.sql', import.meta.url);
const day = '2026-12-19';
const signal = { path: '/llms.txt', ua: 'Mozilla/5.0' };
for (const engine of ['memory', 'sqlite']) {
  async function setup(t, overrides = {}) {
    const DB = engine === 'memory' ? createMemoryD1({legacyQuota:overrides.legacyQuota}) : await createSqliteD1(schema);
    if (DB._raw) t.after(() => DB._raw().close());
    const env = { DB, INGEST_SECRET:'test', READ_API_TOKEN:'read', RATE_LIMIT_PER_DAY:2, ...overrides };
    let clock = day+'T14:59:59Z';
    const app = createApp({ now: () => new Date(clock), fetchImpl: async () => new Response('', {status:503}) });
    for (const h of ['00','06','12','18']) {
      await store.bumpHeartbeat(DB, {dateYmd:day, at:day+'T'+h+':00:00Z'});
    }
    function send(site, extra={}) {
      return app.fetch(new Request('https://test/api/ingest', {method:'POST',
        headers:{'x-bot-logger-secret':'test','content-type':'application/json'},
        body:JSON.stringify({schema:'velnoc.bot_event.v1',ts:clock,source:'cloudflare-worker',
          host:site+'.example',method:'GET',status:200,path:'/',ua:'GPTBot/1.0',ip:'',signals:{v:1},...extra})
      }),env);
    }
    async function close() {
      clock = '2026-12-20T03:00:00Z';
      const {reconcile} = await app.scheduled({},env);
      return site => reconcile.find(r=>r.date===day && r.site===site+'-example');
    }
    async function read(site) {
      const res = await app.fetch(new Request('https://test/v1/sites/'+site+'-example/bot-activity?days=2',
        {headers:{authorization:'Bearer read'}}),env);
      assert.equal(res.status,200);
      return res.json();
    }
    return { DB, send, close, read, midnight:()=>{clock=day+'T15:00:01Z';},
      rows:()=> DB._raw ? DB._raw().prepare('SELECT * FROM rate_scoped').all() : DB._rows('rate_scoped') };
  }

  for (const limit of [2,2000]) {
    test(engine+' signal isolation '+limit,async t=>{
      const {send,close,read,rows}=await setup(t,{RATE_LIMIT_PER_DAY:limit});
      for(let i=0;i<limit;i++) assert.equal((await send('alpha',signal)).status,202);
      assert.equal((await send('alpha',signal)).status,429);
      assert.ok(rows().every(r=>r.actor==='' && r.kind.includes('signal')));
      const b=await send('beta');
      assert.equal(b.status,202);
      assert.equal((await b.json()).verification_reason,'ip_missing');
      assert.equal((await send('gamma')).status,202);
      const result=await close();
      for(const s of ['beta','gamma']) assert.equal(result(s).status,'complete');
      const a=await read('alpha');
      assert.equal(a.confirmed_zero,false);
      assert.equal(a.reconcile[0].status,'receiver_alive');
      assert.deepEqual(a.reconcile[0].signal_losses,{'signal:ai_manifest_fetch/actor':1});
      assert.equal((await read('beta')).reconcile[0].ip_missing_ratio,1);
    });
    test(engine+' bot loss scoped '+limit,async t=>{
      const {send,close}=await setup(t,{RATE_LIMIT_PER_DAY:limit});
      for(let i=0;i<limit;i++) assert.equal((await send('beta')).status,202);
      assert.equal((await send('beta')).status,429);
      assert.equal((await send('gamma')).status,202);
      for(let n=0;n<2;n++){
        const r=await close();
        assert.equal(r('beta').status,'partial_missing');
        assert.equal(r('beta').rate_limited_lines,1);
        assert.equal(r('gamma').status,'complete');
      }
    });
  }
  test(engine+' account cap first rejection without SITES',async t=>{
    const {send,close}=await setup(t,{RATE_ACCOUNT_PER_LANE:1});
    assert.equal((await send('gamma')).status,202);
    assert.equal((await send('beta')).status,429);
    const r=await close();
    assert.equal(r('beta').rate_limited_lines,1);
    assert.equal(r('gamma').status,'complete');
  });
  test(engine+' concurrent mixed bots / KST midnight',async t=>{
    const {send,midnight,close,rows}=await setup(t);
    const mixed={ip:'192.0.2.1',path:'/llms.txt'};
    const statuses=await Promise.all(Array.from({length:12},async ()=>(await send('beta',mixed)).status));
    assert.equal(statuses.filter(n=>n===202).length,2);
    assert.equal(statuses.filter(n=>n===429).length,10);
    assert.equal(rows().filter(r=>r.kind.startsWith('signal')).length,0);
    midnight();
    assert.equal((await send('beta',mixed)).status,202);
    assert.equal((await send('beta',{...mixed,ts:day+'T14:59:59Z'})).status,202);
    assert.equal((await send('beta',{...mixed,ts:day+'T14:59:59Z'})).status,429);
    assert.equal(new Set(rows().filter(r=>r.actor).map(r=>r.actor)).size,2);
    assert.equal((await close())('beta').rate_limited_lines,11);
  });
  test(engine+' stale signal, missing IP, distinct site and actor',async t=>{
    const {send,close,rows}=await setup(t,{RATE_MISSING_PER_DAY:1});
    await send('alpha',{...signal,ts:day+'T02:00:00Z'});
    assert.equal((await send('beta')).status,202);
    assert.equal((await send('beta')).status,429);
    for(const site of ['beta','gamma']) assert.equal((await send(site,{ip:'192.0.2.1'})).status,202);
    assert.equal(new Set(rows().filter(r=>r.actor).map(r=>r.actor)).size,2);
    const r=await close();
    assert.equal(r('alpha'),undefined);
    assert.equal(r('gamma').status,'complete');
  });
  test(engine+' migration / legacy rollback writes remain unassigned',async t=>{
    const {DB,send,close,read}=await setup(t,{legacyQuota:true});
    const raw=DB._raw?.();
    if(raw){
      raw.exec('DROP TRIGGER guard_incomplete_close; DROP TRIGGER guard_incomplete_insert; DROP TABLE rate_scoped; DROP TABLE rate_migrations;');
    }
    assert.equal((await send('beta')).status,503);
    const legacy={dateYmd:day,actorHmac:'a'.repeat(32)};
    await store.bumpActor(DB,legacy);
    await store.upsertReconcile(DB,{dateYmd:day,siteSlug:'beta-example',status:'partial_missing',
      staleRejectedLines:0,rateLimitedLines:3,updatedAt:'old'});
    if(raw){
      raw.exec(readFileSync(schema,'utf8'));
      raw.exec(readFileSync(schema,'utf8'));
      assert.equal(raw.prepare('SELECT count(*) n FROM rate_migrations').get().n,1);
    }
    DB._migrateQuota?.();
    DB._migrateQuota?.();
    assert.equal((await send('gamma')).status,202);
    assert.equal(await store.bumpActor(DB,legacy),2);
    const r=await close();
    assert.equal(r('gamma').status,'complete');
    assert.equal(r('beta').status,'partial_missing');
    const b=(await read('beta')).reconcile[0];
    assert.equal(b.rate_scope,'account_unassigned');
    assert.equal(b.rate_limited_lines,0);
    assert.equal(b.legacy_account_unassigned,3);
    assert.equal(b.updated_at,'old');
  });
  test(engine+' overlap: equal old and new losses stay distinct',async t=>{
    const {DB,send,close,read}=await setup(t,{legacyQuota:true});
    const raw=DB._raw?.();
    if(raw) raw.exec('DROP TRIGGER guard_incomplete_close; DROP TRIGGER guard_incomplete_insert; DROP TABLE rate_scoped; DROP TABLE rate_migrations;');
    await store.upsertReconcile(DB,{dateYmd:day,siteSlug:'beta-example',status:'partial_missing',
      staleRejectedLines:0,rateLimitedLines:1,updatedAt:'old'});
    if(raw) raw.exec(readFileSync(schema,'utf8'));
    else DB._migrateQuota();
    for(const status of [202,202,429]) assert.equal((await send('beta')).status,status);
    await close();
    const b=(await read('beta')).reconcile[0];
    assert.equal(b.rate_limited_lines,1);
    assert.equal(b.legacy_account_unassigned,1);
    assert.equal(b.reason,'observation_unknown');
    assert.equal(b.updated_at,'old');
  });
  test(engine+' declined traffic cannot drain parent budgets',async t=>{
    const {send,close}=await setup(t,{RATE_ACCOUNT_PER_LANE:4,RATE_SITE_PER_DAY:3});
    for(let i=0;i<8;i++) assert.equal((await send('beta')).status,i<2?202:429);
    const ip={ip:'192.0.2.3'};
    assert.equal((await send('beta',ip)).status,202);
    assert.equal((await send('beta',ip)).status,429);
    assert.equal((await send('gamma')).status,202);
    const result=await close();
    assert.equal(result('gamma').status,'complete');
    assert.equal(result('beta').rate_limited_lines,7);
  });
  test(engine+' rollback after migration: same MAX cannot identify writer',async t=>{
    const {DB,send,read,close}=await setup(t);
    await store.bumpActor(DB,{dateYmd:day,actorHmac:'b'.repeat(32)});
    await store.upsertReconcile(DB,{dateYmd:day,siteSlug:'beta-example',status:'partial_missing',
      staleRejectedLines:0,rateLimitedLines:1,updatedAt:'downgrade'});
    for(const status of [202,202,429]) assert.equal((await send('beta')).status,status);
    await close();
    const b=(await read('beta')).reconcile[0];
    assert.equal(b.rate_limited_lines,1);
    assert.equal(b.legacy_mixed_raw,1);
    assert.equal(b.legacy_account_unassigned,null);
    assert.equal(b.rate_scope,'mixed_unknown');
    assert.equal(b.updated_at,'downgrade');
  });
  test(engine+' write failure stays unknown',async t=>{
    const {DB,send,close}=await setup(t);
    await send('beta');
    const prepare=DB.prepare.bind(DB);
    DB.prepare=sql=>{if(sql===SQL.upsertCount) throw Error('fixture'); return prepare(sql);};
    assert.equal((await send('beta')).status,503);
    assert.equal((await close())('beta').reason,'observation_unknown');
    await assert.rejects(store.upsertReconcile(DB,{dateYmd:day,siteSlug:'beta-example',
      status:'complete',staleRejectedLines:0,rateLimitedLines:0,updatedAt:'old-cron'}),/scoped_loss/);
  });
}
