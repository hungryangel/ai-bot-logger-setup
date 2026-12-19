// SPDX-License-Identifier: MIT
// 신호 장부(signal_daily_counts) — 봇 집계와 섞지 않는 곁장부.
//
// 봇 집계(bot_daily_counts)는 'UA가 어느 봇이라고 했나'를 세고, 그 합계가 일 마감·확정 0의 분모다.
// 신호는 다른 질문에 답한다: AI 전용 파일을 누가 읽어 갔나, 서명 헤더를 단 요청이 있었나.
// 브라우저처럼 보이는 AI 에이전트는 UA로 잡히지 않으므로 이 신호들은 봇 UA가 아닌 요청에서도 온다.
// 그래서 원칙은 세 가지다.
//   1) 신호는 봇 합계·일 마감·확정 0에 **들어가지 않는다**. 신호만 실어 온 요청은 봇으로 세지 않는다.
//   2) 장부 쓰기는 덤이다 — 표가 없거나 쓰기가 실패해도 수집(202)은 그대로다.
//   3) 저장하는 것은 코드에 박힌 이름표의 건수뿐이다. 경로·헤더 값·토큰 원문은 저장하지 않는다.

import { NOT_CHECKED_REASONS } from './verify.mjs';

/** AI 에이전트용 선언 파일 — 사이트 루트의 정확한 경로만 본다(쿼리·하위 경로는 보지 않는다). */
export const AI_MANIFESTS = [
  { id: 'llms_txt', path: '/llms.txt' },
  { id: 'llms_full_txt', path: '/llms-full.txt' },
  { id: 'poppy_json', path: '/.well-known/poppy.json' },
  { id: 'ai_plugin_json', path: '/.well-known/ai-plugin.json' },
  { id: 'agent_json', path: '/.well-known/agent.json' },
  { id: 'agent_card_json', path: '/.well-known/agent-card.json' },
];

const MANIFEST_BY_PATH = new Map(AI_MANIFESTS.map((m) => [m.path, m.id]));

/** Signature-Agent가 가리키는 운영사 — 알려진 호스트만 이름표로 바꾼다. 나머지는 'other'. 값은 저장하지 않는다. */
export const SIGNATURE_AGENT_HOSTS = { 'chatgpt.com': 'chatgpt' };

export const POPPY_CHANNELS = ['web', 'api', 'mcp'];
export const POPPY_VERSION_STATES = ['v_compatible', 'v_missing', 'v_incompatible', 'v_malformed'];
export const REQUESTERS = ['declared_bot', 'undeclared_ua'];

const KEY_RE = /^[a-z_]+(:[a-z0-9_]+){0,4}$/;

/** 경로 문자열 → 선언 파일 id 또는 null. 쿼리·해시는 잘라 내고 비교만 한다. */
export function manifestOf(pathRaw) {
  if (typeof pathRaw !== 'string' || !pathRaw) return null;
  let path = pathRaw;
  for (const mark of ['?', '#']) {
    const cut = path.indexOf(mark);
    if (cut >= 0) path = path.slice(0, cut);
  }
  if (path.length > 64) return null;
  return MANIFEST_BY_PATH.get(path.toLowerCase()) || null;
}

function signatureAgentLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'none';
  let host = raw.trim().toLowerCase().replace(/^"+|"+$/g, '');
  host = host.replace(/^https?:\/\//, '');
  const slash = host.indexOf('/');
  if (slash >= 0) host = host.slice(0, slash);
  return SIGNATURE_AGENT_HOSTS[host] || 'other';
}

/** Poppy-Version 값 → 고정된 네 상태. 1.0부터 같은 주 버전이면 호환으로 본다. */
export function poppyVersionState(raw) {
  if (raw === undefined || raw === null || raw === '') return 'v_missing';
  if (typeof raw !== 'string' || !/^\d{1,3}\.\d{1,3}$/.test(raw.trim())) return 'v_malformed';
  return raw.trim().split('.')[0] === '1' ? 'v_compatible' : 'v_incompatible';
}

/**
 * 이벤트에서 신호를 뽑는다. 결과의 keys는 장부에 +1 할 이름표다.
 *   carrier    : 이 이벤트가 신호를 실어 왔는가(봇 UA가 아니면 봇 집계에 넣지 않는 근거)
 *   capability : 수집기가 v0.7 신호를 보낼 줄 아는가(0과 '모름'을 가르는 표시)
 */
