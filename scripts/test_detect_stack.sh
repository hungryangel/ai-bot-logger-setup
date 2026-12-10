#!/usr/bin/env sh
# test_detect_stack.sh — detect_stack.sh 회귀 시험.
# 기본은 오프라인(저장된 헤더·본문 픽스처)만 돈다. --live를 주면 실제 사이트 3곳도 확인한다.
#
#   ./test_detect_stack.sh
#   ./test_detect_stack.sh --live

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
DETECT="${HERE}/detect_stack.sh"
FIX="${HERE}/fixtures"
LIVE=0
[ "${1:-}" = "--live" ] && LIVE=1

PASS=0
FAIL=0

field() { printf '%s\n' "${1}" | awk -v k="$2" '$1==k {print $2; exit}'; }

check() { # $1=name $2=expected_platform $3=expected_track $4..=command
  name="${1}"; exp_platform="${2}"; exp_track="${3}"; shift 3
  out=$("$@" 2>&1)
  got_platform=$(field "${out}" platform)
  got_track=$(field "${out}" track)
  if [ "${got_platform}" = "${exp_platform}" ] && [ "${got_track}" = "${exp_track}" ]; then
    PASS=$((PASS+1)); printf '[ok]   %-22s platform=%-18s track=%s\n' "${name}" "${got_platform}" "${got_track}"
  else
    FAIL=$((FAIL+1)); printf '[FAIL] %-22s platform=%s(기대 %s) track=%s(기대 %s)\n' \
      "${name}" "${got_platform:-?}" "${exp_platform}" "${got_track:-?}" "${exp_track}"
  fi
}

offline() { "${DETECT}" --headers-file "${FIX}/$1.headers" --body-file "${FIX}/$1.body" --no-dns; }

echo "== 1. 오프라인 픽스처 (2026-12-09 실제 응답 캡처)"
check "vercel.com"         vercel             A             offline vercel
check "example.com(CF)"    cloudflare_fronted B             offline cloudflare
check "imweb"              imweb              B             offline imweb
check "cafe24"             cafe24             B             offline cafe24
check "wordpress.org"      nginx              B             offline wordpress
check "shopify"            shopify            B             offline shopify
check "wix"                wix                B             offline wix
check "모르는 서버"          unknown            "?"           offline unknown

echo
echo "== 2. 판정 근거가 함께 나오는가"
for f in vercel cloudflare imweb cafe24 wordpress; do
  n=$("${DETECT}" --headers-file "${FIX}/${f}.headers" --body-file "${FIX}/${f}.body" --no-dns | grep -c '^  - ')
  if [ "${n}" -ge 1 ]; then PASS=$((PASS+1)); printf '[ok]   %-22s 근거 %s줄\n' "${f}" "${n}"
  else FAIL=$((FAIL+1)); printf '[FAIL] %-22s 근거 없음\n' "${f}"; fi
done

echo
echo "== 3. JSON 출력이 유효한가"
if command -v python3 >/dev/null 2>&1; then
  if "${DETECT}" --headers-file "${FIX}/vercel.headers" --body-file "${FIX}/vercel.body" --no-dns --json \
     | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["schema"]=="velnoc.stack_detect.v1"; assert d["platform"]=="vercel"; print("ok")' >/dev/null 2>&1; then
    PASS=$((PASS+1)); echo "[ok]   JSON schema·platform"
  else
    FAIL=$((FAIL+1)); echo "[FAIL] JSON 파싱 실패"
  fi
else
  echo "[skip] python3 없음 — JSON 검사 생략"
fi

echo
echo "== 4. SSRF 방어 — 요청을 보내면 안 되는 주소 (exit 2)"
deny() { # $1=name $2=url
  name="${1}"; url="${2}"
  out=$("${DETECT}" "${url}" --no-dns 2>&1)
  rc=$?
  if [ "${rc}" -eq 2 ] && printf '%s\n' "${out}" | grep -q 'SSRF 방어'; then
    PASS=$((PASS+1))
    printf '[ok]   %-26s 차단 — %s\n' "${name}" "$(printf '%s\n' "${out}" | sed -n 's/^  이유   : //p')"
  else
    FAIL=$((FAIL+1))
    printf '[FAIL] %-26s 차단되지 않음 (rc=%s)\n' "${name}" "${rc}"
  fi
}
deny "127.0.0.1"                http://127.0.0.1/
deny "127.1 (축약 표기)"        http://127.1/
deny "2130706433 (10진 표기)"   http://2130706433/
deny "0x7f000001 (16진 표기)"   http://0x7f000001/
deny "localhost:3000"           http://localhost:3000
deny "169.254.169.254 메타데이터" http://169.254.169.254/latest/meta-data/
deny "10.0.0.0/8 사설"          https://10.1.2.3/
deny "172.16.0.0/12 사설"       https://172.20.0.5/
deny "192.168.0.0/16 사설"      https://192.168.0.10/
deny "IPv6 ::1"                 http://[::1]:8080/
deny "IPv6 fd00::/7"            https://[fd00::1]/
deny "IPv6 fe80::/10"           https://[fe80::1]/
deny "userinfo 우회(@127.0.0.1)" http://example.com@127.0.0.1/
deny "file:// 스킴"             file:///etc/passwd
deny "gopher:// 스킴"           gopher://127.0.0.1:6379/x

