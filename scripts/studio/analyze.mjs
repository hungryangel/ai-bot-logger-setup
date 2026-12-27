// SPDX-License-Identifier: MIT
import { readPage } from './html.mjs';
import { inspectRobots } from './policy.mjs';
import { decide } from '../lib/robots_eval.mjs';
import { checkLlms } from '../lib/llms_check.mjs';
import { checkDocument, checkTransport } from '../lib/poppy_check.mjs';
import { loadBots } from '../lib/bot_list.mjs';

export const catalog=loadBots();
const sections={
  identity:['name','schema','address'],
  actions:['price','hours','contact','booking','equipment'],
  regional:['place','blog'],
  manifests:['llms','poppy'],
  access:['html','robots','robotsMeta'],
};
// A transparent fixed checklist, not a prediction of citation or ranking.
const core=new Set(['html','name','schema','address','price','hours','contact','booking']);
const positives=new Set(['html','jsonld','both','aligned','linked','valid','readable','no_meta_block']);

function available(doc) {
  if (doc.reason) return 'unknown';
  if ([404,410].includes(doc.status)) return 'absent';
  return doc.status===200 ? 'fetched' : 'unknown';
}
function inspectPolicy(doc,page) {
  const state=available(doc);
  if (state!=='fetched') return {state,rules:null};
  if (!/^text\/plain(?:\s*;|$)/i.test(doc.contentType) ||
      new URL(doc.url || '/robots.txt',page).pathname!=='/robots.txt') return {state:'review_file',rules:null};
  const {parsed,problems,extensions}=inspectRobots(doc.text);
  if (problems.length) return {state:'review_file',issues:problems,rules:null};
  const wildcardRestricted=parsed.groups.some(g=>g.agents.includes('*') && g.rules.some(r=>!r.allow));
  const rules=catalog.map(b=>{
    const checks=b.tokens.map(token=>decide(parsed,token,page.pathname));
    const count=checks.filter(c=>c.allowed).length;
    return {name:b.name,access:count===0?'blocked':count===checks.length?'allowed':'mixed',
      explicit:checks.some(c=>c.group==='specific')};
  });
  return {state:extensions.length?'review_extensions':'valid',wildcardRestricted,rules,
    ...(extensions.length ? {issues:extensions} : {})};
}

function llmsStatus(doc) {
  if (available(doc)!=='fetched') return available(doc);
  if (doc.url && new URL(doc.url).pathname!=='/llms.txt') return 'review_file';
  const {findings}=checkLlms(doc.text,{contentType:doc.contentType});
  return findings.some(f=>f.level==='error'||f.level==='warning') ? 'review_file':'valid';
}
function poppyStatus(doc,page) {
  if (available(doc)!=='fetched') return {code:available(doc)};
  if (doc.url && new URL(doc.url).pathname!=='/.well-known/poppy.json') return {code:'review_file'};
  const {checks,doc:obj}=checkDocument(doc.text,{servedHost:page.host});
  const transport=checkTransport(doc.hops?.map(h=>({...h,status:String(h.status)})),doc.contentType,obj);
  const ok=![...checks,...transport].some(c=>['fail','warn','undetermined'].includes(c.status));
  return {code:ok?'valid':'review_file', name:ok && typeof obj?.organization?.name==='string'?obj.organization.name:''};
}
function drafts(page) {
  const link=page.href.replace(/[()]/g,c=>c==='('?'%28':'%29');
  return {
    llms:'# '+page.host+'\n\n> Replace with a reviewed public description.\n\n## Public pages\n\n- [Official page]('+link+')\n',
    poppy:JSON.stringify({protocol_version:'1.0',organization:{name:'REPLACE WITH YOUR PUBLIC NAME',domain:page.host},web:{}},null,2)+'\n',
  };
}

export function analyze(data) {
  const page=new URL(data.url);
  const policy=inspectPolicy(data.robots,page);
  const poppy=poppyStatus(data.poppy,page);
  let facts={};
  const ok=available(data.html)==='fetched' && /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(data.html.contentType);
  if (ok) facts=readPage(data.html.text,page.href,poppy.name);
  if (data.html.noindex) facts.robotsMeta='noindex';
  const values={...facts,llms:llmsStatus(data.llms),poppy:poppy.code,robots:policy.state};
  const checks=[];
  for (const [lane,keys] of Object.entries(sections)) {
    for (const key of keys) {
      const evidence=values[key] || 'unknown';
      const status=positives.has(evidence)?'found':evidence==='unknown'?'unknown':evidence==='absent'?'missing':'review';
      checks.push({lane,key,core:core.has(key),status,evidence});
    }
  }
  const count=status=>checks.filter(c=>c.core && c.status===status).length;
  const found=count('found'), unknown=count('unknown');
  const resources=Object.fromEntries(['html','robots','llms','poppy'].map(k=>{
    const doc=data[k];
    return [k,{status:doc.status || null,reason:doc.reason || (k==='html' && doc.status===200 && !ok?'not_html':null)}];
  }));
  return {
    schema:'site_readiness.v1',host:page.host,path:page.pathname,
    score:{found,total:core.size,unknown,percent:unknown?null:Math.round(100*found/core.size)},
    resources,checks,policy,drafts:drafts(page),
  };
}
