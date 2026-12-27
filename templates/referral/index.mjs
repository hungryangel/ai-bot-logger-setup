// SPDX-License-Identifier: MIT
// Opt-in, one public origin and one public destination per isolated binding.
import { classifyBot } from '../cloudflare-receiver/src/bots.mjs';
import { kstDate, addDaysYmd, isYmd } from '../cloudflare-receiver/src/time.mjs';

const sources = new Map([
  ['chatgpt.com','chatgpt'], ['chat.openai.com','chatgpt'], ['claude.ai','claude'],
  ['gemini.google.com','gemini'], ['perplexity.ai','perplexity'], ['www.perplexity.ai','perplexity'],
]);
const documents = new Map([
  ['/llms.txt','llms'], ['/llms-full.txt','llms_full'],
  ['/.well-known/poppy.json','poppy'], ['/.well-known/agent.json','agent'],
]);
const slots = new Set([...documents.values(), 'mcp']);
const hints = new Set(['none','poppy','signature','both']);
const encoder = new TextEncoder();
const NONE = 'none';

function config(env) {
  if (env.AI_REFERRALS !== 'on' || !env.REFERRAL_DB || env.REFERRAL_DB === env.DB) return;
  const url = new URL(env.PUBLIC_ORIGIN);
  if (url.protocol !== 'https:' || url.origin !== env.PUBLIC_ORIGIN) return;
  const path = env.PUBLIC_LANDING;
  if (sources.has(url.hostname)) return;
  if (typeof path !== 'string' || !/^\/[a-z0-9/_-]{0,120}$/.test(path) || path.includes('//')) return;
  return url.origin + path;
}

function hint(h) {
  const p = !!h.get('poppy-session') && !!h.get('poppy-version');
  const s = !!h.get('signature-agent') && !!h.get('signature-input');
  return p && s ? 'both' : p ? 'poppy' : s ? 'signature' : NONE;
}

