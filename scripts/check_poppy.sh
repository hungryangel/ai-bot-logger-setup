#!/usr/bin/env sh
# check_poppy.sh — Poppy(Personal Agent Protocol) 1.0 발견 문서가 "에이전트가 쓸 수 있는 상태"인지 점검한다.
#
#   ① 전송: https://{host}/.well-known/poppy.json 이 인증 없이 200·application/json 으로 열리는가,
#      이동(리다이렉트)이 전부 HTTPS인가, 마지막 주소의 경로가 정확히 그 경로이고 쿼리가 없는가
#   ② 문서: protocol_version·organization·채널(agent·apis·web 중 하나 이상)이 사양대로인가,
#      organization.domain이 문서를 실제로 내준 호스트와 같은가
#   ③ 발급자: https://{host}/.well-known/oauth-protected-resource 가 404(발급자 없음)인가,
#      있다면 문서의 auth와 맞는가. 200 HTML·403·5xx·시간 초과는 '없음'이 아니라 판정 실패다
#   ④ 별칭(--alias): www 같은 별칭 호스트가 같은 문서로 넘어가는가
#
# 기준: https://personalagentprotocol.org/docs/1.0/spec §3·§3.1·§3.2 (2026-12-19 확인)
# 비공식 진단기다 — 공식 Company Validator를 대신하지 않는다. 대외 공지 전 최종 확인은 그쪽으로 한다.
#
# 하는 것  : 발견 문서·보호 리소스 메타데이터 GET(각 1회, 이동은 한 홉씩 최대 5회), 저장된 파일 판정
# 안 하는 것: 로그인·토큰 발급·세션 시작, 에이전트 흉내, 사이트 수정, 문서 속 endpoint 호출
# 판정이 말하지 않는 것: "에이전트가 실제로 찾아왔다"·"세션이 열렸다"는 이 진단과 무관하다(수신기 신호 장부 참고).
#
# SSRF 방어
#   https + 공개 인터넷 주소만 요청한다(lib/ssrf_guard.sh). 이동할 주소도 한 홉씩 같은 검사를 통과해야
#   요청한다 — 응답의 Location은 외부에서 온 데이터다. 문서 안의 endpoint·url은 요청하지 않는다.
#
# 사용
#   ./check_poppy.sh https://example.com
#   ./check_poppy.sh example.com --alias www.example.com --json
#   ./check_poppy.sh example.com --save ./evidence/poppy-20261219      # 받은 응답을 증거로 보관
#   ./check_poppy.sh --file ./public/.well-known/poppy.json --domain example.com   # 배포 전 오프라인 판정
#   ./check_poppy.sh --replay ./evidence/poppy-20261219                # 보관한 응답으로 재판정(네트워크 0)
#
# 옵션
#   --file F        네트워크 대신 저장된 poppy.json 을 판정(전송·발급자는 보지 않는다 → skip)
#   --domain HOST   --file 과 함께: 이 문서를 내줄 호스트(organization.domain 대조)
#   --alias A,B     별칭 호스트(쉼표로 여러 개) — 같은 문서로 넘어가는지 확인
#   --save DIR      받은 응답(이동 기록·본문·Content-Type·발급자 응답)을 DIR에 보관
#   --replay DIR    --save 로 보관한 응답으로 다시 판정
#   --timeout N     초(기본 15) · --json 기계용 출력
#   --no-dns        DNS 조회로 사설 IP를 판별하지 않는다(리터럴 주소 차단은 유지)
#
# 종료 코드: 0 = 통과(ready / document_valid), 1 = 필수 항목 실패(not_ready),
#            2 = 사용법 오류 또는 SSRF 방어에 의한 거부, 3 = 판정 불가(undetermined — 통과도 실패도 아님)

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
JUDGE="${HERE}/lib/poppy_check.mjs"

if [ -f "${HERE}/lib/ssrf_guard.sh" ]; then
  . "${HERE}/lib/ssrf_guard.sh"
else
  echo "SSRF 가드(${HERE}/lib/ssrf_guard.sh)를 찾을 수 없습니다. 요청을 보내지 않습니다." >&2
  exit 2
fi

URL=""
JSON=0
FILE=""
DOMAIN=""
ALIASES=""
SAVE=""
REPLAY=""
TIMEOUT=15
DO_DNS=1
MAX_HOPS=5
MAX_BYTES=262144
UA="velnoc-poppy-check/0.1 (+https://velnoc.com; harmless GET)"
WELL_KNOWN="/.well-known/poppy.json"
PRM_PATH="/.well-known/oauth-protected-resource"

usage() { sed -n '2,200p' "${0}" | sed -n '/^#/!q;p' | sed -e 's/^# \{0,1\}//'; exit 2; }

