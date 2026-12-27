// SPDX-License-Identifier: MIT
// Inlined by scripts/studio/page.mjs with shared labels, policy and sample data.
import {label,title,actionFor} from '../../scripts/studio/words.mjs';
import {modes,actions,preview} from '../../scripts/studio/policy.mjs';

const $=id=>document.getElementById(id);
const offline=initial.mode==='offline';
const live=initial.mode==='live';
let lang=navigator.language?.startsWith('ko')?'ko':'en';
const tr=(en,ko)=>lang==='ko'?ko:en;
const text=(id,value)=>{$(id).textContent=value;};
const l=key=>label(key,lang);
const nameOf=key=>title(key,lang);
const el=(tag,cls='',...children)=>{
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  node.append(...children);
  return node;
};
const div=(cls,...children)=>el('div',cls,...children);
const p=(line,cls='')=>el('p',cls,line);
const badge=(line,cls='')=>el('span','badge '+cls,line);
const micro=line=>el('span','micro',line);
const button=(line,cls,fn)=>{
  const b=el('button',cls,line);
  b.type='button'; b.addEventListener('click',fn); return b;
};
const box=(...children)=>div('panel padded',...children);
const heading=(line,description)=>div('heading',el('h1','',line),p(description));
const section=(line,...children)=>box(el('h2','minor',line),...children);
const codeBlock=value=>{
  const node=el('pre','',value);
  node.tabIndex=0;
  return node;
};
let timer;
function copyButton(value,caption=tr('Copy','복사')) {
  const b=button(caption,'',async ()=>{
    try {
      await navigator.clipboard.writeText(typeof value==='function'?value():value);
      b.textContent=tr('Copied','복사됨');
      setTimeout(()=>{b.textContent=caption;},1800);
    } catch {
      const msg=tr('Select the text and copy it manually.','본문을 선택해 직접 복사하세요.');
      b.textContent=msg;
      clearTimeout(timer);timer=setTimeout(()=>{b.textContent=caption;},4500);
    }
  });
  return b;
}
function toggleGroup(items,selected,choose,desc) {
  const group=div('tabs');
  group.setAttribute('role','group');group.setAttribute('aria-label',desc);
  items.forEach(([key,name])=>{
    const b=button(name,'',()=>{
      for (const peer of group.children) peer.setAttribute('aria-pressed',String(b===peer));
      choose(key);
    });
    b.setAttribute('aria-pressed',String(key===selected));
    group.append(b);
  });
  return group;
}
const sampleLabel=()=>badge(tr('Sample','예시'),'sample');
let reports=initial.reports, sample=true, selected=0, visits=initial.visits;
let busy=false, generation=0;
let choices={}, existing='', policySite=0;
let connectedPolicy=false;
function resetPolicy() { choices={};existing='';policySite=0;connectedPolicy=false; }
const route=()=>['#check','#policy','#visits','#sources'].includes(location.hash)?location.hash.slice(1):'briefing';
let focusOnRoute=null;
function goto(key,focusId) {
  focusOnRoute=focusId ? {key,focusId}:null;
  if (location.hash==='#'+key) renderPage(true);
  else location.hash=key;
}
function renderHeader() {
  document.documentElement.lang=lang;
  text('skip',tr('Skip to content','본문으로 이동'));
  text('version',initial.version);
  configureNavigation();
  text('privacy',tr('No third-party analytics · Times in KST','외부 분석 도구 없음 · 한국 시간 기준'));
  $('nav').setAttribute('aria-label',tr('Workspace','도구'));
  text('prompt',tr('What can AI read on your site?','AI가 내 사이트에서 무엇을 읽을까요?'));
  text('subtitle',offline?tr('Offline demo. Prepare a local command or explore the sample. No URLs are sent.','오프라인 데모입니다. 주소를 전송하지 않고 진단 명령을 만들거나 예시를 살펴보세요.'):
    tr('Check the initial HTML and three public files. No tracking code or page scripts.','수집기 설치 없이 초기 HTML과 공개 파일 3개를 확인합니다. 대상 페이지의 스크립트는 실행하지 않습니다.'));
  $('url').setAttribute('aria-label',tr('Public HTTPS page','공개 HTTPS 페이지'));
  $('url2').setAttribute('aria-label',tr('Comparison page','비교할 페이지'));
  $('url').placeholder='https://example.com';
  text('compare',$('other').hidden?tr('+ Compare another page','+ 다른 페이지 비교'):tr('Remove comparison','비교 해제'));
  text('loadSample',tr('Explore sample','예시 보기'));
  text('run',offline?tr('Get command','명령 만들기'):busy?tr('Checking…','진단 중…'):tr('Run check','진단 시작'));
}
function showSetup() {
  const dialog=$('setup');
  const title=el('h2','',tr('Start on your machine','내 컴퓨터에서 시작하기'));title.id='setupTitle';
  const close=button(tr('Close','닫기'),'quiet',()=>dialog.close());
  const body=div('');
  function codeFor(key) {
    const node=key==='node';
    const block=node?'node scripts/serve.mjs':'docker build -t bot-logger .\ndocker run --rm -p 127.0.0.1:8787:8787 bot-logger';
    body.replaceChildren(p(node?tr('Open the extracted project folder with Node.js 24. No npm install.','압축을 푼 프로젝트 폴더에서 Node.js 24로 실행하세요. npm 설치는 필요 없습니다.'):
      tr('Use the project root. Publish only to the loopback interface.','프로젝트 루트에서 실행하고 로컬 주소로만 연결하세요.')),
      codeBlock(block),div('actions',copyButton(block)),p(tr('Open http://127.0.0.1:8787. Visits are samples until you connect a collector.','http://127.0.0.1:8787 에서 확인하세요. 수집기를 연결하기 전에는 방문 기록이 예시입니다.')));
    const liveCmd=node?'node scripts/serve.mjs init https://site.example/ai\nnode scripts/serve.mjs --live':
      'docker run --rm -v logger-data:/data bot-logger init https://site.example/ai\ndocker run --name logger --rm -v logger-data:/data -p 127.0.0.1:8787:8787 bot-logger --live';
    body.append(el('h3','',tr('Connect a real site','실측으로 전환')),p(tr('Stop the sample server. Replace the example URL with your own public landing. Keep the generated .bot-logger folder private.','예시 서버를 멈추고 주소를 공개 안내 페이지로 바꾸세요. 생성되는 .bot-logger 폴더는 비공개로 유지하세요.')),
      codeBlock(liveCmd),p(tr('In another terminal, test the receiver. This does not record a visit.','다른 터미널에서 수신기를 확인하세요. 이 명령은 방문을 기록하지 않습니다.')),
      codeBlock((node?'':'docker exec logger ')+'node scripts/serve.mjs verify'),
      p(tr('Connect the response handler in templates/node/README.md to start collecting.','templates/node/README.md에 따라 사이트 응답을 연동해야 실제 기록이 생깁니다.')),
      p(tr('Referral tracking is a separate opt-in. Enable only on public pages with consent.','추천 유입은 별도 선택 기능입니다. 동의받은 공개 페이지에서만 켜세요.')));
  }
  dialog.replaceChildren(div('spread',title,close),toggleGroup([['node','Node.js'],['docker','Docker']],'node',codeFor,tr('Runtime','실행 환경')),body);
  codeFor('node');dialog.showModal();
}

