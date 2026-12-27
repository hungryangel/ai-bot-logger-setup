// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {diagnose} from '../studio/diagnose.mjs';
import {website, publicAddress, collect, pinnedOptions} from '../studio/network.mjs';
import {readPage} from '../studio/html.mjs';
import {analyze} from '../studio/analyze.mjs';
import {samplePages} from '../studio/sample.mjs';
import {label,title,actionFor} from '../studio/words.mjs';
import {checkDocument} from '../lib/poppy_check.mjs';
import {checkLlms} from '../lib/llms_check.mjs';

const home='https://orbit.example/';
const page=html=>readPage(html,home);
const ok=(text,contentType='text/html')=>({status:200,text,contentType});
const miss={status:404};
const report=(html,overrides={})=>analyze({url:home,html:ok(html),robots:miss,llms:miss,poppy:miss,...overrides});
const check=(r,key)=>r.checks.find(c=>c.key===key);
const script=data=>'<script type="application/ld+json">'+JSON.stringify(data)+'</script>';
const firstIp='93.184.216.34';
const lookup=async()=>[firstIp];
const root=fileURLToPath(new URL('../..',import.meta.url));
const cli=(...args)=>spawnSync(process.execPath,['scripts/diagnose.mjs',...args],{cwd:root,encoding:'utf8'});

