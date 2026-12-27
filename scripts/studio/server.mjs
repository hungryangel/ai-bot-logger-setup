// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {studioPage} from './page.mjs';
import {diagnose} from './diagnose.mjs';
import {MAX_BODY_BYTES} from '../../templates/cloudflare-receiver/src/app.mjs';

async function readBody(req,cap) {
  if (Number(req.headers['content-length'])>cap) throw Error('too_large');
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    if ((size+=chunk.length)>cap) throw Error('too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function makeServer({logger, publicOrigin, check=diagnose}={}) {
  if (publicOrigin!==undefined && (logger || typeof publicOrigin!=='string' || !publicOrigin.startsWith('https://') || new URL(publicOrigin).origin!==publicOrigin))
    throw Error('wizard_only');
  const {html,csp}=await studioPage(logger?'live':publicOrigin?'public':'local');
  let running=false, windowStart=0, calls=0;
  const server=createServer({requestTimeout:12000,headersTimeout:7000,maxHeaderSize:16384},async (req,res)=>{
    const send=(status,body,type='application/json; charset=utf-8')=>{
      if (res.destroyed) return;
      res.writeHead(status,{'content-type':type,'cache-control':'private, no-store',
        'content-security-policy':csp+"; frame-ancestors 'none'",'x-content-type-options':'nosniff',
        'referrer-policy':'no-referrer','cross-origin-resource-policy':'same-origin','x-frame-options':'DENY'});
      res.end(body);
    };
    const fail=(status,error)=>send(status,JSON.stringify({error}));
    try {
      const port=server.address().port;
      const host=req.headers.host;
      const okHost=publicOrigin ? host===new URL(publicOrigin).host :
        [`127.0.0.1:${port}`,`localhost:${port}`].includes(host);
      if (!okHost) return fail(403,'host_rejected');
      const origin=publicOrigin || 'http://'+host;
      if (req.headers.origin && req.headers.origin!==origin) return fail(403,'origin_rejected');
      if (!req.url.startsWith('/') || req.url.startsWith('//') || /[\\#]/.test(req.url)) return fail(400,'invalid_path');
      if (req.url==='/' && req.method==='GET') return send(200,html,'text/html; charset=utf-8');
      if (req.url==='/health' && !logger && req.method==='GET') return send(200,'{"ok":true,"mode":"wizard"}');
      const json=/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'');
      if (req.url==='/api/diagnose') {
        if (req.method!=='POST') return fail(405,'post_only');
        if (!json || req.headers.origin!==origin || req.headers['x-diagnosis']!=='1') return fail(403,'origin_rejected');
        if (running) return fail(429,'busy');
        if (Date.now()-windowStart>=60000) {windowStart=Date.now();calls=0;}
        if (++calls>10) return fail(429,'slow_down');
        const {urls}=JSON.parse((await readBody(req,4096)).toString());
        if (running) return fail(429,'busy');
        running=true;
        try {return send(200,JSON.stringify({reports:await check(urls)}));}
        finally {running=false;}
      }
      if (!logger) return fail(404,'not_found');
      let result;
      if (req.url==='/api/overview' && req.method==='GET') {
        result=await logger.overview(req.headers.authorization || '');
      } else {
        if (!['GET','POST'].includes(req.method)) return fail(405,'method_not_allowed');
        const headers={};
        for (const name of ['authorization','x-bot-logger-secret','content-type']) {
          if (req.headers[name]) headers[name]=req.headers[name];
        }
        if (req.method==='POST' && !json) return fail(415,'expected_json');
        const body=req.method==='POST' ? await readBody(req,MAX_BODY_BYTES):undefined;
        result=await logger.api(new Request('http://localhost'+req.url,{method:req.method,headers,body}));
      }
      if (result.status>=500) return fail(result.status,'service_unavailable');
      if (result.headers.has('retry-after')) res.setHeader('retry-after',result.headers.get('retry-after'));
      return send(result.status,await result.text());
    } catch(e) {
      if (e.message==='too_large') return fail(413,'too_large');
      if (e.message==='invalid_address' || e instanceof SyntaxError || e instanceof TypeError) return fail(400,'invalid_address');
      fail(503,'service_unavailable');
    }
  });
  server.maxConnections=32;
  return server;
}
