#!/usr/bin/env sh
# detect_stack.sh — 하나의 URL로 "이 홈페이지가 무엇으로 만들어졌고, AI 봇 기록을
# 지금 남길 수 있는 상태인지"를 판별한다. 판별만 한다. 아무것도 바꾸지 않는다.
#
# 무엇을 하는가 (그리고 무엇을 하지 않는가)
#   하는 것   : GET 요청 1회(+ www 확인 1회), 응답 헤더·리다이렉트·본문 앞 64KB·DNS 조회
#   안 하는 것: 로그인, POST, 폼 제출, 크롤링, robots 무시, 사이트 수정, 저장
#   남기는 것 : 없음. 요청은 사용자가 지정한 URL로만 나가고, 결과는 화면에만 출력된다(파일 저장 안 함)
#
# 사용
#   ./detect_stack.sh https://example.com
#   ./detect_stack.sh example.com --json
#   ./detect_stack.sh --headers-file saved.headers --body-file saved.html   # 오프라인 판별(테스트용)
#
# 옵션
#   --json            기계가 읽는 JSON으로 출력
#   --headers-file F  네트워크 대신 저장된 curl -D 헤더 파일로 판별
#   --body-file F     저장된 본문으로 판별(헤더 파일과 함께 쓸 때)
#   --timeout N       초 (기본 15)
#   --no-dns          DNS 조회 생략
#   --no-body         본문 표지 검사 생략 (헤더만)
#   --no-www          www 확인 생략
#
# SSRF 방어
#   http/https + 공개 인터넷 주소만 요청한다. localhost·사설 대역(10/8·172.16/12·192.168/16·127/8)·
#   링크로컬·클라우드 메타데이터(169.254/16)·IPv6 루프백/링크로컬·비-HTTP(S) 스킴(file:// 등)은
#   요청 전에 거부한다. 리다이렉트도 한 홉씩 따라가며 매번 다시 검사한다(lib/ssrf_guard.sh).
#
# 종료 코드: 0 = 판별 완료(unknown 포함), 2 = 사용법 오류 또는 SSRF 방어에 의한 거부,
#            3 = 요청 실패(네트워크)
#
# 요구: curl. DNS는 dig → nslookup → DNS-over-HTTPS(Google) 순으로 조회하며, --no-dns로 끈다.
#       --no-dns는 SSRF 가드의 DNS 검사도 함께 끈다(리터럴 사설 주소 차단은 그대로 작동).

set -u

HERE=$(cd "$(dirname "$0")" && pwd)
if [ -f "${HERE}/lib/ssrf_guard.sh" ]; then
  . "${HERE}/lib/ssrf_guard.sh"
else
  echo "SSRF 가드(${HERE}/lib/ssrf_guard.sh)를 찾을 수 없습니다. 요청을 보내지 않습니다." >&2
  exit 2
fi

VERSION="0.1.1"
UA="velnoc-stack-detect/${VERSION} (+https://velnoc.com; harmless GET; contact: hello@velnoc.com)"
URL=""
JSON=0
HDRFILE=""
BODYFILE=""
TIMEOUT=15
DO_DNS=1
DO_BODY=1
DO_WWW=1

usage() {
  sed -n '2,200p' "${0}" | sed -n '/^#/!q;p' | sed -e 's/^# \{0,1\}//'
  exit 2
}

while [ $# -gt 0 ]; do
  case "${1}" in
    --json) JSON=1 ;;
    --headers-file) [ $# -ge 2 ] || usage; HDRFILE="${2}"; shift ;;
    --body-file) [ $# -ge 2 ] || usage; BODYFILE="${2}"; shift ;;
    --timeout) [ $# -ge 2 ] || usage; TIMEOUT="${2}"; shift ;;
    --no-dns) DO_DNS=0 ;;
    --no-body) DO_BODY=0 ;;
    --no-www) DO_WWW=0 ;;
    -h|--help) usage ;;
    -*) echo "unknown option: ${1}" >&2; usage ;;
    *) URL="${1}" ;;
  esac
  shift
