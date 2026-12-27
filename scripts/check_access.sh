#!/usr/bin/env sh
# check_access.sh — 설치 전후에 "AI 봇이 들어올 수 있는 상태인가"를 robots.txt·sitemap.xml로 점검한다.
#
#   ① robots.txt: 봇 25종 각각이 이 사이트의 주요 경로를 지나갈 수 있는가
#      (RFC 9309: 가장 긴 일치 규칙 우선, 길이가 같으면 Allow 우선, 해당 봇 그룹이 없으면 *)
#   ② sitemap.xml: 핵심 페이지 목록을 뽑고, 수신한 방문 기록(--seen)과 대조해
#      '사이트맵에는 있는데 한 번도 안 온 페이지'(Coverage Gap)를 센다
#   ③ --seen: 403/429로 막힌 요청을 봇별로 센다(차단은 '0건 방문'과 다른 사건이다)
#
# 하는 것  : robots.txt·sitemap.xml GET (--follow 시 하위 사이트맵 최대 5개), --seen 파일 읽기
# 안 하는 것: 봇인 척 대량 요청, robots 위반, 사이트 수정, 로그인
#
# SSRF 방어
#   http/https + 공개 인터넷 주소만 요청한다(lib/ssrf_guard.sh). localhost·사설 대역(10/8·172.16/12·
#   192.168/16·127/8)·링크로컬·클라우드 메타데이터(169.254/16)·IPv6 루프백/링크로컬·비-HTTP(S)
#   스킴은 거부한다. robots.txt가 가리키는 sitemap URL과 하위 sitemap도 같은 검사를 통과해야
#   요청한다 — robots.txt는 외부에서 온 데이터다. 리다이렉트도 한 홉씩 따라가며 다시 검사한다.
#
# 사용
#   ./check_access.sh https://example.com
#   ./check_access.sh example.com --paths /,/about,/blog --json
#   ./check_access.sh example.com --seen events.ndjson --follow
#   ./check_access.sh example.com --robots-file saved.txt --sitemap-file saved.xml   # 오프라인 판정
#
# 옵션
#   --paths /,/about   검사할 경로(기본 /). 쉼표로 여러 개
#   --seen FILE        수신기 이벤트(JSON Lines) — 커버리지 갭·403/429 계산
#   --follow           사이트맵 인덱스일 때 하위 사이트맵 최대 5개 열람
#   --max-urls N       사이트맵 URL 상한(기본 500)
#   --robots-file F    네트워크 대신 저장된 robots.txt로 판정
#   --sitemap-file F   네트워크 대신 저장된 sitemap.xml로 판정
#   --bots F           봇 목록 TSV 경로(기본 ../references/bot-tokens.tsv)
#   --timeout N        초(기본 15) · --json 기계용 출력
#   --no-dns           DNS 조회로 사설 IP를 판별하지 않는다(리터럴 주소 차단은 유지)
#
# --seen 파일: 수신기 내보내기(JSON Lines, 한 줄에 {"path":"/...","status":200,"ua":"..."}),
#              또는 한 줄에 경로만 쓴 텍스트 파일.
#
# 종료 코드: 0 = 점검 완료, 2 = 사용법 오류 또는 SSRF 방어에 의한 거부

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
BOTS="${HERE}/../references/bot-tokens.tsv"

if [ -f "${HERE}/lib/ssrf_guard.sh" ]; then
  . "${HERE}/lib/ssrf_guard.sh"
else
  echo "SSRF 가드(${HERE}/lib/ssrf_guard.sh)를 찾을 수 없습니다. 요청을 보내지 않습니다." >&2
  exit 2
fi

URL=""
JSON=0
SEEN=""
PATHS="/"
TIMEOUT=15
FOLLOW=0
MAXURLS=500
ROBOTS_FILE=""
SITEMAP_FILE=""
DO_DNS=1
UA="velnoc-access-check/0.1 (+https://velnoc.com; harmless GET)"
TAB=$(printf '\t')

