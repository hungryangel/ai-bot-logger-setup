#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// poppy_check.mjs — Poppy(Personal Agent Protocol) 1.0 발견 문서 준비도 판정.
//
// check_poppy.sh가 받아 온 응답(또는 저장된 파일)을 읽어 판정만 한다. 네트워크를 쓰지 않는다.
// 기준: https://personalagentprotocol.org/docs/1.0/spec §3 Discovery · §3.1 Fields · §3.2 OAuth server
//       (2026-12-19 확인). 공식 Company Validator를 대신하지 않는다 — 배포 전 최종 확인은 그쪽으로 한다.
//
// 판정 상태
//   pass          통과
//   fail          필수(MUST) 위반 — 에이전트가 이 문서를 쓰지 않는다
//   warn          사양이 정하지 않았거나 사람이 확인해야 하는 점
//   skip          이번 실행에서 보지 않았다(오프라인 등) — 통과로 세지 않는다
//   undetermined  응답을 받지 못했거나 읽을 수 없어 판정하지 못했다 — 통과도 실패도 아니다

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'velnoc.poppy_check.v1';
export const WELL_KNOWN_PATH = '/.well-known/poppy.json';
export const PRM_PATH = '/.well-known/oauth-protected-resource';

const TOP_FIELDS = ['protocol_version', 'supported_versions', 'organization', 'auth', 'agent', 'apis', 'web', 'tasks', 'extensions'];
const WEB_FIELDS = ['browser_session_endpoint', 'disabled', 'unscoped'];
const VERSION_RE = /^\d{1,3}\.\d{1,3}$/;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