done

[ -n "${URL}" ] || [ -n "${HDRFILE}" ] || usage
command -v curl >/dev/null 2>&1 || { echo "curl이 필요합니다." >&2; exit 2; }

# 오프라인 모드(--headers-file)와 --no-dns 에서는 DNS 조회로 사설 IP를 판별하지 않는다.
# 리터럴 사설·루프백 주소와 비-HTTP(S) 스킴 차단은 두 모드에서도 그대로 작동한다.
if [ -n "${HDRFILE}" ] || [ "${DO_DNS}" = 0 ]; then ssrf_guard_dns 0; fi

TMPD=$(mktemp -d 2>/dev/null || mktemp -d -t stackdetect)
trap 'rm -rf "${TMPD}"' EXIT INT TERM
HDR="${TMPD}/headers"
BODY="${TMPD}/body"
BODYL="${TMPD}/body.lower"
FINAL="${TMPD}/final.hdr"
EVID="${TMPD}/evidence"
: > "${EVID}"

ev() { printf '%s\n' "${1}" >> "${EVID}"; }

# ---------- 1. 대상 정규화 ----------
if [ -n "${URL}" ]; then
  case "${URL}" in
    *://*) ;;                     # 스킴이 있으면 그대로 두고 SSRF 가드가 판단한다
    *) URL="https://${URL}" ;;
  esac
  rawhost=$(printf '%s' "${URL}" | sed -e 's#^[A-Za-z][A-Za-z0-9+.-]*://##' -e 's#[/?#].*$##' -e 's#:.*$##' | tr 'A-Z' 'a-z')
  HAD_WWW=0
  case "${rawhost}" in
    www.*) HAD_WWW=1 ;;
  esac
  HOST=$(printf '%s' "${rawhost}" | sed -e 's/^www\.//')
  LABELS=$(printf '%s' "${HOST}" | awk -F. '{print NF}')
  APEX=$(printf '%s' "${HOST}" | awk -F. '{if (NF>=2) printf "%s.%s", $(NF-1), $NF; else print $0}')
else
  HOST="(offline)"
  LABELS=0
  APEX=""
  HAD_WWW=0
fi

# ---------- 1-1. SSRF 방어 (요청 전에 대상 검사) ----------
SSRF_NOTE=""
if [ -n "${URL}" ]; then
  if ! ssrf_guard_url "${URL}"; then
    ssrf_guard_message "${URL}" >&2
    exit 2
  fi
  [ "${SSRF_DNS_CHECK}" = 1 ] || SSRF_NOTE=" (dns 검사 생략)"
fi

# ---------- 2. 요청 ----------
HTTP_STATUS="000"
FINAL_URL=""
REDIRECTS="0"
FETCH_NOTE=""

if [ -n "${HDRFILE}" ]; then
  cp "${HDRFILE}" "${HDR}" 2>/dev/null || { echo "헤더 파일을 읽을 수 없습니다: ${HDRFILE}" >&2; exit 2; }
  HTTP_STATUS=$(tr -d '\r' < "${HDR}" | grep -E '^HTTP/' | tail -n 1 | awk '{print $2}')
  HTTP_STATUS=${HTTP_STATUS:-000}
  [ -n "${BODYFILE}" ] && cp "${BODYFILE}" "${BODY}" 2>/dev/null
  FETCH_NOTE="offline (saved files)"
