// SPDX-License-Identifier: MIT
// Small, fixed-scope website reader. Do not use it to proxy arbitrary requests.
import {BlockList, isIP} from 'node:net';
import {Resolver} from 'node:dns/promises';
import {request} from 'node:https';

const reserved = new BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],
  ['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],
  ['224.0.0.0',3],['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20],
]) reserved.addSubnet(ip, prefix, isIP(ip)===6 ? 'ipv6' : 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::',3,'ipv6');

export function publicAddress(ip) {
  if (typeof ip !== 'string' || ip.includes('%')) return false;
  if (isIP(ip) === 4) return !reserved.check(ip,'ipv4');
  return isIP(ip) === 6 && global6.check(ip,'ipv6') && !reserved.check(ip,'ipv6');
}

// Public host names only. A page can be nested, but query strings, private
// links and fragments are outside the contract and never appear in a report.
export function website(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 1800 ||
      /[\x00-\x20\x7f\\?#@]/.test(input.trim())) throw Error('invalid_address');
  const s = input.trim();
  if (/^\//.test(s) || (/^[a-z][\w+.-]*:/i.test(s) && !/^https:\/\/[^/]/i.test(s)))
    throw Error('invalid_address');
  let url;
  try { url = new URL(/^https:\/\//i.test(s) ? s : 'https://' + s); }
  catch { throw Error('invalid_address'); }
  const {hostname} = url;
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      hostname.length > 253 || !hostname.includes('.') || isIP(hostname) ||
      hostname.split('.').some(p=>!/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(p)) ||
      /\.(localhost|local|internal|home|lan|onion|arpa|invalid|test)$/i.test(hostname) ||
      url.pathname.length>1500 || /%(?:0[0-9a-f]|1[0-9a-f]|2f|5c|7f)/i.test(url.pathname)) throw Error('invalid_address');
  return url;
}

async function addresses(host, signal) {
  const dns = new Resolver({timeout:1600, tries:1});
  const cancel = () => dns.cancel();
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const results = await Promise.allSettled([dns.resolve4(host),dns.resolve6(host)]);
    return results.flatMap(x=>x.status === 'fulfilled' ? x.value : []);
  } finally { signal.removeEventListener('abort',cancel); }
}

// Connect to precisely the checked address while preserving Host, SNI and the
// platform certificate verifier. No shared sockets, environment proxy or cookies.
export function pinnedOptions(url, ip, signal) {
  const family = isIP(ip);
  if (!publicAddress(ip)) throw Error('non_public');
  return {
    agent:false, signal, family, servername:url.hostname, rejectUnauthorized:true,
    lookup(host, opts, cb) {
      if (host !== url.hostname) return cb(Error('wrong_host'));
      if (opts.all) return cb(null,[{address:ip, family}]);
      cb(null,ip,family);
    },
    headers:{'user-agent':'AI-Bot-Logger-Diagnose/1.0','accept-encoding':'identity',
      accept:'text/html,application/xhtml+xml,text/plain,text/markdown,application/json'},
  };
}

async function readHttps(url,ip,signal,cap) {
  const res = await new Promise((resolve,reject)=>{
    const req = request(url,pinnedOptions(url,ip,signal),resolve);
    req.on('error',reject);
    req.end();
  });
  const status = res.statusCode;
  const contentType = res.headers['content-type'] || '';
  const location = res.headers.location;
  if (status !== 200) {
    res.destroy();
    return {status,location,contentType,text:''};
  }
  if (Number(res.headers['content-length'])>cap ||
      !['identity',''].includes(res.headers['content-encoding'] || '')) {
    res.destroy();
    return {status,reason:'size_or_encoding'};
  }
  const parts=[];
  let bytes=0;
  for await (const part of res) {
    if ((bytes+=part.length)>cap) return {status,reason:'size_or_encoding'};
    parts.push(part);
  }
  const buffer=Buffer.concat(parts);
  const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType)?.[1] ||
    (/^text\/html/i.test(contentType) && /<meta\b[^>]*charset\s*=\s*["']?([\w.-]+)/i.exec(buffer.toString('latin1',0,1024))?.[1]) || 'utf-8';
  try {
    const text = new TextDecoder(/^(?:cp949|ks_c_5601-1987)$/i.test(charset)?'euc-kr':charset,{fatal:true}).decode(buffer);
    const noindex=/\b(?:noindex|none)\b/i.test(res.headers['x-robots-tag']||'');
    return {status,contentType,text,bytes,noindex};
  } catch { return {status,reason:'size_or_encoding'}; }
}

function until(operation,signal) {
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(Error('timeout'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort',stop,{once:true});
    Promise.resolve().then(operation).then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
  });
}

// One alternate address, inside the same wall-clock budget. HTTP responses (even 503)
// are evidence and are never retried. No extra DNS lookup or unpinned fallback.
async function readPinned(read,url,ips,signal,cap,timeout) {
  const first=ips[0];
  const second=ips.find(ip=>isIP(ip)!==isIP(first)) || ips.find(ip=>ip!==first);
  if (!second) return until(()=>read(url,first,signal,cap),signal);
  const attempt=AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,Math.floor(timeout/3)))]);
  try { return await until(()=>read(url,first,attempt,cap),attempt); }
  catch (error) {
    if (signal.aborted) throw error;
    return until(()=>read(url,second,signal,cap),signal);
  }
}

