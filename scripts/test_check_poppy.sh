#!/usr/bin/env sh
# test_check_poppy.sh — check_poppy.sh 회귀 시험.
# Poppy 1.0 발견 문서 판정(전송·문서·발급자·별칭)을 저장된 픽스처로 검증한다.
# 네트워크는 쓰지 않는다 — 온라인 판정은 보관한 응답(--replay)으로 재현한다.
#
#   ./test_check_poppy.sh

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECK="${HERE}/check_poppy.sh"
FIX="${HERE}/fixtures/poppy"
PASS=0
FAIL=0
TAB=$(printf '\t')

expect() { # $1=name $2=기대 종료 코드 $3=grep pattern $4..=command
  name="${1}"; want="${2}"; pat="${3}"; shift 3
  out=$("$@" 2>&1); rc=$?
  if [ "${rc}" = "${want}" ] && printf '%s\n' "${out}" | grep -q -- "${pat}"; then
    PASS=$((PASS+1)); printf '[ok]   %s\n' "${name}"
  else
    FAIL=$((FAIL+1)); printf '[FAIL] %s  (종료 %s, 기대 %s · 찾는 값: %s)\n' "${name}" "${rc}" "${want}" "${pat}"
    printf '%s\n' "${out}" | sed -e 's/^/      /' | head -12
  fi
}

rm -rf "${FIX}"
mkdir -p "${FIX}"

# ---------- 문서 픽스처 ----------
doc() { printf '%s\n' "${2}" > "${FIX}/${1}"; }

doc minimal.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc html.json '<!doctype html><html><body>Not Found</body></html>'
doc no-version.json '{"organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc version-number.json '{"protocol_version":1.0,"organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc version-2.json '{"protocol_version":"2.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc no-org-domain.json '{"protocol_version":"1.0","organization":{"name":"VELNOC"},"web":{}}'
doc org-domain-url.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"https://velnoc.com/"},"web":{}}'
doc no-interface.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"}}'
doc web-disabled-only.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{"disabled":true}}'
doc web-disabled-with-api.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{"disabled":true},"apis":[{"type":"mcp","url":"https://mcp.velnoc.com/mcp","description":"Clinic market lookups"}]}'
doc http-endpoint.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{"browser_session_endpoint":"http://velnoc.com/poppy/browser-session"}}'
doc unknown-field.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{"allow":["/pricing"]},"x_note":"hello"}'
doc versions-other-host.json '{"protocol_version":"1.0","supported_versions":{"0.3":"https://cdn.example.net/poppy/0.3.json"},"organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc versions-same-host.json '{"protocol_version":"1.0","supported_versions":{"0.3":"https://velnoc.com/poppy/0.3.json"},"organization":{"name":"VELNOC","domain":"velnoc.com"},"web":{}}'
doc api-shape.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"apis":[{"type":"mcp","url":"https://mcp.velnoc.com/mcp"}]}'
doc with-issuer.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"auth":{"issuer":"https://auth.velnoc.com"},"web":{}}'
doc auth-disabled.json '{"protocol_version":"1.0","organization":{"name":"VELNOC","domain":"velnoc.com"},"auth":{"disabled":true},"web":{}}'
cat > "${FIX}/spec-example.json" <<'EOF'
{
  "protocol_version": "1.0",
  "organization": { "name": "Example Company", "domain": "example.com", "logo_uri": "https://example.com/logo.png" },
  "auth": {
    "scopes": { "orders:read": "See your orders", "poppy:browser-sign-in": "Use the website signed in" },
    "scope_hints": { "orders:read": { "changes": "none", "personal_data": true } }
  },
  "agent": { "protocols": [ { "type": "poppy", "endpoint": "https://api.example.com/poppy/conversations", "description": "Orders and returns" } ] },
  "web": { "browser_session_endpoint": "https://example.com/poppy/browser-session" },
  "tasks": { "endpoint": "https://api.example.com/poppy/tasks" },
  "apis": [
    { "type": "openapi", "url": "https://api.example.com/openapi.json", "description": "Orders, returns, and exchanges" },
    { "type": "mcp", "url": "https://mcp.example.com/mcp", "description": "Product search and sizing" }
  ]
}
EOF