else
  # 라이브: 리다이렉트를 한 홉씩 직접 따라가며, 매 홉의 목적지를 SSRF 가드로 다시 검사한다.
  # 공개 사이트가 302로 http://169.254.169.254/ 를 가리키는 경우를 막기 위해서다.
  _cur="${URL}"
  _hops=0
  : > "${HDR}"
  while : ; do
    if ! ssrf_guard_url "${_cur}"; then
      if [ "${_hops}" -eq 0 ]; then
        ssrf_guard_message "${_cur}" >&2
        exit 2
      fi
      FETCH_NOTE="redirect_blocked: ${SSRF_REASON}"
      HTTP_STATUS="000"
      break
    fi
    meta=$(curl -sS -D "${TMPD}/hop.hdr" -o "${BODY}" --max-time "${TIMEOUT}" -A "${UA}" \
                --proto '=http,https' --proto-redir '=http,https' --max-redirs 0 \
                -w '%{http_code}\t%{redirect_url}' "${_cur}" 2>"${TMPD}/err")
    rc=$?
    cat "${TMPD}/hop.hdr" >> "${HDR}" 2>/dev/null
    if [ "${rc}" -ne 0 ]; then
      FETCH_NOTE="curl_exit_${rc}: $(tr -d '\r' < "${TMPD}/err" | head -n 1)"
      HTTP_STATUS="000"
      break
    fi
    _code=$(printf '%s' "${meta}" | awk -F'\t' '{print $1}')
    _loc=$(printf '%s' "${meta}" | awk -F'\t' '{print $2}')
    HTTP_STATUS="${_code}"
    FINAL_URL="${_cur}"
    case "${_code}" in
      301|302|303|307|308) ;;
      *) break ;;
    esac
    [ -n "${_loc}" ] || break
    if [ "${_hops}" -ge 3 ]; then
      FETCH_NOTE="redirect_limit: ${_hops}홉에서 중지"
      break
    fi
    _hops=$((_hops + 1))
    _cur="${_loc}"
  done
  REDIRECTS="${_hops}"
fi
FINAL_URL=${FINAL_URL:-${URL}}

# 마지막 응답 블록만 남긴다(리다이렉트 체인에서 최종 헤더).
tr -d '\r' < "${HDR}" | awk 'BEGIN{RS=""} {b=$0} END{print b}' > "${FINAL}" 2>/dev/null || : > "${FINAL}"

hhas() { grep -iq "^$1:" "${FINAL}" 2>/dev/null; }
hval() { grep -i "^$1:" "${FINAL}" 2>/dev/null | tail -n 1 | sed -e 's/^[^:]*:[[:space:]]*//' -e 's/[[:space:]]*$//'; }
hall() { tr -d '\r' < "${HDR}"; }

if [ "${DO_BODY}" = 1 ] && [ -s "${BODY}" ]; then
  head -c 65536 "${BODY}" | LC_ALL=C tr 'A-Z' 'a-z' > "${BODYL}"
else
  : > "${BODYL}"
fi
bc() { [ -s "${BODYL}" ] || { echo 0; return; }; grep -o -- "$1" "${BODYL}" 2>/dev/null | wc -l | tr -d ' '; }

SERVER=$(hval 'server')
EDGE="none"
CMS="none"
FRAMEWORK="none"

# ---------- 3. 엣지(CDN) ----------
if hhas 'cf-ray' || [ "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" = "cloudflare" ]; then
  EDGE="cloudflare"
  ev "header: $(hhas 'cf-ray' && echo 'cf-ray 있음' || echo 'server: cloudflare')"
elif hhas 'x-amz-cf-id' || [ "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" = "cloudfront" ]; then
  EDGE="cloudfront"
  ev "header: x-amz-cf-id / server: CloudFront"
elif hhas 'x-fastly-request-id'; then
  EDGE="fastly"
  ev "header: x-fastly-request-id"
fi

# ---------- 4. 플랫폼(무엇이 응답하는가) ----------
PLATFORM="unknown"
CONF="low"
setp() { PLATFORM="${1}"; CONF="${2}"; }
lmatch() { case "${HOST}" in $1) return 0 ;; esac; return 1; }