while [ $# -gt 0 ]; do
  case "${1}" in
    --json) JSON=1 ;;
    --file) [ $# -ge 2 ] || usage; FILE="${2}"; shift ;;
    --domain) [ $# -ge 2 ] || usage; DOMAIN="${2}"; shift ;;
    --alias) [ $# -ge 2 ] || usage; ALIASES="${2}"; shift ;;
    --save) [ $# -ge 2 ] || usage; SAVE="${2}"; shift ;;
    --replay) [ $# -ge 2 ] || usage; REPLAY="${2}"; shift ;;
    --timeout) [ $# -ge 2 ] || usage; TIMEOUT="${2}"; shift ;;
    --no-dns) DO_DNS=0 ;;
    -h|--help) usage ;;
    -*) echo "unknown option: ${1}" >&2; usage ;;
    *) URL="${1}" ;;
  esac
  shift
done

command -v node >/dev/null 2>&1 || { echo "node(18 이상)가 필요합니다 — 판정은 lib/poppy_check.mjs가 합니다." >&2; exit 2; }
[ -f "${JUDGE}" ] || { echo "판정 모듈을 찾을 수 없습니다: ${JUDGE}" >&2; exit 2; }
case "${TIMEOUT}" in ''|*[!0-9]*) echo "--timeout 은 초 단위 정수입니다." >&2; exit 2 ;; esac

judge() { # 판정 모듈 호출 — 종료 코드를 그대로 돌려준다
  if [ "${JSON}" = 1 ]; then node "${JUDGE}" "$@" --json; else node "${JUDGE}" "$@"; fi
}

host_of() { printf '%s' "${1}" | sed -e 's#^[A-Za-z][A-Za-z0-9+.-]*://##' -e 's#[/?#].*$##' -e 's#^.*@##' | tr 'A-Z' 'a-z'; }

# ---------- A. 오프라인: 저장된 문서만 판정 ----------
if [ -n "${FILE}" ]; then
  [ -z "${URL}" ] && [ -z "${REPLAY}" ] || { echo "--file 은 주소·--replay 와 함께 쓰지 않습니다." >&2; exit 2; }
  [ -f "${FILE}" ] || { echo "파일을 찾을 수 없습니다: ${FILE}" >&2; exit 2; }
  if [ -n "${DOMAIN}" ]; then
    judge --mode offline --target "file:${FILE}" --file "${FILE}" --domain "$(host_of "${DOMAIN}")"
  else
    judge --mode offline --target "file:${FILE}" --file "${FILE}"
  fi
  exit $?
fi

# ---------- B. 재판정: 보관한 응답으로 ----------
run_judge_on() { # $1 = 응답이 담긴 디렉터리  $2 = 표시할 대상
  _dir="${1}"
  set -- --mode online --target "${2}" --hops "${_dir}/hops.tsv" --file "${_dir}/body" \
         --content-type "$(cat "${_dir}/content-type" 2>/dev/null)"
  if [ -f "${_dir}/prm.status" ]; then
    set -- "$@" --prm-status "$(cat "${_dir}/prm.status")" --prm-file "${_dir}/prm.body"
  fi
  if [ -s "${_dir}/aliases.tsv" ]; then set -- "$@" --aliases "${_dir}/aliases.tsv"; fi
  judge "$@"
}

if [ -n "${REPLAY}" ]; then
  [ -z "${URL}" ] || { echo "--replay 는 주소와 함께 쓰지 않습니다." >&2; exit 2; }
  [ -f "${REPLAY}/hops.tsv" ] || { echo "보관한 응답을 찾을 수 없습니다: ${REPLAY}/hops.tsv" >&2; exit 2; }
  [ -f "${REPLAY}/body" ] || : > "${REPLAY}/body"
  _target=$(cat "${REPLAY}/target" 2>/dev/null)
  run_judge_on "${REPLAY}" "${_target:-replay:${REPLAY}}"
  exit $?
fi

# ---------- C. 온라인 ----------
[ -n "${URL}" ] || usage
command -v curl >/dev/null 2>&1 || { echo "curl이 필요합니다." >&2; exit 2; }

case "${URL}" in
  *://*) ;;                     # 스킴이 있으면 그대로 두고 SSRF 가드가 판단한다
  *) URL="https://${URL}" ;;
esac
[ "${DO_DNS}" = 0 ] && ssrf_guard_dns 0
if ! ssrf_guard_url "${URL}"; then
  ssrf_guard_message "${URL}" >&2
  exit 2
fi
HOST=$(host_of "${URL}")
START="https://${HOST}${WELL_KNOWN}"   # 발견 주소는 사양이 정한 하나뿐이다 — 입력의 경로·쿼리는 쓰지 않는다

TMPD=$(mktemp -d 2>/dev/null || mktemp -d -t poppycheck)
trap 'rm -rf "${TMPD}"' EXIT INT TERM

