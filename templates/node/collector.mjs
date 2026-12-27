// SPDX-License-Identifier: MIT
// Web Request/Response adapter for an application server or an edge function.
// Only call it on public responses after routing. Ordinary traffic produces no event.
import {classifyBot,botById} from '../cloudflare-receiver/src/bots.mjs';
import {strictUaClaim} from '../cloudflare-receiver/src/verify.mjs';
import {parseIp} from '../cloudflare-receiver/src/ip.mjs';
import {manifestOf} from '../cloudflare-receiver/src/signals.mjs';

export function eligibleResponse(request,response,site) {
  const u=new URL(request.url);
  const h=request.headers;
  // A site audit is not a visit or a new agent offer.
  if (/^(?:ai-bot-logger-(?:diagnose|policy-watch)|velnoc-(?:poppy-check|stack-detect|access-check))\/|(?:^|[\s;(])self-?test\b/i.test(h.get('user-agent')||'')) return false;
  if (u.origin!==site || u.protocol!=='https:' || request.method!=='GET' ||
      response.status!==200 || response.redirected || h.has('authorization') || h.has('range') ||
      h.has('purpose') || h.has('sec-purpose') || h.get('sec-gpc')==='1' || h.get('dnt')==='1' ||
      response.headers.has('set-cookie') || /\b(?:private|no-store)\b/i.test(response.headers.get('cache-control') || '')) return false;
  if (!response.url) return true;
  const from=new URL(response.url);
  return from.origin===u.origin && from.pathname===u.pathname;
}

export function botEvent(request,response,site,{now=new Date(),trustedIp=''}={}) {
  if (!eligibleResponse(request,response,site)) return null;
  const u=new URL(request.url);
  const manifest=manifestOf(u.pathname);
  const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (manifest && !(manifest.startsWith('llms') ? ['text/plain','text/markdown'].includes(type) : type==='application/json')) return null;
  if (!manifest && !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')||'')) return null;
  const ua=request.headers.get('user-agent')||'';
  const bot=classifyBot(null,ua.length<=1024?ua:'');
  // Match the documented edge collector's token boundaries before reducing to a label.
  const tokens=ua.length<=1024 ? ua.toLowerCase().split(/[^a-z0-9_-]+/) : [];
  const claimed=bot.matched && strictUaClaim(bot.id,ua) &&
    botById(bot.id).ua.some(token=>tokens.includes(token));
  if (!claimed && !manifest) return null;
  // Only a registry label, never the full UA, arbitrary URL, cookie or client-supplied XFF.
  return {schema:'velnoc.bot_event.v1',ts:now.toISOString(),host:u.hostname,method:'GET',
    source:'node',ua:claimed?bot.name:'',path:manifest?u.pathname:'/',
    ip:claimed && typeof trustedIp==='string' && parseIp(trustedIp)?trustedIp:''};
}

export async function forwardBot(request,response,{site,receiver,secret,trustedIp='',send=fetch}) {
  const event=botEvent(request,response,site,{trustedIp});
  if (!event) return 'ignored';
  if (!secret || new URL(receiver).protocol!=='https:' || new URL(receiver).origin!==receiver) throw Error('check_receiver');
  const result=await send(receiver+'/api/ingest',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(2000),headers:{'content-type':'application/json','x-bot-logger-secret':secret},
    body:JSON.stringify(event)});
  await result.body?.cancel();
  return result.status===202?'accepted':'not_accepted';
}