# 빌더(코드 없음) — 도메인 꼬리와 본문 표지를 함께 본다.
if lmatch '*.imweb.me'; then
  setp imweb high; ev "host: *.imweb.me"
elif [ "$(bc 'imwebvssid')" -ge 1 ] || [ "$(bc 'imweb\.me')" -ge 2 ] || [ "$(bc '아임웹')" -ge 1 ]; then
  setp imweb medium; ev "body: imweb 표지 $(bc 'imweb')회"
elif lmatch '*.cafe24.com'; then
  setp cafe24 high; ev "host: *.cafe24.com"
elif [ "$(bc 'cafe24')" -ge 3 ]; then
  setp cafe24 medium; ev "body: cafe24 표지 $(bc 'cafe24')회"
elif hhas 'x-shopid' || hhas 'x-shopify-stage' || hhas 'shopify-complexity-score' || hhas 'x-sorting-hat-shopid'; then
  setp shopify high; ev "header: x-shopify-* / shopify-complexity-score"
elif hhas 'x-wix-request-id' || hhas 'x-meta-site-is-wix-site'; then
  setp wix high; ev "header: x-wix-request-id / x-meta-site-is-wix-site"
# 코드 플랫폼
elif hhas 'x-vercel-id' || [ "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" = "vercel" ]; then
  setp vercel high; ev "header: server: Vercel / x-vercel-id"
elif hhas 'x-nf-request-id' || [ "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" = "netlify" ]; then
  setp netlify high; ev "header: x-nf-request-id / server: Netlify"
elif hhas 'x-github-request-id' || [ "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" = "github.com" ]; then
  setp github-pages medium; ev "header: x-github-request-id / server: GitHub.com"
# 일반 서버
elif [ -n "${SERVER}" ]; then
  case "$(printf '%s' "${SERVER}" | tr 'A-Z' 'a-z')" in
    nginx*) setp nginx medium; ev "header: server: ${SERVER}" ;;
    apache*) setp apache medium; ev "header: server: ${SERVER}" ;;
    openresty*) setp openresty medium; ev "header: server: ${SERVER}" ;;
    iis*|microsoft-iis*) setp iis medium; ev "header: server: ${SERVER}" ;;
    *) setp unknown low; ev "header: server: ${SERVER} (미분류)" ;;
  esac
else
  setp unknown low; ev "header: 판별 표지 없음"
fi