test('five lanes, fixed eight-check denominator and labeled before/after',()=>{
  const [a,b]=samplePages();
  assert.deepEqual(a.score,{found:4,total:8,percent:50,unknown:0});
  assert.deepEqual(b.score,{found:8,total:8,percent:100,unknown:0});
  assert.equal(a.checks.length,15);
  assert.equal(new Set(a.checks.map(c=>c.lane)).size,5);
  assert.equal(check(a,'name').evidence,'near_name');
  assert.equal(check(b,'name').evidence,'aligned');
  for (const c of [...a.checks,...b.checks]) {
    assert.notEqual(label(c.evidence,'ko'),c.evidence);
    assert.notEqual(title(c.key,'ko'),c.key);
    assert.ok(actionFor(c,'en').length>20 && actionFor(c,'ko').length>12);
  }
});
test('source facts extracted from unrelated languages without raw content in output',()=>{
  const r=report(`<title>오빗의원 | 공식</title><h1>오빗의원</h1><p>서울특별시 강남구 우주로 11, 평일 09:00 – 18:30, 3만원, 기종: Halo 41</p>
    <a href="tel:02-555-0145">연락처</a><a href="/book?t=private">예약</a>
    <a href="https://m.place.naver.com/hospital/123/home">플레이스</a>
    <a href="https://blog.naver.com/orbit">블로그</a>`);
  for(const key of ['name','address','hours','price','equipment','contact','booking','place','blog'])
    assert.equal(check(r,key).status,'found',key);
  assert.doesNotMatch(JSON.stringify(r),/오빗|555-0145|private|기종|우주로|Halo|123\/home/);
});
test('English, Unicode whitespace and HTML entities are decoded as text',()=>{
  const data=page('<h1>Field</h1><p>Hours 7pm &nbsp; Friday. Price &pound;99. <b>14 Orbit Road</b> · hello@example.org</p><a href="/join" aria-label="Book now"></a>');
  for(const key of ['price','address','hours','contact','booking']) assert.equal(data[key],'html',key);
});
test('JS, non-public snippets, comments, templates and invisible controls supply no evidence',()=>{
  const bait='<a href="/book">Book now $199 Mon 10:00 user@example.org</a>';
  const data=page(`<script>throw Error("should not run"); document.write('${bait}')</script>
    <!-- ${bait} --><span hidden>${bait}</span><div aria-hidden="true">${bait}</div>
    <div style="display: none !important">${bait}</div><template>${bait}</template><code>${bait}</code>
    <a href="#">Book</a><a href="javascript:foo()">Book</a><button>Book now</button>`);
  for(const key of ['price','hours','contact','booking']) assert.equal(data[key],'absent',key);
  assert.equal(data.html,'thin');
});
test('cross-host canonical and organization URL require identity review',()=>{
  assert.equal(page('<title>Orbit</title><h1>Orbit</h1><link rel="canonical" href="https://other.example">').name,'domain_conflict');
  assert.equal(page(script({'@type':'Hospital',name:'Orbit',url:'https://other.example'})).name,'domain_conflict');
  assert.equal(page('<title>Orbit</title>').name,'few_names');
  assert.equal(page('<title>Orbit</title><h1>Orbit</h1>').name,'few_anchors');
  assert.equal(page('<title>Orbit</title><h1>Marina</h1>').name,'name_conflict');
});
test('JSON-LD graph and action target count independently of rendered body',()=>{
  const obj={'@context':'https://schema.org','@graph':[
    {'@type':'https://schema.org/MedicalClinic',name:'Orbit',address:{streetAddress:'12 Orbit Street',addressLocality:'Example'},
      openingHoursSpecification:[{opens:'09:00',closes:'18:30'}],telephone:'+1-202-555-0145',
      sameAs:['https://map.naver.com/p/entry/place/11223','https://m.blog.naver.com/orbit'],
      potentialAction:{'@type':'ReserveAction',target:{urlTemplate:'/appointments'}}},
    {'@type':'Offer',price:'0',priceCurrency:'KRW'}]};
  const data=page(script(obj));
  for (const key of ['schema','hours','contact','booking','price','address']) assert.equal(data[key],'jsonld',key);
  assert.equal(data.html,'thin');
  assert.equal(data.place,'linked');assert.equal(data.blog,'linked');
});
test('malformed schema, invented action and unqualified numbers cannot pass',()=>{
  const d=page('<script type="application/ld+json">{oops}</script><p>2026-12-26 · open 29:88</p>'+
    script({'@type':'Offer',price:123,opens:'30:10',closes:'33:20',potentialAction:{'@type':'ReserveAction',target:'javascript:a()'}}));
  assert.equal(d.schema,'invalid_jsonld');
  for(const key of ['price','hours','booking','contact']) assert.equal(d[key],'absent',key);
});
test('Naver must be an actual service link, not a shortener, a lookalike or a directory home',()=>{
  for (const href of ['https://place.naver.com.xyz.example/11','https://naver.me/xyz',
    'https://m.place.naver.com/hospital','https://map.naver.com/','https://blog.naver.com/','https://blog.naver.com@other.example/name']) {
    const d=page('<a href="'+href+'">Naver</a>');
    assert.equal(d.place,'absent');assert.equal(d.blog,'absent');
  }
});
test('noindex meta and response header are review signals, not proof of index presence',()=>{
  assert.equal(page('<meta name=robots content="nofollow,noindex">').robotsMeta,'noindex');
  assert.equal(check(report('',{html:{...ok('<h1>Orbit</h1>'),noindex:true}}),'robotsMeta').evidence,'noindex');
  assert.equal(page('<p>noindex</p>').robotsMeta,'no_meta_block');
});
test('403, 404, 503, binary or a timed-out page stays unmeasured, not a zero score',()=>{
  for(const html of [{status:503},miss,{status:403},ok('x','image/png'),{reason:'timeout'},{status:200,reason:'size_or_encoding'}]) {
    const r=report('',{html,robots:ok('User-agent: *\nDisallow: /','text/plain')});
    assert.equal(r.score.percent,null);assert.equal(r.score.unknown,8);
    assert.ok(r.policy.rules.every(b=>b.access==='blocked'));
    assert.ok(r.checks.filter(c=>c.core).every(c=>c.status==='unknown'));
  }
});
test('missing optional documents differ from unavailable, invalid and restricted',()=>{
  const r=report('',{robots:ok('<html>Sorry</html>'),llms:{status:429},poppy:miss});
  assert.equal(check(r,'robots').status,'review');
  assert.equal(check(r,'llms').status,'unknown');
  assert.equal(check(r,'poppy').status,'missing');
  assert.equal(r.policy.rules,null);
  const invalid=report('',{llms:ok('<!doctype html>'),poppy:ok('{"organization":{"name":"Private"}}','application/json')});
  for(const key of ['llms','poppy']) assert.equal(check(invalid,key).status,'review');
  assert(!JSON.stringify(invalid).includes('Private'));
});
test('drafts use the checked host, validate offline and claim no invented operations',()=>{
  const r=report('<title>untrusted name</title>');
  assert(!r.drafts.llms.includes('untrusted'));
  assert(!checkLlms(r.drafts.llms).findings.some(f=>f.level==='error'));
  const p=checkDocument(r.drafts.poppy,{servedHost:r.host});
  assert(!p.checks.some(c=>c.status==='fail'));
  assert.deepEqual(p.doc.web,{});assert.equal(p.doc.apis,undefined);assert.equal(p.doc.auth,undefined);
  assert.match(p.doc.organization.name,/REPLACE/);
});
test('public input rejects credentials, raw IPs, encoded control paths, queries and ambiguous authorities',()=>{
  for(const raw of [null,{},'', 'localhost','http://foo.com','https:///foo.com','//foo.com','https://foo.com:444',
    'foo.internal','test.local','foo.com:8080','https://127.1','https://[::1]','https://2130706433',
    'https://u:p@a.co','a.co?token=secret','a.co#token=foo','a.co/%0D','a.co/%2f','a.co\\private','a.co/'+('x'.repeat(1550))]) {
    assert.throws(()=>website(raw),/invalid_address/,String(raw));
  }
  assert.equal(website('Orbit.Example/ai').href,'https://orbit.example/ai');
  assert.match(website('예시.한국').hostname,/^xn--/);
});
test('resolvers cannot connect to private, mapped, reserved or transition targets',()=>{
  for (const ip of ['0.0.0.0','127.0.0.4','10.9.8.7','172.27.0.1','169.254.169.254','192.168.1.1',
    '100.64.12.4','224.1.2.3','203.0.113.4','198.18.0.5','::1','::ffff:7f00:1','fc00::1','fe80::1',
    '64:ff9b::1','2001:db8::1','2002::1','ff00::1','2606:4700::1%zone']) assert(!publicAddress(ip),ip);
  assert(publicAddress(firstIp));assert(publicAddress('2606:4700:4700::1111'));
});
test('DNS pin keeps the checked host, SNI and certificate verification without cookies',()=>{
  const opts=pinnedOptions(website(home),firstIp,new AbortController().signal);
  assert.equal(opts.agent,false);assert.equal(opts.servername,'orbit.example');assert.equal(opts.rejectUnauthorized,true);
  assert.equal(opts.headers.cookie,undefined);assert.equal(opts.headers.authorization,undefined);
  opts.lookup('orbit.example',{},(err,ip,family)=>{assert.ifError(err);assert.equal(ip,firstIp);assert.equal(family,4);});
  opts.lookup('other.example',{},err=>assert.match(err.message,/wrong_host/));
  assert.throws(()=>pinnedOptions(website(home),'127.0.0.1'),/non_public/);
});
test('mixed DNS answers deny every fetch, including manifest fetches',async()=>{
  let reads=0;
  const raw=await collect(home,{lookup:async()=>[firstIp,'10.0.0.2'],read:async()=>{reads++}});
  assert.equal(reads,0);assert.equal(raw.html.reason,'non_public');
  assert.equal(analyze(raw).score.percent,null);
});
test('one resolution per hostname, four public paths, no linked page or embedded script fetch',async()=>{
  let resolutions=0;
  const paths=[];
  const raw=await collect(home+'public',{lookup:async()=>{resolutions++;return [firstIp];},read:async(u,ip,signal,cap)=>{
    paths.push(u.pathname);
    assert.equal(ip,firstIp);assert.equal(signal.aborted,false);
    assert.equal(cap,u.pathname==='/public'?1048576:262144);
    return ok('<script src="https://tracker.example"></script>');
  }});
  assert.deepEqual(paths.sort(),['/.well-known/poppy.json','/llms.txt','/public','/robots.txt']);
  assert.equal(resolutions,1);assert.equal(raw.html.status,200);
});
test('only apex/www HTML redirects allowed, manifests stay on the final origin',async()=>{
  const raw=await collect(home,{lookup,read:async u=>u.hostname==='orbit.example'?
    {status:308,location:'https://www.orbit.example/page'}:u.pathname==='/page'?ok('Text'):{status:301,location:home}});
  assert.equal(raw.url,'https://www.orbit.example/page');assert.equal(raw.html.hops.length,2);
  assert.equal(raw.robots.reason,'redirect_blocked');
  for(const location of ['https://private.example','https://127.0.0.1/','/a?token=secret','http://orbit.example','/same']) {
    let calls=0;
    const raw=await collect(home,{lookup,read:async()=>{calls++;return {status:302,location};}});
    assert.equal(raw.html.reason,'redirect_blocked');
    assert(calls<=12);assert(!JSON.stringify(raw).includes('secret'));
  }
});
test('time budget halts all reads and individual failure does not fabricate a missing page',async()=>{
  const raw=await collect(home,{timeout:20,lookup,read:()=>new Promise(()=>{})});
  assert.equal(raw.html.reason,'timeout');assert.equal(raw.poppy.reason,'timeout');
  const failed=await collect(home,{lookup,read:async()=>{throw Error('private reason');}});
  assert.equal(failed.html.reason,'network_error');assert(!JSON.stringify(failed).includes('private reason'));
});
test('bounded worker terminates and comparison size is constrained before fetching',async()=>{
  await assert.rejects(diagnose([home,home,home]),/invalid_address/);
  await assert.rejects(diagnose([home,'localhost']),/invalid_address/);
  const [r]=await diagnose([home],{deadline:1});
  assert.equal(r.resources.html.reason,'timeout');assert.equal(r.score.percent,null);
});
test('CLI produces the same labeled comparison in English, Korean and typed JSON',()=>{
  const result=cli('--sample','--json');
  assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout).reports,samplePages());
  const ko=cli('--sample','--lang','ko');
  assert.match(ko.stdout,/초기 HTML/);assert.match(ko.stdout,/기본 단서 8\/8/);
  const invalid=cli('example.org?token=secret');assert.equal(invalid.status,1);
  assert.doesNotMatch(invalid.stderr,/secret/);
});
test('CLI draft export is opt-in and cannot overwrite a directory',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wizard-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'new');
  assert.equal(cli('--sample','--drafts',path).status,0);
  assert.equal(readdirSync(path).length,4);const file=join(path,'2-poppy.json.draft');
  const before=readFileSync(file,'utf8');
  assert.equal(cli('--sample','--drafts',path).status,1);assert.equal(readFileSync(file,'utf8'),before);
});

