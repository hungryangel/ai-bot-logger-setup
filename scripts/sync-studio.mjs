#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readFileSync,writeFileSync} from 'node:fs';
import {studioPage} from './studio/page.mjs';
const out=new URL('../docs/demo/studio.html',import.meta.url);
const {html}=await studioPage('offline');
if (process.argv.includes('--check')) {
  if (readFileSync(out,'utf8')!==html) { console.error('Run node scripts/sync-studio.mjs');process.exitCode=1; }
  else console.log('Studio sample in sync');
} else writeFileSync(out,html);