export function deriveSignals(event, bot, cfg) {
  const out = { keys: [], names: [], carrier: false, capability: [] };
  const requester = bot && bot.matched ? 'declared_bot' : 'undeclared_ua';
  const sig = event && event.signals && typeof event.signals === 'object' && !Array.isArray(event.signals)
    ? event.signals
    : null;

  const manifest = manifestOf(event && event.path);
  if (manifest) {
    out.carrier = true;
    out.keys.push(`ai_manifest_fetch:${manifest}:${requester}`);
    out.names.push('ai_manifest_fetch');
  }

  if (sig) {
    if (sig.v === 1) out.capability.push('collector_signals:v1');
    if (sig.web_bot_auth === true) {
      out.carrier = true;
      out.keys.push(`web_bot_auth_seen:${requester}:${signatureAgentLabel(sig.signature_agent)}`);
      out.names.push('web_bot_auth_seen');
    }
    const poppy = sig.poppy && typeof sig.poppy === 'object' && !Array.isArray(sig.poppy) ? sig.poppy : null;
    if (poppy) {
      // 수집기가 Poppy 헤더를 봤다는 사실만으로도 '봇 UA 아님 = 미등록 봇'으로 세지 않는다.
      out.carrier = true;
      if (cfg && cfg.poppySignals) {
        const channel = POPPY_CHANNELS.includes(poppy.channel) ? poppy.channel : 'web';
        const session = poppy.session === true ? 'session' : 'no_session';
        const ext = poppy.extensions === true ? 'ext' : 'no_ext';
        out.keys.push(`poppy_header_seen:${channel}:${session}:${poppyVersionState(poppy.version)}:${ext}`);
        out.names.push('poppy_header_seen');
      }
    }
    if (sig.poppy_observe === true && cfg && cfg.poppySignals) out.capability.push('collector_signals:poppy');
  }
  out.keys = out.keys.filter((k) => KEY_RE.test(k));
  return out;
}

/** not_checked 사유의 장부 이름표. 사유가 목록 밖이면 null. */
export function incompleteKey(verdict) {
  if (!verdict || verdict.status !== 'not_checked') return null;
  return NOT_CHECKED_REASONS.includes(verdict.reason) ? `verification_incomplete:${verdict.reason}` : null;
}

function disabled(reason) {
  return { enabled: false, reason };
}

/**
 * 장부 행([{signal, count}]) → 읽기 응답의 signals·verification_incomplete.
 * ledger: 'ok' | 'unavailable'(표가 없거나 읽기 실패) | 'off'(SIGNAL_LEDGER=off)
 */