# CMS·프레임워크는 별도 층으로 둔다(호스팅과 CMS는 다른 질문이다).
if hhas 'x-pingback' || grep -qi 'rel="https://api.w.org/"' "${FINAL}" 2>/dev/null \
   || [ "$(bc 'wp-content')" -ge 3 ] || [ "$(bc 'name="generator" content="wordpress')" -ge 1 ]; then
  CMS="wordpress"; ev "wordpress 표지: wp-content $(bc 'wp-content')회 / wp-json/api.w.org"
fi
if hhas 'x-powered-by' && printf '%s' "$(hval 'x-powered-by')" | grep -qi 'next.js'; then
  FRAMEWORK="nextjs"; ev "header: x-powered-by: $(hval 'x-powered-by')"
elif [ "$(bc '__next_data__')" -ge 1 ] || [ "$(bc '/_next/static')" -ge 1 ]; then
  FRAMEWORK="nextjs"; ev "body: __NEXT_DATA__ / _next/static"
elif hhas 'x-nextjs-cache'; then
  FRAMEWORK="nextjs"; ev "header: x-nextjs-cache"
fi

# 워드프레스인데 호스팅 표지가 없으면 플랫폼을 워드프레스로 올린다.
if [ "${PLATFORM}" = "unknown" ] && [ "${CMS}" = "wordpress" ]; then
  PLATFORM="wordpress"; CONF="medium"
fi

# 응답 자체가 없으면 그것이 답이다(추측하지 않는다).
if [ "${HTTP_STATUS}" = "000" ]; then
  PLATFORM="unreachable"; CONF="low"; CMS="none"; FRAMEWORK="none"; EDGE="none"
  [ -z "$(grep -c 'http:' "${EVID}")" ] && ev "http: 응답 없음 - ${FETCH_NOTE:-unknown}"
fi

# Cloudflare가 앞단인데 오리진 표지가 없으면, 오리진을 추측하지 않고 '앞단만 확인됨'으로 둔다.
if [ "${PLATFORM}" = "unknown" ] && [ "${EDGE}" = "cloudflare" ]; then
  PLATFORM="cloudflare_fronted"; CONF="medium"
  ev "header: cf-ray만 있고 오리진 표지 없음(오리진 불명)"
fi

# ---------- 5. DNS ----------
# 로컬 도구(dig·nslookup)를 먼저 쓴다. 둘 다 없으면 DNS-over-HTTPS(Google)로 1회만 묻고 그 사실을 표시한다.
NS_LIST=""
NS_PROVIDER="unknown"
NS_SOURCE="none"
CNAME_CHAIN=""

dns_lookup() { # $1 = type, $2 = name. 도구 선택은 밖에서 한 번만 한다(서브셸에서 변수가 사라지지 않게).
  case "${DNS_TOOL}" in
    dig)
      dig +short "${1}" "${2}" 2>/dev/null | tr '\n' ' ' | sed -e 's/[[:space:]]*$//'
      ;;
    nslookup)
      if [ "${1}" = "NS" ]; then pat='nameserver'; else pat='canonical name'; fi
      nslookup -type="${1}" "${2}" 2>/dev/null | awk -F'= ' -v pat="${pat}" 'index($0, pat) {print $2}' | tr '\n' ' ' | sed -e 's/[[:space:]]*$//'
      ;;
    doh)
      # Answer 배열만 본다(Authority의 SOA를 답으로 오인하지 않게).
      curl -sS --max-time 8 -H 'accept: application/dns-json' \
        "https://dns.google/resolve?name=${2}&type=${1}" 2>/dev/null \
        | grep -o '"Answer":\[[^]]*\]' | grep -o '"data":"[^"]*"' \
        | sed -e 's/^"data":"//' -e 's/"$//' | tr '\n' ' ' | sed -e 's/[[:space:]]*$//'
      ;;
    *)
      ;;
  esac
}

if command -v dig >/dev/null 2>&1; then DNS_TOOL="dig"; NS_SOURCE="dig"
elif command -v nslookup >/dev/null 2>&1; then DNS_TOOL="nslookup"; NS_SOURCE="nslookup"
else DNS_TOOL="doh"; NS_SOURCE="doh_google"; fi

if [ "${DO_DNS}" = 1 ] && [ -n "${HOST}" ] && [ "${HOST}" != "(offline)" ]; then
  NS_LIST=$(dns_lookup NS "${APEX}")
  CNAME_CHAIN=$(dns_lookup CNAME "${HOST}")
  case "${NS_LIST}" in
    *vercel-dns*) NS_PROVIDER="vercel" ;;
    *cloudflare*) NS_PROVIDER="cloudflare" ;;
    *gabia*) NS_PROVIDER="gabia" ;;
    *cafe24*) NS_PROVIDER="cafe24" ;;
    *imweb*) NS_PROVIDER="imweb" ;;
    *awsdns*) NS_PROVIDER="aws" ;;
    *domaincontrol*|*azure*) NS_PROVIDER="azure" ;;
    *nsone*|*ns1.com*) NS_PROVIDER="ns1" ;;
    "") NS_PROVIDER="not_checked" ;;
    *) NS_PROVIDER="other" ;;
  esac
  [ -n "${NS_LIST}" ] && ev "dns(${NS_SOURCE}): NS ${NS_LIST}"
  [ -n "${CNAME_CHAIN}" ] && ev "dns(${NS_SOURCE}): CNAME ${CNAME_CHAIN}"
  [ -z "${NS_LIST}" ] && ev "dns(${NS_SOURCE}): NS 조회 결과 없음"
