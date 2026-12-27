// SPDX-License-Identifier: MIT
// Studio's briefing and the visit detail view use the same read-only snapshot.
// Keep evidence types and scopes separate. A page is not a site-wide counter.
export function briefingScope(report, isDemo, snapshot) {
  if (!report) return {report:null, data:snapshot, demo:snapshot?.sample === true};
  const same = snapshot?.site === report.host && snapshot.sample === isDemo;
  return {report, data:same ? snapshot : null, demo:isDemo};
}

export function timelineDays(data, tier) {
  return (data?.days || []).map(({date,status,counts})=>{
    const count=counts?.[tier];
    const observed=Number.isSafeInteger(count) && count>0;
    const value=observed || (count===0 && status==='complete') ? count : null;
    const state=status==='complete' && value!==null?'closed':
      status==='partial_missing'?'partial':
      status==='not_closed' && (observed || date===data.window?.end && data.window?.includes_open_day)?'open':'missing';
    return {date,value,state};
  });
}

export function checkedShare(tier) {
  const total=tier?.total, verified=tier?.verified_bot;
  if (!Number.isSafeInteger(total) || total<=0 || !Number.isSafeInteger(verified) || verified<0 || verified>total) return null;
  if (verified===0 && (tier.not_checked||0)+(tier.not_verifiable||0)>=total) return null;
  const percent=100*verified/total;
  return {verified,total,percent:percent>0 && percent<1?'<1%':percent>99 && percent<100?'>99%':Math.round(percent)+'%',
    dots:Math.round(percent)};
}

