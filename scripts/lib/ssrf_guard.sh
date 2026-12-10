#!/usr/bin/env sh
# ssrf_guard.sh — 요청을 내보내기 전에 "공개 인터넷 주소인가"를 검사하는 공용 가드.
#
# 왜 필요한가
#   detect_stack.sh·check_access.sh 는 사용자가 준 URL로 GET을 보낸다. 그 URL이 localhost·
#   사설 IP·클라우드 메타데이터(169.254.169.254)라면, 서버 자신의 내부 자원을 대신 읽어 오게
#   된다(SSRF). robots.txt·sitemap.xml 이 가리키는 주소도 같다 — 그 파일들은 외부에서 온
#   데이터이므로 그 안의 URL을 그대로 믿고 요청하면 안 된다.
#
# 규칙 (하나라도 걸리면 거부)
#   1) http/https 스킴만 허용. file://, gopher://, ftp://, javascript: 등은 거부.
#   2) 호스트가 사설·루프백·링크로컬·메타데이터 리터럴이면 거부
#      0.0.0.0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.168/16, 198.18/15,
#      224/4 이상, ::, ::1, fc00::/7, fe80::/10, ff00::/8, ::ffff:매핑 주소
#      10진(2130706433)·16진(0x7f000001)·8진(0177.0.0.1)·축약(127.1) 표기도 정규화해서 판정한다.
#   3) 호스트가 localhost·*.localhost·*.local·*.internal·*.home.arpa·*.lan 이면 거부.
#   4) DNS로 조회한 IP가 하나라도 사설이면 거부(공개·사설이 섞인 DNS 리바인딩 방어).
#      오프라인 시험 모드와 --no-dns 에서는 ssrf_guard_dns 0 으로 끈다.
#
# 사용
#   HERE=$(cd "$(dirname "$0")" && pwd)
#   . "${HERE}/lib/ssrf_guard.sh"
#   if ssrf_guard_url "${URL}"; then : ; else ssrf_guard_message "${URL}" >&2; exit 2; fi
#
# 반환: 0 = 통과, 1 = 거부(이유는 ${SSRF_REASON}, 호스트는 ${SSRF_HOST})

SSRF_GUARD_VERSION="0.1.0"
SSRF_REASON=""
SSRF_HOST=""
SSRF_DNS_CHECK="1"

ssrf_guard_dns() { # 0 = DNS 조회 검사 끔(오프라인·--no-dns)
  case "${1:-1}" in
    0|off|no|false) SSRF_DNS_CHECK="0" ;;
    *) SSRF_DNS_CHECK="1" ;;
  esac
}

_ssrf_lower() { printf '%s' "${1}" | tr 'A-Z' 'a-z'; }

