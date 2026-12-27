// SPDX-License-Identifier: MIT
// Public, invented data only. The sample uses the same analyzer as a URL run.
import { analyze } from './analyze.mjs';

export function samplePages() {
  return [false,true].map(after=>{
    const host=after?'ai.orbit.example':'orbit.example';
    const url='https://'+host+'/';
    const doc=(name,text,contentType)=>{
      const status=text===null?404:200;
      return {url:url+name,status,text:text??'',contentType,hops:[{url:url+name,status}]};
    };
    const ld={'@context':'https://schema.org','@type':'LocalBusiness',name:after?'Orbit Studio':'Orbis Studio',
      url,telephone:'+1 202-555-0145',address:{streetAddress:'12 Orbit Street',addressLocality:'Example'}};
    const html='<!doctype html><title>Orbit Studio</title><h1>Orbit Studio</h1>'+
      '<p>Independent ceramic workshops, classes and studio tours.</p>'+
      '<script type="application/ld+json">'+JSON.stringify(ld)+'</script>'+
      (after?'<p>Mon 09:00–18:00 • $45 per class</p><a href="/book">Book a workshop</a>':'');
    return analyze({url,html:doc('',html,'text/html'),
      robots:doc('robots.txt',after?'User-agent: GPTBot\nDisallow: /':'User-agent: *\nDisallow: /private/\nUser-agent: OAI-SearchBot\nDisallow: /','text/plain'),
      llms:doc('llms.txt',after?'# Orbit Studio\n\n## Classes\n- [Classes]('+url+')':null,'text/plain'),
      poppy:doc('.well-known/poppy.json',after?JSON.stringify({protocol_version:'1.0',organization:{name:'Orbit Studio',domain:host},web:{}}):null,'application/json'),
    });
  });
}