# ---------- 보관 응답 픽스처(--replay) ----------
# capture <이름> <본문 파일|-> <Content-Type> <발급자 상태|-> <발급자 본문|-> <이동 기록 줄...>
capture() {
  _name="${1}"; _body="${2}"; _ct="${3}"; _ps="${4}"; _pb="${5}"; shift 5
  _d="${FIX}/cap-${_name}"; mkdir -p "${_d}"
  : > "${_d}/hops.tsv"
  for _line in "$@"; do printf '%s\n' "${_line}" >> "${_d}/hops.tsv"; done
  if [ "${_body}" = "-" ]; then : > "${_d}/body"; else cp "${FIX}/${_body}" "${_d}/body"; fi
  printf '%s' "${_ct}" > "${_d}/content-type"
  printf '%s' "https://velnoc.com/.well-known/poppy.json" > "${_d}/target"
  if [ "${_ps}" != "-" ]; then
    printf '%s' "${_ps}" > "${_d}/prm.status"
    if [ "${_pb}" = "-" ]; then : > "${_d}/prm.body"; else printf '%s' "${_pb}" > "${_d}/prm.body"; fi
  fi
}
ROOT="https://velnoc.com/.well-known/poppy.json"
WWW="https://www.velnoc.com/.well-known/poppy.json"
JSONCT="application/json; charset=utf-8"

capture ready            minimal.json "${JSONCT}" 404 - "200${TAB}${ROOT}"
capture www-redirect     minimal.json "${JSONCT}" 404 - "308${TAB}${WWW}" "200${TAB}${ROOT}"
capture http-hop         -            ""          -   - "301${TAB}${WWW}" "insecure${TAB}http://velnoc.com/.well-known/poppy.json"
capture private-hop      -            ""          -   - "302${TAB}${ROOT}" "guard${TAB}https://10.0.0.5/.well-known/poppy.json"
capture loop             -            ""          -   - "302${TAB}${ROOT}" "302${TAB}${WWW}" "loop${TAB}${ROOT}"
capture upload-path      minimal.json "${JSONCT}" 404 - "302${TAB}${ROOT}" "200${TAB}https://velnoc.com/uploads/poppy.json"
capture final-query      minimal.json "${JSONCT}" 404 - "302${TAB}${ROOT}" "200${TAB}${ROOT}?v=2"
capture html-type        minimal.json "text/html; charset=utf-8" 404 - "200${TAB}${ROOT}"
capture soft-404         html.json    "text/html; charset=utf-8" 404 - "200${TAB}${ROOT}"
capture not-found        -            "text/html" -   - "404${TAB}${ROOT}"
capture login-wall       -            "text/html" -   - "401${TAB}${ROOT}"
capture timeout          -            ""          -   - "000${TAB}${ROOT}"
capture server-error     -            "text/html" -   - "503${TAB}${ROOT}"
capture waf-block        -            "text/html" -   - "403${TAB}${ROOT}"
capture preview-host     minimal.json "${JSONCT}" 404 - "200${TAB}https://velnoc-git-preview.vercel.app/.well-known/poppy.json"
capture prm-html         minimal.json "${JSONCT}" 200 '<!doctype html><title>404</title>' "200${TAB}${ROOT}"
capture prm-403          minimal.json "${JSONCT}" 403 - "200${TAB}${ROOT}"
capture prm-timeout      minimal.json "${JSONCT}" 000 - "200${TAB}${ROOT}"
capture prm-empty        minimal.json "${JSONCT}" 200 '{"resource":"https://velnoc.com","authorization_servers":[]}' "200${TAB}${ROOT}"
capture prm-issuer       minimal.json "${JSONCT}" 200 '{"resource":"https://velnoc.com","authorization_servers":["https://auth.velnoc.com"]}' "200${TAB}${ROOT}"
capture prm-issuer-off   auth-disabled.json "${JSONCT}" 200 '{"resource":"https://velnoc.com","authorization_servers":["https://auth.velnoc.com"]}' "200${TAB}${ROOT}"
capture prm-two-issuers  minimal.json "${JSONCT}" 200 '{"resource":"https://velnoc.com","authorization_servers":["https://a.velnoc.com","https://b.velnoc.com"]}' "200${TAB}${ROOT}"
capture prm-wrong-issuer with-issuer.json "${JSONCT}" 200 '{"resource":"https://velnoc.com","authorization_servers":["https://other.velnoc.com"]}' "200${TAB}${ROOT}"
capture prm-bad-resource minimal.json "${JSONCT}" 200 '{"resource":"https://www.velnoc.com","authorization_servers":[]}' "200${TAB}${ROOT}"
capture issuer-claimed   with-issuer.json "${JSONCT}" 404 - "200${TAB}${ROOT}"
capture alias-ok         minimal.json "${JSONCT}" 404 - "200${TAB}${ROOT}"
printf 'www.velnoc.com\t200\t%s\t1\n' "${ROOT}" > "${FIX}/cap-alias-ok/aliases.tsv"
capture alias-direct     minimal.json "${JSONCT}" 404 - "200${TAB}${ROOT}"
printf 'www.velnoc.com\t200\t%s\t0\nm.velnoc.com\t404\t%s\t0\n' "${WWW}" "https://m.velnoc.com/.well-known/poppy.json" > "${FIX}/cap-alias-direct/aliases.tsv"