function eligible(req, res, env) {
  if (req.method !== 'GET' || res.status !== 200 || res.redirected) return false;
  const h = req.headers;
  // A site audit is not a visit or a new agent offer.
  if (/^(?:ai-bot-logger-(?:diagnose|policy-watch)|velnoc-(?:poppy-check|stack-detect|access-check))\/|(?:^|[\s;(])self-?test\b/i.test(h.get('user-agent')||'')) return false;
  if (h.get('sec-gpc') === '1' || h.get('dnt') === '1' || h.has('authorization') || h.has('range') || h.has('purpose') || h.has('sec-purpose') ||
      h.has('x-purpose') || h.has('x-moz') || h.has('x-requested-with')) return false;
  const url = new URL(req.url);
  return url.origin === env.PUBLIC_ORIGIN && (!res.url ||
    (new URL(res.url).origin === url.origin && new URL(res.url).pathname === url.pathname));
}

// No raw values escape this function. Competing attribution is discarded.
function originEvidence(h, url) {
  const ref = h.get('referer');
  let from;
  if (ref !== null) {
    if (!/^https:\/\/[^\s,\\]+$/i.test(ref) || /[\x00-\x1f\x7f]/.test(ref) || ref.length > 2048) return;
    const r = new URL(ref);
    from = sources.get(r.hostname);
    if (!from || r.username || r.password || r.port || r.hostname === url.hostname ||
        ref.split('/')[2].toLowerCase() !== r.hostname || h.get('sec-fetch-site') !== 'cross-site') return;
  }
  const values = [];
  for (const [key,value] of url.searchParams) {
    if (/^utm_source$/i.test(key)) values.push(value);
    if (/^(gclid|dclid|msclkid|fbclid|gbraid|wbraid)$/i.test(key)) return;
  }
  if (values.length > 1) return;
  const claim = values.length ? sources.get(values[0].toLowerCase()) : null;
  if ((values.length && !claim) || (from && claim && from !== claim)) return;
  return {source:from || claim || NONE, kind:from ? (claim ? 'both' : 'referrer') : 'utm_claim'};
}

function navigation(h) {
  const ua = h.get('user-agent') || '';
  return h.get('sec-fetch-mode') === 'navigate' && h.get('sec-fetch-dest') === 'document' &&
    h.get('sec-fetch-user') === '?1' && ['none','cross-site'].includes(h.get('sec-fetch-site')) &&
    !['signature-agent','signature-input','poppy-session','poppy-version'].some(k=>h.has(k)) &&
    ua.length <= 1024 && /^Mozilla\/5\.0\b/.test(ua) && !classifyBot(null,ua).matched &&
    !/bot|crawler|spider|preview|headless|unfurl|facebookexternalhit|scanner|lighthouse/i.test(ua);
}

// Same HMAC for an entire site, destination, KST day, document and header class.
// It authenticates the published link only. No user or request input in the key.
async function slotKey(env) {
  if (typeof env.SLOT_SECRET !== 'string' || env.SLOT_SECRET.length < 32) throw Error('slot_not_ready');
  return crypto.subtle.importKey('raw',encoder.encode(env.SLOT_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const message = (landing, prefix) => encoder.encode('referral/v1|' + landing + '|' + prefix);
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');

async function add(db, day, kind, source, slot = NONE, tag = NONE, issued = null) {
  // Only accept an arrival if its matching offer is still present. One atomic statement.
  const gate = issued ? " WHERE EXISTS (SELECT 1 FROM referral_daily WHERE day=? AND kind='offered' AND source='none' AND slot=? AND hint=?)" : ' WHERE 1';
  const result = await db.prepare('INSERT INTO referral_daily(day,kind,source,slot,hint,n) SELECT ?,?,?,?,?,1' +
    gate + ' ON CONFLICT(day,kind,source,slot,hint) DO UPDATE SET n=n+1')
    .bind(day,kind,source,slot,tag,...(issued ? [issued,slot,tag] : [])).run();
  if (!result.success) throw Error('counter_unavailable');
  return result.meta.changes === 1;
}

async function offer(env, landing, day, slot, tag) {
  const prefix = [day,slot,tag].join('.');
  const mac = hex(await crypto.subtle.sign('HMAC',await slotKey(env),message(landing,prefix)));
  if (await add(env.REFERRAL_DB,day,'offered',NONE,slot,tag)) return landing+'?ai_slot='+prefix+'.'+mac;
}

// Call only inside a successful public tool response. Fall back to the normal URL.
export async function mcpLink(env, now = new Date()) {
  try {
    const landing = config(env);
    if (landing && env.AI_SLOTS === 'on') return await offer(env,landing,kstDate(now),'mcp',NONE);
  } catch { /* no raw diagnostics */ }
  return null;
}

async function observe(req, res, env, now) {
  const landing = config(env);
  if (!landing || !eligible(req,res,env)) return res;
  const url = new URL(req.url), h = req.headers, day = kstDate(now);
  const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const slot = documents.get(url.pathname);
  if (slot && env.AI_SLOTS === 'on' && !url.search) {
    if (/prefetch|prerender/i.test(h.get('sec-fetch-mode') || '')) return res;
    if (slot.startsWith('llms') ? !['text/plain','text/markdown'].includes(type) : type !== 'application/json') return res;
    const link = await offer(env,landing,day,slot,hint(h));
    if (!link) return res;
    const headers = new Headers(res.headers);
    headers.append('Link','<'+link+'>; rel="related"; type="text/html"');
    headers.set('Cache-Control','private, no-store');
    return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
  }
  if (url.origin+url.pathname !== landing || type !== 'text/html' || url.search.length > 2048 || !navigation(h)) return res;
  const evidence = originEvidence(h,url);
  if (!evidence) return res;
  const marks = [...url.searchParams].filter(([k])=>k.toLowerCase()==='ai_slot');
  if (!marks.length) {
    if (evidence.source !== NONE) await add(env.REFERRAL_DB,day,evidence.kind,evidence.source);
    return res;
  }
  if (env.AI_SLOTS !== 'on' || marks.length !== 1 || marks[0][0] !== 'ai_slot') return res;
  const [issued,doc,tag,sig,...extra] = marks[0][1].split('.');
  if (extra.length || !slots.has(doc) || !hints.has(tag) || !/^[0-9a-f]{64}$/.test(sig) ||
      ![day,addDaysYmd(day,-1)].includes(issued)) return res;
  const bytes = Uint8Array.from(sig.match(/../g),pair=>parseInt(pair,16));
  if (await crypto.subtle.verify('HMAC',await slotKey(env),bytes,message(landing,[issued,doc,tag].join('.')))) {
    await add(env.REFERRAL_DB,day,evidence.source === NONE ? 'arrival' : 'arrival_' + evidence.kind,evidence.source,doc,tag,issued);
  }
  return res;
}

// Pass only an already obtained public response. Never retry or fetch the origin here.
export async function withReferral(req,res,env,now = new Date()) {
  try { return await observe(req,res,env,now); }
  catch { return res; }
}

// Internal use only. Absence of observations is never a confirmed zero.
export async function daily(env,day) {
  if (!isYmd(day)) throw RangeError('invalid_day');
  try {
    if (!config(env)) return {day,status:'disabled',rows:null};
    const r = await env.REFERRAL_DB.prepare('SELECT kind,source,slot,hint,n FROM referral_daily WHERE day=? ORDER BY kind,source,slot,hint').bind(day).all();
    if (!r.success) throw Error();
    return {day,status:r.results.length ? 'observed' : 'no_evidence',rows:r.results.length ? r.results : null};
  } catch { return {day,status:'unavailable',rows:null}; }
}

export async function prune(env,now = new Date()) {
  if (env.REFERRAL_DB && env.REFERRAL_DB !== env.DB)
    return env.REFERRAL_DB.prepare('DELETE FROM referral_daily WHERE day < ?').bind(addDaysYmd(kstDate(now),-27)).run();
}
