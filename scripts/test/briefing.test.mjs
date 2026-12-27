// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {arcBand,briefingScope,checkedShare,timelineDays,localCommand} from '../../templates/studio/briefing.mjs';
import {samplePages} from '../studio/sample.mjs';
import {trial} from '../studio/trial.mjs';

test('every public entry page supplies the same embedded tab icon without a network lookup',()=>{
  const icons=['index.html','demo/studio.html','demo/bot-monitor.html'].map(path=>{
    const html=readFileSync(new URL('../../docs/'+path,import.meta.url),'utf8');
    const tags=html.match(/<link\b[^>]*rel="icon"[^>]*>/gi)||[];
    assert.equal(tags.length,1,path);
    assert.match(tags[0],/^<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,%3Csvg[^"]+%3C%2Fsvg%3E">$/);
    return tags[0];
  });
  assert.equal(new Set(icons).size,1);
});

test('scope requires a matching host and the same evidence source',()=>{
  const [report,alternate]=samplePages();
  const demo={sample:true,site:report.host};
  const local={sample:false,site:report.host};
  assert.equal(briefingScope(report,true,demo).data,demo);
  assert.equal(briefingScope(report,false,local).data,local);
  for (const [r,mode,v] of [[alternate,true,demo],[alternate,false,local],[report,true,local],[report,false,demo],
    [report,false,{...local,site:report.host+'.example'}],[report,false,null]]) {
    assert.equal(briefingScope(r,mode,v).data,null);
  }
  assert.equal(briefingScope(null,false,local).data,local);
  assert.equal(briefingScope(null,false,null).demo,false);
});

test('the example arc, amounts, matching ratio and closure ring use the same seven dates',async()=>{
  const v=await trial();
  const days=timelineDays(v,'ai_live');
  assert.deepEqual(days.map(d=>d.value),[1,2,1,3,2,4,5]);
  assert.equal(days.length,7);
  assert.equal(days.at(0).date,v.window.start);
  assert.equal(days.at(-1).date,v.window.end);
  assert.equal(days.at(-1).state,'open');
  assert.equal(days.filter(x=>x.state==='closed').length,v.coverage.complete);
  assert.equal(days.filter(x=>x.state==='partial').length,v.coverage.partial_missing);
  assert.equal(v.coverage.target,6);
  assert.equal(v.status,'partial_missing');
  assert.deepEqual(checkedShare(v.tiers.ai_live),{verified:14,total:18,percent:'78%',dots:78});
  for (const [tier,summary] of Object.entries(v.tiers)) {
    assert.equal(timelineDays(v,tier).reduce((sum,d)=>sum+(d.value??0),0),summary.total,tier);
  }
  assert.equal(timelineDays(v,'ai_index')[1].value,0);
  assert.equal(timelineDays(v,'ai_index')[3].value,null);
  assert.equal(timelineDays(v,'search_engine')[0].value,null);
});

test('unlabelled arc bands distinguish closed zero, unmeasured days and provisional readings',()=>{
  const days=Array.from({length:7},(_,i)=>({date:'2026-12-2'+i,status:'complete',counts:{ai_live:0}}));
  const data={window:{end:days.at(-1).date,includes_open_day:true},days};
  const band=i=>arcBand({...timelineDays(data,'ai_live')[i],peak:3});
  for (const i of [1,5,6]) {
    const zero=band(i);
    assert.equal(zero.dash,'none');
    days[i].status=i===6?'not_closed':'partial_missing';
    const gap=band(i);
    assert.notEqual(gap.dash,zero.dash);
    assert.ok(gap.height<zero.height);
    days[i].counts.ai_live=2;
    const observed=band(i);
    assert.ok(observed.height>zero.height);
    assert.equal(observed.dash,'none');
    assert.notEqual(observed.shade,zero.shade);
  }
});

test('a missing or incomplete reading never becomes a closed zero',()=>{
  const days=['complete','partial_missing','receiver_alive','not_closed','legacy','unknown','not_closed'].map((status,i)=>({
    date:'2026-12-2'+i,status,counts:{ai_live:0},
  }));
  const v={window:{end:days.at(-1).date,includes_open_day:true},days};
  assert.deepEqual(timelineDays(v,'ai_live').map(x=>[x.state,x.value]),
    [['closed',0],['partial',null],['missing',null],['missing',null],['missing',null],['missing',null],['open',null]]);
  days[1].counts.ai_live=12;days[6].counts.ai_live=3;
  assert.equal(timelineDays(v,'ai_live')[1].value,12);
  assert.equal(timelineDays(v,'ai_live')[6].value,3);
  assert.deepEqual(timelineDays(null,'ai_live'),[]);
  for (const n of [undefined,'0',null,-1,NaN,0.5,Infinity]) {
    days[0].counts.ai_live=n;
    assert.equal(timelineDays(v,'ai_live')[0].value,null);
  }
});

test('match rate is bounded, uses observed claims only and distinguishes very small shares',()=>{
  for(const tier of [null,{}, {total:0,verified_bot:0},{total:4,verified_bot:5},{total:4,verified_bot:-1},{total:NaN,verified_bot:0}]) {
    assert.equal(checkedShare(tier),null);
  }
  assert.equal(checkedShare({total:202,verified_bot:1}).percent,'<1%');
  assert.equal(checkedShare({total:202,verified_bot:201}).percent,'>99%');
  assert.equal(checkedShare({total:3,verified_bot:3}).percent,'100%');
  assert.equal(checkedShare({total:3,verified_bot:0,not_checked:3}),null);
});

test('offline command builder accepts one or two HTTPS targets without shell interpolation',()=>{
  assert.equal(localCommand(['orbit.example/ai'],'ko'),'node scripts/diagnose.mjs https://orbit.example/ai --lang ko');
  assert.equal(localCommand(['orbit.example','https://ai.orbit.example/docs'],'en'),
    'node scripts/diagnose.mjs https://orbit.example/ --compare https://ai.orbit.example/docs --lang en');
  for (const raw of ['','127.0.0.1','http://example.org','https://a:b@example.org','example.org:8000','example.org/;echo',
    'example.org/path?code=secret','example.org/#private','example.org/a\\b','example.org/$HOME','example.org/\ncmd',
    'example.org/%0A','example.org/$(date)','example.org/`date`','example.org/a|cat','example.org/!','example.org/%PATH%',
    'example.org/..','example.org/"x"','--json','//example.org','example.org:443','https://[::1]/','example.org/&whoami']) {
    assert.equal(localCommand([raw],'en'),null,raw);
    assert.equal(localCommand(['ok.example',raw],'en'),null,raw);
  }
  assert.equal(localCommand([]),null);
  assert.equal(localCommand(['a.example','b.example','c.example']),null);
});