echo "== 1. 문서 판정 (오프라인 --file)"
expect "최소 문서(web만)는 통과"                 0 "verdict         document_valid" "${CHECK}" --file "${FIX}/minimal.json"
expect "오프라인은 전송을 보지 않았다고 말한다"   0 "\[skip\] transport"             "${CHECK}" --file "${FIX}/minimal.json"
expect "오프라인은 발급자를 보지 않았다고 말한다" 0 "\[skip\] issuer.presence"       "${CHECK}" --file "${FIX}/minimal.json"
expect "--domain이 같으면 호스트 일치 통과"       0 "\[pass\] document.domain-matches-host" "${CHECK}" --file "${FIX}/minimal.json" --domain velnoc.com
expect "--domain은 대소문자를 가리지 않는다"      0 "\[pass\] document.domain-matches-host" "${CHECK}" --file "${FIX}/minimal.json" --domain https://VELNOC.com/
expect "미리보기 호스트면 실패(운영 domain 유지)" 1 "\[fail\] document.domain-matches-host" "${CHECK}" --file "${FIX}/minimal.json" --domain velnoc-git-preview.vercel.app
expect "HTML이 오면 JSON 실패"                    1 "\[fail\] document.json"         "${CHECK}" --file "${FIX}/html.json"
expect "protocol_version 없음"                    1 "\[fail\] document.protocol-version" "${CHECK}" --file "${FIX}/no-version.json"
expect "protocol_version이 숫자면 실패"           1 "\[fail\] document.protocol-version" "${CHECK}" --file "${FIX}/version-number.json"
expect "모르는 주 버전은 판정 불가(3)"            3 "verdict         undetermined"   "${CHECK}" --file "${FIX}/version-2.json"
expect "organization.domain 없음"                 1 "\[fail\] document.organization" "${CHECK}" --file "${FIX}/no-org-domain.json"
expect "domain에 스킴·경로를 넣으면 실패"         1 "\[fail\] document.organization" "${CHECK}" --file "${FIX}/org-domain-url.json"
expect "채널이 하나도 없으면 실패"                1 "\[fail\] document.interface-present" "${CHECK}" --file "${FIX}/no-interface.json"
expect "유일한 web을 끄면 실패"                   1 "\[fail\] document.web-disabled" "${CHECK}" --file "${FIX}/web-disabled-only.json"
expect "web을 꺼도 apis가 있으면 통과"            0 "\[pass\] document.web-disabled" "${CHECK}" --file "${FIX}/web-disabled-with-api.json"
expect "http 주소는 실패"                         1 "\[fail\] document.https-urls"   "${CHECK}" --file "${FIX}/http-endpoint.json"
expect "사양에 없는 필드는 경고(통과 유지)"       0 "\[warn\] document.unknown-fields" "${CHECK}" --file "${FIX}/unknown-field.json"
expect "web은 허용 목록이 아니다(web.allow 경고)" 0 "web.allow"                      "${CHECK}" --file "${FIX}/unknown-field.json"
expect "다른 호스트의 버전 문서는 실패"           1 "\[fail\] document.supported-versions" "${CHECK}" --file "${FIX}/versions-other-host.json"
expect "같은 호스트의 버전 문서는 통과"           0 "\[pass\] document.supported-versions" "${CHECK}" --file "${FIX}/versions-same-host.json"
expect "apis 항목에 description이 없으면 실패"    1 "\[fail\] document.shape"        "${CHECK}" --file "${FIX}/api-shape.json"
expect "사양의 예시 문서는 통과"                  0 "interfaces      agent,apis,web" "${CHECK}" --file "${FIX}/spec-example.json" --domain example.com

