# Kettle — estimated arrival time, shared both ways

Personal tool for one household (examples use two people, **Alex** and **Sam**; the real ids are the `travellers` in `config.local.json`). Whoever is travelling opens the **Kettle web app** (a Home Screen icon) once and taps a destination and mode. The other person sees the arrival window (e.g. `Sam · Home 18:40–18:55`) on a **Lock Screen widget**, and it **updates by itself** during the journey. Nobody touches a phone while driving. National Rail trips follow the live train.

This file covers the current version: no native app. The native iOS app is under way in `Kettle/` (M0 done): its plan is `NATIVE_APP_SPEC.md`, whose **v2 decisions** section takes priority over everything else in it. It's built by Codemagic, not local Xcode: see `docs/ios-build.md`. Change the iOS project only through `Kettle/project.yml`. Keep `src/tripMath.ts` and `Kettle/Shared/TripMath.swift` in step through `fixtures/trip-math.json`. Four parts:

1. **Cloudflare Worker** (this repo): stores trips, recomputes ETAs as location reports arrive, follows live trains. Claude Code builds and tests it.
2. **OwnTracks** (free App Store app) on both phones, in HTTP mode: posts the phone's location to the Worker in the background. This is what makes the ETA update by itself.
3. **Kettle web app** at `GET /go`, served by the Worker and added to both Home Screens: start and cancel a trip, tell the other person. (It replaced hand-built iOS Shortcuts in W5.)
4. **Lock and Home Screen widget**: made separately in the Claude iPhone app, reading `GET /status`. Keep that response stable and documented.

## Household config

Everything household-specific lives in the gitignored `config.local.json` (see `config.example.json`): Worker name and URL, KV namespace id, groups database id, traveller ids, whether `/status` is public. `npm run configure` (run by `npm run dev` and `npm run deploy`) writes the gitignored `wrangler.toml` from `wrangler.template.toml`, and `widgets/kettle-scriptable.local.js` with the Worker URL. The Worker reads traveller ids from the `TRAVELLERS` var (`src/travellers.ts`); the web app gets them from `GET /go/config.json`. **Never put real names, URLs, addresses or coordinates in committed files**: use the placeholders (Alex, Sam, `<your-subdomain>`, Reading examples).

---

## Principles

- **Coordinates never leave the phone, and the Worker stores the minimum data needed: names, times and tokens.** Any change that would send or store more needs the user's explicit approval first. (The v1 routes, still running until they're retired, predate this: they receive OwnTracks locations and keep places under the narrower rules below. Don't extend them.)
- **Hands-free once started.** After starting a trip in the app, everything (ETA updates, arrival) is automatic.
- **The Worker does the work.** The app sends minimal input (a saved place, a mode, where the phone is) and gets back ready-to-use text.
- **Location privacy (agreed by both users):** OwnTracks sends locations to the Worker. The Worker
  - **ignores and drops** any location report when that person has no active trip;
  - keeps **only the latest point** of an active trip, overwritten each time, never a history;
  - deletes it when the trip ends (arrived, cancelled or expired);
  - never logs coordinates and never returns them from any endpoint.
- **Times:** Unix seconds internally. Responses also include formatted `Europe/London` strings.
- **Two travellers, independent trips.** Both can travel at once.

## ETA engine

- **Drive / walk:** the **Apple Maps Server API** `GET https://maps-api.apple.com/v1/etas` (origin = latest location, destination = trip destination, `transportType`). It uses an Apple developer account: a Maps ID and a Maps private key (.p8). The Worker signs a JWT (ES256, WebCrypto) and exchanges it at `/v1/token` for an access token (cache it until shortly before expiry). **Read the Apple Maps Server API docs before writing this.** Check which `transportType` values `/v1/etas` accepts and its daily quota; don't assume.
- **Transit (Tube, bus):** the ETAs endpoint (`transportType=Transit`). If it has no answer, fall back to the starting estimate plus elapsed-time adjustment.
- **First estimate:** from the phone's position at the start (`origin`, via Apple Maps). Clients that already have a travel time may send `travelSeconds` instead; it is also the fallback.
- **Train:** live Realtime Trains data (see Trains). After the destination station, switch to the last leg using location reports, walking or driving to the destination.
- **When to recompute:** on each location report for an active trip, but at most once every 2 min per trip, and only if the traveller has moved over 200 m since the last ETA. Write to KV only if `etaEarly`/`etaLate` changed by 1 min or more.
- **Auto-arrive:** a location report within 150 m of the destination marks the trip arrived.

## Endpoints

Writes need `Authorization: Bearer <HOUSEHOLD_TOKEN>` unless stated otherwise. All JSON.

