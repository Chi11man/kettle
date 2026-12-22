#!/bin/bash
# NEEDS A REAL TRAIN (live RTT data). Read-only on your phone: nobody has to travel.
# Usage: scripts/live-train-test.sh https://kettle.<subdomain>.workers.dev [FROM] [TO] [MINUTES]
#   defaults: PAD RDG 5
# Lists the next direct trains, starts a test train trip for $KETTLE_TRAVELLER (default "alex") on the first one,
# watches /status once a minute (the cron follows the train), then cancels the trip.
# Asks for the household token without echoing it (or reads $KETTLE_TOKEN).
set -euo pipefail
WHO="${KETTLE_TRAVELLER:-alex}"; WHO_NAME="$(tr "[:lower:]" "[:upper:]" <<<"${WHO:0:1}")${WHO:1}"

URL="${1:-}"; URL="${URL%/}"
FROM="${2:-PAD}"; TO="${3:-RDG}"; MINUTES="${4:-5}"
[[ "$URL" == https://* || "$URL" == http://localhost* ]] || { echo "Usage: $0 https://kettle.<subdomain>.workers.dev [FROM] [TO] [MINUTES]" >&2; exit 2; }
command -v jq >/dev/null || { echo "Needs jq (built into macOS 15+)." >&2; exit 2; }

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
# Destination: the example point from CLAUDE.md (Reading area). The last leg is estimated from the station to here.
R=$(authed POST /trip "{\"traveller\":\"$WHO\",\"destinationName\":\"Train test\",\"destination\":{\"lat\":51.46,\"lon\":-0.97},\"mode\":\"train\",\"travelSeconds\":3600,\"train\":$FIRST,\"lastLegMode\":\"walk\"}")
echo "  $(jq -r '.message // .error' <<<"$R")"

for i in $(seq 1 "$MINUTES"); do
  sleep 60
  curl -sS "$URL/status" | jq -r --arg n "$i" --arg who "$WHO_NAME" '.trips[] | select(.traveller==$who) | "  [\($n) min] \(.window // "no window") · \(.status) · \(.statusText) · live=\(.live)"'
done

authed POST /trip/cancel "{\"traveller\":\"$WHO\"}" >/dev/null
echo "Cancelled the test trip. Compare the times above with realtimetrains.co.uk for the same train."
