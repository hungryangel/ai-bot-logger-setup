#!/usr/bin/env sh
# test_check_access.sh — check_access.sh 회귀 시험.
# robots.txt 규칙 해석(RFC 9309)과 커버리지·403/429 계수를 저장된 픽스처로 검증한다.
# 네트워크는 쓰지 않는다.
#
#   ./test_check_access.sh

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECK="${HERE}/check_access.sh"
FIX="${HERE}/fixtures"
PASS=0
FAIL=0

field() { printf '%s\n' "${1}" | awk -v k="$2" '$1==k {$1=""; sub(/^ /,""); print; exit}'; }

expect() { # $1=name $2=grep pattern $3..=command
  name="${1}"; pat="${2}"; shift 2
  if out=$("$@" 2>&1) && printf '%s\n' "${out}" | grep -q "${pat}"; then
    PASS=$((PASS+1)); printf '[ok]   %s\n' "${name}"
  else
    FAIL=$((FAIL+1)); printf '[FAIL] %s  (찾는 값: %s)\n' "${name}" "${pat}"
    printf '%s\n' "${out}" | sed -e 's/^/      /' | head -8
  fi
}

mkdir -p "${FIX}"

# 픽스처 1: GPTBot만 전면 차단, 나머지 허용
cat > "${FIX}/robots-gptbot-block.txt" <<'EOF'
User-agent: GPTBot
Disallow: /

User-agent: *
Disallow: /private/
Allow: /private/public/
EOF