fi

# ---------- 6. www 동작(리다이렉트인가, 직접 응답인가) ----------
WWW_STATUS="not_checked"
WWW_TARGET=""
if [ "${DO_WWW}" = 1 ] && [ "${LABELS}" = 2 ] && [ -z "${HDRFILE}" ] && [ "${HTTP_STATUS}" != "000" ]; then
  probe="https://www.${HOST}/"
  if ! ssrf_guard_url "${probe}"; then
    WWW_STATUS="blocked_by_guard"
  else
  wmeta=$(curl -sS -o /dev/null --max-time "${TIMEOUT}" -A "${UA}" \
            --proto '=http,https' -w '%{http_code}\t%{redirect_url}' "${probe}" 2>/dev/null)
  wcode=$(printf '%s' "${wmeta}" | awk -F'\t' '{print $1}')
  wloc=$(printf '%s' "${wmeta}" | awk -F'\t' '{print $2}')
  WWW_TARGET="${wloc}"
  case "${wcode}" in
    000) WWW_STATUS="unreachable" ;;
    200) WWW_STATUS="serves_200" ;;
    308) case "${wloc}" in *"${APEX}"*) WWW_STATUS="308_to_apex" ;; *) WWW_STATUS="308_elsewhere" ;; esac ;;
    301) case "${wloc}" in *"${APEX}"*) WWW_STATUS="301_to_apex" ;; *) WWW_STATUS="301_elsewhere" ;; esac ;;
    302|307) WWW_STATUS="${wcode}_to_apex_or_else" ;;
    *) WWW_STATUS="http_${wcode}" ;;
  esac
  fi
fi

# ---------- 7. 트랙 판정 ----------
TRACK="?"
TRACK_ALT=""
LOGGER_PATH="unknown"
TRACK_REASON=""

case "${PLATFORM}" in
  cloudflare_fronted)
    TRACK="B"; LOGGER_PATH="cloudflare-worker"
    TRACK_REASON="응답은 Cloudflare가 하지만 오리진(실제 사이트)은 헤더로 확인되지 않는다. Cloudflare가 이미 앞단에 있으니 Worker만 얹으면 된다."
    ;;
  imweb|cafe24|shopify|wix)
    TRACK="B"; LOGGER_PATH="cloudflare-worker"
    TRACK_REASON="빌더 사이트라 코드도 서버 로그도 없다. DNS 앞단(Cloudflare Worker)만이 유일한 수집 경로다."
    ;;
  wordpress)
    TRACK="B"; TRACK_ALT="A"; LOGGER_PATH="cloudflare-worker"
    TRACK_REASON="워드프레스는 서버 접근이 없으면 로그가 없다. 서버(호스팅 계정)가 있으면 A(플러그인·access log)도 가능하다."
    ;;
  vercel)
    TRACK="A"; LOGGER_PATH="vercel-log-drain"
    TRACK_REASON="Vercel 프로젝트라면 코드 수정 없이 Log Drain으로 원 IP·UA를 받을 수 있다."
    ;;
  netlify|github-pages)
    TRACK="A"; LOGGER_PATH="static-platform-log"
    TRACK_REASON="정적 플랫폼이라 서버 코드는 없지만 플랫폼 로그 경로가 있다. 없으면 B로 내려간다."
    ;;
  nginx|apache|openresty|iis)
    TRACK="A"; TRACK_ALT="B"; LOGGER_PATH="nginx-log"
    TRACK_REASON="직접 서버가 응답한다. 서버 접근 권한이 있으면 access log 포워더가 가장 정확하다."
    ;;
  unknown)
    TRACK="?"; LOGGER_PATH="unknown"
    TRACK_REASON="응답 헤더·본문·DNS로 판별하지 못했다. 추측하지 않는다. 아래 세 질문으로 좁힌다."
    ;;
  unreachable)
    TRACK="?"; LOGGER_PATH="unknown"
    TRACK_REASON="사이트가 응답하지 않는다. 주소·프로토콜(http/https)·차단 여부를 먼저 확인해야 진단을 시작할 수 있다."
    ;;
  *)
    TRACK="?"; LOGGER_PATH="unknown"
    TRACK_REASON="판별 불가"
    ;;