export function shapeSignals(rows, { ledger, cfg, publicRead = false, notCheckedTotal = 0 }) {
  const sum = new Map();
  for (const row of rows || []) {
    const n = Number(row.count) || 0;
    if (n > 0 && typeof row.signal === 'string') sum.set(row.signal, (sum.get(row.signal) || 0) + n);
  }
  const poppyOn = Boolean(cfg && cfg.poppySignals);
  const base = {
    ledger,
    separate_from_bot_totals: true,
    note: '신호는 봇 합계·일 마감·확정 0과 따로 셉니다. 신호만 실어 온 요청(봇 UA 아님)은 봇으로 세지 않습니다.',
  };

  if (ledger !== 'ok') {
    const reason = ledger === 'off' ? 'ledger_off' : 'ledger_unavailable';
    return {
      signals: {
        ...base,
        collector_reports_signals: null,
        ai_manifest_fetch: disabled(reason),
        web_bot_auth_seen: disabled(reason),
        poppy_header_seen: disabled(poppyOn ? reason : 'poppy_signals_off'),
      },
      verification_incomplete: {
        total: notCheckedTotal,
        by_reason: null,
        reasons_recorded: null,
        ledger,
        note: '사유별 집계는 신호 장부가 있어야 합니다(schema.sql을 다시 적용하면 생깁니다).',
      },
    };
  }

  const collectorReports = (sum.get('collector_signals:v1') || 0) > 0;
  const collectorPoppy = (sum.get('collector_signals:poppy') || 0) > 0;

  // ── ai_manifest_fetch ──
  const byManifest = Object.fromEntries(AI_MANIFESTS.map((m) => [m.id, 0]));
  const manifestRequester = { declared_bot: 0, undeclared_ua: 0 };
  // ── web_bot_auth_seen ──
  const wbaRequester = { declared_bot: 0, undeclared_ua: 0 };
  const wbaAgent = { chatgpt: 0, other: 0, none: 0 };
  // ── poppy_header_seen ──
  const poppy = {
    session: 0,
    versionOnly: 0,
    channel: Object.fromEntries(POPPY_CHANNELS.map((c) => [c, 0])),
    version: { compatible: 0, missing: 0, incompatible: 0, malformed: 0 },
    extensions: 0,
  };
  const byReason = Object.fromEntries(NOT_CHECKED_REASONS.map((r) => [r, 0]));

  for (const [key, n] of sum) {
    const parts = key.split(':');
    if (parts[0] === 'ai_manifest_fetch' && parts.length === 3) {
      if (parts[1] in byManifest) byManifest[parts[1]] += n;
      if (parts[2] in manifestRequester) manifestRequester[parts[2]] += n;
    } else if (parts[0] === 'web_bot_auth_seen' && parts.length === 3) {
      if (parts[1] in wbaRequester) wbaRequester[parts[1]] += n;
      if (parts[2] in wbaAgent) wbaAgent[parts[2]] += n;
    } else if (parts[0] === 'poppy_header_seen' && parts.length === 5) {
      const [, channel, session, vstate, ext] = parts;
      if (channel in poppy.channel) poppy.channel[channel] += n;
      if (session === 'session') poppy.session += n;
      else poppy.versionOnly += n;
      const v = vstate.replace(/^v_/, '');
      if (v in poppy.version) poppy.version[v] += n;
      if (ext === 'ext') poppy.extensions += n;
    } else if (parts[0] === 'verification_incomplete' && parts.length === 2) {
      if (parts[1] in byReason) byReason[parts[1]] += n;
    }
  }

  const manifestTotal = manifestRequester.declared_bot + (collectorReports ? manifestRequester.undeclared_ua : 0);
  const aiManifest = {
    enabled: true,
    total: manifestTotal,
    // 예전 수집기는 봇 UA만 보내므로 그때의 0은 '봇 UA가 아닌 요청은 모름'이다.
    scope: collectorReports ? 'all_requests' : 'declared_bots_only',
    by_manifest: byManifest,
    by_requester: {
      declared_bot: manifestRequester.declared_bot,
      undeclared_ua: collectorReports ? manifestRequester.undeclared_ua : null,
    },
    manifests: AI_MANIFESTS.map((m) => m.path),
    note: '사이트 루트의 AI 에이전트용 선언 파일을 읽어 간 요청 수입니다. 읽어 갔다는 사실이지 인용했다는 뜻이 아닙니다.',
  };

  const wbaTotal = wbaRequester.declared_bot + wbaRequester.undeclared_ua;
  const webBotAuth = collectorReports
    ? {
        enabled: true,
        observable: true,
        total: wbaTotal,
        by_requester: wbaRequester,
        by_signature_agent: wbaAgent,
        verified: false,
        note: 'Signature-Agent 또는 Signature-Input 헤더(RFC 9421)가 달린 요청 수입니다. 헤더가 있었다는 사실만 세며 서명은 검증하지 않습니다.',
      }
    : {
        enabled: true,
        observable: false,
        total: null,
        by_requester: null,
        by_signature_agent: null,
        verified: false,
        note: '수집기가 v0.7 신호를 보내지 않아 관측할 수 없습니다. 0이 아니라 모름입니다.',
      };

  let poppyOut;
  if (!poppyOn) {
    poppyOut = disabled('poppy_signals_off');
  } else if (publicRead) {
    // Poppy 관측은 공개 대시보드에 내보내지 않는다(동의한 운영자의 토큰 조회에서만).
    poppyOut = { enabled: true, exposed: false };
  } else if (!collectorPoppy) {
    poppyOut = {
      enabled: true,
      collector_opted_in: false,
      state: 'not_observed',
      session_seen: null,
      note: '수신기는 켜져 있지만 수집기가 Poppy 관측을 켜지 않았습니다. 0이 아니라 미측정입니다.',
    };
  } else {
    poppyOut = {
      enabled: true,
      collector_opted_in: true,
      // 'Session 없음'과 '헤더 감지·미검증'까지만 말한다. 서명·위임·세션은 검증하지 않는다(poppy_signed는 없다).
      state: poppy.session > 0 ? 'poppy_unverified' : 'no_session',
      session_seen: poppy.session,
      version_only: poppy.versionOnly,
      by_channel: poppy.channel,
      version: poppy.version,
      extensions_seen: poppy.extensions,
      denominator: null,
      rate: null,
      note: 'Poppy-Session 헤더가 감지된 요청 수입니다(미검증). 관측 대상 요청 수는 세지 않으므로 비율은 내지 않습니다. 적용 증거로 쓰지 마세요.',
    };
  }

  const reasonsRecorded = Object.values(byReason).reduce((a, b) => a + b, 0);
  return {
    signals: {
      ...base,
      collector_reports_signals: collectorReports,
      ai_manifest_fetch: aiManifest,
      web_bot_auth_seen: webBotAuth,
      poppy_header_seen: poppyOut,
    },
    verification_incomplete: {
      total: notCheckedTotal,
      by_reason: byReason,
      reasons_recorded: reasonsRecorded,
      ledger,
      note: 'not_checked의 사유입니다. 사유는 v0.7부터 셉니다 — 그 전에 쌓인 not_checked에는 사유가 없어 total과 사유 합이 다를 수 있습니다.',
    },
  };
}
