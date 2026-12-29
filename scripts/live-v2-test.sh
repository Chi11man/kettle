#!/bin/bash
# Live checks for the v2 (groups) API against a deployed Worker. Read-only: it creates nothing.
# Usage: scripts/live-v2-test.sh https://kettle.<your-subdomain>.workers.dev
# A real sign-in needs an identity token from the iOS app, so this checks everything up to that point:
# v1 still answers and its /status is private, v2 refuses missing/forged credentials, the Worker reaches Apple's key server,
# and sign-in attempts are rate-limited.
set -euo pipefail
URL="${1:-}"; URL="${URL%/}"
[[ "$URL" == https://* || "$URL" == http://localhost* || "$URL" == http://127.0.0.1* ]] || { echo "Usage: $0 https://kettle.<subdomain>.workers.dev" >&2; exit 2; }
command -v jq >/dev/null || { echo "Needs jq" >&2; exit 2; }
PASS=0; FAIL=0
check() { # check NAME EXPECTED ACTUAL
  if [[ "$3" == "$2" ]]; then echo "  ✓ $1"; PASS=$((PASS+1)); else echo "  ✗ $1: expected $2, got $3"; FAIL=$((FAIL+1)); fi
}
code() { curl -s -o /tmp/kettle-v2-body.$$ -w '%{http_code}' "$@"; }
body() { cat /tmp/kettle-v2-body.$$; }
trap 'rm -f /tmp/kettle-v2-body.$$' EXIT
b64url() { printf '%s' "$1" | base64 | tr '+/' '-_' | tr -d '=\n'; }

echo "1. v1 still answers, and /status is private"
check "GET /status without a token → 401 (200: it's public, so set statusPublic to false and deploy)" 401 "$(code "$URL/status")"
check "  and shows no trips" false "$(body | jq 'has("trips")')"

echo "2. v2 needs a per-person token"
check "GET /v2/me without a token → 401" 401 "$(code "$URL/v2/me")"
check "GET /v2/trips with a made-up token → 401" 401 "$(code -H 'Authorization: Bearer kt2_madeup' "$URL/v2/trips")"
check "POST /v2/groups with a made-up token → 401 (404: this Worker is from before groups)" 401 "$(code -X POST -H 'Authorization: Bearer kt2_madeup' -H 'content-type: application/json' --data '{"name":"Test"}' "$URL/v2/groups")"
check "POST /v2/groups/trip with a made-up token → 401" 401 "$(code -X POST -H 'Authorization: Bearer kt2_madeup' -H 'content-type: application/json' --data '{}' "$URL/v2/groups/trip")"
check "POST /v2/households/join with a made-up token → 401" 401 "$(code -X POST -H 'Authorization: Bearer kt2_madeup' -H 'content-type: application/json' --data '{"code":"ABCD-EFGH"}' "$URL/v2/households/join")"

echo "3. Sign in with Apple refuses bad tokens"
check "junk token → 401" 401 "$(code -X POST -H 'content-type: application/json' --data '{"identityToken":"junk","nonce":"0123456789abcdef0123"}' "$URL/v2/auth/apple")"
check "  reason malformed" malformed "$(body | jq -r .reason)"
# A well-formed token signed by nobody, naming a key Apple doesn't have: the Worker must fetch Apple's keys to say so.
FAKE="$(b64url '{"alg":"RS256","kid":"not-an-apple-key"}').$(b64url '{"iss":"https://appleid.apple.com","aud":"x","exp":9999999999,"sub":"x"}').AAAA"
DATA="$(jq -cn --arg t "$FAKE" '{identityToken: $t, nonce: "0123456789abcdef0123"}')"
check "unknown signing key → 401 (Worker reached Apple's key server)" 401 "$(code -X POST -H 'content-type: application/json' --data "$DATA" "$URL/v2/auth/apple")"
check "  reason unknownKey" unknownKey "$(body | jq -r '.reason // .error')"
[[ "$(body | jq -r .reason)" == unknownKey ]] || echo "    (503 here means the Worker couldn't fetch https://appleid.apple.com/auth/keys: see wrangler tail)"
check "missing fields → 400" 400 "$(code -X POST -H 'content-type: application/json' --data '{}' "$URL/v2/auth/apple")"

echo "4. Sign-in attempts are rate-limited"
# Cloudflare's limiter is approximate: it counts per location and catches up a little late, so the 11th attempt in a
# minute isn't always the one refused. What matters is that a flood is stopped, so send up to 100, 10 at a time.
seen429=no
for _ in $(seq 1 10); do
  codes=$(seq 1 10 | xargs -P 10 -I{} curl -s -o /dev/null -w '%{http_code}\n' --max-time 15 \
    -X POST -H 'content-type: application/json' --data '{}' "$URL/v2/auth/apple") || true
  grep -q '^429$' <<<"$codes" && { seen429=yes; break; }
  sleep 1
done
check "a flood of attempts is eventually refused (429)" yes "$seen429"

echo "5. Invite link page"
check "GET /join/<code> → 200" 200 "$(code "$URL/join/k7pq-m2xd")"
check "  opens the app with the code" yes "$(body | grep -q '://join?code=K7PQ-M2XD' && echo yes || echo no)"
check "GET /join/<not a code> → 404" 404 "$(code "$URL/join/not-a-code")"

echo "6. Live Activity push tokens need a session"
check "POST /v2/push/register without a token → 401" 401 "$(code -X POST -H 'content-type: application/json' --data '{"deviceId":"live-test-1","env":"production","kind":"start","token":"00"}' "$URL/v2/push/register")"
check "POST /v2/push/unregister with a made-up token → 401" 401 "$(code -X POST -H 'Authorization: Bearer kt2_madeup' -H 'content-type: application/json' --data '{"deviceId":"live-test-1"}' "$URL/v2/push/unregister")"

echo
echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
