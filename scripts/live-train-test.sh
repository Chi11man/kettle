#!/bin/bash
# NEEDS A REAL TRAIN (live RTT data). Read-only on your phone: nobody has to travel.
# Usage: scripts/live-train-test.sh https://kettle.<subdomain>.workers.dev [FROM] [TO] [MINUTES]
#   defaults: PAD RDG 5
# Lists the next direct trains, starts a test train trip for $KETTLE_TRAVELLER (default "alex") on the first one,
# watches /status once a minute (the cron follows the train), then cancels the trip.
# First checks that the app's train endpoints (v2) are deployed, need a session, and whether replay is on.
# With $KETTLE_SESSION set (a kt2_… session token; the app never shows one, so this is optional), it runs the app's own
# flow instead: board → calling points → a v2 train trip on the first train → cancel.
# Asks for the household token without echoing it (or reads $KETTLE_TOKEN).
set -euo pipefail
WHO="${KETTLE_TRAVELLER:-alex}"; WHO_NAME="$(tr "[:lower:]" "[:upper:]" <<<"${WHO:0:1}")${WHO:1}"

URL="${1:-}"; URL="${URL%/}"
FROM="${2:-PAD}"; TO="${3:-RDG}"; MINUTES="${4:-5}"
[[ "$URL" == https://* || "$URL" == http://localhost* ]] || { echo "Usage: $0 https://kettle.<subdomain>.workers.dev [FROM] [TO] [MINUTES]" >&2; exit 2; }
command -v jq >/dev/null || { echo "Needs jq (built into macOS 15+)." >&2; exit 2; }

echo "The app's train endpoints need a session:"
for P in /v2/trains/stations "/v2/trains/departures?from=$FROM" "/v2/trains/calls?serviceId=X1&runDate=2026-01-05&from=$FROM"; do
  C=$(curl -sS -o /dev/null -w '%{http_code}' "$URL$P")
  if [[ "$C" == 401 ]]; then echo "  ✓ $P → 401"; else echo "  ✗ $P → $C (expected 401; 404 means M5 isn't deployed)"; exit 1; fi
done
C=$(curl -sS -o /dev/null -w '%{http_code}' "$URL/status")
if [[ "$C" == 401 ]]; then echo "  ✓ /status without a token → 401"
else echo "  ✗ /status without a token → $C (expected 401; 200 means it's public: set statusPublic to false and deploy)"; exit 1; fi
echo

if [[ -n "${KETTLE_SESSION:-}" ]]; then
  session() { # session METHOD PATH [JSON]
    printf 'header = "Authorization: Bearer %s"\n' "$KETTLE_SESSION" |
      curl -sS -K - -X "$1" -H 'content-type: application/json' ${3:+--data "$3"} "$URL$2"
  }
  R=$(session POST /v2/debug/replay '{}')
  echo "Replay mode: $(jq -r 'if (.error // "" | startswith("Train replay is off")) then "off (normal)" else "ON (testing only)" end' <<<"$R")"
  [[ $(session GET /v2/trips | jq '[.trips[]? | select(.mine and (.status=="enRoute" or .status=="late"))] | length') == 0 ]] ||
    { echo "You have a trip under way: finish it first." >&2; exit 1; }
  echo "Stations: $(session GET /v2/trains/stations | jq '.stations | length')"
  BOARD=$(session GET "/v2/trains/departures?from=$FROM")
  jq -r '.departures[]? | "  • \(.scheduled | localtime | strftime("%H:%M")) \(.destination) · Plat \(.platform // "?") · \(.statusText)"' <<<"$BOARD"
  # The first of the next 5 trains that stops at $TO.
  REF=""
  while read -r T; do
    CALLS=$(session GET "/v2/trains/calls?serviceId=$(jq -r .serviceId <<<"$T")&runDate=$(jq -r .runDate <<<"$T")&from=$FROM")
    if jq -e --arg to "$TO" '.calls[]? | select(.crs==$to and (.cancelled|not))' <<<"$CALLS" >/dev/null; then REF="$T"; break; fi
  done < <(jq -c '[.departures[]? | select(.cancelled|not)][:5][]' <<<"$BOARD")
  [[ -n "$REF" ]] || { echo "None of the next trains stops at $TO."; exit 0; }
  BODY=$(jq -c --arg f "$FROM" --arg t "$TO" '{destinationName:"Train test",mode:"train",start:true,train:{serviceId,runDate,fromCrs:$f,toCrs:$t}}' <<<"$REF")
  trap 'session POST /v2/trip/cancel "{}" >/dev/null' EXIT
  session POST /v2/trip "$BODY" | jq -r '"Started: \(.trip.window // .error) · \(.trip.statusText // "")"'
  for i in $(seq 1 "$MINUTES"); do
    sleep 60
    session GET /v2/trips | jq -r --arg n "$i" '.trips[] | select(.mine) | "  [\($n) min] \(.window // "no window") · \(.status) · \(.statusText)"'
  done
  echo "Cancelling the test trip. Compare the times above with realtimetrains.co.uk for the same train."
  exit 0
fi

TOKEN="${KETTLE_TOKEN:-}"
[[ -n "$TOKEN" ]] || { read -r -s -p "Household token (hidden): " TOKEN; echo; }

authed() { # authed METHOD PATH [JSON]
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
    curl -sS -K - -X "$1" -H 'content-type: application/json' ${3:+--data "$3"} "$URL$2"
}

echo "Next direct trains $FROM → $TO:"
TRAINS=$(authed GET "/trains?from=$FROM&to=$TO")
if ! jq -e 'type == "array"' <<<"$TRAINS" >/dev/null; then echo "  ❌ $TRAINS"; exit 1; fi
jq -r '.[] | "  • \(.label)"' <<<"$TRAINS"
[[ $(jq length <<<"$TRAINS") -gt 0 ]] || { echo "  (none in the next hour)"; exit 0; }

FIRST=$(jq -c '.[0] | {serviceId, runDate, fromCrs, toCrs}' <<<"$TRAINS")
echo
echo "Starting a test trip for $WHO_NAME on: $(jq -r '.[0].label' <<<"$TRAINS")"
# Destination: an example point in the Reading area. The last leg is estimated from the station to here.
R=$(authed POST /trip "{\"traveller\":\"$WHO\",\"destinationName\":\"Train test\",\"destination\":{\"lat\":51.46,\"lon\":-0.97},\"mode\":\"train\",\"travelSeconds\":3600,\"train\":$FIRST,\"lastLegMode\":\"walk\"}")
echo "  $(jq -r '.message // .error' <<<"$R")"

for i in $(seq 1 "$MINUTES"); do
  sleep 60
  authed GET /status | jq -r --arg n "$i" --arg who "$WHO_NAME" '.trips[] | select(.traveller==$who) | "  [\($n) min] \(.window // "no window") · \(.status) · \(.statusText) · live=\(.live)"'
done

authed POST /trip/cancel "{\"traveller\":\"$WHO\"}" >/dev/null
echo "Cancelled the test trip. Compare the times above with realtimetrains.co.uk for the same train."