# 픽스처 2: 긴 규칙 우선 + 동률이면 Allow
cat > "${FIX}/robots-longest-match.txt" <<'EOF'
User-agent: *
Disallow: /shop
Allow: /shop/free
Disallow: /*.pdf$
EOF

# 픽스처 3: 봇별 그룹이 * 를 이긴다(구글 표준 해석)
cat > "${FIX}/robots-specific-group.txt" <<'EOF'
User-agent: *
Disallow: /

User-agent: OAI-SearchBot
Allow: /
EOF

cat > "${FIX}/sitemap-small.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/about</loc></url>
  <url><loc>https://example.com/blog</loc></url>
  <url><loc>https://example.com/contact</loc></url>
</urlset>
EOF

cat > "${FIX}/seen-small.ndjson" <<'EOF'
{"path":"/","status":200,"ua":"OAI-SearchBot/1.0"}
{"path":"/about","status":403,"ua":"Yeti/1.1"}
{"path":"/unlisted","status":200,"ua":"GPTBot/1.2"}
EOF

# 픽스처 4: 외부에서 온 robots.txt가 사내·메타데이터 주소를 sitemap으로 가리킨다(SSRF 유도)
cat > "${FIX}/robots-ssrf-sitemap.txt" <<'EOF'
# 외부에서 온 robots.txt가 사내 주소를 가리키는 경우 (SSRF 유도)
User-agent: *
Disallow: /private/

Sitemap: http://169.254.169.254/latest/meta-data/
EOF

echo "== 1. robots 규칙 해석"
expect "GPTBot 전면 차단"        "blocked         GPTBot"   "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml"
expect "긴 규칙 우선(/shop/free)" "allowed 25 / blocked 0"   "${CHECK}" example.com --paths /shop/free/a --robots-file "${FIX}/robots-longest-match.txt" --sitemap-file "${FIX}/sitemap-small.xml"
expect "짧은 규칙 적용(/shop/x)"   "blocked         GPTBot" "${CHECK}" example.com --paths /shop/x --robots-file "${FIX}/robots-longest-match.txt" --sitemap-file "${FIX}/sitemap-small.xml"
expect "\$ 앵커(끝 일치만 차단)"  "allowed 25 / blocked 0" "${CHECK}" example.com --paths "/manual.pdf?x=1" --robots-file "${FIX}/robots-longest-match.txt" --sitemap-file "${FIX}/sitemap-small.xml"
expect "특정 봇 그룹이 *를 이긴다"  "allowed 1 / blocked 24"  "${CHECK}" example.com --robots-file "${FIX}/robots-specific-group.txt" --sitemap-file "${FIX}/sitemap-small.xml"
# v0.8.0: 이름이 맞는 그룹에 일치 규칙이 없으면 허용이다(* 그룹으로 넘어가지 않는다, RFC 9309 §2.2.1)
expect "특정 그룹 안 무일치 → 허용"  "allowed 1 / blocked 24"  "${CHECK}" example.com --paths /blog --robots-file "${FIX}/robots-specific-nomatch.txt" --sitemap-file "${FIX}/sitemap-small.xml"
# RFC 9309 §2.2: 주석·빈 줄은 연속 user-agent 줄을 끊지 않는다(GPTBot·ClaudeBot 둘 다 차단)
expect "주석 사이 UA 그룹 유지"      "blocked         GPTBot ClaudeBot" "${CHECK}" example.com --robots-file "${FIX}/robots-comment-gap.txt" --sitemap-file "${FIX}/sitemap-small.xml"

echo
echo "== 2. 사이트맵·커버리지·차단 계수"
expect "사이트맵 URL 4개"          "sitemap_urls    4"        "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml"
expect "커버리지 2/4, gap 2"       "coverage        covered 2 / gap 2 / unlisted 1" "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml" --seen "${FIX}/seen-small.ndjson"
expect "403을 봇별로 계수"          "blocked_in_log  Yeti@403=1" "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml" --seen "${FIX}/seen-small.ndjson"

echo
echo "== 3. SSRF 방어"
deny_check() { # $1=name $2=url → exit 2 + SSRF 메시지
  name="${1}"; url="${2}"
  out=$("${CHECK}" "${url}" 2>&1)
  rc=$?
  if [ "${rc}" -eq 2 ] && printf '%s\n' "${out}" | grep -q 'SSRF 방어'; then
    PASS=$((PASS+1)); printf '[ok]   %-28s 차단 — %s\n' "${name}" "$(printf '%s\n' "${out}" | sed -n 's/^  이유   : //p')"
  else
    FAIL=$((FAIL+1)); printf '[FAIL] %-28s 차단되지 않음 (rc=%s)\n' "${name}" "${rc}"
  fi
}
deny_check "127.0.0.1"                http://127.0.0.1/
deny_check "localhost:3000"           http://localhost:3000
deny_check "169.254.169.254 메타데이터" http://169.254.169.254/latest/meta-data/
deny_check "192.168.0.0/16 사설"      https://192.168.0.1/
deny_check "file:// 스킴"             file:///etc/passwd

expect "robots.txt가 가리킨 사설 sitemap 차단(요청 안 함)" "sitemap_guard   blocked" \
  "${CHECK}" example.com --robots-file "${FIX}/robots-ssrf-sitemap.txt"
expect "차단된 sitemap은 URL 0개"     "sitemap_urls    0" \
  "${CHECK}" example.com --robots-file "${FIX}/robots-ssrf-sitemap.txt"
expect "정상 주소면 ssrf_guard passed" "ssrf_guard      passed" \
  "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml"

echo
echo "== 4. JSON 출력"
if command -v python3 >/dev/null 2>&1; then
  if "${CHECK}" example.com --robots-file "${FIX}/robots-gptbot-block.txt" --sitemap-file "${FIX}/sitemap-small.xml" --json \
     | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["schema"]=="velnoc.access_check.v1"; assert d["sitemap_urls"]==4; assert d["ssrf_guard"]=="passed"; assert any(b["name"]=="GPTBot" and b["verdict"]=="blocked" for b in d["bots"]); print("ok")' >/dev/null 2>&1; then
    PASS=$((PASS+1)); echo "[ok]   JSON schema·sitemap·봇 판정"
  else
    FAIL=$((FAIL+1)); echo "[FAIL] JSON 파싱/필드"
  fi
else
  echo "[skip] python3 없음"
fi

echo
echo "${PASS} passed, ${FAIL} failed"
[ "${FAIL}" -eq 0 ] || exit 1
