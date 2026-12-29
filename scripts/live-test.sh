#!/bin/bash
# Live test against the deployed Worker.
# Usage: scripts/live-test.sh https://kettle.<your-subdomain>.workers.dev
# Asks for the household token without echoing it (or reads $KETTLE_TOKEN).
# Takes about 7 minutes: the Worker recomputes at most every 2 min, so the fake drive waits between points.
# Uses traveller $KETTLE_TRAVELLER (default "alex") and public places in Reading (Reading station → the University's Whiteknights campus), not real addresses.
set -euo pipefail
WHO="${KETTLE_TRAVELLER:-alex}"; WHO_NAME="$(tr "[:lower:]" "[:upper:]" <<<"${WHO:0:1}")${WHO:1}"

URL="${1:-}"
URL="${URL%/}"
[[ "$URL" == https://* || "$URL" == http://localhost* ]] || { echo "Usage: $0 https://kettle.<subdomain>.workers.dev" >&2; exit 2; }
command -v jq >/dev/null || { echo "Needs jq (built into macOS 15+)." >&2; exit 2; }
WAIT="${WAIT:-125}"

TOKEN="${KETTLE_TOKEN:-}"
if [[ -z "$TOKEN" ]]; then
  read -r -s -p "Household token (hidden): " TOKEN; echo
fi
[[ -n "$TOKEN" ]] || { echo "No token." >&2; exit 2; }

PASS=0; FAIL=0
ok()   { echo "  ✅ $*"; PASS=$((PASS+1)); }
bad()  { echo "  ❌ $*"; FAIL=$((FAIL+1)); }
check(){ if [[ "$1" == "$2" ]]; then ok "$3 ($1)"; else bad "$3: got $1, wanted $2"; fi; }

# The token goes to curl on stdin (-K -), never on the command line.
authed() { # authed METHOD PATH [JSON]
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
    curl -sS -K - -X "$1" -H 'content-type: application/json' ${3:+--data "$3"} -w '\n%{http_code}' "$URL$2"
}
owntracks() { # owntracks USER PASSWORD LAT LON
  printf 'user = "%s:%s"\n' "$1" "$2" |
    curl -sS -K - -X POST -H 'content-type: application/json' \
      --data "{\"_type\":\"location\",\"lat\":$3,\"lon\":$4,\"tst\":$(date +%s),\"acc\":10}" \
      -w '\n%{http_code}' "$URL/owntracks"
}
body() { sed '$d' <<<"$1"; }
code() { tail -n1 <<<"$1"; }
who_trip() { body "$(authed GET /status)" | jq -c --arg n "$WHO_NAME" '[.trips[] | select(.traveller==$n)][0]'; }

echo "1. Status endpoint"
r=$(curl -sS -w '\n%{http_code}' "$URL/status")
check "$(code "$r")" 401 "GET /status without token (200: it's public, so set statusPublic to false and deploy)"
r=$(authed GET /status)
check "$(code "$r")" 200 "GET /status with token"

echo "2. Auth is enforced"
r=$(curl -sS -X POST -H 'content-type: application/json' --data '{}' -w '\n%{http_code}' "$URL/trip")
check "$(code "$r")" 401 "POST /trip without token"
r=$(owntracks "$WHO" wrong-password 51.4588 -0.9718)
check "$(code "$r")" 401 "OwnTracks with wrong password"

echo "3. No trip → location dropped"
authed POST /trip/cancel "{\"traveller\":\"$WHO\"}" >/dev/null
r=$(owntracks "$WHO" "$TOKEN" 51.4588 -0.9718)
check "$(code "$r")" 200 "OwnTracks with no trip"
check "$(body "$r")" "[]" "OwnTracks reply"
check "$(who_trip)" null "no trip for $WHO_NAME on /status"

echo "4. Start a drive (Shortcut estimate 25 min)"
r=$(authed POST /trip "{\"traveller\":\"$WHO\",\"destinationName\":\"Test Home\",\"destination\":{\"lat\":51.4414,\"lon\":-0.9418},\"mode\":\"drive\",\"travelSeconds\":1500}")
check "$(code "$r")" 200 "POST /trip"
echo "     message: $(body "$r" | jq -r .message)"
START_WINDOW=$(body "$r" | jq -r .window)

echo "5. Fake drive: Reading station → town centre → London Road → Whiteknights (${WAIT}s between points)"
WINDOWS=()
i=0
for p in "51.4588 -0.9718 Reading-station" "51.4537 -0.9632 town-centre" "51.4470 -0.9530 London-Road"; do
  read -r lat lon name <<<"$p"
  [[ $i -gt 0 ]] && { echo "     …waiting ${WAIT}s (recompute throttle)"; sleep "$WAIT"; }
  r=$(owntracks "$WHO" "$TOKEN" "$lat" "$lon")
  [[ "$(code "$r")" == 200 ]] || bad "OwnTracks post at $name: HTTP $(code "$r")"
  t=$(who_trip)
  w=$(jq -r .window <<<"$t")
  WINDOWS+=("$w")
  echo "     $name → window $w · $(jq -r .statusText <<<"$t") · live=$(jq -r .live <<<"$t")"
  i=$((i+1))
done
check "$(jq -r .live <<<"$t")" true "live after location reports"
uniq_windows=$(printf '%s\n' "$START_WINDOW" "${WINDOWS[@]}" | sort -u | wc -l | tr -d ' ')
if [[ "$uniq_windows" -gt 1 ]]; then ok "window updated from Apple Maps ($START_WINDOW → ${WINDOWS[*]})"
else bad "window never changed ($START_WINDOW): Apple Maps may be failing; check: npx wrangler tail"; fi

echo "6. Arrive (within 150 m of the destination)"
sleep 5
r=$(owntracks "$WHO" "$TOKEN" 51.4416 -0.9416)
t=$(who_trip)
check "$(jq -r .status <<<"$t")" arrived "auto-arrive"
echo "     $(jq -r .statusText <<<"$t")"

echo "7. No coordinates anywhere in /status"
r=$(authed GET /status)
if [[ "$(code "$r")" != 200 ]]; then bad "couldn't read /status: HTTP $(code "$r")"
elif body "$r" | grep -Eq 'lat|lon|51\.4|-0\.(1|2)'; then bad "coordinates in /status"; else ok "none"; fi

echo "8. Tidy up"
authed POST /trip/cancel "{\"traveller\":\"$WHO\"}" >/dev/null && ok "cancelled test trip"

echo
echo "Passed $PASS, failed $FAIL"
[[ $FAIL -eq 0 ]]
