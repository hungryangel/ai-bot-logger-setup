// SPDX-License-Identifier: MIT
import { workerData, parentPort } from 'node:worker_threads';
import { collect } from './network.mjs';
import { analyze } from './analyze.mjs';

// Use a bounded process-local worker, so even malformed large documents cannot
// monopolize the receiver event loop. Never return a remote body or exception.
const results=await Promise.all(workerData.map(async url=>{
  try { return analyze(await collect(url)); }
  catch { return null; }
}));
parentPort.postMessage(results);
