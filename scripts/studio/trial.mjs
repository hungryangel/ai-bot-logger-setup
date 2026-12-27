// SPDX-License-Identifier: MIT
// Generate the sample through the real application and two in-memory ledgers.
import { openLogger } from '../../templates/node/logger.mjs';

export async function trial() {
  let t=new Date('2026-12-20T00:00:00Z');
  const logger=openLogger({
    sample:true,now:()=>t,
    mockFeeds:async url=>Response.json({prefixes:[{ipv4Prefix:url.includes('/chatgpt-user.')?
      '192.0.2.0/24':'198.51.100.0/24'}]}),
  });
  const home='https://orbit.example/ai';
  const page=()=>new Response('Public sample',{headers:{'content-type':'text/html'}});
  const nav={'user-agent':'Mozilla/5.0 Safari','sec-fetch-site':'cross-site',
    'sec-fetch-mode':'navigate','sec-fetch-user':'?1','sec-fetch-dest':'document'};
  try {
    // Deliberately uneven sample traffic, generated through the receiver. Its
    // stored counts and closure evidence are the only inputs to the charts.
    const plan={
      'ChatGPT-User':[1,2,0,3,1,4,3], 'Claude-User':[0,0,1,0,1,0,2],
      'OAI-SearchBot':[1,0,2,0,1,1,2], GPTBot:[1,2,1,0,1,1,1],
      ClaudeBot:[2,0,1,1,0,2,1], Googlebot:[0,1,1,2,0,2,1],
    };
    for (let i=0;i<=6;i++) {
      t=new Date(Date.UTC(2026,11,20+i,0));
      await logger.maintain();
      for (const [ua,series] of Object.entries(plan)) for (let n=0;n<series[i];n++) {
        const req=new Request(home,{headers:{'user-agent':ua+'/1.0'}});
        await logger.observe(req,page(),ua==='ChatGPT-User'?'192.0.2.7':ua==='Claude-User'?'':'198.51.100.3');
      }
      if (i!==2 && i<6) {
        for (const hour of [6,12,18]) {t.setUTCHours(hour);await logger.maintain();}
      }
    }
    for (const host of ['chatgpt.com','chatgpt.com','claude.ai','gemini.google.com']) {
      await logger.observe(new Request(home,{headers:{...nav,referer:'https://'+host+'/'}}),page());
    }
    await logger.observe(new Request(home+'?utm_source=perplexity.ai',{headers:nav}),page());
    const doc=await logger.observe(new Request('https://orbit.example/llms.txt'),
      new Response('# Orbit Studio',{headers:{'content-type':'text/plain'}}));
    const link=doc.headers.get('link').match(/<([^>]+)>/)[1];
    await logger.observe(new Request(link,{headers:nav}),page());
    await logger.observe(new Request(home,{headers:nav}),page()); // unmarked Direct
    return await (await logger.overview()).json();
  } finally { logger.close(); }
}