test('placeholder contacts, closed actions and source release times do not improve the site check',()=>{
  const misleading=page('<a href="tel:------">Call</a><a href="/book">예약 불가</a>'+
    '<a href="tel:1-111">전화</a><a href="https://booking.naver.com/">예약</a>'+
    '<a href="/booking/cancel">Cancel reservation</a><a href="/notes">Read our free book</a>'+
    '<p>Open source release at 09:00 UTC</p>');
  for (const k of ['booking','hours','contact']) assert.equal(misleading[k],'absent',k);
  assert.equal(page('<a href="/#here">Book now</a>').booking,'absent');
  assert.equal(page('<a href="/appointments">Appointments closed</a>').booking,'absent');
  assert.equal(page('<a href="mailto:missing@local">Contact</a>').contact,'absent');
  assert.equal(page('<a href="tel:+1(202)-555-0145;ext=23">Call</a>').contact,'html');
  assert.equal(page('<a href="mailto:care@orbit.example?subject=hello">Contact</a>').contact,'html');
  assert.equal(page('<a href="/apply">Online booking</a>').booking,'html');
  assert.equal(page('<a href="https://booking.naver.com/booking/5/bizes/37">예약하기</a>').booking,'html');
  assert.equal(page('<p>Open from 9am until noon</p>').hours,'html');
  assert.equal(page('<p>이용료는 30,000원입니다.</p>').price,'html');
});
test('a broken discovery file cannot be the sole corroboration of the brand name',()=>{
  const body={organization:{name:'Orbit',domain:'different.example'}};
  const d=report('<title>Orbit</title><p>14 Orbit Road</p>',{
    poppy:ok(JSON.stringify(body),'application/json'),
  });
  assert.equal(check(d,'poppy').status,'review');
  assert.equal(check(d,'name').status,'review');
});