// Offline pages never submit a URL. Build a copyable command from a small,
// cross-shell-safe alphabet. The server separately validates every fetch.
export function localCommand(urls, language) {
  const targets=urls.map(input=>{
    if (!input || input.length>1800 || /[\s\\?#@%]/u.test(input) ||
        /(^\/|\/\.{1,2}(\/|$))/.test(input) || input.replace(/^https:\/\//i,'').includes(':')) return null;
    try {
      const u=new URL(/^https:\/\//i.test(input) ? input : 'https://'+input);
      if (u.protocol!=='https:' || u.port || u.username || u.password ||
          !/^(?:[a-z\d][a-z\d-]*\.)+[a-z][a-z\d-]*$/i.test(u.hostname) ||
          !/^\/[a-z\d._~/-]*$/i.test(u.pathname)) return null;
      return u.href;
    } catch {return null;}
  });
  if (targets.length<1 || targets.length>2 || targets.some(u=>!u)) return null;
  return 'node scripts/diagnose.mjs '+targets.join(' --compare ')+' --lang '+(language==='ko'?'ko':'en');
}

const bIcons={
  briefing:'M3 10 12 2l9 8v9.5A1.5 1.5 0 0 1 19.5 21h-15A1.5 1.5 0 0 1 3 19.5Z M9 21v-7h6v7',
  check:'M20.2 8A9 9 0 1 1 16 4M17 11a5 5 0 1 1-4-4M12 12 21 3m-4 0h4v4',
  visits:'M3.5 14h3L10 5l4 14 3-9 2 4h2.5 M5 3h-2v4m16-4h2v4M5 21H3v-4m16 4h2v-4',
  sources:'M8 7h10m-4-4 4 4-4 4M4 7a6 6 0 0 0 6 6h6a4 4 0 0 1 0 8h-3M3 17h4v4H3z',
  policy:'M12 2 3.8 5.5V11c0 5.8 4.3 9.3 8.2 11 3.9-1.7 8.2-5.2 8.2-11V5.5ZM8.4 11.8l2.4 2.4 4.9-5',
  help:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM9 9a3 3 0 1 1 4.5 2.6A3 3 0 0 0 12 14m0 3h.01',
  install:'M3 5h7m4 0h7M3 12h3m4 0h11M3 19h11m4 0h3M10 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0m8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  right:'M4 12h16m-6-6 6 6-6 6',
  next:'m9 6 6 6-6 6',
  bell:'M5.5 10a6.5 6.5 0 1 1 13 0c0 4 1.3 5.5 2.2 7H3.3c.9-1.5 2.2-3 2.2-7ZM10 20a2.6 2.6 0 0 0 4 0M12 2V1',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2.2 5.3 5.5 5.5',
  clock:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 6v6l4 2',
  ai_live:'M4 7.5h16a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5ZM12 7.5v-5M10 2.5h4M8 12v3m8-3v3M1 12v3m22-3v3',
  ai_index:'M4 4h11v2M4 4v16h8M7 8h4m-4 4h2m-2 4h2m11.5-3a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0Zm-1.2 3.2 3 3',
  ai_training:'M20 5.5C20 10 4 10 4 5.5S20 1 20 5.5Zm-16 0v13c0 4.5 16 4.5 16 0v-13M4 12c0 4.5 16 4.5 16 0',
  search_engine:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  calendar:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18m-14 4h2m3 0h2m3 0h.1M7 17h2m3 0h2',
  ok:'m5 12 4 4 10-10',
  close:'M6 6l12 12M18 6 6 18',
};
function sv(tag,attrs={},...contents) {
  const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [k,v] of Object.entries(attrs)) n.setAttribute(k,String(v));
  n.append(...contents);return n;
}
function drawing(width,height,cls) {
  return sv('svg',{viewBox:'0 0 '+width+' '+height,'aria-hidden':'true',focusable:'false',class:cls});
}
function ico(key,size=21) {
  const n=drawing(24,24,'bi');
  n.setAttribute('width',size);n.setAttribute('height',size);
  n.append(sv('path',{d:bIcons[key],fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':1.7}));
  return n;
}
const slab=(key)=>el('span','tile-icon',ico(key));
const arrowLink=(labelText,fn)=>panelWith(button(labelText,'arrow-link',fn),ico('next',17));
function ring(value,total,caption,segments=false) {
  const svg=drawing(64,64,'ring');
  const ratio=total?value/total:0;
  const circle=(cls,portion)=>sv('circle',{cx:32,cy:32,r:27,pathLength:100,fill:'none',class:cls,'stroke-width':6.4,
    'stroke-dasharray':portion+' '+(100-portion),transform:'rotate(-90 32 32)'});
  svg.append(circle('track',100),circle('portion',100*ratio));
  if (segments && total) {
    for (let i=0;i<total;i++) svg.append(sv('path',{d:'M32 0v10',stroke:'var(--paper)','stroke-width':3,transform:'rotate('+(360*i/total)+' 32 32)'}));
  }
  return el('span','dial',svg,el('strong','',caption));
}

let briefMode='activity', selectedTier='ai_live', flowMode='policy', explicitDemo=false;
const tierKeys=['ai_live','ai_index','ai_training','search_engine'];
const cleanNumber=n=>Number.isSafeInteger(n)?n.toLocaleString(lang==='ko'?'ko-KR':'en-US'):'—';
function scopeNow() {
  const report=sample && (!explicitDemo && live || $('report').hidden) ? null : reports[selected];
  return briefingScope(report,sample,(!report || live && explicitDemo) && visits?.sample ? null : visits);
}
const statusName=state=>({
  closed:tr('Closed','마감'),open:tr('Open','집계 중'),
  missing:tr('Unmeasured','미측정'),partial:tr('Partial','일부 누락'),
})[state];
function briefDialog(name,...nodes) {
  const modal=$('setup');
  const titleNode=el('h2','',name);titleNode.id='setupTitle';
  const close=button(tr('Close','닫기'),'quiet',()=>modal.close());
  modal.replaceChildren(div('spread',titleNode,close),...nodes);
  modal.showModal();
}
function reviewSite() {
  goto('check',scopeNow().report && !$('report').hidden?'report':'url');
}

function siteActions({report:r,data:v}) {
  const todo=[];
  const add=(icon,name,number,detail,run)=>todo.push({icon,name,number,detail,run});
  if (!r) add('check',tr('Check a public page','공개 페이지 진단'),'',
    tr('Inspect the initial HTML and public files.','초기 HTML과 공개 파일을 확인하세요.'),reviewSite);
  else {
    const missing=r.checks.filter(c=>c.core && c.status!=='found');
    if (missing.length) add('check',r.score.unknown?tr('Recheck access','접근 상태 재확인'):tr('Review core signals','기본 단서 검토'),
      String(missing.length),missing.slice(0,3).map(c=>nameOf(c.key)).join(' · ')+(missing.length>3?' …':''),reviewSite);
    const blocked=r.policy.rules?.filter(x=>x.access!=='allowed');
    if (!blocked || blocked.length) add('policy',blocked?tr('Review restrictions','제한 규칙 검토'):tr('Check robots.txt','robots.txt 확인'),
      blocked?String(blocked.length):'—',blocked?blocked.map(b=>b.name).join(', '):l('unknown'),()=>openPolicy(selected));
  }
  if (!v) add('visits',live?tr('Read local report','로컬 기록 조회'):tr('Connect a collector','수신기 연결'),'',
    tr('No matching visit data.','이 사이트에 연결된 방문 기록이 없습니다.'),live?()=>goto('visits'):showSetup);
  else {
    const c=v.coverage;
    if (c.complete<c.target) add('calendar',tr('Check coverage','수집 범위 확인'),c.complete+'/'+c.target,
      tr('Closed days, excluding today.','오늘을 제외한 마감 일수입니다.'),()=>showDays(v));
    if (v.referral.status==='unavailable') add('sources',tr('Review referrals','유입 설정 확인'),'—',
      tr('Referral data unavailable.','유입 장부를 조회할 수 없습니다.'),()=>goto('sources'));
  }
  return todo;
}
function reviewActions() {
  const items=siteActions(scopeNow());
  const list=div('todo-list');
  for (const item of items) list.append(taskButton(item,true));
  if (!items.length) list.append(p(tr('No pending checks for this view.','이 화면에서 추가로 확인할 항목이 없습니다.')));
  briefDialog(tr('Decide today','오늘 할 일'),list);
}
function taskButton(item,full=false) {
  const b=button(slab(item.icon),'todo-line',()=>{
    if (full) $('setup').close();
    item.run();
  });
  b.append(div('todo-text',el('strong','',item.name),full?p(item.detail):''),el('span','todo-num',item.number),ico('next',16));
  return b;
}
function decideToday(scope) {
  const tasks=siteActions(scope), first=tasks[0], score=scope.report?.score;
  const h=div('plate-title',el('h2','',tr('Decide today','오늘 할 일')),arrowLink(tr('See all','모두 보기'),reviewActions));
  const gauge=score && !score.unknown && first?.icon==='check'?ring(score.total-score.found,score.total,(score.total-score.found)+'/'+score.total):slab(first?.icon||'ok');
  const titleText=first?.name || tr('No pending checks','남은 점검 항목 없음');
  const detail=first?.detail || tr('Review the latest evidence.','최근 근거를 확인하세요.');
  const headline=score && !score.unknown && first?.icon==='check'?tr('Signals to review','확인할 단서'):titleText;
  const actionName=first ? first.icon==='check' && score ? tr('Review the site report','사이트 진단 결과 보기'):titleText : tr('Open site report','사이트 진단 열기');
  const primary=div('next-task',div('task-top',gauge,div('todo-text',el('strong','',headline),p(detail))),
    panelWith(button(actionName,'primary',first?.run||reviewSite),ico('right',17)));
  const panel=div('plate tasks',h,primary);
  tasks.slice(1,3).forEach(item=>panel.append(taskButton(item)));
  if (tasks.length<2) panel.append(p(tr('Use the links below each chart for details.','차트 아래 링크에서 근거를 확인하세요.'),'task-note'));
  return panel;
}

const shortDate=iso=>iso.slice(5).replace('-','/');
function showDays(data) {
  const table=el('table','day-table');
  table.append(el('thead','',el('tr','',...[tr('Day','날짜'),tr('Requests','요청'),tr('Status','상태')]
    .map(name=>el('th','',name)))));
  const body=el('tbody');
  for (const day of timelineDays(data,selectedTier)) {
    const row=el('tr','',el('th','',day.date),el('td','',cleanNumber(day.value)),el('td','',statusName(day.state)));
    body.append(row);
  }
  table.append(body);
  briefDialog(l(selectedTier),div('pair',data.sample?sampleLabel():badge(tr('Local','로컬')),micro(data.site+' · KST')),table,
    p(tr('An open or partial day only shows observed requests. A dash means no measurement. Only a closed day can show zero.',
      '미마감·일부 누락일에는 관측한 요청만 표시합니다. —는 미측정이며, 마감일에만 0건으로 표시합니다.')));
}
function chartFrame(cls,description) {
  const n=div(cls);
  n.setAttribute('role','img');n.setAttribute('aria-label',description);return n;
}
function sceneGradient(id,start,end) {
  return sv('defs',{},sv('linearGradient',{id,x1:'0%',y1:'0%',x2:'0%',y2:'100%'},
    sv('stop',{offset:0,'stop-color':start}),sv('stop',{offset:1,'stop-color':end})));
}
function checkGroups(report) {
  return ['identity','actions','regional','manifests','access'].map((key,i)=>{
    const lane=report.checks.filter(c=>c.lane===key);
    const caption=[tr('Identity','신원'),tr('Actions','행동 단서'),tr('Local','지역'),tr('AI files','AI 파일'),tr('Access','접근')][i];
    const found=lane.filter(c=>c.status==='found').length;
    const missing=!lane.length || lane.some(c=>c.status==='unknown');
    return {caption,line:missing?'—':found+'/'+lane.length,
      state:missing?'missing':lane.some(c=>c.status==='review')?'review':found<lane.length?'partial':'closed',
      value:missing?null:found,peak:lane.length};
  });
}
function activityGroups(data) {
  const days=timelineDays(data,selectedTier);
  const peak=Math.max(1,...days.flatMap(d=>d.value===null?[]:[d.value]));
  return days.map(d=>({caption:shortDate(d.date),state:d.state,value:d.value,peak,
    line:cleanNumber(d.value)+' · '+statusName(d.state)}));
}
// A missing value can also occur on an open or partial day. Preserve the
// distinction even on bands without a visible date label and in forced colors.
export function arcBand({state,value,peak}) {
  if (value===null || state==='missing') {
    return {height:10,dash:'0.5 9',shade:'var(--soft)',flag:'var(--soft)'};
  }
  const warm=state==='partial' || state==='open';
  const review=state==='review';
  const shade=review?'var(--red)':warm?'var(--sand)':'var(--water)';
  const flag=review?'var(--red)':warm?'var(--amber)':'var(--ocean)';
  return {height:14+35*value/Math.max(1,peak),dash:'none',shade,flag};
}
// One band per day or per check category. The marks within a band are
// repeated strokes of that single measurement, never hourly interpolation.
function arcPlot(groups) {
  const graph=drawing(750,307,'arc-plot');
  graph.setAttribute('viewBox','0 -13 750 320');
  const point=(u,depth)=>{
    const rad=Math.PI*u;
    return {x:+(375-(237+depth)*Math.cos(rad)).toFixed(2),y:+(272-(170+depth)*Math.sin(rad)).toFixed(2)};
  };
  graph.append(sceneGradient('arcWash','var(--wash)','var(--plate)'),
    sv('path',{d:'M146 272a229 162 0 0 1 458 0Z',fill:'url(#arcWash)'}),
    sv('path',{d:'M66 273H684',stroke:'var(--edge)','stroke-width':1.5}));
  const bands=groups.length;
  const lines=Math.round(70/bands);
  const labels=bands===7?[0,2,3,4,6]:[0,1,2,3,4];
  const tags=[];
  for (const [i,item] of groups.entries()) {
    const {flag,shade,height,dash}=arcBand(item);
    const index=labels.indexOf(i);
    const marker=Math.max(0,Math.min(lines-1,Math.round((lines-1)*[.32,.2,.5,.8,.68][index])));
    for (let n=0;n<lines;n++) {
      const t=(i+(n+.55)/(lines+.1))/bands;
      const start=point(t,0), finish=point(t,height);
      const mark=n===marker && index!==-1;
      graph.append(sv('line',{x1:start.x,y1:start.y,x2:finish.x,y2:finish.y,stroke:mark?flag:shade,
        'stroke-width':5.7,'stroke-linecap':'round','stroke-dasharray':dash}));
      if (mark) {
        const tip=point(t,height+8);
        const side=index===2?'middle':index<2?'end':'start';
        const x=tip.x+(side==='middle'?0:side==='end'?-12:12);
        const y=tip.y-([1,2,3].includes(index)?(index===2?35:28):3);
        const limit=index===0||index===4?' outer':'';
        tags.push(sv('circle',{cx:tip.x,cy:tip.y,r:6.8,fill:flag,stroke:'var(--plate)','stroke-width':2.5}),
          sv('text',{x,y,'text-anchor':side,class:'arc-tag'+limit},item.caption),
          sv('text',{x,y:y+18,'text-anchor':side,class:'arc-tag secondary '+item.state+limit},item.line));
      }
    }
  }
  graph.append(...tags);
  for (const [x,caption] of [[138,groups[0].caption],[612,groups.at(-1).caption]]) {
    graph.append(sv('text',{x,y:296,'text-anchor':'middle',class:'arc-base'},caption));
  }
  return graph;
}

function activityArc(scope) {
  const {report:r,data:v}=scope;
  const canChart=!!v?.days?.length;
  const activity=canChart && (briefMode==='activity' || !r);
  const titleLine=activity?tr('Last 7 days','최근 7일'):tr('Site readiness','사이트 진단');
  const head=div('plate-title',el('h2','',titleLine));
  if (canChart && r) {
    head.append(toggleGroup([['activity',tr('Activity','방문')],['checks',tr('Site check','진단')]],activity?'activity':'checks',key=>{
      briefMode=key;refreshBriefing('.arc-card button[aria-pressed=true]');
    },tr('Chart view','차트 보기')));
  } else if (r || canChart) head.append(micro(activity?l(selectedTier):r.host));
  const plate=div('plate arc-card',head);
  if (!activity && !r) {
    plate.append(blankSlate('check',tr('Check your first page','사이트 주소로 시작하세요'),
      tr('Read the initial HTML or open your private visit report.','초기 HTML을 진단하거나 로컬 방문 기록을 조회하세요.'),
      tr('Check a site','사이트 진단'),reviewSite));
    return plate;
  }
  const groups=activity?activityGroups(v):checkGroups(r);
  const tier=v?.tiers[selectedTier];
  const amount=activity?cleanNumber(tier.total || (v.confirmed_zero?0:null)):
    r.score.unknown?'—':r.score.found+'/'+r.score.total;
  const name=activity?({ai_live:tr('Live AI reads','실시간 AI 읽기'),ai_training:tr('Training requests','학습 요청'),ai_index:tr('AI index requests','AI 색인 요청'),search_engine:tr('Search requests','검색 요청')})[selectedTier]:tr('Core signals','기본 단서');
  const label=activity?tr('Daily detail','날짜별 보기'):tr('View checks','진단 결과');
  const summary=div('arc-summary',el('strong','',amount),el('span','',name),
    panelWith(button(label,'arc-action',activity?()=>showDays(v):reviewSite),ico('next',15)));
  const graph=chartFrame('arc-chart',name+' · '+groups.map(d=>d.caption+' '+d.line).join(', '));
  graph.append(arcPlot(groups));
  plate.append(div('arc-stage',graph,summary));
  return plate;
}

function blankSlate(icon,titleText,detail,caption,fn) {
  return div('blank-slate',slab(icon),el('strong','',titleText),p(detail),arrowLink(caption,fn));
}
function cardTitle(name,detail,tag) {
  return div('card-title',div('plate-title',el('h2','',name),tag||''),p(detail));
}
function unconnected(v) {
  const inspect=live && !visits;
  return blankSlate('visits',tr('No linked data','연결된 기록 없음'),
    v?tr('No requests to chart.','그래프로 표시할 요청이 없습니다.'):tr('Connect this site to see activity.','이 사이트를 연결하면 방문이 표시됩니다.'),
    inspect?tr('Read report','기록 조회'):tr('Set up','설치 안내'),inspect?()=>goto('visits'):showSetup);
}

function policyPaths(report) {
  const rules=report?.policy.rules;
  if (!rules?.length) return [];
  return initial.catalog.filter(b=>b.tier==='ai_index').map(bot=>{
    const rule=rules.find(x=>x.name===bot.name);
    return {name:bot.name.replace(/^Google-CloudVertexBot$/,'CloudVertex'),state:rule?.access||'unknown'};
  });
}
const sourceName=src=>({chatgpt:'ChatGPT',perplexity:'Perplexity',claude:'Claude',gemini:'Gemini',llms:'llms.txt',poppy:'Poppy',none:'—'}[src]||src);
function referralPaths(v) {
  const rows=v?.referral?.rows||[];
  // A referral can carry multiple marks. Only the mutually exclusive plain
  // referrer rows are shown here. The detailed ledger shows mixed kinds too.
  return rows.filter(x=>x.kind==='referrer').sort((a,b)=>b.n-a.n).slice(0,6).map(x=>({
    name:sourceName(x.source),state:'referrer',count:x.n,
  }));
}

function flowPlot(rows,referrals) {
  const keyNames={allowed:tr('Allow','허용'),blocked:tr('Block','차단'),mixed:tr('Mixed','혼합'),unknown:tr('Unknown','미확인'),referrer:tr('Header','헤더')};
  const distinct=Array.from(new Set(rows.map(row=>row.state)));
  const graph=drawing(344,170,'flow-plot');
  const center=218;
  const lane=key=>85+(distinct.indexOf(key)-(distinct.length-1)/2)*57;
  const peak=Math.max(1,...rows.map(q=>q.count||1));
  for (const [i,row] of rows.entries()) {
    const y=85+(i-(rows.length-1)/2)*(rows.length>4?27:40);
    const shade=row.state==='blocked'?'var(--red)':['var(--water)','var(--ocean)','var(--tide)'][i%3];
    graph.append(sv('path',{d:`M99 ${y} C150 ${y} 169 ${lane(row.state)} ${center} ${lane(row.state)}`,fill:'none',stroke:shade,'stroke-opacity':.87,
      'stroke-width':referrals?4+10*row.count/peak:7,'stroke-linecap':'round'}),
      sv('rect',{x:0,y:y-10,width:108,height:20,rx:10,fill:row.state==='blocked'?'var(--pink)':'var(--mist-bg)'}),
      sv('text',{x:54,y:y+4,'text-anchor':'middle',class:'flow-name '+row.state},row.name.replace(/-SearchBot$/,' Search')+(referrals?'  '+row.count:'')));
  }
  for (const key of distinct) {
    const y=lane(key);
    const count=rows.filter(x=>x.state===key).length;
    const ink=key==='blocked'?'var(--red)':['unknown','mixed'].includes(key)?'var(--warn)':'var(--ocean)';
    const symbol=referrals?bIcons.right:key==='blocked'?bIcons.close:['unknown','mixed'].includes(key)?bIcons.help:bIcons.ok;
    graph.append(sv('path',{d:'M218 '+y+'h51',class:'connector',fill:'none','stroke-dasharray':'3 4'}),
      sv('circle',{cx:270,cy:y,r:4.4,fill:'var(--plate)',stroke:ink,'stroke-width':1.8}),
      sv('text',{x:281,y:y+4,class:'flow-tag '+key},keyNames[key]+(referrals?'':' '+count)),
      sv('circle',{cx:center,cy:y,r:26,fill:ink,'fill-opacity':.10}),
      sv('circle',{cx:center,cy:y,r:18,fill:ink,stroke:'var(--paper)','stroke-width':3}),
      sv('path',{d:symbol,transform:'translate(206 '+(y-12)+')',stroke:'#fff','stroke-width':2.2,
        'stroke-linecap':'round','stroke-linejoin':'round',fill:'none'}));
  }
  const wrap=chartFrame('flow-frame',rows.map(x=>x.name+' '+keyNames[x.state]+(referrals?' '+x.count:'')).join(', '));
  wrap.append(graph);return wrap;
}
function flowCard(scope) {
  const {report:r,data:v}=scope;
  const ref=!!v && (flowMode==='referrals' || !r);
  const paths=ref?referralPaths(v):policyPaths(r);
  const h=cardTitle(ref?tr('Referral paths','추천 경로'):tr('Crawler access','크롤러 접근'),
    ref?tr('Referrer only · ','출처 헤더 단독 · ')+(v?.referral.day||'—'):tr('AI index bots · robots.txt','AI 색인 봇 · robots.txt'),
    r && v?button(panelWith(el('span','',ref?tr('Referrals','유입'):tr('Policy','정책')),ico('next',14)),'swap',()=>{
      flowMode=ref?'policy':'referrals';refreshBriefing('.swap');
    }):'');
  const swap=h.querySelector('.swap');
  if (swap) swap.setAttribute('aria-label',ref?tr('Referrals · Show policy','유입 · 정책으로 전환'):tr('Policy · Show referrals','정책 · 유입으로 전환'));
  const card=div('plate bento flow-card',h);
  const action=ref?()=>goto('sources'):r?()=>openPolicy(selected):reviewSite;
  const caption=ref?tr('Inspect referrals','유입 근거 보기'):r?tr('Review policy','정책 검토하기'):tr('Run a check','사이트 진단');
  if (!paths.length) card.append(blankSlate(ref?'sources':'policy',ref?tr('No referrer-only rows','출처 헤더 단독 기록 없음'):tr('Rules unmeasured','규칙 미측정'),
    ref?tr('Check the ledger for other marks or missing data.','전체 장부에서 다른 표식과 수집 상태를 확인하세요.'):tr('Check this page before choosing rules.','페이지를 진단해 규칙을 확인하세요.'),caption,action));
  else card.append(flowPlot(paths,ref),arrowLink(caption,action));
  return card;
}


function percentPlot(share) {
  // Nearest 100 hex-grid points to the centre. One dot per percentage point,
  // never one per visitor. Sort the unmatched remainder into the centre.
  const grid=[];
  for (let y=-6;y<=6;y++) for (let x=-6;x<=6;x++) {
    const dx=x+(Math.abs(y)%2)/2,dy=y*Math.sqrt(3)/2;
    grid.push({dx,dy,d:Math.hypot(dx,dy)});
  }
  grid.sort((a,b)=>a.d-b.d);
  const chart=drawing(180,169,'dot-plot');
  grid.slice(0,100).forEach(({dx,dy,d},i)=>{
    const verified=i>=100-share.dots;
    chart.append(sv('circle',{cx:90+14.6*dx,cy:84.5+14.6*dy,r:verified?3.6:3.95,
      fill:verified?'var(--water)':'var(--amber)','fill-opacity':verified ? .90-.088*d : .95-.055*d}));
  });
  return chart;
}
function matchCard(v) {
  const tier=v?.tiers[selectedTier], share=checkedShare(tier);
  const card=div('plate bento match-card',cardTitle(tr('Network match','공식 대역 일치'),l(selectedTier),
    el('span','stamp',tr('IP check','IP 확인'))));
  if (!share) {
    card.append(v?blankSlate('policy',tier?.total===0 && v.confirmed_zero?tr('Closed with zero','마감 0건'):tr('No measured ratio','비율 미측정'),
      tier?.total?tr('No network checks were available.','대역 검증 결과가 없습니다.'):tr('A match rate needs observed requests.','관측한 요청이 있어야 비율을 계산합니다.'),tr('Inspect visits','방문 보기'),()=>goto('visits')):unconnected(v));
    return card;
  }
  const ratio=cleanNumber(share.verified)+' / '+cleanNumber(share.total);
  const result=div('match-copy',el('strong','',share.percent),el('b','',ratio),p(tr('in official ranges','공식 대역 내 요청')));
  result.append(div('dot-key',el('i',''),el('span','',tr(cleanNumber(share.total-share.verified)+' others','기타 '+cleanNumber(share.total-share.verified)+'건'))));
  const graph=chartFrame('dot-frame',l(selectedTier)+' · '+ratio+' '+tr('in official ranges','공식 대역 일치')+' · '+share.percent);
  graph.append(percentPlot(share),result);
  card.append(graph,arrowLink(tr('Inspect identities','신원 근거 보기'),()=>goto('visits')));
  return card;
}
function changeTier(key,focusTarget) {
  selectedTier=key;briefMode='activity';refreshBriefing(focusTarget);
}
function volumeCard(v) {
  const days=timelineDays(v,selectedTier);
  const select=el('select','purpose-select');
  select.setAttribute('aria-label',tr('Purpose for briefing charts','브리핑 차트 목적'));
  for (const key of tierKeys) {
    const opt=el('option','',l(key));opt.value=key;opt.selected=key===selectedTier;
    select.append(opt);
  }
  select.addEventListener('change',()=>changeTier(select.value,'.purpose-select'));
  const card=div('plate bento daily-card',cardTitle(tr('Daily requests','일별 요청'),v?tr('Observed · KST','관측값 · 한국 시간'):tr('By purpose','목적별'),days.length?select:''));
  if (!days.length) {card.append(unconnected(v));return card;}
  const active=days.at(-1), max=Math.max(1,...days.map(x=>x.value||0));
  const readout=div('readout');
  const bars=div('capsule-bars');
  const describe=day=>shortDate(day.date)+' · '+statusName(day.state)+' · '+cleanNumber(day.value);
  const note=day=>{readout.textContent=describe(day);};
  note(active);
  for (const day of days) {
    const h=day.value?Math.max(1.5,day.value/max*103):0;
    const ink=day.state==='closed'?'Ink':'Warm';
    const svg=drawing(28,110,'cap-svg');
    if (day===days[0]) svg.append(sceneGradient('capInk','var(--water)','var(--ocean)'),sceneGradient('capWarm','var(--sand)','var(--amber)'));
    svg.append(sv('rect',{x:4,y:2,width:20,height:106,rx:10,class:'base-cap '+day.state}));
    if (h) svg.append(sv('rect',{x:4,y:108-h,width:20,height:h,rx:Math.min(10,h/2),fill:'url(#cap'+ink+')'}));
    else svg.append(sv('text',{x:14,y:99,'text-anchor':'middle',class:'cap-void'},day.value===null?'—':'0'));
    const bar=button(svg,'cap',()=>showDays(v));
    bar.append(el('span','',day.date.slice(-2)));bar.setAttribute('aria-label',describe(day));
    bar.addEventListener('focus',()=>note(day));bar.addEventListener('mouseenter',()=>note(day));
    bar.addEventListener('blur',()=>note(active));bar.addEventListener('mouseleave',()=>note(active));
    bars.append(bar);
  }
  card.append(div('capsule-frame',readout,bars),arrowLink(tr('Review all days','전체 날짜 확인'),()=>showDays(v)));
  return card;
}

function kpi(scope,key) {
  const tier=scope.data?.tiers[key];
  const n=cleanNumber(tier?.total || (scope.data?.confirmed_zero?0:null));
  const hint=tier?.total?checkedShare(tier)?cleanNumber(tier.verified_bot)+tr(' matched','건 일치'):tr('No checks','미검증'):
    tier?tr('No claims','관측 없음'):tr('Not linked','미연결');
  const contents=div('stat-copy',el('span','',l(key)),el('strong','',n+tr(tier?.total===1?' request':' requests','건')));
  if (!tier) return div('plate stat',slab(key),contents,el('span','stat-aside',hint));
  const node=button(slab(key),'plate stat',()=>changeTier(key,'[data-stat='+key+']'));
  node.dataset.stat=key;node.setAttribute('aria-pressed',String(selectedTier===key && briefMode==='activity'));
  node.append(contents,el('span','stat-aside',hint));return node;
}

function renderBriefing() {
  const scope=scopeNow();
  const board=div('board',activityArc(scope),decideToday(scope),flowCard(scope),matchCard(scope.data),volumeCard(scope.data),
    ...tierKeys.slice(0,3).map(key=>kpi(scope,key)));
  $('briefing').replaceChildren(board);
}
function refreshBriefing(target) {
  renderBriefing();
  if (target) $('briefing').querySelector(target)?.focus({preventScroll:true});
}

function updateChrome() {
  const key=route();
  const scope=scopeNow();
  const v=key==='visits' && live?visits:scope.data;
  const paired=['visits','sources'].includes(key)?null:
    key==='policy' && scope.report && !connectedPolicy?reports[policySite]:scope.report;
  const isSample=key==='visits' || key==='sources'?!!v?.sample:scope.demo;
  const tasks=siteActions(scope);
  const caption=key==='briefing'?tr('Morning briefing','오늘의 브리핑'):'AI Bot Logger';
  const date=v?.window.end?new Intl.DateTimeFormat(lang==='ko'?'ko-KR':'en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
    .format(new Date(v.window.end+'T00:00:00Z')):'';
  const state=isSample?sampleLabel():badge(v?tr('Local data','로컬 기록'):paired?tr('HTTP check','HTTP 진단'):tr('Not linked','미연결'),v?'active':'');
  const subline=[date,paired?.host||v?.site].filter(Boolean).join(' · ');
  const titleNode=el(key==='briefing'?'h1':'strong','mast-title',caption);
  $('context').replaceChildren(div('title-line',titleNode,state),subline?p(subline):'');
  $('alerts').replaceChildren(ico('bell'),tasks.length?el('span','alert-count',String(tasks.length)):'');
  $('alerts').setAttribute('aria-label',tr('Briefing actions','브리핑 할 일')+' · '+tasks.length);
  $('coverage').replaceChildren(v?ring(v.coverage.complete,v.coverage.target,v.coverage.complete+'/'+v.coverage.target,true):ico('calendar'),
    el('span','',v?tr('Closed days','마감 일수'):tr('Connect','연결')));
  $('coverage').setAttribute('aria-label',v?tr('Closed days','마감 일수')+' '+v.coverage.complete+'/'+v.coverage.target+(v.sample?tr(' · sample',' · 예시'):''):tr('Connect','연결'));
  $('coverage').onclick=v?()=>showDays(v):live?()=>goto('visits'):showSetup;
}
function configureNavigation() {
  const names={briefing:tr('Home','홈'),check:tr('Site check','진단'),visits:tr('Visits','방문'),sources:tr('Referrals','추천 유입'),policy:tr('Policy','봇 정책')};
  for (const a of $('nav').children) a.replaceChildren(ico(a.dataset.tab,23),el('span','',names[a.dataset.tab]));
  $('guide').replaceChildren(ico('help',22),el('span','',tr('Help','도움말')));
  $('install').replaceChildren(ico('install',22),el('span','',tr('Set up','설치 안내')));
  for (const id of ['install','guide']) $(id).setAttribute('aria-label',$(id).textContent);
  $('quick').replaceChildren(ico('search',19),el('span','',tr('Check a site','사이트 진단')));
  $('lang').replaceChildren(ico('globe',18),el('span','',tr('한국어','English')));
  $('lang').lang=tr('ko','en');
}
function showHelp() {
  briefDialog(tr('Reading the briefing','브리핑 읽는 법'),
    el('h3','',tr('Activity','방문')),
    p(tr('Each band covers a day in Korea time. Longer marks mean more observed requests for the selected purpose. Select a purpose below the charts or open the daily table.',
      '아크 한 구간은 한국 시간 하루입니다. 긴 눈금은 선택한 목적의 요청이 많았다는 뜻입니다. 아래에서 목적을 바꾸거나 일별 표를 열어 보세요.')),
    p(tr('Amber bars show open or partial days. A dotted arc or a dash means no measurement. Only a closed day can show zero. IP matches give the share of claims within official ranges. They cannot confirm citations.',
      '주황색 막대는 미마감·일부 누락일입니다. 아크의 점선과 —는 미측정이며, 마감일에만 0건으로 표시합니다. 대역 일치는 관측한 요청 중 공식 IP의 비중이며 인용 여부는 알 수 없습니다.')),
    el('h3','',tr('Site check','사이트 진단')),
    p(tr('The inner number counts eight core checks. The arc groups all checks, including optional ones. A rule describes the inspected path only. It does not enforce access.',
      '중앙은 기본 8개 항목, 아크는 선택 항목을 포함한 진단 묶음입니다. 정책은 해당 경로의 규칙이며 접근을 강제하지 않습니다.')),
    el('h3','',tr('Evidence','근거')),
    p(tr('Sample data is fictional. Visits cover the site. Referral marks cover the latest day only. Unmarked Direct traffic remains unidentified.',
      '예시는 가상의 데이터입니다. 방문은 사이트 단위이며 추천 유입은 마지막 하루만 표시합니다. 표식 없는 직접 유입은 미식별입니다.')),
    button(tr('Set up locally','설치 안내'),'primary',()=>{$('setup').close();showSetup();}));
}
function renderSources() {
  const v=scopeNow().data;
  const lead=heading(tr('Referral evidence','추천 유입 근거'),tr('Inspect link, referrer and campaign marks independently. Unmarked Direct stays unidentified.',
    '공유 링크, 출처 헤더, 캠페인 표식을 구분합니다. 표식 없는 직접 유입은 미식별입니다.'));
  const root=$('sources');
  root.replaceChildren(lead);
  if (!v) {root.append(box(unconnected(null)));return;}
  const rows=referralPaths(v);
  const sidebar=div('stack');
  if (rows.length) sidebar.append(box(el('h2','',tr('Referrer-only requests','출처 헤더 단독 요청')),p(v.referral.day+' · KST · '+v.site),flowPlot(rows,true)));
  sidebar.append(box(el('h2','',tr('How to read these marks','표식을 읽는 법')),
    p(tr('An offered link may be opened, copied or ignored. A request may be automated. Campaign labels can be supplied by anyone.',
      '발급한 링크는 열리거나 복사되거나 사용되지 않을 수 있습니다. 자동화된 요청도 포함될 수 있고 캠페인 표식은 누구나 붙일 수 있습니다.')),
    arrowLink(tr('Open visit report','방문 기록 보기'),()=>goto('visits'))));
  const ledger=referralLedger(v,'h2');
  root.append(div('layout',ledger,sidebar));
}