echo
echo "== 2. 전송 판정 (보관 응답 --replay)"
expect "200·JSON·발급자 404 → ready"              0 "verdict         ready"          "${CHECK}" --replay "${FIX}/cap-ready"
expect "발급자 없음은 통과로 적는다"              0 "\[pass\] issuer.presence"       "${CHECK}" --replay "${FIX}/cap-ready"
expect "www 308 → 루트 200 은 통과"               0 "redirects       1"              "${CHECK}" --replay "${FIX}/cap-www-redirect"
expect "이동 경로를 그대로 보여 준다"             0 "308 ${WWW}"                     "${CHECK}" --replay "${FIX}/cap-www-redirect"
expect "http를 거치는 이동은 실패"                1 "\[fail\] transport.https"       "${CHECK}" --replay "${FIX}/cap-http-hop"
expect "사설 주소로의 이동은 실패(요청 안 함)"    1 "SSRF 방어"                      "${CHECK}" --replay "${FIX}/cap-private-hop"
expect "이동 고리는 판정 불가(3)"                 3 "\[undetermined\] transport.reachable" "${CHECK}" --replay "${FIX}/cap-loop"
expect "업로드 경로로 넘기면 실패"                1 "\[fail\] transport.final-path"  "${CHECK}" --replay "${FIX}/cap-upload-path"
expect "최종 주소에 쿼리가 있으면 실패"           1 "\[fail\] transport.final-path"  "${CHECK}" --replay "${FIX}/cap-final-query"
expect "JSON인데 text/html이면 실패"              1 "\[fail\] transport.content-type" "${CHECK}" --replay "${FIX}/cap-html-type"
expect "200 HTML(소프트 404)은 실패"              1 "\[fail\] document.json"         "${CHECK}" --replay "${FIX}/cap-soft-404"
expect "404 → 게시되지 않음"                      1 "게시되지 않았습니다"            "${CHECK}" --replay "${FIX}/cap-not-found"
expect "401(로그인 벽)은 실패"                    1 "\[fail\] transport.status"      "${CHECK}" --replay "${FIX}/cap-login-wall"
expect "시간 초과는 판정 불가(3) — 실패 아님"     3 "verdict         undetermined"   "${CHECK}" --replay "${FIX}/cap-timeout"
expect "시간 초과를 미게시로 읽지 않는다"         3 "미게시로 읽지 않습니다"         "${CHECK}" --replay "${FIX}/cap-timeout"
expect "503은 판정 불가(3)"                       3 "\[undetermined\] transport.status" "${CHECK}" --replay "${FIX}/cap-server-error"
expect "403(WAF)은 판정 불가(3)"                  3 "\[undetermined\] transport.status" "${CHECK}" --replay "${FIX}/cap-waf-block"
expect "미리보기 호스트가 운영 문서를 내주면 실패" 1 "\[fail\] transport.host-match" "${CHECK}" --replay "${FIX}/cap-preview-host"

echo
echo "== 3. 발급자 판정"
expect "발급자 경로 200 HTML은 '없음'이 아니다"   3 "\[undetermined\] issuer.presence" "${CHECK}" --replay "${FIX}/cap-prm-html"
expect "발급자 경로 403은 판정 불가"              3 "\[undetermined\] issuer.presence" "${CHECK}" --replay "${FIX}/cap-prm-403"
expect "발급자 경로 시간 초과는 판정 불가"        3 "404만 '발급자 없음'"            "${CHECK}" --replay "${FIX}/cap-prm-timeout"
expect "빈 authorization_servers는 발급자 없음"   0 "\[pass\] issuer.presence"       "${CHECK}" --replay "${FIX}/cap-prm-empty"
expect "발급자 있음 — 로그인 검토 경고"           0 "\[warn\] issuer.sign-in-review" "${CHECK}" --replay "${FIX}/cap-prm-issuer"
expect "auth.disabled면 경고 없음"                0 "warnings        0"              "${CHECK}" --replay "${FIX}/cap-prm-issuer-off"
expect "발급자 둘인데 auth.issuer 없음 → 실패"    1 "\[fail\] issuer.presence"       "${CHECK}" --replay "${FIX}/cap-prm-two-issuers"
expect "auth.issuer가 목록에 없으면 실패"         1 "\[fail\] issuer.presence"       "${CHECK}" --replay "${FIX}/cap-prm-wrong-issuer"
expect "resource가 다르면 실패"                   1 "resource는 정확히"              "${CHECK}" --replay "${FIX}/cap-prm-bad-resource"
expect "문서만 발급자를 말하면 실패"              1 "\[fail\] issuer.presence"       "${CHECK}" --replay "${FIX}/cap-issuer-claimed"

