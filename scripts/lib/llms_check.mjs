// SPDX-License-Identifier: MIT
// llms_check.mjs — /llms.txt 문법 점검. 네트워크를 쓰지 않는다.
//
// 기준: llms.txt 제안(https://llmstxt.org/, 2026-12-24 기준 문서 구조)
//   1) H1 하나(사이트·프로젝트 이름) — 유일한 필수 항목
//   2) 선택: '>' 인용 블록 요약
//   3) 선택: 제목 없는 본문 단락
//   4) 선택: H2 구역들. 구역 안의 목록 항목은 '- [이름](URL)' 또는 '- [이름](URL): 설명'
//      'Optional' 이라는 H2 는 '짧은 문맥이 필요하면 건너뛰어도 되는 것'이라는 뜻이다
// 제안 단계 형식이고 공식 표준 기구의 규격이 아니다. 이 점검은 '파싱할 수 있는가'만 본다 —
// AI가 이 파일을 읽는다거나 인용한다는 뜻은 아니다.

export const MAX_BYTES = 1024 * 1024; // 1MB 넘으면 경고(규격 제한이 아니라 실무 경고)

const LINK_ITEM = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)(?::\s*(.*))?\s*$/;

/** → { findings:[{level,id,line,message}], stats:{ title, sections, links } } */
export function checkLlms(text, { contentType = '' } = {}) {
  const findings = [];
  const add = (level, id, message, line = null) => findings.push({ level, id, message, line });
  const raw = String(text ?? '');
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes === 0 || raw.trim() === '') {
    add('error', 'llms.empty', 'llms.txt가 비어 있습니다.');
    return { findings, stats: { title: null, sections: 0, links: 0 } };
  }
  if (raw.includes('\u0000') || raw.includes('�')) add('error', 'llms.encoding', 'UTF-8 텍스트가 아닙니다(NUL 또는 깨진 문자).');
  if (/^\s*<(!doctype|html|head|body)\b/i.test(raw)) {
    add('error', 'llms.html', 'HTML 문서가 왔습니다(오류 페이지·SPA 폴백일 수 있습니다). 마크다운 텍스트여야 합니다.');
    return { findings, stats: { title: null, sections: 0, links: 0 } };
  }
  if (contentType && !/^text\/(plain|markdown)\b/i.test(contentType)) {
    add('warning', 'llms.content_type', `Content-Type이 ${contentType}입니다. text/plain 또는 text/markdown을 권장합니다.`);
  }
  if (bytes > MAX_BYTES) add('warning', 'llms.size', `${bytes}바이트 — 1MB를 넘습니다. 세부는 llms-full.txt나 링크로 나누는 편이 안전합니다.`);

  const lines = raw.replace(/^﻿/, '').split(/\r?\n/);
  let title = null;
  let h1Count = 0;
  let firstContent = null;
  let section = null;
  let sections = 0;
  let links = 0;
  let inFence = false;
  const seen = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const n = i + 1;
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (line.trim() === '') continue;
    if (firstContent === null) firstContent = n;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (level === 1) {
        h1Count += 1;
        if (h1Count === 1) {
          title = h[2].trim();
          if (n !== firstContent) add('error', 'llms.h1_first', 'H1이 첫 내용 줄이 아닙니다. 파일은 "# 이름"으로 시작해야 합니다.', n);
        } else add('error', 'llms.h1_multiple', 'H1이 두 번 이상 나옵니다. H1은 하나여야 합니다.', n);
      } else if (level === 2) {
        section = h[2].trim();
        sections += 1;
      } else {
        add('notice', 'llms.deep_heading', `H${level} 제목은 규격의 구역 단위(H2)가 아닙니다.`, n);
      }
      continue;
    }
    if (section !== null && /^[-*+]\s+/.test(line)) {
      const m = LINK_ITEM.exec(line.trim());
      if (!m) {
        add('error', 'llms.link_item', 'H2 구역의 목록 항목은 "- [이름](URL)" 또는 "- [이름](URL): 설명" 모양이어야 합니다.', n);
        continue;
      }
      links += 1;
      const url = m[2];
      if (/^http:\/\//i.test(url)) add('warning', 'llms.http_link', `http 링크입니다(${url}). https를 권장합니다.`, n);
      else if (!/^https:\/\//i.test(url) && !url.startsWith('/')) add('warning', 'llms.relative_link', `상대 링크(${url})는 읽는 쪽이 기준 주소를 몰라 풀지 못할 수 있습니다. https 절대 주소를 권장합니다.`, n);
      if (/^(javascript|data|file):/i.test(url)) add('error', 'llms.unsafe_link', `허용하지 않는 스킴입니다(${url}).`, n);
      if (seen.has(url)) add('notice', 'llms.duplicate_link', `같은 링크가 ${seen.get(url)}번째 줄에도 있습니다.`, n);
      else seen.set(url, n);
    }
  }
  if (inFence) add('warning', 'llms.fence_open', '코드 블록(```)이 닫히지 않았습니다.');
  if (h1Count === 0) add('error', 'llms.h1_missing', 'H1("# 이름")이 없습니다. llms.txt의 유일한 필수 항목입니다.', firstContent);
  if (title !== null && title === '') add('error', 'llms.h1_empty', 'H1 제목이 비어 있습니다.', firstContent);
  if (sections > 0 && links === 0) add('warning', 'llms.no_links', 'H2 구역은 있는데 링크 목록이 하나도 없습니다.');
  return { findings, stats: { title, sections, links } };
}