function scoreBlock(r,i) {
  const score=r.score;
  const segments=div('segments');segments.setAttribute('aria-hidden','true');
  for (let j=0;j<score.total;j++) segments.append(el('i',j<score.found?'yes':j<score.found+score.unknown?'unmeasured':''));
  const prefix=reports.length===2?(i?tr('After','비교'):tr('Before','기존')):tr('Checked','진단 대상');
  const amount=div('amount',score.unknown?'—':String(score.found),el('small','','/ '+score.total));
  const src=div('sources');
  for (const [key,rsc] of Object.entries(r.resources)) {
    const part=el('span','',key==='html'?'HTML':key,' ',el('b','',rsc.status?String(rsc.status):'—'));
    if (rsc.reason) part.append(' ',l(rsc.reason));
    src.append(part);
  }
  return div('score',div('spread',micro(prefix),el('span','domain',r.host+(r.path==='/'?'':r.path))),
    div('spread',amount,micro(score.unknown?l('unknown'):tr('Core checks','기본 항목'))),segments,src);
}
function openPolicy(i) {
  if (policySite!==i || connectedPolicy) resetPolicy();
  policySite=i;goto('policy');
}
function fixes() {
  const panel=div('panel padded');
  const area=div('');
  function show(i) {
    selected=i;updateChrome();
    const r=reports[i];
    area.replaceChildren();
    const issues=r.checks.filter(c=>c.core && c.status!=='found');
    if (issues.some(c=>c.status==='unknown')) {
      area.append(p(tr('The page could not be measured. Check access and the response status before editing content.','페이지를 측정하지 못했습니다. 콘텐츠를 고치기 전에 접근과 응답 상태를 확인하세요.'),'issue'));
    } else if (!issues.length) {
      area.append(p(tr('All eight core signals were present. Check crawler permissions and monitor real requests next.','기본 단서 8개가 모두 보입니다. 다음은 접근 규칙과 실제 요청을 확인하세요.')));
    } else {
      issues.slice(0,3).forEach((c,n)=>area.append(div('fix',el('span','dot',String(n+1)),div('',el('strong','',nameOf(c.key)),p(actionFor(c,lang))))));
    }
    const blocked=r.policy.rules?.filter(b=>b.access!=='allowed');
    if (blocked?.length) area.append(p(tr('Restricted by robots.txt','robots.txt 접근 제한')+' · '+blocked.map(b=>b.name).join(', '),'issue'));
    area.append(button(tr('Check crawler rules','크롤러 접근 규칙 보기'),'link',()=>openPolicy(i)));
    const draftSlot=div('');
    const change=key=>{
      const draft=r.drafts[key];
      draftSlot.replaceChildren(codeBlock(draft),div('actions',copyButton(draft,tr('Copy draft','초안 복사'))));
    };
    const files=el('details','existing',el('summary','',tr('Review file drafts','파일 초안 검토')),
      p(tr('Replace placeholders. Check every statement and existing file before publishing.','자리표시자를 바꾸고 사실관계와 기존 파일을 확인한 뒤 게시하세요.')),
      toggleGroup([['llms','llms.txt'],['poppy','poppy.json']],'llms',change,tr('Draft','초안')),draftSlot);
    change('llms');
    area.append(files);
  }
  panel.append(el('h3','',tr('What to check first','먼저 살펴볼 항목')));
  if (reports.length>1) panel.append(toggleGroup(reports.map((r,i)=>[i,r.host+(reports[0].host===reports[1].host?r.path:'')]),selected,show,tr('Choose a site','사이트 선택')));
  else panel.append(p(reports[0].host,'micro'));
  show(selected);
  return div('stack',panelWith(panel,area),div('callout',el('h3','',tr('See who actually visits','실제로 찾아온 봇 보기')),
    p(tr('A readable page is only a starting point. Inspect bot requests and referral marks separately.','진단과 실제 방문은 다릅니다. 봇 요청과 추천 유입 근거를 따로 확인하세요.')),
    button(live?tr('View visits','방문 기록 보기'):scopeNow().data?tr('Explore sample visits','예시 방문 기록 보기'):tr('Set up locally','설치 안내'),'primary',live || scopeNow().data?()=>goto('visits'):showSetup)));
}
function panelWith(node,...children) {node.append(...children);return node;}
function renderReport() {
  const root=$('report');
  const intro=div('pair',el('h2','',reports.length===2?tr('Page comparison','페이지 비교'):tr('Site report','진단 결과')),
    sample?sampleLabel():badge(tr('HTTP check','HTTP 진단'),'active'));
  const note=tr('Static evidence only. No prediction of citations or traffic.','정적 단서로 인용 여부나 유입량을 예측하지 않습니다.');
  const matrix=div('matrix');
  const single=reports.length===1?' single':'';
  let lane;
  for (const item of reports[0].checks) {
    if (lane!==item.lane) {
      lane=item.lane;
      matrix.append(div('matrixRow lane'+single,el('span','',nameOf(lane)),...reports.map((_,i)=>micro(single?tr('Result','결과'):i?tr('After','비교'):tr('Before','기존')))));
    }
    const row=el('summary','matrixRow'+single,el('span','rowTitle',nameOf(item.key)+(item.core?' *':'')));
    for (const r of reports) {
      const c=r.checks.find(x=>x.key===item.key);
      const b=badge(l(c.evidence),c.status);
      b.setAttribute('aria-label',l(c.status)+' · '+l(c.evidence));
      row.append(b);
    }
    const unavailable=reports.every(r=>r.checks.find(c=>c.key===item.key)?.status==='unknown');
    matrix.append(el('details','',row,p(unavailable?actionFor(item,lang):actionFor({...item,status:'review'},lang))));
  }
  const summary=div('panel',div('scores',...reports.map(scoreBlock)),matrix,p(tr(
    '* Eight core checks for service businesses. Other checks depend on your market. Name checks compare declarations on the page, not a global directory.',
    '* 서비스업 기준 기본 8항목입니다. 나머지는 업종과 지역에 맞춰 보세요. 유사명 검사는 사이트 표기만 대조하며 외부 업체를 검색하지 않습니다.'),'padNote'));
  root.replaceChildren(div('spread reportTitle',intro,p(note,'micro')),div('layout',summary,fixes()));
}

