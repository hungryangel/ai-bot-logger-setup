// SPDX-License-Identifier: MIT
// severity.mjs — 정책 감시·알림이 함께 쓰는 4단계 심각도.
//
//   P0 critical  지금 측정·검증이 틀어지고 있다(피드 파손·만료, 규칙 불일치, AI 봇 전면 차단)
//   P1 high      곧 틀어지거나 사람이 오늘 봐야 한다(새 UA 후보, 토큰이 공식 문서에서 사라짐, 큰 급증)
//   P2 medium    바뀌었으니 검토가 필요하다(문서 내용 변경, IP 대역 변경, 중간 급증)
//   P3 low       기록용(변화 없음 확인, 작은 변화)
//
// 쿨다운 기본값(분) — 같은 키의 같은 등급은 이 시간 안에 다시 보내지 않는다. 등급이 오르면 바로 보낸다.

export const SEVERITIES = ['P0', 'P1', 'P2', 'P3'];
export const SEVERITY_LABEL = { P0: 'critical', P1: 'high', P2: 'medium', P3: 'low' };
export const DEFAULT_COOLDOWN_MINUTES = { P0: 60, P1: 360, P2: 1440, P3: 4320 };

export const rank = (s) => {
  const i = SEVERITIES.indexOf(s);
  return i < 0 ? SEVERITIES.length : i;
};
/** a가 b보다 심각한가(P0 < P1 순) */
export const moreSevere = (a, b) => rank(a) < rank(b);
export const atLeast = (s, threshold) => rank(s) <= rank(threshold);

export function normalizeSeverity(s) {
  const v = String(s || '').trim().toUpperCase();
  if (SEVERITIES.includes(v)) return v;
  const byLabel = Object.entries(SEVERITY_LABEL).find(([, label]) => label === v.toLowerCase());
  return byLabel ? byLabel[0] : null;
}