usage() { sed -n '2,200p' "${0}" | sed -n '/^#/!q;p' | sed -e 's/^# \{0,1\}//'; exit 2; }

while [ $# -gt 0 ]; do
  case "${1}" in
    --json) JSON=1 ;;
    --seen) [ $# -ge 2 ] || usage; SEEN="${2}"; shift ;;
    --paths) [ $# -ge 2 ] || usage; PATHS="${2}"; shift ;;
    --bots) [ $# -ge 2 ] || usage; BOTS="${2}"; shift ;;
    --timeout) [ $# -ge 2 ] || usage; TIMEOUT="${2}"; shift ;;
    --follow) FOLLOW=1 ;;
    --robots-file) [ $# -ge 2 ] || usage; ROBOTS_FILE="${2}"; shift ;;
    --sitemap-file) [ $# -ge 2 ] || usage; SITEMAP_FILE="${2}"; shift ;;
    --max-urls) [ $# -ge 2 ] || usage; MAXURLS="${2}"; shift ;;
    --no-dns) DO_DNS=0 ;;
    -h|--help) usage ;;
    -*) echo "unknown option: ${1}" >&2; usage ;;
    *) URL="${1}" ;;
  esac
  shift
done
[ -n "${URL}" ] || usage
[ -f "${BOTS}" ] || { echo "봇 목록 파일을 찾을 수 없습니다: ${BOTS}" >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo "curl이 필요합니다." >&2; exit 2; }

case "${URL}" in
  *://*) ;;                     # 스킴이 있으면 그대로 두고 SSRF 가드가 판단한다
  *) URL="https://${URL}" ;;
esac

# 오프라인(--robots-file/--sitemap-file)과 --no-dns 에서는 DNS 검사를 생략한다.
if [ -n "${ROBOTS_FILE}" ] || [ -n "${SITEMAP_FILE}" ] || [ "${DO_DNS}" = 0 ]; then ssrf_guard_dns 0; fi
if ! ssrf_guard_url "${URL}"; then
  ssrf_guard_message "${URL}" >&2
  exit 2
fi

HOST=$(printf '%s' "${URL}" | sed -e 's#^[A-Za-z][A-Za-z0-9+.-]*://##' -e 's#[/?#].*$##' | tr 'A-Z' 'a-z')
BASE="https://${HOST}"

TMPD=$(mktemp -d 2>/dev/null || mktemp -d -t accesscheck)
trap 'rm -rf "${TMPD}"' EXIT INT TERM

SSRF_NOTE=""

# ---------- 0. 가드된 GET (리다이렉트도 한 홉씩 다시 검사) ----------
fetch_guarded() { # $1 URL  $2 출력 파일  $3 상태코드 파일 → 0 완료, 1 가드 거부(${SSRF_REASON})
  _u="${1}"; _n=0
  while : ; do
    if ! ssrf_guard_url "${_u}"; then return 1; fi
    _r=$(curl -sS -D "${TMPD}/hop.hdr" -o "${2}" --max-time "${TIMEOUT}" -A "${UA}" \
               --proto '=http,https' --proto-redir '=http,https' --max-redirs 0 \
               -w '%{http_code}\t%{redirect_url}' "${_u}" 2>/dev/null)
    _rc=$?
    if [ "${_rc}" -ne 0 ]; then printf '000' > "${3}"; return 0; fi
    _c=$(printf '%s' "${_r}" | awk -F'\t' '{print $1}')
    _l=$(printf '%s' "${_r}" | awk -F'\t' '{print $2}')
    case "${_c}" in
      301|302|303|307|308)
        [ -n "${_l}" ] || { printf '%s' "${_c}" > "${3}"; return 0; }
        _n=$((_n + 1))
        [ "${_n}" -le 3 ] || { printf '%s' "${_c}" > "${3}"; return 0; }
        _u="${_l}"
        ;;
      *) printf '%s' "${_c}" > "${3}"; return 0 ;;
    esac
  done
}

