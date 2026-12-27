// SPDX-License-Identifier: MIT
// bot_list.mjs — 봇 목록 한 곳에서 읽기. references/bot-tokens.tsv(robots 토큰)와
// 수신기 정본(templates/cloudflare-receiver/src/bots.mjs)의 조회 단(tier)을 묶는다.
// 숫자를 손으로 적지 않는다 — 목록이 늘면 게이트·감시·알림이 같이 따라간다.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOT_REGISTRY, TIERS } from '../../templates/cloudflare-receiver/src/bots.mjs';

export const TOKENS_TSV = fileURLToPath(new URL('../../references/bot-tokens.tsv', import.meta.url));
export const PURPOSES_JSON = fileURLToPath(new URL('../../references/bot-purposes.json', import.meta.url));

const TIER_OF_MODE = new Map(TIERS.map((t) => [t.mode, t.id]));

/** TSV 한 줄: name \t tokens(쉼표) \t group \t kind(ua|token) \t watch(0|1) */
export function readTokenTsv(path = TOKENS_TSV) {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => {
      const [name, tokens, group, kind, watch] = l.split('\t');
      return { name, tokens: tokens.split(',').map((t) => t.trim()).filter(Boolean), group, kind: kind || 'ua', watchlist: watch === '1' };
    });
}

/**
 * 게이트·알림이 쓰는 봇 목록. tier는 수신기 정본의 mode에서 온다.
 * robots 제어 토큰(Google-Extended)은 tier가 'robots_token'이다 — 방문 봇이 아니다.
 */
export function loadBots(path = TOKENS_TSV) {
  const byName = new Map(BOT_REGISTRY.map((b) => [b.name.toLowerCase(), b]));
  return readTokenTsv(path).map((row) => {
    const def = byName.get(row.name.toLowerCase());
    let tier = def ? (TIER_OF_MODE.get(def.mode) || def.mode) : null;
    if (row.kind === 'token') tier = 'robots_token';
    if (row.watchlist && row.kind !== 'token') tier = 'watchlist';
    return { ...row, id: def ? def.id : null, tier };
  });
}

export { BOT_REGISTRY, TIERS };