function httpsUrl(value) {
  if (!nonEmptyString(value)) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** URL의 호스트(기본 포트 443은 뺀다) — organization.domain과 비교하는 값. */
export function hostOf(urlString) {
  try {
    const u = new URL(urlString);
    return u.host.toLowerCase();
  } catch {
    return '';
  }
}

function check(id, status, detail, level = 'must') {
  return { id, level, status, detail };
}

/**
 * 발견 문서 본문 검사.
 * @param text       poppy.json 본문
 * @param servedHost 문서를 실제로 내준 호스트(온라인) 또는 --domain(오프라인). 없으면 호스트 일치는 skip.
 */
export function checkDocument(text, { servedHost = '' } = {}) {
  const checks = [];
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    checks.push(check('document.json', 'fail', '본문이 JSON이 아닙니다(HTML 오류 페이지가 온 것은 아닌지 확인하세요).'));
    return { checks, doc: null };
  }
  if (!isObject(doc)) {
    checks.push(check('document.json', 'fail', '최상위가 JSON 객체가 아닙니다.'));
    return { checks, doc: null };
  }
  checks.push(check('document.json', 'pass', 'JSON 객체입니다.'));

  // protocol_version
  const version = doc.protocol_version;
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    checks.push(check('document.protocol-version', 'fail', 'protocol_version은 "1.0" 같은 major.minor 문자열이어야 합니다.'));
  } else if (version.split('.')[0] === '1') {
    checks.push(check('document.protocol-version', 'pass', `protocol_version ${version} — 1.0과 같은 주 버전입니다.`));
  } else {
    checks.push(check('document.protocol-version', 'undetermined', `protocol_version ${version} — 이 진단기는 1.x 기준만 압니다.`));
  }

  // organization
  const org = doc.organization;
  const domain = isObject(org) && nonEmptyString(org.domain) ? org.domain.trim() : '';
  if (!isObject(org) || !nonEmptyString(org.name) || !domain) {
    checks.push(check('document.organization', 'fail', 'organization.name과 organization.domain이 모두 있어야 합니다.'));
  } else if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(domain)) {
    checks.push(check('document.organization', 'fail', `organization.domain(${domain})은 호스트만 적습니다 — 스킴·경로를 넣지 않습니다.`));
  } else {
    checks.push(check('document.organization', 'pass', `organization: ${org.name.trim()} · ${domain}`));
  }

  // 문서가 말하는 도메인 = 문서를 내준 호스트 (복사한 문서가 다른 도메인을 대변하지 못하게)
  if (!servedHost) {
    checks.push(check('document.domain-matches-host', 'skip', '문서를 내주는 호스트를 모릅니다(--domain을 주거나 온라인으로 검사하세요).'));
  } else if (!domain) {
    checks.push(check('document.domain-matches-host', 'fail', 'organization.domain이 없어 호스트와 대조할 수 없습니다.'));
  } else if (domain.toLowerCase() === servedHost.toLowerCase()) {
    checks.push(check('document.domain-matches-host', 'pass', `organization.domain이 문서를 내준 호스트(${servedHost})와 같습니다.`));
  } else {
    checks.push(check('document.domain-matches-host', 'fail', `organization.domain(${domain})이 문서를 내준 호스트(${servedHost})와 다릅니다. 미리보기 주소에서는 다른 것이 정상이며, 운영용 domain을 바꾸지 않습니다.`));
  }

  // 채널: agent · apis · web 중 하나 이상
  const hasAgent = isObject(doc.agent) && Array.isArray(doc.agent.protocols) && doc.agent.protocols.length > 0;
  const hasApis = Array.isArray(doc.apis) && doc.apis.length > 0;
  const hasWeb = isObject(doc.web);
  const interfaces = [hasAgent && 'agent', hasApis && 'apis', hasWeb && 'web'].filter(Boolean);
  if (interfaces.length === 0) {
    checks.push(check('document.interface-present', 'fail', 'agent·apis·web 가운데 하나는 있어야 합니다. 공개 웹만 선언하려면 "web": {} 한 줄이면 됩니다.'));
  } else {
    checks.push(check('document.interface-present', 'pass', `선언한 채널: ${interfaces.join(', ')}`));
  }
  if (hasWeb && doc.web.disabled === true && !hasAgent && !hasApis) {
    checks.push(check('document.web-disabled', 'fail', '유일한 채널인 web을 disabled로 껐습니다 — 에이전트가 쓸 채널이 없습니다.'));
  } else if (hasWeb) {
    checks.push(check('document.web-disabled', 'pass', doc.web.disabled === true
      ? 'web.disabled: true — 브라우저 탐색 대신 agent·apis를 쓰라고 요청합니다.'
      : doc.web.browser_session_endpoint
        ? 'web: 브라우저가 세션에 합류할 주소를 선언했습니다.'
        : 'web: 에이전트가 일반 비로그인 방문자로 사이트를 탐색합니다.'));
  }

  // 채널 항목 모양
  const shape = [];
  if (doc.agent !== undefined && !hasAgent) shape.push('agent에는 protocols 배열(1개 이상)이 필요합니다');
  if (hasAgent) {
    doc.agent.protocols.forEach((p, i) => {
      if (!isObject(p) || !nonEmptyString(p.type) || !nonEmptyString(p.endpoint) || !nonEmptyString(p.description)) {
        shape.push(`agent.protocols[${i}]에 type·endpoint·description이 필요합니다`);
      }
    });
  }
  if (doc.apis !== undefined && !Array.isArray(doc.apis)) shape.push('apis는 배열이어야 합니다');
  if (hasApis) {
    doc.apis.forEach((a, i) => {
      if (!isObject(a) || !nonEmptyString(a.type) || !nonEmptyString(a.url) || !nonEmptyString(a.description)) {
        shape.push(`apis[${i}]에 type·url·description이 필요합니다`);
      }
    });
  }
  if (doc.web !== undefined && !hasWeb) shape.push('web은 객체여야 합니다');
  if (doc.auth !== undefined && !isObject(doc.auth)) shape.push('auth는 객체여야 합니다');
  if (isObject(doc.auth) && doc.auth.disabled !== undefined && typeof doc.auth.disabled !== 'boolean') shape.push('auth.disabled는 true/false여야 합니다');
  if (doc.tasks !== undefined && !(isObject(doc.tasks) && nonEmptyString(doc.tasks.endpoint))) shape.push('tasks에는 endpoint가 필요합니다');
  checks.push(shape.length
    ? check('document.shape', 'fail', shape.join(' · '))
    : check('document.shape', 'pass', '선언한 항목의 모양이 사양과 맞습니다.'));

  // 프로토콜이 주고받는 주소는 전부 HTTPS
  const urls = [];
  if (isObject(org) && org.logo_uri !== undefined) urls.push(['organization.logo_uri', org.logo_uri]);
  if (hasWeb && doc.web.browser_session_endpoint !== undefined) urls.push(['web.browser_session_endpoint', doc.web.browser_session_endpoint]);
  if (isObject(doc.tasks) && doc.tasks.endpoint !== undefined) urls.push(['tasks.endpoint', doc.tasks.endpoint]);
  if (hasAgent) doc.agent.protocols.forEach((p, i) => isObject(p) && urls.push([`agent.protocols[${i}].endpoint`, p.endpoint]));
  if (hasApis) doc.apis.forEach((a, i) => isObject(a) && urls.push([`apis[${i}].url`, a.url]));
  if (isObject(doc.auth) && doc.auth.issuer !== undefined) urls.push(['auth.issuer', doc.auth.issuer]);
  if (isObject(doc.supported_versions)) {
    for (const [v, u] of Object.entries(doc.supported_versions)) urls.push([`supported_versions["${v}"]`, u]);
  }
  const notHttps = urls.filter(([, value]) => !httpsUrl(value)).map(([name]) => name);
  if (urls.length === 0) {
    checks.push(check('document.https-urls', 'skip', '문서에 주소 항목이 없습니다.'));
  } else if (notHttps.length) {
    checks.push(check('document.https-urls', 'fail', `HTTPS 주소가 아닙니다: ${notHttps.join(', ')}`));
  } else {
    checks.push(check('document.https-urls', 'pass', `주소 ${urls.length}개가 모두 HTTPS입니다.`));
  }

  // 다른 버전 문서는 같은 호스트에만
  if (doc.supported_versions === undefined) {
    checks.push(check('document.supported-versions', 'skip', '다른 버전을 선언하지 않았습니다.'));
  } else if (!isObject(doc.supported_versions)) {
    checks.push(check('document.supported-versions', 'fail', 'supported_versions는 버전 → 주소 객체여야 합니다.'));
  } else {
    const bad = [];
    for (const [v, u] of Object.entries(doc.supported_versions)) {
      const parsed = httpsUrl(u);
      if (!VERSION_RE.test(v)) bad.push(`"${v}"는 major.minor가 아닙니다`);
      else if (!parsed) bad.push(`"${v}"의 주소가 HTTPS가 아닙니다`);
      else if (domain && parsed.host.toLowerCase() !== domain.toLowerCase()) bad.push(`"${v}"의 주소가 다른 호스트(${parsed.host})에 있습니다`);
    }
    checks.push(bad.length
      ? check('document.supported-versions', 'fail', bad.join(' · '))
      : check('document.supported-versions', 'pass', '다른 버전 문서가 모두 같은 호스트의 HTTPS 주소입니다.'));
  }

  // 사양에 없는 필드 — 에이전트가 읽는다는 보장이 없다
  const unknownTop = Object.keys(doc).filter((k) => !TOP_FIELDS.includes(k));
  const unknownWeb = hasWeb ? Object.keys(doc.web).filter((k) => !WEB_FIELDS.includes(k)) : [];
  const unknown = [...unknownTop, ...unknownWeb.map((k) => `web.${k}`)];
  if (unknown.length) {
    checks.push(check('document.unknown-fields', 'warn', `사양에 없는 필드: ${unknown.join(', ')} — 에이전트가 이 값을 쓴다는 보장이 없습니다.`, 'should'));
  }

  return { checks, doc };
}