esac

# 워드프레스는 서버 로그 접근이 없는 경우가 대부분이라 B를 기본으로 두고 A를 대안으로 남긴다.
if [ "${CMS}" = "wordpress" ] && [ "${PLATFORM}" != "wordpress" ] && [ "${TRACK}" = "A" ]; then
  TRACK="B"; TRACK_ALT="A"; LOGGER_PATH="cloudflare-worker"
  TRACK_REASON="워드프레스 사이트다. 서버(호스팅 계정) 접근이 없으면 access log를 못 읽으므로 앞단 Worker가 기본이고, 서버 접근이 있으면 A(로그 포워더)가 더 정확하다."
fi

# Cloudflare가 이미 트래픽을 받고 있으면 B의 1단계(NS 위임)는 이미 끝난 상태다.
CF_IN_FRONT=0
if [ "${EDGE}" = "cloudflare" ]; then
  CF_IN_FRONT=1
  case "${TRACK}" in
    B) TRACK_REASON="${TRACK_REASON} Cloudflare가 이미 앞단에 있어 1단계(NS 위임)는 끝나 있다." ;;
  esac
fi

# DNS만 Cloudflare에 있고 프록시가 꺼져 있는 경우는 다른 상태다(요청이 CF를 지나지 않는다).
DNS_NOTE=""
if [ "${NS_PROVIDER}" = "cloudflare" ] && [ "${EDGE}" != "cloudflare" ]; then
  DNS_NOTE="도메인 DNS는 이미 Cloudflare에 있지만 프록시(주황 구름)가 꺼져 있다. 지금은 Worker가 어떤 요청도 보지 못하므로, B 경로를 고를 때는 레코드별 프록시를 켜야 한다(A 경로를 고르면 DNS는 그대로 둔다)."
  ev "dns: NS가 Cloudflare인데 응답에 cf-ray가 없다(프록시 off)"
fi

# www가 apex로 308이면, Vercel 기본 구성에서는 그 요청이 코드 전에 끝난다.
WWW_NOTE=""
case "${WWW_STATUS}" in
  308_to_apex)
    WWW_NOTE="www가 apex로 308 리다이렉트된다. Vercel 기본 구성에서 이 리다이렉트는 코드 실행 전에 끝나므로, Log Drain만으로는 www 요청이 빠질 수 있다(12/08 실측: www 308 0/6, apex 10/10)."
    ;;
  serves_200)
    WWW_NOTE="www와 apex가 각각 200으로 응답한다. 두 호스트 모두 수집 대상에 넣어야 한다."
    ;;
  unreachable)
    WWW_NOTE="www 호스트가 응답하지 않는다. 수집 대상은 apex 하나다."
    ;;
  301_to_apex)
    WWW_NOTE="www가 301로 apex에 붙는다. 301은 대개 오리진까지 도달하므로 수집된다."
    ;;
esac