```jsonc
// POST /trip — start or change a trip
{ "traveller": "sam",
  "mode": "drive" | "walk" | "transit" | "train",
  // Destination: EITHER a saved place…
  "placeId": "…",                                   // from GET /places (what the web app sends)
  // …OR inline (the original contract, still supported):
  "destinationName": "Home",
  "destination": { "lat": 51.46, "lon": -0.97 },   // stored only for the trip's lifetime, never returned
  // First estimate: origin and/or travelSeconds (at least one, except trains, which can use live train data)
  "origin": { "lat": 51.59, "lon": -0.87 },         // phone's position: Apple Maps gives the first ETA; stored as the trip's one point
  "travelSeconds": 1440,                            // client's own estimate: used if origin is absent or Apple has no answer
  "train": { "serviceId": "…", "runDate": "2026-12-20", "fromCrs": "PAD", "toCrs": "RDG" },   // train only
  "lastLegMode": "walk" }                           // train only; defaults to the place's lastLeg, then walk
// → 200 { "window": "18:40–18:55", "message": "Heading home 🚗 Home between 18:40 and 18:55", "trip": { …public fields } }
// → 503 if no estimate is possible right now; 400 for an unknown place or > 6 h away

// POST /trip/cancel   { "traveller": "sam" }  → 200
// POST /trip/arrived  { "traveller": "sam" }  → 200   (backup; auto-arrive normally handles it)

// POST /owntracks — OwnTracks HTTP mode endpoint
//   Auth: HTTP Basic (OwnTracks' own username/password settings). Username = traveller id, password = HOUSEHOLD_TOKEN.
//   Body: OwnTracks JSON; handle `_type: "location"` (lat, lon, tst, acc), ignore everything else.
//   Always reply 200 with `[]` (OwnTracks expects a JSON array), even when the report is dropped.

// GET /places → { "places": [ { "id", "name", "address", "mode", "station"?, "lastLeg"? } ] }   (never coordinates)
// POST /places { "id"?, "name", "address", "mode", "station"?, "lastLeg"? } → { "place": {…} }
//   No id = add (max 20). The Worker geocodes the address with Apple Maps (/v1/geocode, GB) and keeps lat/lon in KV.
//   Re-geocodes only if the address changed. 400 "Couldn't find that address", 503 if lookup is unavailable.
// POST /places/delete { "id" } → { "ok": true }

// GET /go — the web app (public: no secrets in it). Also /go/app.js, /go/manifest.webmanifest, /go/*.png icons,
//   and /go/config.json → { "travellers": [ { "id": "alex", "name": "Alex" } ] } for the setup screen.
//   Strict CSP (script-src 'self', connect-src 'self'). Token + "who am I" live in the page's localStorage and
//   go only in the Authorization header, never in URLs.

// GET /trains?from=PAD&to=RDG → next ~6 direct departures (Bearer), for the web app's train list:
[ { "label": "18:12 → 18:44 · Plat 9 · On time", "serviceId": "…", "runDate": "2026-12-20", "fromCrs": "PAD", "toCrs": "RDG" } ]

// GET /status — for the widget (see Status access)
{ "now": 1766255000,
  "trips": [ { "traveller": "Sam", "destinationName": "Home", "mode": "drive",
               "leftAt": 1766253100, "etaEarly": 1766255400, "etaLate": 1766255700,
               "window": "18:50–18:55", "leftText": "left 18:12",
               "status": "enRoute" | "late" | "cancelled" | "arrived",
               "statusText": "On the way", "updatedAt": 1766254980,
               "live": true } ] }   // live = a location or train update arrived in the last 10 min
// En-route trips, plus arrived trips for 10 min. Empty list when no one's travelling. No coordinates, ever.
```

### Status access

The widget can't hold a secret. Default: `GET /status` is unauthenticated with minimal fields (first name, destination display name, times, status), rate-limited, `Cache-Control: max-age=60`. Switchable with `statusPublic` in `config.local.json` (the `STATUS_PUBLIC` var). When false, it needs the Bearer token. Explain this trade-off to the user.

## v2: groups (for the native app)

