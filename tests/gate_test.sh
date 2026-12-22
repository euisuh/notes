#!/usr/bin/env bash
# End-to-end check of the nginx notes gate against a running stack.
# Usage: CRED_ID=... CRED_PW=... tests/gate_test.sh [base_url]
set -euo pipefail
BASE="${1:-http://localhost:8088}"
: "${CRED_ID:?set CRED_ID}" "${CRED_PW:?set CRED_PW}"
fail=0

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected $2, got $3"; fail=1; fi
}
status() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$@"; }
login() { # id pw -> prints "code<TAB>cookie"
  local hdr; hdr=$(mktemp)
  local code; code=$(curl -s -o /dev/null -D "$hdr" -w '%{http_code}' -X POST \
    -H 'Content-Type: application/json' \
    --data "$(python3 -c 'import json,sys; print(json.dumps({"id":sys.argv[1],"password":sys.argv[2]}))' "$1" "$2")" \
    "$BASE/notes/api/auth")
  local cookie; cookie=$(grep -i '^set-cookie: notes_session=' "$hdr" | sed -E 's/^[Ss]et-[Cc]ookie: (notes_session=[^;]*).*/\1/' | tr -d '\r' || true)
  rm -f "$hdr"
  printf '%s\t%s' "$code" "$cookie"
}

GATE="302 $BASE/credential?service=notes"
for p in /notes /notes/index.html /notes-app.jsx /notes-app.js; do
  check "no session: $p redirects to gate" "$GATE" "$(status "$BASE$p")"
done
check "forged cookie: /notes/index.html refused" "$GATE" \
  "$(status -H 'Cookie: notes_session=eyJzdWIiOiJ4In0.forged.sig' "$BASE/notes/index.html")"

IFS=$'\t' read -r code cookie < <(login "$CRED_ID" "wrong-$CRED_PW") || true
check "wrong credential: 401" "401" "$code"
check "wrong credential: no cookie" "" "${cookie:-}"

IFS=$'\t' read -r code cookie < <(login "$CRED_ID" "$CRED_PW") || true
check "valid credential: 200" "200" "$code"
for p in /notes /notes/index.html /notes-app.jsx /notes-app.js; do
  check "valid session: $p served" "200 " "$(status -H "Cookie: $cookie" "$BASE$p")"
done
check "credential page stays public" "200 " "$(status "$BASE/credential")"

for p in /notes /notes-app.js /credential /credential-app.js /favicon.png; do
  headers=$(curl -fsS -D - -o /dev/null -H "Cookie: $cookie" "$BASE$p" | tr -d '\r')
  check "$p restricts scripts to same origin" "yes" \
    "$(if grep -qi "^Content-Security-Policy:.*script-src 'self';" <<<"$headers"; then echo yes; fi)"
  check "$p sets nosniff" "yes" \
    "$(if grep -qi '^X-Content-Type-Options: nosniff$' <<<"$headers"; then echo yes; fi)"
done

for p in /notes /credential /fonts/fonts.css; do
  response=$(curl -fsS -i -H "Cookie: $cookie" "$BASE$p")
  check "$p has no external font references" no \
    "$(if grep -Eqi 'googleapis|gstatic' <<<"$response"; then echo yes; else echo no; fi)"
done
for font in jetbrains-mono newsreader space-grotesk; do
  check "serves local $font font" "200 " "$(status "$BASE/fonts/$font.woff2")"
done

check "session endpoint accepts login cookie" "204 " "$(status -H "Cookie: $cookie" "$BASE/notes/api/session")"
# Seed curl's jar with the cookie so the backend's deletion response updates it.
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
host=${BASE#*://}
host=${host%%:*}
printf '# Netscape HTTP Cookie File\n%s\tFALSE\t/\tFALSE\t0\tnotes_session\t%s\n' "$host" "${cookie#*=}" > "$jar"
check "browser cookie jar authenticated" "204 " "$(status -b "$jar" "$BASE/notes/api/session")"
check "logout succeeds" "200 " "$(status -b "$jar" -c "$jar" -X POST "$BASE/notes/api/logout")"
check "session rejected after logout" "401 " "$(status -b "$jar" "$BASE/notes/api/session")"
check "notes redirects after logout" "$GATE" "$(status -b "$jar" "$BASE/notes")"

limited=no
for ((i = 0; i < 12; i++)); do
  if [[ "$(login "$CRED_ID" "$CRED_PW")" == $'429\t' ]]; then limited=yes; fi
done
check "nginx rate limits even correct credentials" yes "$limited"

exit $fail
