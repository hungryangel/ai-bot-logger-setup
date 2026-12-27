// SPDX-License-Identifier: MIT
// Route only the public documents and the public, non-personalized landing.
// No public read endpoint. No writes to the bot receiver.
import {withReferral, prune} from './index.mjs';

export function siteWorker(originFetch) {
  return {
    async fetch(request, env, ctx) {
      const response = await originFetch(request);
      const task = withReferral(request,response,env);
      const path = new URL(request.url).pathname;
      if (path === env.PUBLIC_LANDING) {
        ctx.waitUntil(task);
        return response;
      }
      // Documents need the Link header. If slow, keep serving the original.
      // A late counter is an offer attempt, never proof of delivery.
      let timer;
      ctx.waitUntil(task);
      try {
        return await Promise.race([task, new Promise(resolve=>{
          timer=setTimeout(()=>resolve(response),500);
        })]);
      } finally { clearTimeout(timer); }
    },
    scheduled(_event,env,ctx) { ctx.waitUntil(prune(env)); }
  };
}
export default siteWorker(request=>fetch(request));