test('editorial pages, order numbers and external /book slugs are not service facts',()=>{
  const facts=page('<p>Opening ceremony at 10:30. Order 123-4567-8901.</p>'+
    '<a href="https://facebook.com/book">Our profile</a>');
  for (const k of ['hours','contact','booking']) assert.equal(facts[k],'absent',k);
  assert.equal(page('주문 번호: 010-1111-2222').contact,'absent');
  assert.equal(page('전화: 02-123-4567').contact,'html');
  assert.equal(page('Call 202-555-0145').contact,'html');
  assert.equal(page('Opening hours: 10:30–18:00').hours,'html');
  assert.equal(page('<a href="https://external.example/slots">Book your visit</a>').booking,'html');
  assert.equal(page('<a href="/booking">날짜 선택</a>').booking,'html');
});
test('extensions keep standard per-bot rules visible without approving a merge',()=>{
  for (const line of ['Crawl-delay: 5','Host: orbit.example','Clean-param: ref','Content-Signal: search=yes,ai-train=no']) {
    const value='User-agent: *\n'+line+'\nAllow: /\nUser-agent: GPTBot\nDisallow: /';
    const r=report('Content',{robots:ok(value,'text/plain')});
    assert.equal(check(r,'robots').status,'review');
    assert.equal(r.policy.state,'review_extensions');
    assert.equal(r.policy.rules.find(b=>b.name==='GPTBot').access,'blocked');
    assert.equal(r.policy.rules.find(b=>b.name==='ChatGPT-User').access,'allowed');
    assert(!JSON.stringify(r).includes('ai-train=no'));
  }
  assert.equal(report('',{robots:ok('User-agent: *\nDeny: /','text/plain')}).policy.rules,null);
});
test('locale-only same-origin HTML redirect never enters reports, hops or drafts',async()=>{
  for (const suffix of ['?lang=ko','?locale=en-US','?locale=zh_TW']) {
    const requests=[];
    const raw=await collect(home,{lookup,read:async u=>{
      requests.push(u.href);
      if (u.pathname!=='/') return {status:302,location:suffix};
      return u.search ? ok('Content') : {status:302,location:suffix};
    }});
    assert.equal(raw.html.status,200);
    assert.equal(raw.robots.reason,'redirect_blocked');
    assert.equal(requests[1],home+suffix);
    assert(!JSON.stringify([raw,analyze(raw)]).includes(suffix));
  }
  for (const location of ['?lang=ko&token=private','?lang=alice','?lang=ko#secret','?locale=ko&lang=ko',
    '?lang=ko%20','https://www.orbit.example/?lang=ko','?key=ko','?lang=ko?token=private']) {
    const raw=await collect(home,{lookup,read:async()=>({status:307,location})});
    assert.equal(raw.html.reason,'redirect_blocked',location);
  }
});
test('one alternate public address only on transport failure within the original budget',async()=>{
  const ips=[firstIp,'93.184.216.35','2606:4700:4700::1111'];
  for (const mode of ['throw','timeout','503']) {
    const attempts=[];
    const r=await collect(home,{timeout:240,lookup:async()=>ips,read:async(u,ip)=>{
      if (u.pathname!=='/') return miss;
      attempts.push(ip);
      if (ip===ips[0]) {
        if (mode==='timeout') return new Promise(()=>{});
        if (mode==='503') return {status:503};
        throw Error('connect_failed');
      }
      return ok('Content');
    }});
    assert.equal(r.html.status,mode==='503'?503:200);
    assert.deepEqual(attempts,mode==='503'?[firstIp]:[firstIp,ips[2]]);
  }
});
test('CLI invalid URL feedback follows both Korean option spellings and echoes no submitted path',()=>{
  for (const args of [['--lang','ko'],['--lang=ko']]) {
    const r=cli('http://orbit.example/private',...args);
    assert.equal(r.status,1);
    assert.match(r.stderr,/공개 HTTPS/);
    assert.doesNotMatch(r.stderr,/orbit|private/);
  }
});