# ---------- 8. 출력 ----------
json_esc() { printf '%s' "${1}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/ /g'; }

if [ "${JSON}" = 1 ]; then
  printf '{\n'
  printf '  "schema": "velnoc.stack_detect.v1",\n'
  printf '  "version": "%s",\n' "${VERSION}"
  printf '  "input_url": "%s",\n' "$(json_esc "${URL}")"
  printf '  "final_url": "%s",\n' "$(json_esc "${FINAL_URL}")"
  printf '  "http_status": "%s",\n' "${HTTP_STATUS}"
  printf '  "redirects": "%s",\n' "${REDIRECTS}"
  printf '  "host": "%s",\n' "$(json_esc "${HOST}")"
  printf '  "apex": "%s",\n' "$(json_esc "${APEX}")"
  printf '  "server": "%s",\n' "$(json_esc "${SERVER}")"
  printf '  "edge": "%s",\n' "${EDGE}"
  printf '  "platform": "%s",\n' "${PLATFORM}"
  printf '  "platform_confidence": "%s",\n' "${CONF}"
  printf '  "cms": "%s",\n' "${CMS}"
  printf '  "framework": "%s",\n' "${FRAMEWORK}"
  printf '  "ns_provider": "%s",\n' "${NS_PROVIDER}"
  printf '  "ns_source": "%s",\n' "${NS_SOURCE}"
  printf '  "www_status": "%s",\n' "${WWW_STATUS}"
  printf '  "www_target": "%s",\n' "$(json_esc "${WWW_TARGET}")"
  printf '  "track": "%s",\n' "${TRACK}"
  printf '  "track_alt": "%s",\n' "${TRACK_ALT}"
  printf '  "logger_path": "%s",\n' "${LOGGER_PATH}"
  printf '  "cloudflare_already_in_front": %s,\n' "$([ "${CF_IN_FRONT}" = 1 ] && echo true || echo false)"
  printf '  "ssrf_guard": "passed",\n'
  printf '  "ssrf_dns_checked": %s,\n' "$([ "${SSRF_DNS_CHECK}" = 1 ] && echo true || echo false)"
  printf '  "track_reason": "%s",\n' "$(json_esc "${TRACK_REASON}")"
  printf '  "www_note": "%s",\n' "$(json_esc "${WWW_NOTE}")"
  printf '  "dns_note": "%s",\n' "$(json_esc "${DNS_NOTE}")"
  printf '  "fetch_note": "%s",\n' "$(json_esc "${FETCH_NOTE}")"
  printf '  "evidence": ['
  first=1
  while IFS= read -r line; do
    [ "${first}" = 1 ] && first=0 || printf ', '
    printf '"%s"' "$(json_esc "${line}")"
  done < "${EVID}"
  printf ']\n}\n'
else
  echo "stack_detect v${VERSION}"
  echo "input        ${URL}"
  echo "final_url    ${FINAL_URL}"
  echo "http_status  ${HTTP_STATUS}  (redirects ${REDIRECTS})"
  echo "host         ${HOST}"
  echo "server       ${SERVER:-"(없음)"}"
  echo "edge         ${EDGE}"
  echo "platform     ${PLATFORM}   (confidence ${CONF})"
  echo "cms          ${CMS}"
  echo "framework    ${FRAMEWORK}"
  echo "ns_provider  ${NS_PROVIDER}  (via ${NS_SOURCE})"
  echo "www_status   ${WWW_STATUS}${WWW_TARGET:+  -> ${WWW_TARGET}}"
  echo "track        ${TRACK}${TRACK_ALT:+  (alt ${TRACK_ALT})}   logger ${LOGGER_PATH}"
  echo "cf_in_front  ${CF_IN_FRONT}"
  echo "ssrf_guard   passed${SSRF_NOTE}  (공개 주소 확인 — 사설·루프백·메타데이터 거부)"
  echo "reason       ${TRACK_REASON}"
  [ -n "${WWW_NOTE}" ] && echo "www_note     ${WWW_NOTE}"
  [ -n "${DNS_NOTE}" ] && echo "dns_note     ${DNS_NOTE}"
  [ -n "${FETCH_NOTE}" ] && echo "fetch_note   ${FETCH_NOTE}"
  echo "evidence:"
  sed -e 's/^/  - /' "${EVID}"
fi

[ "${HTTP_STATUS}" = "000" ] && exit 3
exit 0
