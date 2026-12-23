# Kettle

**"I'm on my way, home between 18:40 and 18:55."** Sent once, then kept up to date by itself.

Kettle is a small self-hosted tool for a household. Whoever is travelling taps a place and how they're going (drive, walk, transit or train) in a web app on their Home Screen. Everyone else sees an arrival window on their Lock Screen widget, and the window narrows and moves by itself as the journey goes on. Nobody touches a phone while driving. National Rail trips follow the live train, delays and cancellations included.

It runs on a free Cloudflare Worker. A native iOS app is being built (plan: [NATIVE_APP_SPEC.md](NATIVE_APP_SPEC.md); Live Activity, Sign in with Apple, households) in `Kettle/`, compiled in the cloud by Codemagic and installed with TestFlight: see [docs/ios-build.md](docs/ios-build.md).

## How it works

| Part | What it does |
|---|---|
| **Cloudflare Worker** (this repo) | Stores trips in KV, recomputes ETAs as locations arrive, follows live trains every minute |
| **[OwnTracks](https://owntracks.org)** (free iOS app) | Posts the traveller's location to the Worker in the background |
| **Kettle web app** at `/go` | Add to Home Screen: start or cancel a trip, manage saved places, text the others |
| **Widget** | `widgets/kettle-scriptable.js` for [Scriptable](https://scriptable.app), reading the public `GET /status` |

ETAs come from the [Apple Maps Server API](https://developer.apple.com/documentation/applemapsserverapi) (`/v1/etas`, with traffic) and live trains from [Realtime Trains](https://realtimetrains.github.io/api-specification/). The window maths is in `src/tripMath.ts`.

## Privacy

- The Worker **drops every location report** unless that person has a trip running.
- During a trip it keeps **only the latest point**, overwritten each time, never a history, and deletes it when the trip ends.
- It never logs coordinates and never returns them from any endpoint. Saved places' coordinates stay in KV.
- `GET /status` is public by default (a widget can't keep a secret), showing first names, place names and times only. Set `"statusPublic": false` to require the token.

## You'll need

- A **Cloudflare** account (the free plan should be enough for a household) and a current Node.js LTS
- An **Apple Developer** account for a Maps ID and private key (.p8): Apple Maps gives every drive, walk and transit ETA and geocodes saved places. Without it, the web app can't start trips (only API clients that send their own `travelSeconds` can).
- Optional: a **Realtime Trains** API token (free for personal use only, from api-portal.rtt.io; a public release needs their commercial licence) for train trips
- iPhones with OwnTracks, plus Scriptable for the widget

## Set up

```sh
git clone https://github.com/<you>/kettle.git && cd kettle
npm install
npx wrangler login
npx wrangler kv namespace create KETTLE        # note the id it prints
cp config.example.json config.local.json       # fill in: Worker name and URL, KV id, travellers
```

`config.local.json` holds everything specific to your household and is gitignored:

```json
{
  "workerName": "kettle",
  "workerUrl": "https://kettle.<your-subdomain>.workers.dev",
  "kvNamespaceId": "<id from: npx wrangler kv namespace create KETTLE>",
  "travellers": ["alex", "sam"],
  "statusPublic": true,
  "appleClientIds": ["com.example.kettle"]
}
```

Set the secrets. Each command prompts for its value, so nothing lands in your shell history:

```sh
openssl rand -hex 32                           # a household token, to paste in the next step
npx wrangler secret put HOUSEHOLD_TOKEN
npx wrangler secret put APPLE_MAPS_KEY_P8      # the whole .p8 file contents
npx wrangler secret put APPLE_MAPS_KEY_ID
npx wrangler secret put APPLE_TEAM_ID
npx wrangler secret put RTT_TOKEN              # optional: trains
npx wrangler secret put APNS_KEY_P8            # optional, iOS app: the APNs key's whole .p8 file contents
npx wrangler secret put APNS_KEY_ID            # optional, iOS app: that key's Key ID
```

Deploy:

```sh
npm run deploy      # runs `npm run configure` (writes wrangler.toml), then wrangler deploy
```

`appleClientIds` is the iOS app's bundle id, for Sign in with Apple in the v2 households API (see [docs/households.md](docs/households.md)). Leave it `[]` if you only use the web app.

Then follow **[docs/phone-setup.md](docs/phone-setup.md)** on each phone: OwnTracks, the web app, places, the widget, and curl tests for every endpoint.

## Develop

```sh
npm test            # vitest: window maths, endpoints, privacy rules, trains, web app
npm run typecheck
npm run dev         # local Worker (put secrets in .dev.vars, which is gitignored)
```

`scripts/live-test.sh <worker-url>` runs a fake 7-minute drive against a deployed Worker. `scripts/live-train-test.sh` follows a real train. `CLAUDE.md` has the full design: endpoints, the `/status` contract, the ETA throttle and the train handling.

## Limits

- Built for a household: one shared token, at most 10 travellers, 20 saved places.
- UK-centred: Europe/London times, GB address lookup, National Rail trains (direct services only).
- Widgets refresh when iOS lets them, typically every 5–15 minutes.

## Licence

[MIT](LICENSE)
