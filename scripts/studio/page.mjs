// SPDX-License-Identifier: MIT
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {catalog} from './analyze.mjs';
import {samplePages} from './sample.mjs';
import {trial} from './trial.mjs';
import {BOT_REGISTRY} from '../../templates/cloudflare-receiver/src/bots.mjs';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8').trim();
const hash=s=>"'sha256-"+createHash('sha256').update(s).digest('base64')+"'";
export async function studioPage(mode) {
  if (!['offline','local','live','public'].includes(mode)) throw Error('invalid_mode');
  const style=read('../../templates/studio/style.css')+'\n'+read('../../templates/studio/briefing.css');
  const data={
    mode,version:JSON.parse(read("../../package.json")).version,
    catalog:catalog.map(b=>({...b,assumed:!!BOT_REGISTRY.find(d=>d.id===b.id)?.assumed})),
    reports:samplePages(),
    visits: mode==='live' ? null : await trial(),
  };
  // Inline local modules, no runtime loader, dynamic source, eval or CDN. This keeps
  // the offline demo usable as a file. Live inputs never enter generated markup.
  const scripts=['../lib/robots_eval.mjs','./policy.mjs','./words.mjs','../../templates/studio/briefing.mjs','../../templates/studio/view.mjs'];
  const js='const initial='+JSON.stringify(data).replaceAll('<','\\u003c')+';\n'+scripts
    .map(path=>read(path).replace(/^import .*?;$/gm,'').replace(/^export (const |function )/gm,'$1')).join('\n');
  if (/<\/script/i.test(js) || /<\/style/i.test(style)) throw Error('unsafe_inline_asset');
  const csp="default-src 'none'; script-src "+hash(js)+"; style-src "+hash(style)+
    "; connect-src "+(mode==='offline'?"'none'":"'self'")+"; base-uri 'none'; form-action 'none'; img-src data:";
  const html=read('../../templates/studio/index.html')
    .replace('<!--CSP-->',()=>'<meta http-equiv="Content-Security-Policy" content="'+csp+'">')
    .replace('<!--STYLE-->',()=>'<style>'+style+'</style>')
    .replace('<!--APP-->',()=>'<script type="module">'+js+'</script>')+'\n';
  return {html,csp};
}