/**
 * 전송 검사 — check_poppy.sh가 한 홉씩 따라간 기록으로 판정한다.
 * @param hops        [{status, url}] 순서대로. 마지막이 최종 응답.
 * @param contentType 최종 응답의 Content-Type
 * @param doc         파싱된 문서(호스트 대조용). 없으면 대조는 undetermined.
 */
export function checkTransport(hops, contentType, doc) {
  const checks = [];
  if (!Array.isArray(hops) || hops.length === 0) {
    checks.push(check('transport.reachable', 'undetermined', '응답 기록이 없습니다.'));
    return checks;
  }
  const last = hops[hops.length - 1];
  const redirects = hops.length - 1;

  const insecure = hops.filter((h) => !/^https:\/\//i.test(h.url)).map((h) => h.url);
  checks.push(insecure.length
    ? check('transport.https', 'fail', `HTTPS가 아닌 주소를 거칩니다: ${insecure.join(' → ')}`)
    : check('transport.https', 'pass', `모든 요청이 HTTPS입니다(이동 ${redirects}회).`));
  if (redirects > 0) {
    checks.push(check('transport.redirect-chain', 'pass', hops.map((h) => `${h.status} ${h.url}`).join(' → '), 'info'));
  }

  if (last.status === 'insecure') {
    checks.push(check('transport.reachable', 'fail', 'HTTPS가 아닌 주소로 이동시켜 따라가지 않았습니다 — 에이전트도 이 문서를 쓰지 않습니다.'));
    return checks;
  }
  if (last.status === 'guard') {
    checks.push(check('transport.reachable', 'fail', '내부·사설 주소로 이동시켜 요청하지 않았습니다(SSRF 방어). 에이전트는 그런 주소에 연결하지 않습니다.'));
    return checks;
  }
  if (last.status === 'loop') {
    checks.push(check('transport.reachable', 'undetermined', '이동이 5회를 넘어 멈췄습니다 — 리다이렉트 고리인지 확인하세요.'));
    return checks;
  }
  if (last.status === '000') {
    checks.push(check('transport.reachable', 'undetermined', '응답을 받지 못했습니다(시간 초과·연결 실패). 0건이나 미게시로 읽지 않습니다.'));
    return checks;
  }
  if (/^3\d\d$/.test(last.status)) {
    checks.push(check('transport.reachable', 'undetermined', `이동이 끝나지 않았습니다(마지막 응답 ${last.status}). 로그인 화면으로 넘기는 보호 장치일 수 있습니다.`));
    return checks;
  }
  checks.push(last.status === '200'
    ? check('transport.status', 'pass', '최종 응답 200.')
    : check('transport.status', /^5\d\d$|^403$|^429$/.test(last.status) ? 'undetermined' : 'fail',
      last.status === '404'
        ? '최종 응답 404 — 발견 문서가 게시되지 않았습니다.'
        : `최종 응답 ${last.status}.`));

  let finalUrl = null;
  try {
    finalUrl = new URL(last.url);
  } catch {
    finalUrl = null;
  }
  if (!finalUrl) {
    checks.push(check('transport.final-path', 'fail', '최종 주소를 읽을 수 없습니다.'));
  } else if (finalUrl.pathname !== WELL_KNOWN_PATH || finalUrl.search) {
    checks.push(check('transport.final-path', 'fail', `최종 주소의 경로가 정확히 ${WELL_KNOWN_PATH}(쿼리 없음)여야 합니다: ${finalUrl.pathname}${finalUrl.search}`));
  } else {
    checks.push(check('transport.final-path', 'pass', `최종 경로 ${WELL_KNOWN_PATH}, 쿼리 없음.`));
  }

  if (last.status === '200') {
    const ct = String(contentType || '').toLowerCase().trim();
    checks.push(/^application\/json(\s*;|$)/.test(ct)
      ? check('transport.content-type', 'pass', `Content-Type: ${ct}`)
      : check('transport.content-type', 'fail', `Content-Type이 application/json이 아닙니다: ${ct || '(없음)'}`));

    const domain = doc && isObject(doc.organization) && nonEmptyString(doc.organization.domain)
      ? doc.organization.domain.trim().toLowerCase()
      : '';
    if (!finalUrl || !domain) {
      checks.push(check('transport.host-match', 'undetermined', '문서의 organization.domain을 읽지 못해 최종 호스트와 대조하지 못했습니다.'));
    } else if (finalUrl.host.toLowerCase() === domain) {
      checks.push(check('transport.host-match', 'pass', `최종 호스트(${finalUrl.host})가 organization.domain과 같습니다.`));
    } else {
      checks.push(check('transport.host-match', 'fail', `최종 호스트(${finalUrl.host})가 organization.domain(${domain})과 다릅니다.`));
    }
  }
  return checks;
}

/**
 * 발급자(OAuth issuer) 유무 — https://{domain}/.well-known/oauth-protected-resource 응답으로 판정한다.
 * 404, 또는 authorization_servers가 없거나 빈 유효한 메타데이터 = 발급자 없음.
 * 200 HTML·잘못된 JSON·403·5xx·시간 초과는 '없음'이 아니라 판정 실패다.
 */
export function checkIssuer({ status, body }, doc) {
  const domain = doc && isObject(doc.organization) && nonEmptyString(doc.organization.domain)
    ? doc.organization.domain.trim().toLowerCase()
    : '';
  const docIssuer = doc && isObject(doc.auth) && nonEmptyString(doc.auth.issuer) ? doc.auth.issuer.trim() : '';
  const authDisabled = Boolean(doc && isObject(doc.auth) && doc.auth.disabled === true);
  const id = 'issuer.presence';

  let servers = null; // null = 판정 실패, [] = 발급자 없음
  if (status === '404') {
    servers = [];
  } else if (status === '200') {
    let meta;
    try {
      meta = JSON.parse(body);
    } catch {
      return [check(id, 'undetermined', `${PRM_PATH}가 200이지만 JSON이 아닙니다(HTML 오류 페이지일 수 있습니다). 발급자 없음으로 읽지 않습니다.`)];
    }
    if (!isObject(meta)) return [check(id, 'undetermined', `${PRM_PATH}의 본문이 JSON 객체가 아닙니다.`)];
    if (meta.resource !== `https://${domain}`) {
      return [check(id, 'fail', `${PRM_PATH}의 resource는 정확히 https://${domain} 이어야 합니다(받은 값: ${String(meta.resource)}).`)];
    }
    if (meta.authorization_servers !== undefined && !Array.isArray(meta.authorization_servers)) {
      return [check(id, 'undetermined', 'authorization_servers가 배열이 아닙니다.')];
    }
    servers = meta.authorization_servers || [];
  } else {
    return [check(id, 'undetermined', `${PRM_PATH} 응답 ${status === '000' ? '없음(시간 초과·연결 실패)' : status} — 발급자 유무를 판정하지 못했습니다. 404만 '발급자 없음'입니다.`)];
  }

  if (servers.length === 0) {
    if (docIssuer) {
      return [check(id, 'fail', `문서는 auth.issuer(${docIssuer})를 말하지만 이 호스트의 보호 리소스 메타데이터에는 발급자가 없습니다.`)];
    }
    return [check(id, 'pass', '발급자 없음 — 로그인 없이 공개 웹·API만 제공하는 구성으로 유효합니다(auth 생략).')];
  }

  const out = [];
  if (servers.length > 1 && !docIssuer) {
    out.push(check(id, 'fail', `발급자가 ${servers.length}개입니다 — auth.issuer로 하나를 골라야 합니다.`));
  } else if (docIssuer && !servers.includes(docIssuer)) {
    out.push(check(id, 'fail', `auth.issuer(${docIssuer})가 보호 리소스 메타데이터의 authorization_servers에 없습니다.`));
  } else {
    out.push(check(id, 'pass', `발급자 있음: ${docIssuer || servers[0]}`));
  }
  if (!authDisabled) {
    out.push(check('issuer.sign-in-review', 'warn', '발급자가 있습니다. Poppy 로그인을 제공하지 않는다면 auth.disabled: true가 필요합니다. 발급자 메타데이터(RFC 8414)의 protected_resources 대조는 공식 Validator로 확인하세요.', 'should'));
  }
  return out;
}

/**
 * 별칭 호스트(www 등) — 같은 well-known 경로가 문서의 도메인으로 넘어가는지.
 * 별칭이 문서를 직접 내주면 organization.domain과 호스트가 달라 에이전트가 쓰지 않는다.
 * @param aliases [{host, status, url, redirects}]
 */
export function checkAliases(aliases, doc) {
  const domain = doc && isObject(doc.organization) && nonEmptyString(doc.organization.domain)
    ? doc.organization.domain.trim().toLowerCase()
    : '';
  return aliases.map((a) => {
    const id = `alias.${a.host}`;
    const finalHost = hostOf(a.url);
    let finalPath = '';
    try {
      const u = new URL(a.url);
      finalPath = u.pathname + u.search;
    } catch {
      finalPath = '';
    }
    if (a.status !== '200') {
      return check(id, 'warn', `${a.host}의 발견 경로가 문서에 닿지 않습니다(마지막 응답 ${a.status === '000' ? '없음' : a.status}). 이 주소로 들어온 에이전트는 문서를 찾지 못합니다.`, 'should');
    }
    if (!domain) return check(id, 'skip', '문서의 organization.domain을 읽지 못해 별칭을 대조하지 않았습니다.', 'should');
    if (finalHost === domain && finalPath === WELL_KNOWN_PATH) {
      return check(id, 'pass', `${a.host} → ${domain} (이동 ${a.redirects}회) — 같은 문서로 넘어갑니다.`, 'should');
    }
    if (finalHost !== domain) {
      return check(id, 'warn', `${a.host}가 문서를 직접 내주거나 다른 호스트(${finalHost})에서 끝납니다 — organization.domain(${domain})과 달라 에이전트가 쓰지 않습니다. 308로 ${domain}에 넘기세요.`, 'should');
    }
    return check(id, 'warn', `${a.host}의 최종 경로가 ${WELL_KNOWN_PATH}가 아닙니다: ${finalPath}`, 'should');
  });
}

export function summarize(checks, mode) {
  const count = (status) => checks.filter((c) => c.status === status).length;
  const mustFailed = checks.filter((c) => c.level === 'must' && c.status === 'fail').length;
  const mustUndetermined = checks.filter((c) => c.level === 'must' && c.status === 'undetermined').length;
  let verdict;
  if (mustFailed > 0) verdict = 'not_ready';
  else if (mustUndetermined > 0) verdict = 'undetermined';
  else verdict = mode === 'offline' ? 'document_valid' : 'ready';
  return {
    verdict,
    passed: count('pass'),
    failed: count('fail'),
    warnings: count('warn'),
    skipped: count('skip'),
    undetermined: count('undetermined'),
  };
}

const NEXT = {
  ready: '발견 문서가 게시돼 있고 이 진단기가 보는 필수 항목을 통과했습니다. 대외 공지 전에는 공식 Company Validator(check --milestone foundation)로 한 번 더 확인하세요.',
  document_valid: '문서 자체는 통과했습니다. 게시·도달성(HTTPS·최종 경로·호스트 일치·발급자)은 배포 뒤 온라인으로 따로 확인하세요.',
  not_ready: '필수 항목에 실패가 있습니다 — [fail] 줄을 고친 뒤 다시 실행하세요.',
  undetermined: '판정하지 못한 필수 항목이 있습니다. 통과도 실패도 아닙니다 — 응답을 받을 수 있는 상태에서 다시 실행하세요.',
};

export function exitCodeOf(verdict) {
  if (verdict === 'ready' || verdict === 'document_valid') return 0;
  if (verdict === 'not_ready') return 1;
  return 3;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--json') out.json = true;
    else if (key.startsWith('--')) {
      out[key.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function readHops(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      return tab < 0 ? { status: '000', url: line } : { status: line.slice(0, tab).trim(), url: line.slice(tab + 1).trim() };
    });
}

export function run(args) {
  const mode = args.mode === 'online' ? 'online' : 'offline';
  const hops = args.hops ? readHops(args.hops) : null;
  const last = hops && hops.length ? hops[hops.length - 1] : null;
  const servedHost = last && last.status === '200' ? hostOf(last.url) : String(args.domain || '').toLowerCase();

  let checks = [];
  let doc = null;
  const haveBody = Boolean(args.file) && (!last || last.status === '200');
  if (haveBody) {
    const result = checkDocument(readFileSync(args.file, 'utf8'), { servedHost });
    doc = result.doc;
    checks = checks.concat(result.checks);
  }
  if (hops) {
    checks = checkTransport(hops, args['content-type'] || '', doc).concat(checks);
  } else {
    checks.unshift(check('transport', 'skip', '오프라인 검사 — 게시·HTTPS·최종 경로·Content-Type은 보지 않았습니다.'));
  }
  if (args['prm-status'] !== undefined) {
    if (doc) {
      let body = '';
      try {
        body = args['prm-file'] ? readFileSync(args['prm-file'], 'utf8') : '';
      } catch {
        body = '';
      }
      checks = checks.concat(checkIssuer({ status: String(args['prm-status']), body }, doc));
    } else {
      checks.push(check('issuer.presence', 'skip', '문서를 읽지 못해 발급자 대조를 하지 않았습니다.'));
    }
  } else {
    checks.push(check('issuer.presence', 'skip', hops
      ? '문서에 닿지 못해 발급자 유무를 보지 않았습니다.'
      : '오프라인 검사 — 발급자 유무(OAuth 보호 리소스 메타데이터)는 보지 않았습니다.'));
  }
  if (args.aliases) {
    const aliases = readFileSync(args.aliases, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [host, status, url, redirects] = line.split('\t');
        return { host, status: String(status || '000'), url: url || '', redirects: Number(redirects || 0) };
      });
    checks = checks.concat(checkAliases(aliases, doc));
  }

  const summary = summarize(checks, mode);
  const interfaces = doc
    ? ['agent', 'apis', 'web'].filter((k) => (k === 'web' ? isObject(doc.web) : k === 'apis' ? Array.isArray(doc.apis) && doc.apis.length > 0 : isObject(doc.agent)))
    : [];
  return {
    schema: SCHEMA,
    target: args.target || (args.file ? `file:${args.file}` : ''),
    mode,
    final_url: last ? last.url : null,
    redirects: hops ? Math.max(0, hops.length - 1) : null,
    verdict: summary.verdict,
    passed: summary.passed,
    failed: summary.failed,
    warnings: summary.warnings,
    skipped: summary.skipped,
    undetermined: summary.undetermined,
    protocol_version: doc && typeof doc.protocol_version === 'string' ? doc.protocol_version : null,
    organization_domain: doc && isObject(doc.organization) && typeof doc.organization.domain === 'string' ? doc.organization.domain : null,
    interfaces,
    checks,
    next: NEXT[summary.verdict],
    official_validator: false,
  };
}

export function formatText(report) {
  const lines = [];
  const kv = (k, v) => lines.push(`${k.padEnd(16)}${v}`);
  lines.push('== Poppy 1.0 준비도 진단 (비공식 — 공식 Company Validator를 대신하지 않습니다)');
  kv('target', report.target);
  kv('mode', report.mode);
  if (report.final_url) kv('final_url', report.final_url);
  if (report.redirects !== null) kv('redirects', String(report.redirects));
  kv('verdict', report.verdict);
  kv('passed', String(report.passed));
  kv('failed', String(report.failed));
  kv('warnings', String(report.warnings));
  kv('skipped', String(report.skipped));
  kv('undetermined', String(report.undetermined));
  if (report.protocol_version) kv('version', report.protocol_version);
  if (report.organization_domain) kv('domain', report.organization_domain);
  if (report.interfaces.length) kv('interfaces', report.interfaces.join(','));
  lines.push('');
  for (const c of report.checks) lines.push(`[${c.status}] ${c.id.padEnd(30)} ${c.detail}`);
  lines.push('');
  kv('next', report.next);
  return lines.join('\n');
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const args = parseArgs(process.argv.slice(2));
  let report;
  try {
    report = run(args);
  } catch (err) {
    process.stderr.write(`poppy_check: ${String((err && err.message) || err)}\n`);
    process.exit(2);
  }
  process.stdout.write(`${args.json ? JSON.stringify(report, null, 2) : formatText(report)}\n`);
  process.exit(exitCodeOf(report.verdict));
}
