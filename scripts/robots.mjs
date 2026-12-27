#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readFileSync,statSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {loadBots} from './lib/bot_list.mjs';
import {preview,selections,modes,inspectRobots} from './studio/policy.mjs';
import {label} from './studio/words.mjs';

const help='robots --list | --check robots.txt | --allow ai_live,ai_index --block GPTBot [--existing robots.txt] [--path /] [--json] [--lang ko]';
try {
  const {values:v}=parseArgs({options:{check:{type:'string'},list:{type:'boolean'},help:{type:'boolean',short:'h'},json:{type:'boolean'},
    existing:{type:'string'},allow:{type:'string',multiple:true},block:{type:'string',multiple:true},
    path:{type:'string'},lang:{type:'string',default:'en'}}});
  const bots=loadBots();
  function file(path) {
    const stat=statSync(path);
    if (!stat.isFile() || stat.size>262144) throw Error('robots_size');
    return new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path));
  }
  if (!['ko','en'].includes(v.lang)) throw Error('usage');
  if (v.help) console.log(help);
  else if (v.check!==undefined) {
    if (v.allow || v.block || v.list || v.existing || v.path) throw Error('usage');
    const {parsed,problems,extensions}=inspectRobots(file(v.check));
    const notes=[...problems,...extensions];
    if (v.json) console.log(JSON.stringify({ok:!notes.length,groups:parsed.groups.length,problems,extensions}));
    else if (!notes.length) console.log('Basic syntax checked · groups '+parsed.groups.length);
    else for (const w of notes) console.error([label(w.code,v.lang),w.line].join(' · '));
    if (notes.length) process.exitCode=2;
  } else if (v.list) {
    if (v.allow || v.block || v.existing || v.path) throw Error('usage');
    if (v.json) console.log(JSON.stringify(bots));
    else for (const mode of modes) console.log(mode+' ('+label(mode,v.lang)+')  '+bots.filter(b=>b.tier===mode).map(b=>b.name).join(', '));
  } else {
    const split=values=>(values||[]).flatMap(s=>s.split(',').map(t=>t.trim()));
    const choice=selections(bots,{allow:split(v.allow),block:split(v.block)});
    if (!Object.keys(choice).length) throw Error('no_selection');
    const result=preview(bots,choice,v.existing!==undefined?file(v.existing):'',v.path);
    if (v.json) console.log(JSON.stringify({...result,checked_existing:!!v.existing},null,2));
    else if (result.ok) {
      process.stdout.write(result.snippet);
      console.error(v.existing?'Preview checked against supplied file.':'Snippet checked alone. Check --existing before merging.');
    } else for (const w of result.warnings) console.error([label(w.code,v.lang),w.bot,w.line].filter(Boolean).join(' · '));
    if (!result.ok) process.exitCode=2;
  }
} catch (e) {
  console.error(['unknown_choice','conflicting_choice','robots_size','invalid_path'].includes(e.message)?e.message:help);
  process.exitCode=1;
}