async function runCheck(event) {
  event.preventDefault();
  if (busy) return;
  const urls=[$('url').value.trim()];
  if (!$('other').hidden) urls.push($('url2').value.trim());
  if (urls.some(raw=>/[\x00-\x20\x7f\\?#@]/.test(raw))) {
    text('notice',l('invalid_address'));return;
  }
  if (offline) {
    const command=localCommand(urls,lang);
    if (!command) {
      text('notice',tr('Use a public HTTPS domain and a simple path. No credentials, ports, parameters or fragments.',
        '공개 HTTPS 도메인과 단순 경로를 사용하세요. 계정 정보·포트·쿼리·해시는 제외해 주세요.'));
      return;
    }
    text('notice','');
    briefDialog(tr('Run locally','로컬에서 실행'),p(tr('From the project folder with Node.js 24. This demo only prepares the command.',
      '프로젝트 폴더에서 Node.js 24로 실행하세요. 이 데모는 명령만 준비합니다.')),codeBlock(command),copyButton(command),
      button(tr('Setup guide','설치 안내'),'link',()=>{$('setup').close();showSetup();}));
    return;
  }
  const token=++generation;
  busy=true;$('check').setAttribute('aria-busy','true');$('run').disabled=true;
  $('report').hidden=true;$('report').replaceChildren();explicitDemo=false;
  // Clear previous site decisions even when this run fails.
  reports=initial.reports;sample=true;selected=0;resetPolicy();
  text('notice',tr('Reading public responses…','공개 응답을 읽고 있습니다…'));
  renderHeader();updateChrome();
  try {
    const response=await fetch('/api/diagnose',{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',
      headers:{'content-type':'application/json','x-diagnosis':'1'},body:JSON.stringify({urls}),signal:AbortSignal.timeout(11500)});
    const result=await response.json();
    if (generation!==token) return;
    if (!response.ok) {
      text('notice',response.status===429?tr('Busy. Try again in a minute.','잠시 후 다시 시도하세요.'):l(result.error));
      return;
    }
    reports=result.reports;sample=false;selected=0;resetPolicy();
    text('notice','');renderReport();$('report').hidden=false;
    renderPage();
    if (route()==='check') $('report').focus();
  } catch {
    if (generation===token) text('notice',tr('No report received. Check the server and retry.','보고서를 받지 못했습니다. 서버를 확인한 뒤 다시 시도하세요.'));
  } finally {
    busy=false;$('check').removeAttribute('aria-busy');$('run').disabled=false;renderHeader();
  }
}
function renderVisits() {
  const root=$('visits');
  const head=heading(tr('What reached the site?','사이트에 어떤 요청이 도착했나요?'),
    tr('Compare crawler claims with network checks. Referral evidence is stored separately.','봇이 밝힌 이름과 공식 대역 확인 결과를 대조하세요. 추천 유입 근거는 따로 저장합니다.'));
  root.replaceChildren(head);
  if (!live && !scopeNow().data) {
    root.append(box(unconnected(null)));return;
  }
  if (!visits) {
    const token=el('input');token.type='password';token.required=true;token.autocomplete='off';token.spellcheck=false;
    const submit=el('button','primary',tr('Read report','기록 조회'));
    const msg=p('','notice');msg.setAttribute('role','status');
    const form=el('form','login panel padded',el('h2','',tr('Private local report','비공개 로컬 보고서')),
      p(tr('Use READ_API_TOKEN from your local configuration. Cleared after each request.','로컬 설정의 READ_API_TOKEN을 사용하세요. 요청 후 입력값은 삭제됩니다.')),
      el('label','',tr('Read token','조회 토큰'),token),submit,msg);
    form.addEventListener('submit',async e=>{
      e.preventDefault();const secret=token.value;token.value='';submit.disabled=true;
      try {
        const r=await fetch('/api/overview',{cache:'no-store',credentials:'omit',redirect:'error',
          headers:{authorization:'Bearer '+secret},signal:AbortSignal.timeout(6500)});
        if (!r.ok) throw Error();
        const data=await r.json();
        if (data.sample!==false || !data.tiers) throw Error();
        visits=data;resetPolicy();
        if (sample) {$('report').hidden=true;explicitDemo=false;$('report').replaceChildren();}
        renderPage();
      } catch {msg.textContent=tr('Unable to read. Check the token and the receiver.','조회할 수 없습니다. 토큰과 수신기를 확인하세요.');}
      finally {submit.disabled=false;}
    });
    root.append(form);return;
  }
  const v=visits;
  const header=div('pair',v.sample?sampleLabel():badge(tr('Local data','로컬 기록'),'active'),
    el('strong','',v.site),micro(v.window.start+' – '+v.window.end+' · KST'));
  if (!v.sample) header.append(button(tr('Clear report','조회 내용 지우기'),'quiet',()=>{visits=null;resetPolicy();renderPage();}));
  const byBot=div('botlist');
  const grid=div('purposeGrid');
  let claims=0;
  for (const id of ['ai_live','ai_index','ai_training','search_engine']) {
    const tier=v.tiers[id];
    const entries=Object.entries(tier.by_bot_status);
    if (entries.length) claims++;
    const meter=el('progress','verifiedShare');
    meter.setAttribute('aria-label',tr('Share in official range','공식 대역 일치 비중')+' · '+l(id));
    meter.max=tier.total||1;
    meter.value=tier.verified_bot;
    meter.hidden=!tier.total;
    grid.append(div('metric',el('h2','',l(id)),div('amount',tier.total?String(tier.total):v.confirmed_zero?'0':'—'),meter,
      p(tier.total?tr('Official range','공식 대역')+' '+tier.verified_bot+' / '+tier.total:tr('No observed claims','관측한 주장 없음'),'micro')));
    if (entries.length) byBot.append(el('h3','lane',l(id)));
    for (const [bot,b] of entries.sort((a,b)=>b[1].claimed-a[1].claimed)) {
      const def=initial.catalog.find(x=>x.id===bot);
      const statuses={verified_bot:tr('In range','대역 일치'),unverified:tr('Outside range','대역 밖'),
        spoofed_bot:tr('Conflicting identity','신원 다름'),not_checked:tr('Not checked','미확인'),
        not_verifiable:tr('No supported check','검증 수단 없음')};
      byBot.append(div('tokenRow',div('',el('strong','',def?.name||bot),micro(tr('Claims ','주장 ')+b.claimed+(def?.assumed?tr(' · inferred purpose',' · 추정 목적'):''))),
        p(Object.keys(statuses).filter(k=>b[k]).map(k=>statuses[k]+' '+b[k]).join(' · '),'micro')));
    }
  }
  const summary=box(header,grid,p(tr('Counts are observed requests by purpose. A dash means no confirmed count.','목적별 관측 요청 수입니다. — 는 확정된 수치가 없다는 뜻입니다.'),'padNote'),
    div('spread',el('h2','minor',tr('Identity checks','신원 확인')),button(tr('Edit policy','정책 설정'),'link',()=>{
      const match=reports.findIndex(r=>r.host===v.site);
      if (match>=0 && sample===v.sample) return openPolicy(match);
      if (!v.sample) {resetPolicy();connectedPolicy=true;}
      goto('policy');
    })),
    claims?byBot:p(tr('No claims observed yet. Check your collector.','관측한 봇 요청이 없습니다. 수집기 연결을 확인하세요.')));
  const coverage=section(tr('Collection coverage','수집 범위'),
    p(tr('Closed days','마감 확정')+' '+v.coverage.complete+' / '+v.coverage.target),
    p(tr('The current day is open. A closure needs the site’s own evidence and complete heartbeat slots.','오늘은 집계 중입니다. 마감에는 해당 사이트의 수신 증거와 모든 생존 기록이 필요합니다.')),
    p(tr('Feed state','피드 상태')+' · '+v.feed,'micro'));
  const referrals=referralLedger(v,'h2');
  if (v.sample) coverage.firstChild.append(' ',sampleLabel());
  root.append(div('layout',summary,div('stack',referrals,coverage,button(tr('Connect your site','내 사이트 연결 안내'),'dark',showSetup))));
}

function referralLedger(v,level) {
  const ref=v.referral;
  const referrals=box(el(level,'',tr('Referral evidence','추천 유입 근거')),p(ref.day+' · KST','micro'));
  if (ref.rows) {
    const kinds={
      offered:tr('Link offer attempt','링크 발급 시도'),arrival:tr('Shared link opened','공유 링크 도착'),
      arrival_referrer:tr('Link + referrer','링크 + 출처'),arrival_utm_claim:tr('Link + campaign','링크 + 캠페인'),
      arrival_both:tr('Link + both marks','링크 + 두 표식'),both:tr('Referrer + campaign','출처 + 캠페인'),
      referrer:tr('Referrer','출처 헤더'),utm_claim:tr('Campaign claim','캠페인 주장')};
    for (const row of ref.rows) referrals.append(div('visitDetail',div('spread',el('strong','',kinds[row.kind]),el('strong','',String(row.n))),
      micro([row.source,row.slot,row.hint==='none'?'none':tr('Header cue: ','헤더 단서 · ')+row.hint].filter(x=>x!=='none').join(' · '))));
  } else referrals.append(p(({disabled:tr('Off. Enable only with permission.','꺼짐. 동의 후에만 켜세요.'),
    unavailable:tr('Could not read the ledger.','유입 장부를 조회할 수 없습니다.'),
    no_evidence:tr('No recorded evidence today.','오늘 기록된 근거가 없습니다.')})[ref.status]));
  referrals.append(p(tr('Unmarked Direct stays unidentified. Anyone can reshare a link. These are requests, not unique people or conversions.','표식 없는 직접 유입은 미식별입니다. 링크는 공유될 수 있습니다. 요청 건수만 알 수 있고 사람 수나 전환은 알 수 없습니다.'),'padNote'));
  if (v.sample) {
    referrals.firstChild.append(' ',sampleLabel());
  }
  return referrals;
}

function renderPolicy() {
  const root=$('policy');
  const head=heading(tr('Choose crawler access','크롤러 접근 정책'),
    tr('Write a robots.txt snippet by purpose or by bot. Nothing is published automatically.','목적별 또는 봇별로 robots.txt 조각을 만드세요. 자동으로 게시하지 않습니다.'));
  const panel=div('panel');
  const output=codeBlock('');
  const feedback=div('');
  feedback.setAttribute('role','status');
  const copy=copyButton(()=>output.textContent,tr('Copy snippet','정책 복사'));copy.className='primary';
  const current=el('textarea');current.rows=5;current.spellcheck=false;current.value=existing;
  current.placeholder='User-agent: *\nDisallow: /private/';
  current.setAttribute('aria-label',tr('Current robots.txt','기존 robots.txt'));
  const currentPanel=el('details','existing',el('summary','',tr('Check an existing file','기존 파일과 충돌 검사')),
    p(tr('Paste the entire current file. Checked only in this tab.','기존 파일 전체를 붙여 넣으세요. 이 탭 안에서만 검사합니다.')),current);
  currentPanel.open=!!existing;
  const bound=visits && !visits.sample && (connectedPolicy || (sample && !explicitDemo));
  const unbound=!bound && $('report').hidden;
  const isExample=sample && !bound && !unbound;
  const file=bound || unbound ? {host:bound?visits.site:tr('Unlinked','미연결'),path:'/',policy:{rules:null},resources:{robots:{status:null}}} : reports[policySite];
  const baseline=file.policy;
  const options=[];
  function update() {
    for (const {select,bots} of options) {
      const set=new Set(bots.map(b=>choices[b.name]||'keep'));
      select.value=set.size===1?[...set][0]:'mixed';
      select.classList.toggle('changed',select.value!=='keep');
    }
    let result;
    try { result=preview(initial.catalog,choices,existing,file.path); }
    catch {
      feedback.replaceChildren(p(tr('Check file size and URL.','파일 크기와 주소를 확인하세요.'),'issue'));
      output.textContent='';copy.disabled=true;jump.hidden=false;jump.textContent=tr('Check input','입력 확인');return;
    }
    const issues=result.warnings.slice();
    if (!isExample) {
      if (!existing.trim() && !baseline.rules && file.resources.robots.status!==404 && file.resources.robots.status!==410) {
        issues.push({code:'unavailable'});
      }
      if (baseline.state==='review_extensions' && !issues.some(w=>w.code==='review_extensions')) {
        issues.push({code:'review_extensions'});
      }
      for (const {name,explicit} of baseline.rules||[]) {
        if (choices[name] && choices[name]!=='keep' && !issues.some(w=>w.bot===name)) {
          if (explicit) issues.push({code:'existing_group',bot:name});
          else if (baseline.wildcardRestricted && choices[name]==='allow') issues.push({code:'wildcard_loss',bot:name});
        }
      }
    }
    const safe=result.ok && !issues.length;
    copy.disabled=!safe;
    output.textContent=result.snippet||tr('Choose an action to preview the file.','허용·차단할 봇을 선택하세요.');
    feedback.replaceChildren();
    jump.hidden=!result.checks.length;
    jump.textContent=safe?tr('View snippet','정책 보기'):tr('Check conflicts','충돌 확인');
    if (!result.checks.length) {
      if (existing.trim()) feedback.append(issues.length?p(l(issues[0].code),'issue'):
        p(tr('Basic syntax checked. Select a policy to compare.','기본 문법 확인. 비교할 정책을 골라 주세요.'),'micro'));
      return;
    }
    if (safe) {
      feedback.append(badge(tr('Checked','검사 통과')+' · '+result.checks.length,'found'),
        p(existing.trim()?tr('Checked against the pasted file.','붙여 넣은 파일과 대조했습니다.'):
          tr('Snippet check only. Review the complete file before merging.','조각 기준 검사입니다. 병합 전에 전체 파일을 검토하세요.'),'micro'));
    } else {
      feedback.append(p(tr('Review conflicts before copying.','충돌을 확인한 뒤 복사하세요.'),'issue'));
      const list=el('ul');
      for (const w of issues.slice(0,6)) list.append(el('li','',[w.bot,w.code==='unavailable'?
        tr('Current policy unknown. Paste the existing file.','현재 정책 미확인. 기존 파일을 붙여 넣으세요.'):l(w.code),w.line?'L'+w.line:null].filter(Boolean).join(' · ')));
      feedback.append(list);
    }
  }
  function selector(bots,desc) {
    const select=el('select');
    select.setAttribute('aria-label',desc);
    for (const action of [...actions,'mixed']) {
      const o=el('option','',l(action));o.value=action;o.disabled=action==='mixed';select.append(o);
    }
    select.addEventListener('change',()=>{
      for (const bot of bots) choices[bot.name]=select.value;
      update();
    });
    options.push({select,bots});return select;
  }
  function preset(mode) {
    choices={};
    if (mode==='training') for (const b of initial.catalog) if (b.tier==='ai_training') choices[b.name]='block';
    if (mode==='search') for (const b of initial.catalog) if (['ai_live','ai_index'].includes(b.tier)) choices[b.name]='allow';
    update();
  }
  const menu=div('menu',button(tr('Block training only','학습용만 차단'),'',()=>preset('training')),
    button(tr('Allow AI search & assistants','AI 검색·비서 허용'),'',()=>preset('search')),
    button(tr('Reset','초기화'),'quiet',()=>preset('reset')));
  const jump=button('','policyJump dark',()=>{previewBody.focus();previewBody.scrollIntoView({block:'start'});});
  jump.hidden=true;
  const previewBody=section(tr('Policy preview','정책 미리보기'),p(tr('Presets replace this selection. Keep your sitemaps and other rules.','빠른 선택은 현재 선택을 바꿉니다. 기존 사이트맵과 나머지 규칙을 유지하세요.')),
    currentPanel,feedback,div('preview',output),copy);
  previewBody.tabIndex=-1;
  current.addEventListener('input',()=>{existing=current.value;update();});
  const strip=div('pair',unbound?badge(tr('Draft','초안')):isExample?sampleLabel():badge(bound?tr('Local site','로컬 사이트'):tr('Checked site','진단 사이트'),'active'),micro(file.host+file.path));
  if (baseline.state==='review_extensions') strip.append(micro(l('review_extensions')));
  if (bound || unbound) strip.append(micro(tr('Check your URL or paste the full existing file before copying.','주소 진단 또는 기존 파일 전체 붙여넣기 후 복사하세요.')));
  if (!bound && !unbound && reports.length>1) strip.append(button(tr('Switch page','페이지 변경'),'quiet',()=>{
    policySite=1-policySite;existing='';choices={};renderPolicy();updateChrome();
  }));
  for (const mode of modes) {
    const bots=initial.catalog.filter(b=>b.tier===mode);
    if (!bots.length) continue;
    const group=el('details','policyGroup',el('summary','',l(mode)+' · '+bots.length));
    group.open=['ai_training','ai_live'].includes(mode);
    group.append(div('tokenRow group',el('strong','',tr('Entire group','그룹 전체')),selector(bots,l(mode))));
    for (const bot of bots) {
      const count=visits?.tiers[mode]?.by_bot[bot.id];
      const rule=baseline.rules?.find(b=>b.name===bot.name);
      const info=[rule?l(rule.access):l('unknown')];
      if (count && visits.sample===isExample && visits.site===file.host) info.push((visits.sample?tr('sample','예시'):visits.site)+' '+count);
      if (bot.assumed) info.push(tr('assumed purpose','목적 추정'));
      if (bot.kind==='token') info.push(tr('never a visit','방문 봇 아님'));
      group.append(div('tokenRow',div('',el('strong','',bot.name),micro(info.join(' · '))),selector([bot],bot.name)));
    }
    panel.append(group);
  }
  const note=p(tr('Rules express a preference, not access control. User-triggered fetches may ignore robots.txt. Google-Extended is a separate control token.','robots.txt는 접근 제어가 아닙니다. 사용자가 요청한 읽기에는 적용되지 않을 수 있습니다. Google-Extended는 별도 정책 토큰입니다.'),'micro');
  const side=div('stack policySide',previewBody,note);
  root.replaceChildren(head,strip,menu,div('layout policyLayout',side,jump,panel));
  update();
}

function renderPage(focus=false) {
  const key=route();
  for (const a of $('nav').children) {
    const visible=a.dataset.tab===key;
    if (visible) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
    $(a.dataset.tab).hidden=!visible;
  }
  document.title='AI Bot Logger · '+$('nav').querySelector('[aria-current]').textContent;
  updateChrome();
  if (key!=='briefing') $('briefing').replaceChildren();
  if (key!=='sources') $('sources').replaceChildren();
  if (key!=='visits') $('visits').replaceChildren();
  if (key!=='policy') $('policy').replaceChildren();
  if (key==='check' && !$('report').hidden) renderReport();
  if (key==='briefing') renderBriefing();
  if (key==='sources') renderSources();
  if (key==='visits') renderVisits();
  if (key==='policy') renderPolicy();
  if (focus) {
    window.scrollTo(0,0);
    const target=focusOnRoute?.key===key && $(focusOnRoute.focusId);
    focusOnRoute=null;
    if (target && !target.hidden) target.focus();
    else $('main').focus({preventScroll:true});
  }
}
function stripSecrets() {
  if (location.search || !['','#briefing','#check','#visits','#policy','#sources','#main'].includes(location.hash)) {
    try { history.replaceState(null,'',location.pathname); }
    catch { location.hash=''; }
  }
}
stripSecrets();
$('report').hidden=live;
$('quick').addEventListener('click',()=>goto('check','url'));
$('alerts').addEventListener('click',reviewActions);
$('guide').addEventListener('click',showHelp);
$('install').addEventListener('click',showSetup);
$('lang').addEventListener('click',()=>{
  lang=lang==='ko'?'en':'ko';renderHeader();renderPage();
});
$('compare').addEventListener('click',()=>{
  $('other').hidden=!$('other').hidden;$('url2').required=!$('other').hidden;
  $('compare').setAttribute('aria-expanded',String(!$('other').hidden));
  if (!$('other').hidden) $('url2').focus();
  renderHeader();
});
$('loadSample').addEventListener('click',()=>{
  generation++;text('notice','');reports=initial.reports;sample=true;selected=0;resetPolicy();
  explicitDemo=true;$('report').hidden=false;renderPage();$('report').focus();
});
$('diagnose').addEventListener('submit',runCheck);
window.addEventListener('pagehide',()=>{
  if (live) {
    visits=null;resetPolicy();$('setup').close();
    for (const id of ['visits','briefing','policy','context','coverage','sources','setup']) $(id).replaceChildren();
  }
});
window.addEventListener('pageshow',event=>{if(event.persisted && live) renderPage();});
window.addEventListener('hashchange',()=>{stripSecrets();if (location.hash!=='#main') renderPage(true);});
renderHeader();renderPage();