echo
echo "== 4. 별칭 호스트"
expect "www가 루트로 넘어가면 통과"               0 "\[pass\] alias.www.velnoc.com"  "${CHECK}" --replay "${FIX}/cap-alias-ok"
expect "www가 직접 내주면 경고(통과 유지)"        0 "\[warn\] alias.www.velnoc.com"  "${CHECK}" --replay "${FIX}/cap-alias-direct"
expect "닿지 않는 별칭도 경고"                    0 "\[warn\] alias.m.velnoc.com"    "${CHECK}" --replay "${FIX}/cap-alias-direct"

echo
echo "== 5. 사용법·SSRF 방어 (요청을 보내지 않는다)"
expect "인자 없음 → 2"                            2 "check_poppy.sh"                 "${CHECK}"
expect "모르는 옵션 → 2"                          2 "unknown option"                 "${CHECK}" --nope
expect "없는 파일 → 2"                            2 "파일을 찾을 수 없습니다"        "${CHECK}" --file "${FIX}/missing.json"
expect "없는 보관 디렉터리 → 2"                   2 "보관한 응답을 찾을 수 없습니다" "${CHECK}" --replay "${FIX}/cap-missing"
expect "--file 과 주소를 함께 쓰면 2"             2 "함께 쓰지 않습니다"             "${CHECK}" velnoc.com --file "${FIX}/minimal.json"
expect "루프백 차단"                              2 "SSRF 방어"                      "${CHECK}" http://127.0.0.1:8787 --no-dns
expect "메타데이터 주소 차단"                     2 "SSRF 방어"                      "${CHECK}" https://169.254.169.254 --no-dns
expect "사설 대역 차단"                           2 "SSRF 방어"                      "${CHECK}" 10.0.0.5 --no-dns
expect "localhost 차단"                           2 "SSRF 방어"                      "${CHECK}" https://localhost --no-dns
expect "file:// 스킴 차단"                        2 "SSRF 방어"                      "${CHECK}" file:///etc/passwd

echo
echo "== 6. JSON 출력"
if command -v python3 >/dev/null 2>&1; then
  if "${CHECK}" --replay "${FIX}/cap-www-redirect" --json \
     | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["schema"]=="velnoc.poppy_check.v1"; assert d["verdict"]=="ready"; assert d["mode"]=="online"; assert d["redirects"]==1; assert d["final_url"]=="https://velnoc.com/.well-known/poppy.json"; assert d["official_validator"] is False; assert d["organization_domain"]=="velnoc.com"; assert d["interfaces"]==["web"]; assert d["failed"]==0; assert all(k in c for c in d["checks"] for k in ("id","level","status","detail")); print("ok")' >/dev/null 2>&1; then
    PASS=$((PASS+1)); echo "[ok]   JSON schema·verdict·checks"
  else
    FAIL=$((FAIL+1)); echo "[FAIL] JSON 파싱/필드"
  fi
  "${CHECK}" --replay "${FIX}/cap-timeout" --json > "${FIX}/out-timeout.json" 2>/dev/null; rc=$?
  if [ "${rc}" = 3 ] && python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["verdict"]=="undetermined"; assert d["failed"]==0; assert d["passed"]>=1; print("ok")' "${FIX}/out-timeout.json" >/dev/null 2>&1; then
    PASS=$((PASS+1)); echo "[ok]   JSON에서도 판정 불가는 실패 0건 + 종료 3"
  else
    FAIL=$((FAIL+1)); echo "[FAIL] JSON 판정 불가"
  fi
  rm -f "${FIX}/out-timeout.json"
else
  echo "[skip] python3 없음"
fi

echo
echo "${PASS} passed, ${FAIL} failed"
[ "${FAIL}" -eq 0 ] || exit 1