function redirectTarget(location,current,key) {
  if (!location || /[\x00-\x20\\#@]/.test(location)) throw Error('invalid_redirect');
  const target=new URL(location,current);
  const locale=target.search;
  if (location.includes('?') && !(key==='html' && target.origin===current.origin &&
      /^\?(?:lang|locale)=[a-z]{2,3}(?:[-_][a-z]{2})?$/i.test(locale))) throw Error('invalid_redirect');
  target.search='';
  const next=website(target.href);
  next.search=locale;
  return next;
}

export async function collect(input, {lookup=addresses, read=readHttps, timeout=7500}={}) {
  const root=website(input);
  const ctrl=new AbortController();
  const timer=setTimeout(()=>ctrl.abort(),timeout);
  const {signal}=ctrl;
  const cache=new Map();
  async function get(start,key) {
    let url=start;
    const hops=[];
    for (let step=0;step<=2;step++) {
      if (signal.aborted) return {reason:'timeout'};
      const host=url.hostname;
      if (!cache.has(host)) cache.set(host,until(()=>lookup(host,signal),signal));
      try {
        const ips=await cache.get(host);
        if (!ips.length) return {reason:'dns_failed'};
        if (!ips.every(publicAddress)) return {reason:'non_public'};
        const cap=key==='html' ? 1024*1024 : 256*1024;
        const result=await readPinned(read,url,ips,signal,cap,timeout);
        const publicUrl=url.origin+url.pathname;
        hops.push({url:publicUrl,status:result.status});
        if (![301,302,303,307,308].includes(result.status)) return {...result,url:publicUrl,hops};
        try {
          const next=redirectTarget(result.location,url,key);
          if (next.hostname.replace(/^www\./,'')!==root.hostname.replace(/^www\./,'') ||
              (key!=='html' && next.origin!==start.origin)) return {reason:'redirect_blocked'};
          url=next;
        } catch { return {reason:'redirect_blocked'}; }
      } catch { return {reason:signal.aborted ? 'timeout':'network_error'}; }
    }
    return {reason:'redirect_blocked'};
  }
  try {
    const html=await get(root,'html');
    const page=html.url ? new URL(html.url) : root;
    const [robots,llms,poppy]=await Promise.all([
      get(new URL('/robots.txt',page),'robots'),get(new URL('/llms.txt',page),'llms'),
      get(new URL('/.well-known/poppy.json',page),'poppy'),
    ]);
    return {url:page.href, html,robots,llms,poppy};
  } finally { clearTimeout(timer); ctrl.abort(); }
}
