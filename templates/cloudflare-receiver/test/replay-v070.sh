#!/bin/sh
# SPDX-License-Identifier: MIT
# Run explicitly with a local v0.7.0 tag. Only the temporary copy is executed.
set -eu
cd "$(dirname "$0")/.."
test "$(git rev-parse v0.7.0^{commit})" = d2973a98b332594fb4ae15e39fd3001aa87d41e4
old=$(mktemp -d)
trap 'rm -rf -- "$old"' EXIT
git archive d2973a98b332594fb4ae15e39fd3001aa87d41e4 src schema.sql | tar -xf - -C "$old"
node --input-type=module - "$old" <<'NODE'
const oldRoot=process.argv[2];
import {createSqliteD1} from './test/helpers/sqlite-d1.mjs';
import {createApp} from './src/app.mjs';
const {createApp:legacy}=await import(`${oldRoot}/src/app.mjs`);
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {bumpHeartbeat} from './src/store.mjs';
const DB=await createSqliteD1(`${oldRoot}/schema.sql`),raw=DB._raw();
const env={DB,INGEST_SECRET:'test',READ_API_TOKEN:'read',RATE_LIMIT_PER_DAY:2};
let day='2026-12-17';
const opt={now:()=>new Date(day+'T03:00:00Z'),fetchImpl:async()=>new Response('',{status:503})};
const old=legacy(opt),next=createApp(opt);
async function exercise(app,site,expected){
 for (const h of ['00','06','12','18']) await bumpHeartbeat(DB,{dateYmd:day,at:day+'T'+h+':00:00Z'});
 for(const status of expected){
 const r=await app.fetch(new Request('https://test/api/ingest',{method:'POST',headers:{'x-bot-logger-secret':'test','content-type':'application/json'},body:JSON.stringify({schema:'velnoc.bot_event.v1',ts:opt.now().toISOString(),host:site+'.example',source:'cloudflare-worker',path:'/',method:'GET',ua:'GPTBot/1.0',ip:''})}),env);
 assert.equal(r.status,status);}
 day='2026-12-'+(Number(day.slice(-2))+1);
 await app.scheduled({},env);
}
await exercise(old,'alpha',[202,202,429]);
const migration=readFileSync('schema.sql','utf8');raw.exec(migration);raw.exec(migration);
await exercise(next,'beta',[202,202,429]);
await exercise(old,'gamma',[202]);
raw.exec(migration);
for(const [site,i,expected] of [['alpha',0,'partial_missing'],['beta',1,'partial_missing'],['gamma',2,'complete']]){
 const res=await next.fetch(new Request('https://test/v1/sites/'+site+'-example/bot-activity?days=4',{headers:{authorization:'Bearer read'}}),env);
 const r=(await res.json()).reconcile[i];console.log(site,r.status,r.rate_scope,r.rate_limited_lines,r.legacy_account_unassigned);
 assert.equal(r.status,expected);
 assert.equal(r.legacy_account_unassigned,i===0?1:0);
 assert.equal(r.rate_limited_lines,i===1?1:0);}
raw.close();
NODE