`src/v2/`: Sign in with Apple (identity tokens verified in the Worker: RS256 against Apple's keys, issuer, audience = `APPLE_CLIENT_IDS`, expiry, single-use nonce), per-person session tokens (`kt2_…`, only hashes stored), groups with single-use invite codes (a person can be in 5), and one trip per person, shared only with the groups picked at its start (times only, no coordinates). Endpoints, separation rules, the groups database (D1) and how to set it up, live tests and the v1 migration plan: `docs/households.md`. **Rules:** a group id in a request counts only if D1 says the caller is in that group, otherwise the whole request is refused; check membership in D1 before every push, trip read and activity registration, and share nothing if it can't be reached; watchers are never told anything about groups; membership is never read from KV; v2 keys live under `v2:`; v1 endpoints stay unchanged until the app replaces them.

v2 trains (M5): `docs/households.md` → Trains. The cron makes one request per service, writes live data beside the trip and never into it, and never starts a Live Activity. Replay mode (`trainReplay`, off by default) plays `fixtures/rtt`. Realtime Trains data is for personal use only: a public release needs a commercial licence.

## Window maths (`src/tripMath.ts`, unit tested)

```
drive:    early = floorMin(eta - 2 min);  late = ceilMin(eta + max(3 min, 10% of remaining travel))
walk:     early = floorMin(eta - 1 min);  late = ceilMin(eta + 2 min)
transit:  early = floorMin(eta - 2 min);  late = ceilMin(eta + max(5 min, 15% of remaining travel))
train:    arrive = expectedArrival (live) + lastLeg ETA
          early = floorMin(arrive - 1 min);  late = ceilMin(arrive + max(3 min, 20% of lastLeg))
          cancelled → no window, statusText "Train cancelled"
```

The window narrows as the journey goes on, because the margin is a share of the *remaining* travel time.

## Trains (Realtime Trains)

- Next-generation API at `https://data.rtt.io`, token in the `RTT_TOKEN` secret. **Read realtimetrains.github.io/api-specification before writing RTT code.** The old api.rtt.io is retired. Limits: 30 requests/min and 750/hour.
- **Cron trigger** `* * * * *`: for each en-route train trip, fetch the service (cache for 50 s), recompute the window, and set the status to late or cancelled as needed. Once the train has reached `toCrs`, location reports drive the last-leg ETA.
- Direct services only.

## Lifecycle and safety

- KV binding `KETTLE`. Keys `trip:<traveller>` (e.g. `trip:alex`), with `expirationTtl` of 4 h. Key `places`: the saved places (no expiry).
- Auto-expire a trip 45 min after `etaLate` if not arrived.
- Validate everything: destinationName ≤ 30 characters, known travellers (from `TRAVELLERS`), travel time ≤ 6 h, coordinates in range.
- Secrets via `wrangler secret put` only: `HOUSEHOLD_TOKEN`, `RTT_TOKEN`, `APPLE_MAPS_KEY_P8`, `APPLE_MAPS_KEY_ID`, `APPLE_TEAM_ID`. **Never print, log, commit or ask for secrets or coordinates.** `.dev.vars` and `*.p8` go in `.gitignore`.

## Phone setup (`docs/phone-setup.md`, followed on each phone)

1. **OwnTracks setup:** HTTP mode, URL `https://<worker>/owntracks`, username = traveller id, password = household token. Mode **Significant changes** (iOS reports roughly every 500 m / 5 min: enough for ETAs, light on battery). Location **Always**, Background App Refresh on. Note the OwnTracks tip to open the app occasionally so iOS doesn't freeze it. Optional: a region round Home that switches to Move mode on leaving (OwnTracks region syntax `Home|1|2`), for more frequent updates, at the cost of battery.
2. **Kettle web app:** open `https://<worker>/go` in Safari → Share → Add to Home Screen. First run in the installed app: choose who you are, paste the household token. Add places in Settings (name + address, usual mode, nearest station CRS, last leg). Allow location for Safari websites.
3. **Using it:** tap a place → a mode (usual first) → for trains, a departure from `/trains` → the window appears, with **Tell Sam/Alex** (an `sms:` link with the message filled in; the other person's number is saved on the phone) and **Cancel**.

Include one copyable `curl` test for each endpoint, including a fake OwnTracks location post.

## Milestones (all done) — history of how it was built

- **W1:** scaffold (TypeScript, wrangler, vitest), `tripMath.ts` with tests, auth, `POST /trip`, cancel/arrived, `POST /owntracks` (with drop rules and only-latest-point storage), `GET /status`, KV, expiry. The ETA engine is behind an interface with a fake in tests. `npm test` passes.
- **W2:** Apple Maps Server API client (JWT, token exchange, `/v1/etas`), recompute throttle, auto-arrive. The user runs `wrangler login` and sets secrets, then deploys. Curl tests pass against the live URL, including a fake drive: several OwnTracks posts moving towards the destination, with the window updating.
- **W3:** trains: `GET /trains`, train trips, cron polling, late/cancelled handling, a last leg driven by location, and a test that fakes a delay.
- **W4:** setup guide (OwnTracks + Shortcuts setup and curl tests). Shortcuts were dropped in W5.
- **W5:** web app at `GET /go` replacing the Shortcuts: installable (manifest, icons), first-run who-am-I + token in localStorage (Bearer header only), saved places in KV with a settings screen (geocoded by the Worker), mode buttons, train departures, start from browser geolocation (`origin`, so the Worker gets the first ETA from Apple Maps), window + Cancel + "Tell …" `sms:` link. `POST /trip` gains `placeId` and `origin`; the old contract still works. Guide moves to `docs/phone-setup.md`.
- **Widget:** `widgets/kettle-scriptable.js` (Scriptable) reads `GET /status`; any other widget can be made against that documented shape.
- **Public release:** household specifics moved to `config.local.json`; travellers configurable.

## Working rules for Claude

- Run `npm test` after every change and fix failures before moving on.
- No frameworks beyond wrangler and vitest. Small files, clear names.
- Mark anything that needs real phones, real driving or real trains as such, with a short test script.
