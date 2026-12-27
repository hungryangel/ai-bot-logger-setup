// SPDX-License-Identifier: MIT
// Optional UI regression check. Starts its own temporary Chrome profile over a
// private debugging pipe. Only opens local fixtures. No extension or npm install.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {makeServer} from '../studio/server.mjs';
import {samplePages} from '../studio/sample.mjs';
import {initialize,openLogger} from '../../templates/node/logger.mjs';

const chrome=process.env.CHROME_PATH || (process.platform==='darwin' ?
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'google-chrome');
const output=resolve('.tmp/studio-browser');
mkdirSync(output,{recursive:true});
const tmp=mkdtempSync(resolve('.tmp/chrome-'));
const browser=spawn(chrome,[
  '--headless=new','--disable-background-networking','--disable-component-update',
  '--disable-extensions','--no-first-run','--no-default-browser-check','--disable-sync',
  '--user-data-dir='+tmp,'--remote-debugging-pipe','--renderer-process-limit=1','--disable-gpu','about:blank',
],{stdio:['ignore','ignore','ignore','pipe','pipe']});
const exit=once(browser,'close').catch(()=>{});
const pending=new Map(),messages=[],requests=new Set(),checks=[];
let session,buffer='',id=0;
const cancel=()=>{
  for (const {reject} of pending.values()) reject(Error('Chrome exited. Check CHROME_PATH.'));
  pending.clear();
};
browser.on('error',cancel);
browser.on('exit',cancel);
browser.stdio[3].on('error',cancel);
browser.stdio[4].setEncoding('utf8').on('data',v=>{
  buffer+=v;
  for(let p;(p=buffer.indexOf('\0'))>=0;) {
    const msg=JSON.parse(buffer.slice(0,p));buffer=buffer.slice(p+1);
    if (msg.id) {
      const promise=pending.get(msg.id);pending.delete(msg.id);
      if (!promise) continue;
      if (msg.error) promise.reject(Error(msg.error.message));
      else promise.resolve(msg.result);
    }
    if (msg.method==='Runtime.exceptionThrown') messages.push(msg.params.exceptionDetails.text);
    if (msg.method==='Log.entryAdded' && msg.params.entry.level==='error') messages.push(msg.params.entry.text.slice(0,140));
    if (msg.method==='Network.requestWillBeSent') requests.add(msg.params.request.url.split(/[?#]/)[0]);
  }
});
const cdp=(method,params={})=>new Promise((resolve,reject)=>{
  pending.set(++id,{resolve,reject});
  browser.stdio[3].write(JSON.stringify({method,params,sessionId:session,id})+'\0');
});
async function js(expression) {
  const {result,exceptionDetails}=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if (exceptionDetails) throw Error(exceptionDetails.text);
  return result.value;
}
async function until(expression) {
  for(let i=0;i<100;i++){
    if (await js(expression)) return;
    await delay(40);
  }
  throw Error('Timed out waiting for '+expression);
}
async function navigate(url,ready='!!document.querySelector("#version")?.textContent') {
  await cdp('Page.navigate',{url});
  await until('document.readyState==="complete" && '+ready);
}
const click=async selector=>{
  await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay(65);
};
async function screen(width,height,dark,lang) {
  await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
  await cdp('Emulation.setEmulatedMedia',{media:'screen',features:[
    {name:'prefers-color-scheme',value:dark?'dark':'light'},{name:'prefers-reduced-motion',value:'reduce'}]});
  if (lang && await js('document.documentElement.lang')!==lang) await click('#lang');
}
async function snapshot(name,audit=true) {
  await delay(100);
  const [width,content]=await js('[innerWidth,document.documentElement.scrollWidth]');
  const {data}=await cdp('Page.captureScreenshot',{format:'png'});
  writeFileSync(output+'/'+name+'.png',Buffer.from(data,'base64'));
  let violations=[];
  if (audit && process.env.AXE_PATH) {
    if (!await js('!!globalThis.axe')) await js(readFileSync(process.env.AXE_PATH,'utf8')+';true');
    violations=await js(`axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']},
      resultTypes:['violations']}).then(r=>r.violations.map(x=>[x.id,x.nodes.slice(0,3).map(n=>n.target)]))`);
  }
  checks.push({name,width,content,audited:!!(audit && process.env.AXE_PATH),violations});
  assert(content<=width,name+' overflows');
  if (violations.length) console.error(name,JSON.stringify(violations));
}
async function listen(server) {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port+'/';
}
let server,live,logger;
const deadline=setTimeout(()=>{browser.kill('SIGTERM');cancel();},300000);
try {
  const {targetInfos}=await cdp('Target.getTargets');
  session=(await cdp('Target.attachToTarget',{targetId:targetInfos.find(t=>t.type==='page').targetId,flatten:true})).sessionId;
  for(const m of ['Page','Log','Runtime','Network']) await cdp(m+'.enable');
  server=await makeServer({check:async urls=>samplePages().slice(0,urls.length)});
  const url=await listen(server);
  await screen(1280,900,false);
  await navigate(url+'#token=synthetic');
  assert.equal(await js('location.hash'),'');
  const sizes=[[1280,900,false,'en'],[390,844,true,'ko'],[390,844,false,'en'],[1280,900,true,'ko'],[320,690,true,'en']];
  for(const [width,height,dark,lang] of sizes) {
    const name=width+'-'+lang;
    await navigate(url);
    await screen(width,height,dark,lang);
    await snapshot(name+'-home');
    await click('#quick');await until('location.hash==="#check"');
    await until('document.activeElement.id==="url"');
    await click('nav [data-tab="briefing"]');
    assert.equal(await js('document.querySelector(".arc-summary strong").textContent'),'18');
    assert.equal(await js('document.querySelector(".match-copy strong").textContent'),'78%');
    await click('.arc-action');await snapshot(name+'-days');
    assert.equal(await js('document.querySelectorAll(".day-table tbody tr").length'),7);
    await click('#setup .quiet');
    await click('#alerts');await snapshot(name+'-tasks');
    await click('#setup .quiet');
    await click('.next-task button');
    await until('location.hash==="#check" && document.activeElement.id==="report"');
    await click('nav [data-tab="briefing"]');
    await click('.arc-card .tabs button:nth-child(2)');
    assert.equal(await js('document.querySelector(".arc-summary strong").textContent'),'4/8');
    await snapshot(name+'-checks');
    await click('[data-stat="ai_training"]');
    assert.equal(await js('document.querySelector(".arc-summary strong").textContent'),'14');
    await click('.swap');await snapshot(name+'-training');
    await click('.flow-card .arrow-link');
    assert.equal(await js('location.hash'),'#sources');
    await snapshot(name+'-sources');
    await js('document.querySelector("#install").focus()');
    await click('#install');await snapshot(name+'-install');
    for(const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until('!document.querySelector("dialog").open');
    assert.equal(await js('document.activeElement.id'),'install');
    await click('nav [data-tab="visits"]');await snapshot(name+'-visits');
    assert.equal(await js('document.querySelectorAll("#visits .sample").length'),3);
    assert.deepEqual(await js('Array.from(document.querySelectorAll("#visits .metric .amount"),n=>n.textContent)'),['18','7','14','7']);
    await click('nav [data-tab="check"]');
    await snapshot(name+'-check');
    await click('#compare');
    await js('document.querySelector("#url").value="orbit.example";document.querySelector("#url2").value="ai.orbit.example";true');
    await click('#run');await until('!document.querySelector("#report").hidden');
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".score .amount"),n=>n.firstChild.data)'),['4','8']);
    await js('document.querySelector("#report").scrollIntoView()');
    await snapshot(name+'-fixture-compare');
    await click('nav [data-tab="visits"]');await snapshot(name+'-unlinked');
    assert.equal(await js('document.querySelectorAll("#visits .sample,#visits .metric").length'),0);
    await click('nav [data-tab="briefing"]');await snapshot(name+'-diagnosed');
    assert.equal(await js('document.querySelectorAll(".day-table,.stat[aria-pressed],.match-copy").length'),0);
    await click('nav [data-tab="policy"]');await click('#policy .menu button:nth-child(2)');
    await snapshot(name+'-conflict');
    assert.equal(await js('document.querySelector(".policySide .primary").disabled'),true);
    await click('#policy .menu button:first-child');await snapshot(name+'-snippet');
    assert.equal(await js('document.querySelector(".policySide .primary").disabled'),false);
    assert.match(await js('document.querySelector("#policy pre").innerText'),/User-agent: GPTBot\nDisallow: \//);
    assert.doesNotMatch(await js('document.querySelector("#policy .policyGroup").innerText'),/sample 7|예시 7/);
    await js('const box=document.querySelector("#policy textarea");box.value="User-agent: GPTBot\\nAllow: /";box.dispatchEvent(new Event("input"));true');
    assert.equal(await js('document.querySelector(".policySide .primary").disabled'),true);
    if (width===390 && dark || width===1280 && !dark) {
      await js('document.querySelector("#policy details.existing").open=true');
      const fill=async value=>js('(()=>{const box=document.querySelector("#policy textarea");box.value='+JSON.stringify(value)+';box.dispatchEvent(new Event("input"));return box.maxLength})()');
      await fill('User-agent: *\nAllow: /\nCrawl-delay: 5');
      assert.equal(await js('document.querySelector(".policySide .primary").disabled'),true);
      assert.match(await js('document.querySelector(".policySide").textContent'),/확장 지시어|provider rules/);
      await snapshot(name+'-review-extensions');
      assert.equal(await fill('#'.repeat(262145)+'\nUser-agent: GPTBot\nAllow: /'),-1);
      assert.equal(await js('document.querySelector(".policySide .primary").disabled'),true);
      await fill('User-agent: *\nAllow: /');
      assert.equal(await js('document.querySelector(".policySide .primary").disabled'),false);
    }
  }
  await navigate(pathToFileURL(resolve('docs/demo/studio.html')).href);
  for (const [width,height,dark,lang] of [[1440,1100,false,'en'],[1440,1100,false,'ko'],
    [1280,920,false,'ko'],[1080,920,false,'en'],[1024,834,false,'ko'],[768,1024,true,'en'],
    [650,844,false,'ko'],[390,844,false,'ko'],[390,844,true,'en'],[320,690,false,'ko']]) {
    await screen(width,height,dark,lang);
    const prefix='offline-'+width+'-'+lang;
    await snapshot(prefix+'-home');
    await click('#guide');await snapshot(prefix+'-help');await click('#setup .quiet');
    await js('document.querySelector(".purpose-select").value="ai_index";document.querySelector(".purpose-select").dispatchEvent(new Event("change"));true');
    assert.equal(await js('document.querySelector(".arc-summary strong").textContent'),'7');
    // The second day has a measured zero and no label. The fourth has a partial
    // day with no reading. A solid zero and a dashed gap must be distinguishable.
    assert.deepEqual(await js(`[10,30,60].map(i=>{
      const mark=document.querySelectorAll('.arc-plot line')[i];
      return [mark.getAttribute('stroke-dasharray')!=='none',mark.getAttribute('stroke')];
    })`),[[false,'var(--water)'],[true,'var(--soft)'],[false,'var(--sand)']]);
    await js('document.querySelector(".daily-card").scrollIntoView({block:"center"})');
    await snapshot(prefix+'-index');
    await click('.daily-card .cap');
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".day-table tr td:first-of-type"),n=>n.textContent)'),['1','0','2','—','1','1','2']);
    await click('#setup .quiet');await click('[data-stat="ai_live"]');
    await js('window.scrollTo(0,0)');
  }
  await screen(390,844,true);
  await click('nav [data-tab="check"]');
  await click('#loadSample');await snapshot('offline');
  assert.equal(await js('document.querySelector("#url").disabled'),false);
  await click('#compare');
  await js('document.querySelector("#url").value="orbit.example";document.querySelector("#url2").value="ai.orbit.example";true');
  await click('#run');await snapshot('offline-command');
  assert.match(await js('document.querySelector("#setup pre").textContent'),/diagnose.mjs https:\/\/orbit.example\/ --compare https:\/\/ai.orbit.example\//);
  const dir=tmp+'/private-data';
  initialize(dir,'https://orbit.example/ai');
  logger=openLogger({dir});live=await makeServer({logger});
  const root=await listen(live);
  await navigate(root);
  await snapshot('live-before-connection');
  assert(!await js('document.body.innerText.includes("orbit.example")'));
  await click('nav [data-tab="visits"]');
  await until('!!document.querySelector("#visits input")');
  const token=JSON.parse(readFileSync(dir+'/config.json','utf8')).READ_API_TOKEN;
  await js('document.querySelector("#visits input").value='+JSON.stringify(token)+';true');
  await click('#visits form button');
  await until('!!document.querySelector("#visits .metric")');
  await snapshot('live-empty');
  assert(!await js('document.documentElement.innerHTML.includes('+JSON.stringify(token)+')||localStorage.length||sessionStorage.length'));
  assert(!await js('document.querySelector("#visits").innerText.includes("0 / 0")'));
  await click('nav [data-tab="briefing"]');
  await snapshot('live-no-counts');
  assert.equal(await js('[...document.querySelectorAll(".arc-plot line")].filter(x=>x.getAttribute("stroke-dasharray")==="none").length'),0);
  assert.equal(await js('document.querySelector(".arc-summary strong").textContent'),'—');
  await click('nav [data-tab="visits"]');
  await click('#visits .link');await click('#policy .menu button:first-child');
  assert.equal(await js('document.querySelector(".policySide .primary").disabled'),true);
  await snapshot('live-before-diagnosis');
  await click('nav [data-tab="visits"]');
  await click('#visits button.quiet');
  assert.equal(await js('document.querySelector("#visits input").value'),'');
  await navigate(pathToFileURL(resolve('docs/index.html')).href,'!!document.getElementById("langEn")');
  for (const [width,height,dark,lang] of sizes) {
    await screen(width,height,dark);
    await click(lang==='ko'?'#langKo':'#langEn');
    assert.equal(await js('document.documentElement.lang'),lang);
    await js('window.scrollTo(0,0)');
    for(const section of ['activity','sources','checks']) {
      await click('[aria-controls="'+section+'"]');
      assert(await js('!document.getElementById("'+section+'").hidden'));
      await snapshot('landing-'+width+'-'+lang+'-'+section);
    }
  }
  await click('#langEn');
  await js('document.getElementById("domain").scrollIntoView({block:"center"})');
  for(const s of ['https://example.org/ai','http://example.org/','https://example.org/?token=no','https://example.org/abc;sh','https://127.0.0.1/']) {
    await js('document.getElementById("domain").value='+JSON.stringify(s));
    await click('#wizardBtn');
    assert.equal(await js('document.getElementById("wizardCmd").textContent'),s.endsWith('/ai')?'node scripts/diagnose.mjs '+s:'');
  }
  await snapshot('prepare-command');
  const monitorUrl=pathToFileURL(resolve('docs/demo/bot-monitor.html')).href;
  await navigate(monitorUrl,'!!document.getElementById("heroVisits")?.textContent');
  for (const [width,height,dark,lang] of sizes) {
    await screen(width,height,dark);
    if (await js('document.documentElement.lang')!==lang) await click('#langBtn');
    assert.equal(await js('document.documentElement.lang'),lang);
    const tag='monitor-'+width+'-'+lang;
    await js('window.scrollTo(0,0)');
    await snapshot(tag);
    assert(await js('document.querySelector("#monitorArc b").textContent===document.querySelector("#heroVisits").textContent'));
    assert.equal(await js('document.querySelector(".arc-copy span").textContent'),await js('document.querySelector("#measureName").textContent'));
    assert.match(await js('document.querySelector(".arc-copy span").textContent'),/bot visits|봇 방문/);
    await click('.monitor-detail');
    await snapshot(tag+'-days');
    assert.equal(await js('document.querySelectorAll(".monitor-day").length'),7);
    await click('.monitor-day');
    await until('!!document.querySelector("#inspector[open] .daydetail")');
    await snapshot(tag+'-one-day');
    await click('#inspectClose');
    await click('#plotSwitch');
    await js('document.querySelector("#trendSection").scrollIntoView()');
    assert(await js('getComputedStyle(document.querySelector(".plot")).display!=="none"'));
    await snapshot(tag+'-line');
    await click('#plotSwitch');
    await click('#registryBtn');
    await snapshot(tag+'-directory');
    for(const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until('!document.querySelector("dialog").open');
    if(width>=1040){
      await click('[data-jump="verifySection"]');
      assert.equal(await js('document.activeElement.id'),'verifySection');
    }
    await click('.monitor-primary');
    assert(await js('document.querySelector("#proof").open'));
    await snapshot(tag+'-receipt');
    await js('document.querySelector("#proof").open=false');
    await click('[data-period="28"]');
    await click('[data-purpose="training"]');
    await js('document.querySelector("#sceneSelect").value="gap";document.querySelector("#sceneSelect").dispatchEvent(new Event("change"));window.scrollTo(0,0)');
    await snapshot(tag+'-gaps');
    await click('[data-purpose="ai_citation"]');
    await js('document.querySelector("#sceneSelect").value="quiet";document.querySelector("#sceneSelect").dispatchEvent(new Event("change"))');
    await snapshot(tag+'-quiet');
    await js('document.querySelector("#sceneSelect").value="pulse";document.querySelector("#sceneSelect").dispatchEvent(new Event("change"))');
    await click('[data-period="7"]');
  }
  await navigate(pathToFileURL(resolve('templates/mini-app/bot-monitor.html')).href,
    '!!document.getElementById("setupPanel") && !document.getElementById("setupPanel").hidden');
  for (const [width,height,dark,lang] of sizes) {
    await screen(width,height,dark);
    if (await js('document.documentElement.lang')!==lang) await click('#langBtn');
    assert.equal(await js('document.documentElement.lang'),lang);
    assert.equal(await js('document.querySelector("#rememberChk").checked'),false);
    assert(await js('document.querySelector("#heroPanel").hidden'));
    await snapshot('setup-'+width+'-'+lang);
    await click('#stepsCaption');await snapshot('setup-help-'+width+'-'+lang);
    await click('#stepsCaption');
  }
  await click('#sampleBtn');
  assert(!(await js('document.querySelector("#heroPanel").hidden')));
  assert(await js('!document.querySelector("#heroFlag").hidden'));
  await snapshot('explicit-sample');
  assert.deepEqual(checks.filter(x=>x.violations.length).map(x=>x.name),[]);
  assert([...requests].every(u=>u.startsWith(root)||u.startsWith(url)||u.startsWith('file:')||u.startsWith('data:')));
  assert.deepEqual(messages,[]);
  console.log('Studio Chrome OK · '+checks.length+' states · '+checks.filter(x=>x.audited).length+' automated accessibility scans');
} finally {
  clearTimeout(deadline);
  writeFileSync(output+'/result.json',JSON.stringify({checks,messages},null,2));
  for (const s of [server,live]) if(s) {s.closeAllConnections();s.close();}
  logger?.close();
  if (browser.exitCode===null && browser.pid) {
    session=undefined;
    cdp('Browser.close').catch(()=>{});
    const force=setTimeout(()=>browser.kill('SIGTERM'),2500);
    await exit;
    clearTimeout(force);
  }
  rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
