// SPDX-License-Identifier: MIT
// 시험용 임시 디렉터리 — 저장소 안 .tmp/ 아래에만 만든다(.gitignore 대상).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export function tmpDir(prefix = 't-') {
  const base = join(ROOT, '.tmp');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

export function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

/** stdout 대용 — write 된 문자열을 모은다 */
export function sink() {
  const chunks = [];
  return { write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') };
}

/** 네트워크 없는 DNS — 모든 이름을 공개 문서용 주소(TEST-NET-3 아님, 공개 대역 예시)로 푼다 */
export const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];
