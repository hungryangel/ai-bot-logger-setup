// SPDX-License-Identifier: MIT
// Parse initial bytes only. No browser, external resources, executing scripts or rendered claims.
import { parse } from '../vendor/html.mjs';

const clean=s=>typeof s==='string'?s.replace(/\s+/gu,' ').trim():'';
const skip=new Set(['template','style','iframe','svg','canvas','object','textarea','select','code','pre','script']);
const attrs=node=>Object.fromEntries((node.attrs || []).map(a=>[a.name,a.value]));
const hidden=a=>Object.hasOwn(a,'hidden') || a['aria-hidden']==='true' ||
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s*!important)?\s*(?:;|$)/i.test(a.style||'');
const orgType=/^(?:organization|corporation|clinic|medicalorganization|medicalclinic|hospital|dentist|physician|pharmacy|localbusiness|store|restaurant|hotel|professionalservice|healthandbeautybusiness|softwareapplication|educationalorganization|onlinebusiness|financialservice)$/i;
// A navigation label like "Read our book" or "예약 불가" is not a booking route.
const bookingWords=/예약|상담\s*신청|방문\s*신청|접수하기|일정\s*선택|^(?:book|booking|online booking|schedule)$|\b(?:book(?:ing)?\s+(?:now|online|a|an|your|my|here|today)|appointments?|reserv(?:e|ation)s?|schedule\s+(?:now|online|a|an|your)|request a demo)\b/i;
const unavailableBooking=/불가|마감|준비\s*중|종료|취소|조회|확인만|안\s*(?:됨|됩니다)|할\s*수\s*없|정책|예약\s*안내|\b(?:unavailable|closed|cancel|manage|policy|policies|coming soon|not available|no (?:online )?bookings?|waitlist|read|download|e-?book)\b/i;
function destination(link,base) {
  const u=httpHref(link,base);
  if (!u || (u.origin===base.origin && u.pathname===base.pathname && u.search===base.search)) return false;
  if (u.hostname==='booking.naver.com' && u.pathname==='/') return false;
  return !/\/(?:cancel|manage|help|policy|login)(?:[./_-]|$)/i.test(u.pathname);
}
function reachableContact(value) {
  const v=value.trim();
  if (/^mailto:/i.test(v)) return /^mailto:[^\s@?]+@[a-z0-9.-]+\.[a-z]{2,}(?:\?.*)?$/i.test(v);
  const number=/^tel:(\+?[\d(). -]+)(?:;ext=\d+)?$/i.exec(v)?.[1];
  return !!number && /^[0-9]{7,15}$/.test(number.replace(/\D/g,''));
}
const price=/(?:₩|[$€£¥]|\b(?:KRW|USD|EUR|JPY))\s*\d|(?<![0-9.,])\d[\d,.]{0,22}\s*(?:만\s*)?(?:원(?:\b|입니다|부터|이며|에\s|으로|[^가-힣]|$)|KRW\b|USD\b|EUR\b)|(?:가격|요금|비용|price)\s*[:：]?\s*(?:무료|free\b)/iu;
const hours=/(?:\b(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b|\bhours\b|\bopens?\b(?=\s*(?:[:\d]|from\b|daily\b|at\b|until\b|today\b|every\b))|평일|주말|토요일|요일|운영|영업|진료|오전|오후|월[~–-]금)[^.!?。]{0,55}?(?:(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d|(?<!\d)(?:[01]?\d|2[0-3])\s*시|(?<!\d)(?:1[0-2]|0?[1-9])\s*(?:am|pm)\b)|\b24\/7\b|24시간\s*(?:운영|영업|진료)/i;
function publicContact(text) {
  if (/[\w.+-]{1,64}@[\w.-]{1,100}\.[a-z]{2,16}\b/i.test(text)) return true;
  for (const hit of text.matchAll(/(?<!\d)(?:\+\d{1,3}[-.\s])?\(?\d{2,4}\)?[-.\s]\d{3,4}[-.\s]\d{4}(?!\d)/g)) {
    const before=text.slice(Math.max(0,hit.index-36),hit.index);
    if (/(?:order|invoice|ref|tracking|tax|id|receipt|parcel|주문|송장|사업자|등록|운송장)(?:\s*(?:no\.?|number|번호))?[:：#\s.-]*$/i.test(before)) continue;
    if (/(?:phone|call|tel(?:ephone)?|contact|mobile|fax|전화|문의|연락처|대표번호|상담|팩스)[.:\s：-]*$/i.test(before) ||
      /^(?:\+|\(?(?:02|01[016789]|0[3-6]\d|070|050\d)[-.\s)]|\(?[2-9]\d{2}\)?[-.\s]\d{3}[-.\s]\d{4}$)/.test(hit[0])) return true;
  }
  return false;
}
const device=/(?:장비|기기|기종|모델명|equipment|device|model)\s*[:：]\s*[\p{L}\d][\p{L}\d .-]{1,40}|\b(?:CBCT|MRI|iTero|CT scanner|Ultherapy|Thermage)\b|울쎄라|써마지|구강\s*스캐너|파노라마\s*(?:촬영기|장비)/iu;
const addressText=/(?:서울|부산|인천|광주|대전|울산|대구|경기|제주|[가-힣]{2,5}(?:시|도))[^.!?]{0,55}(?:로|길)\s*\d|(?:\d{1,5}\s+[a-z .'-]{2,40}\s+(?:street|avenue|road|lane|boulevard|st\.|rd\.))/i;
const bare=host=>host.toLowerCase().replace(/^www\./,'');
function httpHref(value,base) {
  if (typeof value!=='string' || !value.trim() || value.trim().startsWith('#')) return;
  try {
    const u=new URL(value,base);
    if (['https:','http:'].includes(u.protocol) && !u.username && !u.password) return u;
  } catch { /* malformed actions are not evidence */ }
}

function graphNodes(values) {
  const nodes=[];
  const queue=values.slice();
  for (let i=0;i<queue.length && i<2000;i++) {
    const v=queue[i];
    if (!v || typeof v!=='object') continue;
    if (!Array.isArray(v)) nodes.push(v);
    for (const item of Object.values(v)) {
      if (queue.length>=2000) break;
      if (item && typeof item==='object') queue.push(item);
    }
  }
  return nodes;
}
function types(o) {
  return [o['@type']].flat().filter(t=>typeof t==='string').map(t=>t.split('/').pop());
}
const strSet=v=>[v].flat().map(clean).filter(Boolean);
const nameKey=s=>clean(s).normalize('NFKC').toLowerCase()
  .replace(/주식회사|\(주\)|\b(inc|llc|co|ltd)\b/g,'').replace(/[^\p{L}\p{N}]/gu,'').slice(0,96);

// Signals of conflicting declarations, never a search for external namesakes.
function identity(names,otherHost,located) {
  const set=[...new Set(names.filter(Boolean).map(nameKey).filter(s=>s.length>1))].slice(0,20);
  if (otherHost) return 'domain_conflict';
  if (!set.length || names.filter(s=>nameKey(s).length>1).length<2) return 'few_names';
  const [base,...others]=set;
  const mismatch=others.find(s=>!s.includes(base) && !base.includes(s));
  if (mismatch) {
    const prefix=Math.min(4,Math.max(2,Math.floor(base.length/2)));
    return mismatch.slice(0,prefix)===base.slice(0,prefix) ? 'near_name' : 'name_conflict';
  }
  return located ? 'aligned' : 'few_anchors';
}

export function readPage(html,url,org='') {
  const parsed=parse(html,{scriptingEnabled:false});
  const base=new URL(url);
  let docBase=base, title='', h1='', og='', canonical='', noindex=false, invalid=0;
  const text=[], scripts=[], links=[];
  const pending=[{node:parsed}];
  let visited=0;
  while (pending.length) {
    if (++visited>60000) throw Error('complex_page');
    const {node,scope}=pending.pop();
    const tag=node.tagName;
    if (node.nodeName==='#text') {
      if (scope?.tag==='title') title+=node.value;
      else {
        text.push(node.value);
        if (scope?.tag==='a') scope.link.label+=node.value;
        if (scope?.tag==='h1') h1+=node.value;
      }
      continue;
    }
    const a=attrs(node);
    if (hidden(a)) continue;
    if (tag==='script' && /^application\/ld\+json(?:\s*;|$)/i.test(a.type?.trim()||'')) {
      try { scripts.push(JSON.parse(node.childNodes?.[0]?.value || '')); }
      catch { invalid++; }
    }
    if (skip.has(tag)) continue;
    if (tag==='base' && docBase===base) docBase=httpHref(a.href,base)||base;
    if (tag==='meta' && a.property?.toLowerCase()==='og:site_name') og=clean(a.content);
    if (tag==='meta' && /^(?:robots|googlebot)$/i.test(a.name) && /\b(?:noindex|none)\b/i.test(a.content)) noindex=true;
    if (tag==='link' && /\bcanonical\b/i.test(a.rel || '')) canonical=a.href;
    let next=scope;
    if (tag==='title' || (tag==='h1' && !h1)) next={tag};
    if (tag==='a' && a.href) {
      const link={href:a.href,label:a['aria-label']||''};
      links.push(link); next={tag,link};
    }
    if (tag==='img' && scope?.tag==='a') scope.link.label+=a.alt||'';
    const children=node.childNodes || [];
    for (let i=children.length-1;i>=0;i--) pending.push({node:children[i],scope:next});
  }
  const visible=clean(text.join(' '));
  const roots=scripts.flat().filter(n=>n && typeof n==='object' && (n['@type'] || n['@graph']));
  const nodes=graphNodes(roots);
  const entities=nodes.filter(n=>types(n).some(t=>orgType.test(t)));
  const structured=nodes.some(n=>types(n).some(t=>/^[a-z][\w-]*$/i.test(t)));
  let place=false,blog=false,book=false,contactLink=false;
  function local(u) {
    if (!u || u.pathname==='/') return;
    if ((/^(?:m\.|pc\.)?place\.naver\.com$/.test(u.hostname) && /\/\d+(?:\/|$)/.test(u.pathname)) ||
        (/^(?:map|m\.map)\.naver\.com$/.test(u.hostname) && /\/(?:place|entry)\/\d+(?:\/|$)/.test(u.pathname))) place=true;
    if (/^(?:m\.)?blog\.naver\.com$/.test(u.hostname) &&
        (/^\/[a-z0-9_-]+(?:\/|$)/i.test(u.pathname) || !!u.searchParams.get('blogId'))) blog=true;
  }
  for (const {href,label} of links) {
    const u=httpHref(href,docBase);
    if (reachableContact(href)) contactLink=true;
    if (!u) continue;
    local(u);
    if (!destination(u.href,base) || unavailableBooking.test(clean(label))) continue;
    const localRoute=bare(u.hostname)===bare(base.hostname) &&
      /\/(?:reservations?|appointments?|booking|book|schedule)(?:[./_-]|$)/i.test(u.pathname);
    const naverRoute=u.hostname==='booking.naver.com' && /\/(?:booking|bizes)\/\d+(?:\/|$)/i.test(u.pathname);
    if (bookingWords.test(clean(label)) || localRoute || naverRoute) book=true;
  }
  for (const e of entities) for (const link of strSet(e.sameAs)) local(httpHref(link,base));
  const postal=entities.some(n=>addressText.test(clean(n.address))) || nodes.some(n=>clean(n.streetAddress) && (clean(n.addressLocality)||clean(n.addressRegion)));
  const location=addressText.test(visible) || postal || place;
  const canonicalHost=httpHref(canonical,docBase)?.hostname;
  const otherHost=(canonicalHost && bare(canonicalHost)!==bare(base.hostname)) ||
    entities.some(e=>{ const u=httpHref(e.url,base); return u && bare(u.hostname)!==bare(base.hostname); });
  const primary=[...entities.flatMap(o=>strSet(o.name)),og,clean(org)].filter(Boolean);
  const titleName=clean(title).split(/\s*[|·–—]\s*|\s+-\s+/)[0];
  const names=[...primary,titleName,clean(h1)].filter(Boolean);
  const validName=names.some(n=>nameKey(n).length>=2);
  const clock=/^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
  const named=identity(names,otherHost,location);
  const hoursLd=entities.some(e=>strSet(e.openingHours).some(t=>hours.test(t)||/\b(?:[01]?\d|2[0-3]):[0-5]\d/.test(t))) ||
    nodes.some(n=>clock.test(clean(n.opens)) && clock.test(clean(n.closes)));
  const priceLd=nodes.some(n=>/^[a-z]{3}$/i.test(clean(n.priceCurrency)) && [n.price,n.lowPrice,n.highPrice].some(v=>
    (typeof v==='number' && Number.isFinite(v) && v>=0) || /^\d+(?:\.\d+)?$/.test(clean(v))));
  const contactLd=nodes.some(n=>strSet(n.telephone).some(t=>t.replace(/\D/g,'').length>=7) ||
    strSet(n.email).some(t=>/^[^@\s]+@[^@\s]+\.\w+/.test(t)));
  const bookLd=nodes.some(n=>types(n).some(t=>['ReserveAction','ScheduleAction'].includes(t)) &&
    [n.target].flat().some(t=>destination(t?.urlTemplate||t,base)));
  const evidence=(body,ld)=>body && ld?'both':body?'html':ld?'jsonld':'absent';
  return {
    html:visible.length>=40?'readable':'thin',
    name:!validName?'absent':named, address:evidence(addressText.test(visible),postal),
    schema:invalid?'invalid_jsonld':structured?'jsonld':'absent',
    price:evidence(price.test(visible),priceLd),hours:evidence(hours.test(visible),hoursLd),
    contact:evidence(contactLink||publicContact(visible),contactLd),booking:evidence(book,bookLd),
    equipment:evidence(device.test(visible),nodes.some(n=>clean(n.model))),
    place:place?'linked':'absent',blog:blog?'linked':'absent',
    robotsMeta:noindex?'noindex':'no_meta_block',
  };
}
