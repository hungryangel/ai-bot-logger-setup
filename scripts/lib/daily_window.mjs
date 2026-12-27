// SPDX-License-Identifier: MIT
// daily_window.mjs — 수신기 읽기 API 응답이 '하루치'인지 확인한다(bot_alert·compare_ai_search 공용).
// 기간 합계(days>1, start≠end)를 하루치로 읽으면 그날 값이 부풀려진다. 사이트가 섞이거나 같은 날짜가
// 두 번 오면 어느 쪽이 맞는지 알 수 없다. 이런 입력은 조용히 고르지 않고 오류로 멈춘다.
// fetch 실패로 남긴 { date, error } 자리표시는 건너뛴다(호출자가 미측정으로 기록한다).

/** payloads → 검증된 일별 응답 배열(입력 순서). 문제가 있으면 Error를 던진다. */
export function assertDailyPayloads(payloads) {
  const out = [];
  const dates = new Set();
  let site = null;
  for (const p of payloads || []) {
    if (!p || p.error) continue;
    if (!p.window || !p.tiers) throw new Error('일별 응답 형식이 아닙니다(window·tiers 없음)');
    const w = p.window;
    if (w.days !== undefined && Number(w.days) !== 1) {
      throw new Error(`하루 창이 아닙니다(window.days=${w.days}) — 기간 합계는 하루치로 쓰지 않습니다. days=1&date=YYYY-MM-DD 로 받은 응답만 넣으세요`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(w.end || '')) || (w.start !== undefined && w.start !== w.end)) {
      throw new Error(`하루 창이 아닙니다(window.start=${w.start} end=${w.end})`);
    }
    if (site === null) site = p.site;
    else if (p.site !== site) throw new Error(`사이트가 섞였습니다(${site} · ${p.site}) — 한 사이트의 응답만 넣으세요`);
    if (dates.has(w.end)) throw new Error(`날짜가 중복됩니다(${w.end}) — 같은 날 응답은 하나만 넣으세요`);
    dates.add(w.end);
    out.push(p);
  }
  return out;
}
