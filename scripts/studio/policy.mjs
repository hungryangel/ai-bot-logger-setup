// SPDX-License-Identifier: MIT
// Pure preview shared by the CLI, the dashboard and the offline sample.
import { parseRobots, decide } from '../lib/robots_eval.mjs';

export const modes = ['ai_training','ai_live','ai_index','search_engine','robots_token','excluded','watchlist'];
export const actions = ['keep','allow','block'];

export function inspectRobots(text) {
  if (typeof text !== 'string' || text.length > 262144 || new TextEncoder().encode(text).length > 262144) throw Error('robots_size');
  const lines = text.replace(/^\uFEFF/,'').split(/\r\n?|\n/);
  const problems = [], extensions = [];
  let hasAgent = false, pending = false;
  for (const [i,raw] of lines.entries()) {
    const line = raw.split('#',1)[0].trim();
    if (!line) continue;
    const split = line.indexOf(':');
    const name = line.slice(0,split).trim().toLowerCase();
    const value = line.slice(split+1).trim();
    const issue = code => { if (problems.length < 8) problems.push({code,line:i+1}); };
    if (split <= 0 || /[<>\u0000]/.test(line)) issue('syntax');
    else if (name === 'user-agent') {
      if (!/^(?:\*|[\w-]+)$/.test(value)) issue('agent');
      hasAgent = pending = true;
    } else if (name === 'disallow' || name === 'allow') {
      if (!hasAgent || (value && (!value.startsWith('/') || /[\x00-\x20\x7f]/.test(value)))) issue('rule');
      pending = false;
    } else if (name.replace(/\s/g,'') === 'user-agent') issue('agent');
    else if (name === 'sitemap') {
      try {
        const map = new URL(value);
        if (!/^https?:\/\/[^\s\\]+$/i.test(value) || map.username || map.password) issue('syntax');
      } catch { issue('syntax'); }
    } else if (['host','crawl-delay','clean-param','request-rate','visit-time','content-signal'].includes(name) && value) {
      // REP groups remain readable. Do not silently drop a provider-specific rule when merging.
      if (extensions.length < 8) extensions.push({code:'review_extensions',line:i+1});
    } else issue('extension');
  }
  if (pending) problems.push({code:'unfinished',line:lines.length});
  return {parsed:parseRobots(lines.join('\n')), problems, extensions};
}

export function selections(catalog, {allow=[],block=[]}={}) {
  const choices={};
  for (const [action,keys] of [['allow',allow],['block',block]]) {
    for (const key of keys) {
      const found = catalog.filter(b=>b.tier === key || b.name.toLowerCase() === key.toLowerCase());
      if (!found.length) throw Error('unknown_choice');
      for (const b of found) {
        if (choices[b.name] && choices[b.name]!==action) throw Error('conflicting_choice');
        choices[b.name]=action;
      }
    }
  }
  return choices;
}

// Appending a named group discards the inherited '*' rules for that bot.
// An existing group for that same token would be merged, not overwritten.
// Refuse both hazards rather than handing out a misleading "verified" copy.
export function preview(catalog, choices, existing='', page='/') {
  if (!/^\/[^\s?#]{0,1500}$/.test(page)) throw Error('invalid_path');
  const chosen=[];
  for (const [name,action] of Object.entries(choices)) {
    const bot=catalog.find(b=>b.name===name);
    if (!bot || !actions.includes(action) || !bot.tokens.every(t=>/^[A-Za-z0-9_-]+$/.test(t))) throw Error('unknown_choice');
    if (action!=='keep') chosen.push({...bot,action});
  }
  const {parsed,problems,extensions}=inspectRobots(existing);
  const warnings=[...problems,...extensions];
  const wildcard=parsed.groups.find(g=>g.agents.includes('*') && g.rules.some(r=>!r.allow));
  const parts=chosen.map(bot=>{
    for (const token of bot.tokens) {
      const prior=parsed.groups.find(g=>g.agents.includes(token.toLowerCase()));
      if (prior) warnings.push({code:'existing_group',bot:bot.name,line:prior.line});
    }
    if (wildcard && bot.action==='allow') warnings.push({code:'wildcard_loss',bot:bot.name,line:wildcard.line});
    return [...bot.tokens.map(t=>'User-agent: '+t),bot.action==='allow'?'Allow: /':'Disallow: /'].join('\n');
  });
  const snippet=parts.length?parts.join('\n\n')+'\n':'';
  const combined=existing.replace(/\r\n?/g,'\n')+'\n\n'+snippet;
  if (new TextEncoder().encode(combined).length>262144) warnings.push({code:'robots_size'});
  const merged=parseRobots(combined);
  const checks=chosen.map(b=>{
    const ok=b.tokens.every(t=>[page,'/','/llms.txt','/.well-known/poppy.json'].every(
      p=>decide(merged,t,p).allowed===(b.action==='allow')));
    return {bot:b.name,action:b.action,ok};
  });
  return {snippet,checks,warnings,ok:!!chosen.length && !warnings.length && checks.every(c=>c.ok)};
}