# ---------- 주소 분류 (IPv4·IPv6 리터럴) ----------
# 출력: "name"        = IP 리터럴이 아니다(도메인 이름) → DNS 검사 대상
#       "public"      = 공개 IP 리터럴
#       "block <이유>" = 내부·예약 주소
_ssrf_host_reason() {
  awk -v h="${1}" '
    function hx(p,   n,i,c,d,L) {
      L = length(p); if (L == 0) return -1
      n = 0
      for (i = 1; i <= L; i++) {
        c = tolower(substr(p, i, 1)); d = index("0123456789abcdef", c) - 1
        if (d < 0) return -1
        n = n * 16 + d
      }
      return n
    }
    function octet(p,   b,n,i,c,d,L) {
      L = length(p); if (L == 0) return -1
      b = 10
      if (substr(p, 1, 1) == "0" && (substr(p, 2, 1) == "x" || substr(p, 2, 1) == "X")) {
        b = 16; p = substr(p, 3); L = length(p); if (L == 0) return -1
      } else if (L > 1 && substr(p, 1, 1) == "0") {
        b = 8
      }
      n = 0
      for (i = 1; i <= L; i++) {
        c = tolower(substr(p, i, 1))
        if (b == 16) { d = index("0123456789abcdef", c) - 1; if (d < 0) return -1; n = n * 16 + d }
        else if (b == 8) { if (c < "0" || c > "7") return -1; n = n * 8 + (c + 0) }
        else { if (c < "0" || c > "9") return -1; n = n * 10 + (c + 0) }
      }
      return n
    }
    function quad_of(h,   n,P,k,q,v,lim,o) {
      n = split(h, P, ".")
      if (n < 1 || n > 4) return ""
      v = 0
      for (k = 1; k <= n - 1; k++) {
        q = octet(P[k]); if (q < 0 || q > 255) return ""
        v += q * (256 ^ (4 - k))
      }
      lim = 256 ^ (5 - n)
      q = octet(P[n]); if (q < 0 || q >= lim) return ""
      v += q
      o[1] = int(v / 16777216); o[2] = int((v % 16777216) / 65536)
      o[3] = int((v % 65536) / 256); o[4] = v % 256
      return o[1] "." o[2] "." o[3] "." o[4]
    }
    function v4reason(q,   A,o1,o2) {
      split(q, A, ".")
      o1 = A[1] + 0; o2 = A[2] + 0
      if (o1 == 0) return "block 0.0.0.0/8 (미지정 주소)"
      if (o1 == 10) return "block 10.0.0.0/8 (사설)"
      if (o1 == 100 && o2 >= 64 && o2 <= 127) return "block 100.64.0.0/10 (CGNAT·메타데이터)"
      if (o1 == 127) return "block 127.0.0.0/8 (루프백)"
      if (o1 == 169 && o2 == 254) return "block 169.254.0.0/16 (링크로컬·클라우드 메타데이터)"
      if (o1 == 172 && o2 >= 16 && o2 <= 31) return "block 172.16.0.0/12 (사설)"
      if (o1 == 192 && o2 == 168) return "block 192.168.0.0/16 (사설)"
      if (o1 == 198 && (o2 == 18 || o2 == 19)) return "block 198.18.0.0/15 (벤치마크)"
      if (o1 >= 224) return "block 224.0.0.0/4 이상 (멀티캐스트·예약)"
      return "public"
    }
    function v6reason(ip,   i,L,R,nl,nr,k,H,LL,RR,a0,zero,v,q4,o1,o2,o3,o4) {
      # IPv4가 섞인 형태: ::ffff:127.0.0.1, ::1.2.3.4, 64:ff9b::a.b.c.d
      if (ip ~ /\./) {
        i = 0
        for (k = length(ip); k >= 1; k--) if (substr(ip, k, 1) == ":") { i = k; break }
        q4 = (i > 0) ? substr(ip, i + 1) : ip
        if (ip ~ /:ffff:/ || ip ~ /^::/ || ip ~ /^0:0:0:0:0:0:/ || ip ~ /^64:ff9b::/) {
          q4 = quad_of(q4)
          if (q4 == "") return "block 해석 불가한 IPv6-IPv4 매핑 주소"
          return v4reason(q4)
        }
        return "public"
      }
      if (substr(ip, 1, 1) ~ /[g-z]/) return "block 해석 불가한 IPv6"
      i = index(ip, "::")
      if (i > 0) { L = substr(ip, 1, i - 1); R = substr(ip, i + 2) } else { L = ip; R = "" }
      nl = (L == "") ? 0 : split(L, LL, ":")
      nr = (R == "") ? 0 : split(R, RR, ":")
      if (nl + nr > 8) return "block 해석 불가한 IPv6"
      for (k = 1; k <= 8; k++) H[k] = "0"
      for (k = 1; k <= nl; k++) H[k] = LL[k]
      for (k = 1; k <= nr; k++) H[8 - nr + k] = RR[k]
      for (k = 1; k <= 8; k++) if (hx(H[k]) < 0) return "block 해석 불가한 IPv6"
      zero = 1
      for (k = 1; k <= 8; k++) if (hx(H[k]) != 0) zero = 0
      if (zero) return "block :: (미지정 주소)"
      if (hx(H[1]) == 0 && hx(H[2]) == 0 && hx(H[3]) == 0 && hx(H[4]) == 0 && hx(H[5]) == 0 && hx(H[6]) == 0 && hx(H[7]) == 0 && hx(H[8]) == 1)
        return "block ::1 (루프백)"
      if (hx(H[1]) == 0 && hx(H[2]) == 0 && hx(H[3]) == 0 && hx(H[4]) == 0 && hx(H[5]) == 0 && hx(H[6]) == 65535) {
        v = hx(H[7]) * 65536 + hx(H[8])
        o1 = int(v / 16777216); o2 = int((v % 16777216) / 65536)
        o3 = int((v % 65536) / 256); o4 = v % 256
        return v4reason(o1 "." o2 "." o3 "." o4)
      }
      a0 = hx(H[1])
      if (a0 >= 65152 && a0 <= 65183) return "block fe80::/10 (링크로컬)"
      if (a0 >= 64512 && a0 <= 65023) return "block fc00::/7 (유니크 로컬)"
      if (a0 >= 65280) return "block ff00::/8 (멀티캐스트)"
      if (a0 == 0) return "block ::/96 예약 대역 (IPv4 호환 주소)"
      return "public"
    }
    BEGIN {
      h = tolower(h)
      if (index(h, ":") > 0) { print v6reason(h); exit }
      if (h ~ /^[0-9a-fx.]+$/) {
        q = quad_of(h)
        if (q != "") { print v4reason(q); exit }
        if (h ~ /^[0-9.]+$/) { print "block 해석 불가한 IPv4 표기"; exit }
      }
      print "name"
    }
  '
}

