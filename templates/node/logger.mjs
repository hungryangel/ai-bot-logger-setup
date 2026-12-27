// SPDX-License-Identifier: MIT
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { readFileSync, writeFileSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { database } from './database.mjs';
import { botEvent, eligibleResponse } from './collector.mjs';
import { createApp, siteSlugFromHost } from '../cloudflare-receiver/src/app.mjs';
import { timingSafeEqual } from '../cloudflare-receiver/src/crypto.mjs';
import { withReferral, daily, prune, mcpLink } from '../referral/index.mjs';

const key=()=>randomBytes(32).toString('hex');
function privatePath(path,directory) {
  const info=lstatSync(path);
  if ((directory ? !info.isDirectory() : (!info.isFile() || info.nlink!==1)) ||
      (process.platform!=='win32' && (info.mode&0o077))) throw Error('unsafe_permissions');
}
export function settings(address) {
  if (typeof address!=='string' || !/^https:\/\/[^/]/.test(address) ||
      /[\x00-\x20\x7f\\@?#%]/.test(address) || /\/\.{1,2}(?:\/|$)/.test(address)) throw Error('invalid_origin');
  const url=new URL(address);
  if (url.protocol!=='https:' || url.username || url.password || url.port || url.search || url.hash ||
      !/^\/[a-z0-9/_-]{0,120}$/.test(url.pathname) || url.pathname.includes('//') ||
      !url.hostname.includes('.') || isIP(url.hostname) || url.hostname.length>253 ||
      url.hostname.split('.').some(s=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      !siteSlugFromHost(url.hostname)) throw Error('invalid_origin');
  return {PUBLIC_ORIGIN:url.origin,PUBLIC_LANDING:url.pathname,READ_API_TOKEN:key(),INGEST_SECRET:key(),
    RATE_SALT:key(),SLOT_SECRET:key(),AI_REFERRALS:'off',AI_SLOTS:'off',REFRESH_FEEDS:false};
}
export function initialize(dir,address) {
  const config=settings(address);
  mkdirSync(dir,{mode:0o700,recursive:true});
  privatePath(dir,true);
  // Refuse to turn an existing ledger into a new site's history.
  for (const file of ['bots.sqlite','referrals.sqlite']) {
    try { lstatSync(join(dir,file)); throw Error('existing_database'); }
    catch (e) { if (e.code!=='ENOENT') throw e; }
  }
  writeFileSync(join(dir,'config.json'),JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
}
export function readSettings(dir) {
  privatePath(dir,true);
  const file=join(dir,'config.json');
  privatePath(file,false);
  const c=JSON.parse(readFileSync(file,'utf8'));
  const cfg=settings(c.PUBLIC_ORIGIN+c.PUBLIC_LANDING);
  if (c.PUBLIC_ORIGIN!==cfg.PUBLIC_ORIGIN || c.PUBLIC_LANDING!==cfg.PUBLIC_LANDING) throw Error('invalid_config');
  const secrets=['INGEST_SECRET','READ_API_TOKEN','RATE_SALT','SLOT_SECRET'].map(k=>c[k]);
  if (new Set(secrets).size!==4 || !secrets.every(v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v))) throw Error('invalid_config');
  if (c.AI_SLOTS==='on' && c.AI_REFERRALS!=='on') throw Error('invalid_config');
  if (!['on','off'].includes(c.AI_REFERRALS) || !['on','off'].includes(c.AI_SLOTS) ||
      typeof c.REFRESH_FEEDS!=='boolean') throw Error('invalid_config');
  return Object.fromEntries(Object.keys(cfg).map(k=>[k,c[k]]));
}

const offline=async()=>new Response(null,{status:503});
const feedFetch=(url,opts)=>fetch(url,{...opts,redirect:'error'});
const fail=status=>Response.json({error:'request_rejected'},{status});
export function openLogger({dir, now=()=>new Date(), mockFeeds, sample=false}={}) {
  if (!sample && !dir) throw Error('state_directory_required');
  const cfg=sample?{...settings('https://orbit.example/ai'),AI_REFERRALS:'on',AI_SLOTS:'on'}:readSettings(dir);
  const host=new URL(cfg.PUBLIC_ORIGIN).hostname;
  const slug=siteSlugFromHost(host);
  if (!sample) {
    const bound=join(dir,'origin');
    const binding=cfg.PUBLIC_ORIGIN+cfg.PUBLIC_LANDING;
    try { lstatSync(bound); }
    catch (error) {
      if (error.code!=='ENOENT') throw error;
      for (const file of ['bots.sqlite','referrals.sqlite']) {
        try { lstatSync(join(dir,file)); throw Error('origin_mismatch'); }
        catch (e) { if (e.code!=='ENOENT') throw e; }
      }
      writeFileSync(bound,binding,{flag:'wx',mode:0o600});
    }
    privatePath(bound,false);
    if (readFileSync(bound,'utf8')!==binding) throw Error('origin_mismatch');
  }
  const DB=database('bots',sample?':memory:':join(dir,'bots.sqlite'));
  let REFERRAL_DB;
  try { REFERRAL_DB=database('referrals',sample?':memory:':join(dir,'referrals.sqlite')); }
  catch (e) { DB.close(); throw e; }
  const env={...cfg,DB,REFERRAL_DB,SITES:slug};
  const opts={now,fetchImpl:mockFeeds || (cfg.REFRESH_FEEDS?feedFetch:offline)};
  const app=createApp(opts);
  // Keep the public bot-activity contract unchanged. Only the protected overview adds days.
  const studio=createApp({...opts,withSeries:true});
  const activity='/v1/sites/'+slug+'/bot-activity';
  const readHeader='Bearer '+cfg.READ_API_TOKEN;
  const send=event=>app.fetch(new Request('https://receiver.invalid/api/ingest',{method:'POST',
    headers:{'x-bot-logger-secret':cfg.INGEST_SECRET,'content-type':'application/json'},body:JSON.stringify(event)}),env);

  async function api(req) {
    const {pathname,search}=new URL(req.url);
    if (pathname==='/health' || pathname===activity) return app.fetch(req,env);
    if (pathname==='/api/ingest') {
      if (req.method!=='POST' || search) return fail(405);
      if (!await timingSafeEqual(req.headers.get('x-bot-logger-secret'),cfg.INGEST_SECRET)) return fail(401);
      let event;
      try {event=await req.clone().json();} catch {return fail(400);}
      if (event?.host!==host) return fail(403);
      return app.fetch(req,env);
    }
    return fail(404);
  }

  async function overview(authorization) {
    if (!sample && !await timingSafeEqual(authorization,readHeader)) return fail(401);
    const response=await studio.fetch(new Request('https://receiver.invalid'+activity+'?days=7',{headers:{authorization:readHeader}}),env);
    if (!response.ok) return fail(response.status);
    const r=await response.json();
    const today=r.window.end;
    return Response.json({sample,site:host,window:r.window,tiers:r.tiers.groups,coverage:r.reconcile_days,days:r.activity_days,
      status:r.reconcile_status,feed:r.feed_status,confirmed_zero:r.confirmed_zero,referral:await daily(env,today)});
  }

  // Use this adapter in an existing Node site with Web Request and Response objects.
  async function observe(request,response,trustedIp='') {
    try {
      if (!eligibleResponse(request,response,cfg.PUBLIC_ORIGIN)) return response;
      const event=botEvent(request,response,cfg.PUBLIC_ORIGIN,{trustedIp,now:now()});
      if (event) await send(event);
    } catch { return response; }
    return withReferral(request,response,env,now());
  }
  async function maintain() {
    const result=await app.scheduled({},env);
    await prune(env,now());
    return result;
  }
  return {api,observe,overview,maintain,activity,host,offer:()=>mcpLink(env,now()),
    close(){REFERRAL_DB.close(); DB.close();}};
}