echo
echo "== 5. SSRF 가드 — 통과해야 하는 주소 (도메인·공개 IP)"
allow() { # $1=name $2=url — 네트워크 없이 가드만 시험한다(DNS 검사 끔)
  name="${1}"; url="${2}"
  if SSRF_TARGET="${url}" sh -c '. "$1"; ssrf_guard_dns 0; ssrf_guard_url "${SSRF_TARGET}"' \
       ssrf "${HERE}/lib/ssrf_guard.sh" >/dev/null 2>&1; then
    PASS=$((PASS+1)); printf '[ok]   %-26s 통과\n' "${name}"
  else
    FAIL=$((FAIL+1)); printf '[FAIL] %-26s 통과해야 하는데 거부됨\n' "${name}"
  fi
}
allow "example.com"            https://example.com/
allow "apex+경로+쿼리"         https://example.com/blog?x=1
allow "공개 IP 8.8.8.8"        https://8.8.8.8/
allow "포트 포함"              https://example.com:8443/
allow "공개 IPv6"              https://[2606:4700:4700::1111]/

echo
echo "== 6. 리다이렉트로 내부 주소를 가리키는 경우 (가짜 curl)"
SHIM=$(mktemp -d 2>/dev/null || mktemp -d -t shimdetect)
MARK=$(mktemp 2>/dev/null || echo "/tmp/ssrf-mark-$$")
rm -f "${MARK}"
cat > "${SHIM}/curl" <<'SHIMEOF'
#!/usr/bin/env sh
# 첫 홈은 정상 302를 돌려주고, 목적지를 메타데이터 IP로 가리킨다.
# 내부 주소로 실제 요청이 나가면 표식을 남긴다(테스트가 그 표식을 확인한다).
hdr=""; body=""; last=""; prev=""
for a in "$@"; do
  case "${prev}" in -D) hdr="$a" ;; -o) body="$a" ;; esac
  prev="$a"; last="$a"
done
case "${last}" in
  *169.254.169.254*)
    : > "${SHIM_MARKER}"
    exit 22 ;;
esac
printf 'HTTP/1.1 302 Found\r\nlocation: http://169.254.169.254/latest/meta-data/\r\n\r\n' > "${hdr}"
: > "${body}"
printf '302\thttp://169.254.169.254/latest/meta-data/'
SHIMEOF
chmod +x "${SHIM}/curl"
out=$(PATH="${SHIM}:${PATH}" SHIM_MARKER="${MARK}" "${DETECT}" http://example.com --no-dns 2>&1)
rc=$?
if printf '%s\n' "${out}" | grep -q 'redirect_blocked'; then
  PASS=$((PASS+1)); printf '[ok]   %-26s 리다이렉트 목적지 차단(redirect_blocked)\n' "302 → 169.254.169.254"
else
  FAIL=$((FAIL+1)); printf '[FAIL] %-26s 리다이렉트 목적지가 차단되지 않음\n' "302 → 169.254.169.254"
fi
if [ -f "${MARK}" ]; then
  FAIL=$((FAIL+1)); printf '[FAIL] %-26s 내부 주소로 요청이 나갔다\n' "리다이렉트 후 내부 요청"
else
  PASS=$((PASS+1)); printf '[ok]   %-26s 내부 주소로 요청이 나가지 않음\n' "리다이렉트 후 내부 요청"
fi
[ "${rc}" -eq 3 ] && { PASS=$((PASS+1)); printf '[ok]   %-26s 종료 코드 3\n' "리다이렉트 차단 결과"; } \
  || { FAIL=$((FAIL+1)); printf '[FAIL] 리다이렉트 차단 시 종료 코드 3 (실제 %s)\n' "${rc}"; }
rm -rf "${SHIM}" "${MARK}"

if [ "${LIVE}" = 1 ]; then
  echo
  echo "== 7. 실제 사이트 (네트워크)"
  check "velnoc.com"          vercel  A  "${DETECT}" velnoc.com
  check "wordpress.org"       nginx   B  "${DETECT}" wordpress.org
  check "없는 도메인"          unreachable "?" "${DETECT}" no-such-domain-zzz.invalid
fi

echo
echo "${PASS} passed, ${FAIL} failed"
[ "${FAIL}" -eq 0 ] || exit 1
