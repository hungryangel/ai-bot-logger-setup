// SPDX-License-Identifier: MIT
// robots_eval.mjs — robots.txt 판정(RFC 9309)을 Node로 옮긴 것. 네트워크를 쓰지 않는다.
//
// check_access.sh 의 awk 판정과 같은 규칙이다(시험이 두 구현을 같은 픽스처로 대조한다).
//   · 그룹 선택: user-agent 값이 봇 토큰과 (대소문자 무시) 같으면 그 그룹들만, 없으면 '*' 그룹들
//   · 같은 이름의 그룹이 여럿이면 합친다(RFC 9309 §2.2.1)
//   · 빈 줄·주석 줄은 연속 user-agent 줄(한 그룹)을 끊지 않는다(RFC 9309 §2.2)
//   · 가장 긴 일치 규칙이 이긴다. 길이가 같으면 Allow가 이긴다. 일치가 없으면 허용
//   · 빈 Disallow 는 규칙이 아니다. '*' 는 임의 문자열, 끝의 '$' 는 끝 일치
//
// 이 모듈은 '로봇 규칙상 들어올 수 있는가'만 말한다. 방화벽·WAF·로그인 벽은 보지 않는다.

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let inRules = false;
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  for (let n = 0; n < lines.length; n += 1) {
    const line = lines[n].replace(/#.*/, '').trim();
    // RFC 9309 §2.2: 빈 줄·주석 줄은 그룹을 끊지 않는다. 그룹은 규칙 줄 뒤에 새 user-agent 줄이
    // 나올 때만 끝난다(GPTBot / # c / ClaudeBot / Disallow: / → 둘 다 차단).
    if (line === '') continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).replace(/[ \t]/g, '').toLowerCase();
    const val = line.slice(i + 1).trim();
    if (key === 'sitemap') { sitemaps.push(val); continue; }
    if (key === 'user-agent') {
      if (inRules || !current) {
        current = { agents: [val.toLowerCase()], rules: [], line: n + 1 };
        groups.push(current);
        inRules = false;
      } else {
        current.agents.push(val.toLowerCase());
      }
      continue;
    }
    if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (!current) { current = { agents: ['*'], rules: [], line: n + 1 }; groups.push(current); }
      if (val === '') continue;
      current.rules.push({ pattern: val, allow: key === 'allow', line: n + 1 });
    }
  }
  return { groups, sitemaps };
}

// The wizard evaluates untrusted robots text. Never compile it as a regex:
// repeated wildcard segments can otherwise cause exponential backtracking.
function matchesPattern(pattern, path) {
  const anchor = pattern.endsWith('$');
  const parts = (anchor ? pattern.slice(0,-1) : pattern).split('*');
  if (!path.startsWith(parts[0])) return false;
  if (parts.length === 1) return !anchor || parts[0] === path;
  let offset = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (anchor && i === parts.length-1) return offset + part.length <= path.length && path.endsWith(part);
    if (!part) continue;
    const start = path.indexOf(part,offset);
    if (start < 0) return false;
    offset = start + part.length;
  }
  return true;
}

function bestRule(groups, path) {
  let len = -1;
  let allow = true;
  let rule = null;
  for (const g of groups) {
    for (const r of g.rules) {
      if (!matchesPattern(r.pattern, path)) continue;
      if (r.pattern.length > len) { len = r.pattern.length; allow = r.allow; rule = r; }
      else if (r.pattern.length === len && r.allow && !allow) { allow = true; rule = r; }
    }
  }
  return { len, allow, rule };
}

/** 한 토큰·한 경로 → { allowed, group: 'specific'|'*'|'none', rule } */
export function decide(parsed, token, path) {
  const t = String(token).toLowerCase();
  const specific = parsed.groups.filter((g) => g.agents.includes(t));
  // RFC 9309 §2.2.1: 이름이 맞는 그룹이 있으면 그 그룹만 본다. 그 안에 일치 규칙이 없으면 허용이다
  // ('*' 그룹으로 넘어가지 않는다 — v0.8.0에서 awk 판정도 같이 바로잡았다).
  if (specific.length) {
    const r = bestRule(specific, path);
    return { allowed: r.len >= 0 ? r.allow : true, group: 'specific', rule: r.rule };
  }
  const star = parsed.groups.filter((g) => g.agents.includes('*'));
  if (!star.length) return { allowed: true, group: 'none', rule: null };
  const r = bestRule(star, path);
  return { allowed: r.len >= 0 ? r.allow : true, group: '*', rule: r.rule };
}

/**
 * 봇 여러 개 × 경로 여러 개.
 * bots: [{ name, tokens:[...] }] → [{ name, verdict:'allowed'|'blocked'|'partial', blocked_paths, line }]
 * line은 처음 막은 규칙의 줄 번호(1부터) — CI 주석이 그 줄을 가리킨다.
 */
export function evaluate(parsed, bots, paths) {
  return bots.map((bot) => {
    const blockedPaths = [];
    let allowed = false;
    let line = null;
    for (const token of bot.tokens) {
      for (const path of paths) {
        const d = decide(parsed, token, path);
        if (d.allowed) { allowed = true; continue; }
        if (!blockedPaths.includes(path)) blockedPaths.push(path);
        if (line === null && d.rule) line = d.rule.line;
      }
    }
    const verdict = blockedPaths.length && allowed ? 'partial' : blockedPaths.length ? 'blocked' : 'allowed';
    return { name: bot.name, verdict, blocked_paths: blockedPaths, line };
  });
}
