// SPDX-License-Identifier: MIT
import { Worker } from 'node:worker_threads';
import { website } from './network.mjs';
import { analyze } from './analyze.mjs';

export async function diagnose(urls,{deadline=9300}={}) {
  if (!Array.isArray(urls) || !urls.length || urls.length>2) throw Error('invalid_address');
  const inputs=urls.map(raw=>website(raw).href);
  const unavailable=(url,reason)=>{
    const file={reason};
    return analyze({url,html:file,robots:file,llms:file,poppy:file});
  };
  const worker=new Worker(new URL('./diagnostic-worker.mjs',import.meta.url),{
    workerData:inputs,execArgv:[],resourceLimits:{maxOldGenerationSizeMb:96,stackSizeMb:3},
  });
  let timer;
  try {
    const result=await new Promise(resolve=>{
      timer=setTimeout(()=>resolve({reason:'timeout'}),deadline);
      worker.once('message',reports=>resolve({reports}));
      worker.once('error',()=>resolve({reason:'analysis_failed'}));
      worker.once('exit',()=>resolve({reason:'analysis_failed'}));
    });
    return inputs.map((url,i)=>result.reports?.[i] || unavailable(url,result.reason || 'analysis_failed'));
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
