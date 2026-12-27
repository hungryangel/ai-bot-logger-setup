#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { makeServer } from './studio/server.mjs';
import { initialize, openLogger, readSettings } from '../templates/node/logger.mjs';

const help='node scripts/serve.mjs [--port 8787] [--live | --public-wizard https://check.example]\n'+
  'node scripts/serve.mjs init https://site.example/ai | verify [--port 8787]\n'+
  'State directory: LOGGER_DIR or .bot-logger. Never expose this directory.';
const dir=resolve(process.env.LOGGER_DIR || '.bot-logger');
const {positionals,values}=parseArgs({allowPositionals:true,options:{
  live:{type:'boolean'},'public-wizard':{type:'string'},port:{type:'string',default:'8787'},help:{type:'boolean',short:'h'},
}});
const port=Number(values.port);
const base='http://127.0.0.1:'+port;
async function start() {
  if (!Number.isInteger(port) || port<1 || port>65535 || (values.live && values['public-wizard']!==undefined)) throw Error('usage');
  if (values.help) return console.log(help);
  if (positionals.length && (values.live || values['public-wizard']!==undefined)) throw Error('usage');
  if (positionals[0]==='init' && positionals.length===2) {
    initialize(dir,positionals[1]);
    return console.log('Created private config.json. Keep the file out of source control. Start with node scripts/serve.mjs --live');
  }
  if (positionals[0]==='verify' && positionals.length===1) {
    const cfg=readSettings(dir);
    const r=await fetch(base+'/api/ingest',{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
      headers:{'content-type':'application/json','x-bot-logger-secret':cfg.INGEST_SECRET},
      body:JSON.stringify({host:new URL(cfg.PUBLIC_ORIGIN).hostname,ts:new Date().toISOString(),schema:'velnoc.bot_event.v1',self_test:true})});
    const data=await r.json();
    if (r.status!==200 || data.counted!==false || data.stored!==false || data.mode!=='qa_test') throw Error('verify_failed');
    return console.log('Self-test 200 · stored=false · counted=false. Collector delivery is still unconfirmed.');
  }
  if (positionals.length) throw Error('usage');
  const logger=values.live?openLogger({dir}):null;
  const server=await makeServer({logger,publicOrigin:values['public-wizard']});
  server.listen(port,process.env.LOGGER_CONTAINER==='1'?'0.0.0.0':'127.0.0.1');
  await once(server,'listening');
  console.log('AI Bot Logger · '+(logger?'local receiver':values['public-wizard']?'diagnosis only':'wizard with sample visits')+' · '+base);
  if (logger) console.log('Protected read endpoint: '+logger.activity);
  let job,slot;
  function tick() {
    const current=Math.floor(Date.now()/21600000);
    if (!logger || job || slot===current) return;
    slot=current;
    job=logger.maintain().then(result=>{
      if (!result.ok || result.heartbeat?.ok!==true || result.pruned?.error || result.reconcile?.some(r=>r.error)) console.warn('Maintenance incomplete. Inspect coverage.');
    }).catch(()=>console.warn('Maintenance failed. Inspect coverage.')).finally(()=>{job=null;});
  }
  tick();
  const timer=logger && setInterval(tick,60000);
  async function stop() {
    clearInterval(timer);
    const closed=once(server,'close');
    server.close();
    await Promise.all([job,closed]);
    logger?.close();
  }
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
}
start().catch(e=>{
  const reasons={EEXIST:'Config exists. No file overwritten.',EADDRINUSE:'Port in use. Choose another --port.',
    ENOENT:'No configuration found. Run init first.',unsafe_permissions:'Use a private directory (0700) and configuration file (0600).',
    existing_database:'Existing data found. Restore its original configuration or choose a new LOGGER_DIR.',
    origin_mismatch:'Use a separate empty state directory for each site.',verify_failed:'Self-test failed. Check the port and config.',
    usage:help};
  console.error(reasons[e.code] || reasons[e.message] || 'Unable to start or verify. Check the address, state directory and options.');
  process.exitCode=1;
});