# ---------- 1. robots.txt ----------
if [ -n "${ROBOTS_FILE}" ]; then
  cp "${ROBOTS_FILE}" "${TMPD}/robots.txt" 2>/dev/null || : > "${TMPD}/robots.txt"
  echo "200" > "${TMPD}/robots.code"
elif ! fetch_guarded "${BASE}/robots.txt" "${TMPD}/robots.txt" "${TMPD}/robots.code"; then
  SSRF_NOTE="robots.txt 리다이렉트 거부: ${SSRF_REASON}"
  : > "${TMPD}/robots.txt"
  echo "000" > "${TMPD}/robots.code"
fi
ROBOTS_CODE=$(cat "${TMPD}/robots.code")
[ "${ROBOTS_CODE}" = "000" ] && : > "${TMPD}/robots.txt"
ROBOTS_BYTES=$(wc -c < "${TMPD}/robots.txt" 2>/dev/null | tr -d ' ')
ROBOTS_BYTES=${ROBOTS_BYTES:-0}

ROBOTS_NOTE=""
case "${ROBOTS_CODE}" in
  200) ;;
  30*) ROBOTS_NOTE="리다이렉트(${ROBOTS_CODE}) — 최종 robots.txt를 따로 확인해야 한다" ;;
  4*)  ROBOTS_NOTE="robots.txt 없음(${ROBOTS_CODE}) — 대부분의 크롤러는 '제한 없음'으로 해석한다" ;;
  5*)  ROBOTS_NOTE="robots.txt 서버 오류(${ROBOTS_CODE}) — 일부 크롤러는 '일시 전체 차단'으로 해석한다" ;;
  000) ROBOTS_NOTE="robots.txt 접속 실패" ;;
esac