# 한 홉씩 따라가며 기록한다. 기록: "<상태>\t<주소>" — 상태는 HTTP 코드, 000(응답 없음),
# insecure(HTTPS가 아닌 주소 — 따라가지 않음), guard(내부 주소 — 요청하지 않음), loop(이동 횟수 초과)
follow() { # $1 시작 주소  $2 결과 디렉터리
  _u="${1}"; _d="${2}"; _n=0
  : > "${_d}/hops.tsv"; : > "${_d}/body"; : > "${_d}/content-type"
  while : ; do
    case "${_u}" in
      https://*) ;;
      *) printf 'insecure\t%s\n' "${_u}" >> "${_d}/hops.tsv"; return 0 ;;
    esac
    if ! ssrf_guard_url "${_u}"; then printf 'guard\t%s\n' "${_u}" >> "${_d}/hops.tsv"; return 0; fi
    _r=$(curl -sS -o "${_d}/body" --max-time "${TIMEOUT}" --max-filesize "${MAX_BYTES}" -A "${UA}" \
               -H 'Accept: application/json' --proto '=https' --max-redirs 0 \
               -w '%{http_code}\t%{redirect_url}\t%{content_type}' "${_u}" 2>/dev/null)
    _rc=$?
    if [ "${_rc}" -ne 0 ]; then
      : > "${_d}/body"
      printf '000\t%s\n' "${_u}" >> "${_d}/hops.tsv"; return 0
    fi
    _c=$(printf '%s' "${_r}" | awk -F'\t' '{print $1}')
    _l=$(printf '%s' "${_r}" | awk -F'\t' '{print $2}')
    _t=$(printf '%s' "${_r}" | awk -F'\t' '{print $3}')
    printf '%s\t%s\n' "${_c}" "${_u}" >> "${_d}/hops.tsv"
    case "${_c}" in
      301|302|303|307|308)
        [ -n "${_l}" ] || return 0
        _n=$((_n + 1))
        if [ "${_n}" -gt "${MAX_HOPS}" ]; then printf 'loop\t%s\n' "${_l}" >> "${_d}/hops.tsv"; return 0; fi
        _u="${_l}"
        ;;
      *) printf '%s' "${_t}" > "${_d}/content-type"; return 0 ;;
    esac
  done
}

last_status() { tail -n 1 "${1}/hops.tsv" | awk -F'\t' '{print $1}'; }
last_url() { tail -n 1 "${1}/hops.tsv" | awk -F'\t' '{print $2}'; }

printf '%s' "${START}" > "${TMPD}/target"
follow "${START}" "${TMPD}"

# 발급자 유무 — 문서를 내준 호스트의 보호 리소스 메타데이터(RFC 9728). 이동은 따라가지 않는다.
if [ "$(last_status "${TMPD}")" = "200" ]; then
  FINAL_HOST=$(host_of "$(last_url "${TMPD}")")
  PRM_URL="https://${FINAL_HOST}${PRM_PATH}"
  : > "${TMPD}/prm.body"
  if ssrf_guard_url "${PRM_URL}"; then
    _ps=$(curl -sS -o "${TMPD}/prm.body" --max-time "${TIMEOUT}" --max-filesize "${MAX_BYTES}" -A "${UA}" \
               -H 'Accept: application/json' --proto '=https' --max-redirs 0 -w '%{http_code}' "${PRM_URL}" 2>/dev/null)
    [ $? -eq 0 ] || { _ps="000"; : > "${TMPD}/prm.body"; }
  else
    _ps="000"
  fi
  printf '%s' "${_ps}" > "${TMPD}/prm.status"
fi

# 별칭 호스트 — 같은 발견 경로가 어디에서 끝나는지만 본다.
: > "${TMPD}/aliases.tsv"
if [ -n "${ALIASES}" ]; then
  _i=0
  for _a in $(printf '%s' "${ALIASES}" | tr ',' ' '); do
    _ah=$(host_of "${_a}")
    [ -n "${_ah}" ] || continue
    _i=$((_i + 1))
    mkdir -p "${TMPD}/alias-${_i}"
    if ssrf_guard_url "https://${_ah}${WELL_KNOWN}"; then
      follow "https://${_ah}${WELL_KNOWN}" "${TMPD}/alias-${_i}"
      _hops=$(wc -l < "${TMPD}/alias-${_i}/hops.tsv" | tr -d ' ')
      printf '%s\t%s\t%s\t%s\n' "${_ah}" "$(last_status "${TMPD}/alias-${_i}")" "$(last_url "${TMPD}/alias-${_i}")" "$((_hops - 1))" >> "${TMPD}/aliases.tsv"
    else
      printf '%s\t%s\t%s\t%s\n' "${_ah}" "guard" "https://${_ah}${WELL_KNOWN}" "0" >> "${TMPD}/aliases.tsv"
    fi
    rm -rf "${TMPD}/alias-${_i}"
  done
fi

if [ -n "${SAVE}" ]; then
  mkdir -p "${SAVE}" || { echo "보관 디렉터리를 만들 수 없습니다: ${SAVE}" >&2; exit 2; }
  for _f in target hops.tsv body content-type prm.status prm.body aliases.tsv; do
    [ -f "${TMPD}/${_f}" ] && cp "${TMPD}/${_f}" "${SAVE}/${_f}"
  done
fi

run_judge_on "${TMPD}" "${START}"
exit $?