# ---------- DNS (getent → dig → nslookup) ----------
_ssrf_lookup() {
  _h="${1}"
  _out=""
  if command -v getent >/dev/null 2>&1; then
    _out=$(getent ahosts "${_h}" 2>/dev/null | awk '{print $1}')
    [ -z "${_out}" ] && _out=$(getent hosts "${_h}" 2>/dev/null | awk '{print $1}')
  fi
  if [ -z "${_out}" ] && command -v dig >/dev/null 2>&1; then
    _out=$({ dig +short A "${_h}" 2>/dev/null; dig +short AAAA "${_h}" 2>/dev/null; })
  fi
  if [ -z "${_out}" ] && command -v nslookup >/dev/null 2>&1; then
    _out=$(nslookup "${_h}" 2>/dev/null | awk '/^Address: /{print $2}')
  fi
  printf '%s\n' "${_out}" | grep -E '^[0-9A-Fa-f:.]+$' | sort -u | tr '\n' ' '
}

# ---------- URL 검사 ----------
ssrf_guard_url() { # $1 = URL → 0 통과 / 1 거부
  SSRF_REASON=""
  SSRF_HOST=""
  _u="${1}"
  case "${_u}" in
    "") SSRF_REASON="주소가 비어 있음"; return 1 ;;
    *" "*|*"	"*) SSRF_REASON="주소에 공백·제어문자가 있음"; return 1 ;;
  esac
  case "${_u}" in
    *://*) _scheme="${_u%%://*}"; _rest="${_u#*://}" ;;
    *:*)   SSRF_REASON="http/https 가 아닌 스킴"; return 1 ;;
    *)     SSRF_REASON="스킴이 없는 주소"; return 1 ;;
  esac
  _scheme=$(_ssrf_lower "${_scheme}")
  case "${_scheme}" in
    http|https) ;;
    *) SSRF_REASON="비-HTTP(S) 스킴(${_scheme}://)"; return 1 ;;
  esac
  _auth="${_rest%%[/?#]*}"
  case "${_auth}" in *@*) _auth="${_auth##*@}" ;; esac      # user@host 우회 차단
  case "${_auth}" in
    \[*\])   _host="${_auth#\[}"; _host="${_host%\]}" ;;
    \[*\]:*) _tmp="${_auth#\[}"; _host="${_tmp%%\]*}" ;;
    *)       _host="${_auth%%:*}" ;;
  esac
  case "${_host}" in *%*) _host="${_host%%\%*}" ;; esac      # IPv6 zone id
  _host=$(_ssrf_lower "${_host}")
  while : ; do
    case "${_host}" in *.) _host="${_host%.}" ;; *) break ;; esac
  done
  SSRF_HOST="${_host}"
  [ -n "${_host}" ] || { SSRF_REASON="호스트가 비어 있음"; return 1; }
  case "${_host}" in
    localhost|localhost.localdomain|ip6-localhost|ip6-loopback|metadata|instance-data)
      SSRF_REASON="내부 호스트 이름(${_host})"; return 1 ;;
    *.localhost|*.local|*.internal|*.home.arpa|*.lan)
      SSRF_REASON="내부 전용 도메인(${_host})"; return 1 ;;
  esac
  _kind=$(_ssrf_host_reason "${_host}")
  case "${_kind}" in
    name) ;;
    public) return 0 ;;
    block*) SSRF_REASON="${_kind#block }"; return 1 ;;
    *) SSRF_REASON="주소 판정 실패"; return 1 ;;
  esac
  if [ "${SSRF_DNS_CHECK}" = 1 ]; then
    _ips=$(_ssrf_lookup "${_host}")
    for _ip in ${_ips}; do
      _ik=$(_ssrf_host_reason "${_ip}")
      case "${_ik}" in
        public|name) ;;
        block*) SSRF_REASON="${_host} → ${_ip} (${_ik#block })"; return 1 ;;
        *) SSRF_REASON="${_host} → ${_ip} (주소 판정 실패)"; return 1 ;;
      esac
    done
  fi
  return 0
}

ssrf_guard_message() { # $1 = 거부한 URL
  printf 'SSRF 방어: 요청을 보내지 않았습니다.\n' >&2
  printf '  입력   : %s\n' "${1}" >&2
  printf '  이유   : %s\n' "${SSRF_REASON:-판정 불가}" >&2
  printf '  허용   : http/https 로 시작하는 공개 인터넷 주소만 진단합니다.\n' >&2
  printf '           localhost, 사설 대역(10/8·172.16/12·192.168/16·127/8),\n' >&2
  printf '           링크로컬·클라우드 메타데이터(169.254/16), IPv6 루프백·링크로컬은 거부합니다.\n' >&2
  printf '           robots.txt·sitemap.xml 안의 주소도 같은 검사를 통과해야 요청합니다.\n' >&2
}