# ---------- 2. 봇별 판정 ----------
verdicts=$(awk -v paths="${PATHS}" -v botfile="${BOTS}" '
  BEGIN {
    nb = 0
    while ((getline line < botfile) > 0) {
      if (line == "" || line ~ /^#/) continue
      split(line, F, "\t")
      nb++; name[nb] = F[1]; tokens[nb] = F[2]; group[nb] = F[3]; kind[nb] = F[4]; watch[nb] = F[5]
    }
    close(botfile)
    inrules = 0; g = 0
  }
  {
    line = $0; sub(/\r$/, "", line); sub(/#.*/, "", line)
    gsub(/^[ \t]+|[ \t]+$/, "", line)
    # RFC 9309 §2.2: 빈 줄·주석 줄은 그룹을 끊지 않는다(연속 user-agent 줄은 한 그룹)
    if (line == "") next
    i = index(line, ":"); if (i == 0) next
    key = tolower(substr(line, 1, i - 1)); gsub(/[ \t]/, "", key)
    val = substr(line, i + 1); gsub(/^[ \t]+|[ \t]+$/, "", val)
    if (key == "user-agent") {
      if (inrules || g == 0) { g++; targets[g] = tolower(val); nr[g] = 0; inrules = 0 }
      else { targets[g] = targets[g] "," tolower(val) }
      next
    }
    if (key == "allow" || key == "disallow") {
      inrules = 1
      if (g == 0) { g = 1; targets[1] = "*"; nr[1] = 0 }
      if (val == "") next
      nr[g]++; rpat[g, nr[g]] = val; rall[g, nr[g]] = (key == "allow")
      next
    }
  }
  function pat2re(p,   out, i, ch, n, anch) {
    n = length(p); anch = 0
    if (substr(p, n, 1) == "$") { p = substr(p, 1, n - 1); anch = 1 }
    out = ""
    for (i = 1; i <= length(p); i++) {
      ch = substr(p, i, 1)
      if (ch == "*") out = out ".*"
      else if (ch == ".") out = out "\\."
      else if (ch == "+") out = out "\\+"
      else if (ch == "?") out = out "\\?"
      else if (ch == "(") out = out "\\("
      else if (ch == ")") out = out "\\)"
      else if (ch == "[") out = out "\\["
      else if (ch == "]") out = out "\\]"
      else if (ch == "{") out = out "\\{"
      else if (ch == "}") out = out "\\}"
      else if (ch == "^") out = out "\\^"
      else if (ch == "$") out = out "\\$"
      else out = out ch
    }
    if (anch) out = out "$"
    return out
  }
  function scan(pick, path,   gg, k, re) {
    BR_LEN = -1; BR_ALLOW = 1
    for (gg = 1; gg <= g; gg++) {
      if (!pick[gg]) continue
      for (k = 1; k <= nr[gg]; k++) {
        re = "^" pat2re(rpat[gg, k])
        if (path ~ re) {
          if (length(rpat[gg, k]) > BR_LEN) { BR_LEN = length(rpat[gg, k]); BR_ALLOW = rall[gg, k] }
          else if (length(rpat[gg, k]) == BR_LEN && rall[gg, k]) BR_ALLOW = 1
        }
      }
    }
  }
  function decide(token, path,   gg, any) {
    any = 0
    for (gg = 1; gg <= g; gg++) { pick[gg] = index("," targets[gg] ",", "," token ",") > 0; if (pick[gg]) any = 1 }
    # RFC 9309 §2.2.1: 이름이 맞는 그룹이 있으면 그 그룹만 본다(일치 규칙이 없으면 허용, * 로 넘어가지 않는다)
    if (any) { scan(pick, path); if (BR_LEN >= 0) return BR_ALLOW; return 1 }
    for (gg = 1; gg <= g; gg++) pick[gg] = index("," targets[gg] ",", ",*,") > 0
    scan(pick, path); if (BR_LEN >= 0) return BR_ALLOW
    return 1
  }
  END {
    n = split(paths, P, ",")
    for (b = 1; b <= nb; b++) {
      ntk = split(tokens[b], T, ",")
      blocked = 0; allowed = 0
      for (t = 1; t <= ntk; t++)
        for (p = 1; p <= n; p++) {
          if (decide(tolower(T[t]), P[p]) == 0) blocked = 1; else allowed = 1
        }
      verdict = (blocked && allowed) ? "partial" : (blocked ? "blocked" : "allowed")
      printf "%s\t%s\t%s\t%s\t%s\n", name[b], group[b], verdict, kind[b], watch[b]
    }
  }
' "${TMPD}/robots.txt")

# ---------- 3. sitemap ----------
SITEMAP_URLS="${BASE}/sitemap.xml"
SITEMAP_SOURCE="default"
from_robots=$(sed -e 's/\r$//' "${TMPD}/robots.txt" | awk 'tolower($1)=="sitemap:" {print $2}' | head -n 1)
if [ -n "${from_robots}" ]; then
  # robots.txt는 외부 데이터다. 그 안의 주소를 그대로 믿지 않고 정규화한 뒤 SSRF 검사를 거친다.
  case "${from_robots}" in
    http://*|https://*) SITEMAP_URLS="${from_robots}" ;;
    /*) SITEMAP_URLS="${BASE}${from_robots}" ;;
    *) SITEMAP_URLS="${BASE}/${from_robots}" ;;
  esac
  SITEMAP_SOURCE="robots.txt"
fi

SITEMAP_GUARD="passed"
if [ -n "${SITEMAP_FILE}" ]; then
  cp "${SITEMAP_FILE}" "${TMPD}/sitemap.xml" 2>/dev/null || : > "${TMPD}/sitemap.xml"
  echo "200" > "${TMPD}/sitemap.code"
elif ! fetch_guarded "${SITEMAP_URLS}" "${TMPD}/sitemap.xml" "${TMPD}/sitemap.code"; then
  SITEMAP_GUARD="blocked: ${SSRF_REASON}"
  : > "${TMPD}/sitemap.xml"
  echo "blocked" > "${TMPD}/sitemap.code"
fi
SITEMAP_CODE=$(cat "${TMPD}/sitemap.code")
SITEMAP_KIND="urlset"
grep -qi '<sitemapindex' "${TMPD}/sitemap.xml" 2>/dev/null && SITEMAP_KIND="sitemapindex"
[ "${SITEMAP_CODE}" = "blocked" ] && SITEMAP_KIND="none"
SITEMAP_CHILDREN=0
[ "${SITEMAP_KIND}" = "sitemapindex" ] && SITEMAP_CHILDREN=$(grep -o '<loc>' "${TMPD}/sitemap.xml" 2>/dev/null | wc -l | tr -d ' ')
FOLLOW_NOTE=""
if [ "${SITEMAP_KIND}" = "sitemapindex" ]; then
  if [ "${FOLLOW}" = 1 ]; then
    grep -o '<loc>[^<]*' "${TMPD}/sitemap.xml" | sed -e 's/^<loc>//' | head -n 5 > "${TMPD}/children.txt"
    FOLLOW_NOTE="하위 사이트맵 $(wc -l < "${TMPD}/children.txt" | tr -d ' ')개 열람(최대 5)"
    _children_ok=0; _children_blocked=0
    while IFS= read -r child; do
      [ -n "${child}" ] || continue
      if fetch_guarded "${child}" "${TMPD}/child.xml" "${TMPD}/child.code"; then
        cat "${TMPD}/child.xml" >> "${TMPD}/sitemap.xml"
        _children_ok=$((_children_ok + 1))
      else
        _children_blocked=$((_children_blocked + 1))
        SSRF_NOTE="하위 사이트맵 거부(${_children_blocked}개): ${SSRF_REASON}"
      fi
    done < "${TMPD}/children.txt"
    [ "${_children_blocked}" -eq 0 ] || FOLLOW_NOTE="${FOLLOW_NOTE} — SSRF 가드로 ${_children_blocked}개 건너뜀"
  else
    FOLLOW_NOTE="사이트맵 인덱스다. --follow를 주면 하위 사이트맵을 최대 5개까지 연다"
  fi
fi

grep -o '<loc>[^<]*' "${TMPD}/sitemap.xml" 2>/dev/null | sed -e 's/^<loc>//' \
  | grep -v '\.xml$' | sed -e 's/[[:space:]]*$//' | head -n "${MAXURLS}" > "${TMPD}/urls.txt"
sed -e 's#^[A-Za-z][A-Za-z0-9+.-]*://[^/]*##' -e 's#^$#/#' "${TMPD}/urls.txt" | sort -u > "${TMPD}/urlpaths.txt"
URL_COUNT=$(wc -l < "${TMPD}/urlpaths.txt" 2>/dev/null | tr -d ' ')
URL_COUNT=${URL_COUNT:-0}

# ---------- 4. 수신 기록 대조 ----------
SEEN_COUNT=0; COVERED=0; GAP=0; UNLISTED=0; BLOCKED_IN_LOG=""
if [ -n "${SEEN}" ] && [ -f "${SEEN}" ]; then
  awk '
    {
      if (match($0, /"path"[ \t]*:[ \t]*"[^"]*"/)) {
        s = substr($0, RSTART, RLENGTH); sub(/.*"path"[ \t]*:[ \t]*"/, "", s); sub(/"$/, "", s); print s
      } else if ($0 ~ /^\//) { print $1 }
    }' "${SEEN}" | sort -u > "${TMPD}/seen.txt"
  SEEN_COUNT=$(wc -l < "${TMPD}/seen.txt" | tr -d ' ')
  COVERED=$(comm -12 "${TMPD}/urlpaths.txt" "${TMPD}/seen.txt" | wc -l | tr -d ' ')
  GAP=$((URL_COUNT - COVERED))
  [ "${GAP}" -lt 0 ] && GAP=0
  UNLISTED=$(comm -13 "${TMPD}/urlpaths.txt" "${TMPD}/seen.txt" | wc -l | tr -d ' ')

  BLOCKED_IN_LOG=$(awk -v botfile="${BOTS}" '
    BEGIN {
      nb = 0
      while ((getline line < botfile) > 0) {
        if (line == "" || line ~ /^#/) continue
        split(line, F, "\t"); nb++; nm[nb] = F[1]; tk[nb] = tolower(F[2])
      }
      close(botfile)
    }
    {
      st = ""
      if (match($0, /"status"[ \t]*:[ \t]*[0-9]+/)) { s = substr($0, RSTART, RLENGTH); sub(/.*:[ \t]*/, "", s); st = s }
      if (st != "403" && st != "429") next
      ua = ""
      if (match($0, /"ua"[ \t]*:[ \t]*"[^"]*"/)) { s = substr($0, RSTART, RLENGTH); sub(/.*:[ \t]*"/, "", s); sub(/"$/, "", s); ua = tolower(s) }
      for (i = 1; i <= nb; i++) {
        ntk = split(tk[i], T, ",")
        for (t = 1; t <= ntk; t++) if (T[t] != "" && index(ua, T[t])) { c[nm[i] "@" st]++ }
      }
    }
    END { for (k in c) printf "%s=%d ", k, c[k] }' "${SEEN}" | sed -e 's/[[:space:]]*$//')
fi

# ---------- 5. 출력 ----------
allowed_count=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$3=="allowed" && $4!="token" && $5!="1"' | wc -l | tr -d ' ')
blocked_count=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$3=="blocked" && $4!="token" && $5!="1"' | wc -l | tr -d ' ')
blocked_list=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$3=="blocked" && $4!="token" && $5!="1"{printf "%s ", $1}' | sed -e 's/[[:space:]]*$//')
partial_list=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$3=="partial" && $4!="token" && $5!="1"{printf "%s ", $1}' | sed -e 's/[[:space:]]*$//')
watch_summary=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$4!="token" && $5=="1"{printf "%s=%s ", $1, $3}' | sed -e 's/[[:space:]]*$//')
token_verdict=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$4=="token"{printf "%s=%s ", $1, $3}' | sed -e 's/[[:space:]]*$//')
# 정본(참고·robots 토큰 제외) 봇 수 — 목록이 늘면 숫자도 따라간다(하드코딩하지 않는다).
core_count=$(printf '%s\n' "${verdicts}" | awk -F'\t' '$4!="token" && $5!="1"' | wc -l | tr -d ' ')

json_esc() { printf '%s' "${1}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

if [ "${JSON}" = 1 ]; then
  printf '{\n'
  printf '  "schema": "velnoc.access_check.v1",\n'
  printf '  "host": "%s",\n' "$(json_esc "${HOST}")"
  printf '  "ssrf_guard": "passed",\n'
  printf '  "ssrf_dns_checked": %s,\n' "$([ "${SSRF_DNS_CHECK}" = 1 ] && echo true || echo false)"
  printf '  "ssrf_note": "%s",\n' "$(json_esc "${SSRF_NOTE}")"
  printf '  "robots_status": "%s",\n' "${ROBOTS_CODE}"
  printf '  "robots_bytes": %s,\n' "${ROBOTS_BYTES}"
  printf '  "robots_note": "%s",\n' "$(json_esc "${ROBOTS_NOTE}")"
  printf '  "paths_checked": "%s",\n' "$(json_esc "${PATHS}")"
  printf '  "bots_allowed": %s,\n' "${allowed_count}"
  printf '  "bots_blocked": %s,\n' "${blocked_count}"
  printf '  "watch_summary": "%s",\n' "$(json_esc "${watch_summary}")"
  printf '  "blocked_names": "%s",\n' "$(json_esc "${blocked_list}")"
  printf '  "partial_names": "%s",\n' "$(json_esc "${partial_list}")"
  printf '  "robots_token": "%s",\n' "$(json_esc "${token_verdict}")"
  printf '  "sitemap_url": "%s",\n' "$(json_esc "${SITEMAP_URLS}")"
  printf '  "sitemap_source": "%s",\n' "${SITEMAP_SOURCE}"
  printf '  "sitemap_guard": "%s",\n' "$(json_esc "${SITEMAP_GUARD}")"
  printf '  "sitemap_status": "%s",\n' "${SITEMAP_CODE}"
  printf '  "sitemap_kind": "%s",\n' "${SITEMAP_KIND}"
  printf '  "sitemap_children": %s,\n' "${SITEMAP_CHILDREN:-0}"
  printf '  "sitemap_urls": %s,\n' "${URL_COUNT}"
  printf '  "seen_paths": %s,\n' "${SEEN_COUNT}"
  printf '  "covered": %s,\n' "${COVERED}"
  printf '  "gap": %s,\n' "${GAP}"
  printf '  "unlisted": %s,\n' "${UNLISTED}"
  printf '  "blocked_in_log": "%s",\n' "$(json_esc "${BLOCKED_IN_LOG}")"
  printf '  "bots": ['
  first=1
  while IFS="${TAB}" read -r n grp v k w; do
    [ -n "${n}" ] || continue
    if [ "${first}" = 1 ]; then first=0; else printf ', '; fi
    printf '{"name": "%s", "group": "%s", "verdict": "%s", "kind": "%s", "core": %s}' "$(json_esc "${n}")" "${grp}" "${v}" "${k:-ua}" "$([ "${w:-0}" = "1" ] && echo false || echo true)"
  done <<EOF
${verdicts}
EOF
  printf ']\n}\n'
else
  echo "access_check v1"
  echo "host            ${HOST}"
  echo "ssrf_guard      passed$([ "${SSRF_DNS_CHECK}" = 1 ] && echo '' || echo '  (dns 검사 생략)')  (공개 주소만 요청)"
  [ -n "${SSRF_NOTE}" ] && echo "ssrf_note       ${SSRF_NOTE}"
  echo "robots          ${ROBOTS_CODE}  ${ROBOTS_BYTES}B  ${BASE}/robots.txt"
  [ -n "${ROBOTS_NOTE}" ] && echo "robots_note     ${ROBOTS_NOTE}"
  echo "paths_checked   ${PATHS}"
  echo "bots_core       allowed ${allowed_count} / blocked ${blocked_count}   (판정 ${core_count}종 = 정본 + 확장; 아래 [참고]·robots 토큰 줄은 집계 밖)"
  [ -n "${watch_summary}" ] && echo "bots_watch      ${watch_summary}   (참고 — 판정 밖)"
  [ -n "${blocked_list}" ] && echo "blocked         ${blocked_list}"
  [ -n "${partial_list}" ] && echo "partial         ${partial_list}"
  [ -n "${token_verdict}" ] && echo "robots_token    ${token_verdict}  (크롤러 UA가 아니라 robots 제어 토큰)"
  echo "sitemap         ${SITEMAP_CODE}  ${SITEMAP_KIND}  ${SITEMAP_URLS}"
  [ "${SITEMAP_SOURCE}" = "robots.txt" ] && echo "sitemap_source  robots.txt (외부 데이터 — 검사 후 요청)"
  [ "${SITEMAP_GUARD}" = "passed" ] || echo "sitemap_guard   ${SITEMAP_GUARD}"
  [ -n "${FOLLOW_NOTE}" ] && echo "sitemap_note    ${FOLLOW_NOTE}"
  echo "sitemap_urls    ${URL_COUNT}"
  if [ -n "${SEEN}" ]; then
    echo "seen_paths      ${SEEN_COUNT}"
    echo "coverage        covered ${COVERED} / gap ${GAP} / unlisted ${UNLISTED}"
    [ -n "${BLOCKED_IN_LOG}" ] && echo "blocked_in_log  ${BLOCKED_IN_LOG}"
  fi
  echo "bots_detail:"   # 판정 25줄 + robots 토큰·참고 2줄 = 27줄. 아래 표시가 붙은 줄은 집계 밖이다.
  printf '%s\n' "${verdicts}" | awk -F'\t' 'NF>=3 { printf "  %-20s %-14s %-10s %s\n", $1, $2, $3, ($4=="token" ? "(robots 토큰 — 방문 집계 대상 아님)" : ($5=="1" ? "[참고]" : "")) }'
fi
