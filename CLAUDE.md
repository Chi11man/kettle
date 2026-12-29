# Kettle: tell the people you live with when you'll arrive

An iPhone app (**Two Sugars** on the Home Screen; Kettle is the project's name) and a Cloudflare Worker. Whoever is travelling picks a place and taps **Go**. The people in the group they share it with get a Live Activity with an arrival window (`Sam · Home 18:40–18:55`) that updates and ends by itself. Nobody touches a phone while driving.

It's on TestFlight for one household (examples use **Alex** and **Sam**), and heading for a public App Store release. **v1** (a web app and OwnTracks) still runs on the same Worker until M8: `docs/v1.md`.

## Rules

**Working together**
- Work only inside this folder. Never search outside it.
- Don't push until the user says so. A push to `main` can start a TestFlight build.
- Never deploy: the user deploys the Worker themselves, and sets its secrets.
- Say clearly what was only syntax-checked or typechecked, and what needs Codemagic or a real phone, drive or train. For those, give a short test script.
- If the code and a document disagree, the code is right: say so, and fix the document.

**Privacy**
- **Coordinates never leave the phone, and the Worker stores the minimum data needed: names, times and tokens.** Any change that would send or store more needs the user's explicit approval first. Ask before storing anything new on the Worker. What it holds today: `src/v2/store.ts` (KV) and `migrations/` (D1).
- Never log coordinates, and never return them from any endpoint. No request bodies in logs.
- Location is used only during a trip, or for one fix when someone saves a place as their current location.
- **Trips start only when someone chooses to start one.** No automatic starts. Every trip has a hard end, and one that's over can't be resumed.
- v1 predates these rules and has narrower ones of its own (`docs/v1.md`). **Don't extend v1.**

**Secrets and the public repo**
- **Never ask for, print, log or commit secrets or coordinates.** Secrets are set only with `npx wrangler secret put`, by the user. `.dev.vars` and `*.p8` stay in `.gitignore`.
- **The repo is public. Never put real names, URLs, addresses, home details, station codes or coordinates in committed files**, tests and docs included: use the placeholders (Alex, Sam, `<your-subdomain>`, Reading examples). The bundle ids, App Group and Apple team id are committed because signing needs them.
- Everything household-specific lives in the gitignored `config.local.json` (see `config.example.json`). `npm run configure` writes the gitignored `wrangler.toml` from `wrangler.template.toml`. Change the template, never `wrangler.toml`.

**Keeping groups apart**
- A group id in a request counts only if D1 says the caller is in that group. Otherwise the whole request is refused.
- Check membership in D1 before every push, trip read and activity registration. If D1 can't be reached, share nothing. Never read membership from KV.
- Watchers are never told anything about groups.
- Only a trip's start names its groups, so an update can't change who sees it.
- v2 keys live under `v2:`. v1 endpoints stay unchanged until M8.

**Code**
- Run `npm test` after every change, and fix failures before moving on.
- Change the iOS project only through `Kettle/project.yml`. The `.xcodeproj` is generated.
- Keep `src/tripMath.ts` and `Kettle/Shared/TripMath.swift` in step through `fixtures/trip-math.json`, and the push payload in step with the app through `fixtures/live-activity.json`.
- Times are Unix seconds everywhere, in JSON too. Text for people is `Europe/London`.
- Validate everything that comes in.
- No frameworks beyond wrangler and vitest, and no third-party code in the app. Small files, clear names, no speculative abstractions. Keep the UI minimal and native.

## Trains

All train rules are here; how trains work is in `NATIVE_APP_SPEC.md` → Trains.

- Live data is **Realtime Trains** (`https://data.rtt.io`, `RTT_TOKEN` secret, Worker only). **Read realtimetrains.github.io/api-specification before writing RTT code.** The old api.rtt.io is retired. Limits: 30 requests a minute, 750 an hour.
- **Its data is for personal use only: a public release needs a commercial licence**, or another feed.
- The cron makes one request per service, writes live data beside the trip and never into it, and never starts a Live Activity.
- Replay mode (`trainReplay` in `config.local.json`, off by default) plays `fixtures/rtt`.

## Tests

- `npm test` (Worker, shared fixtures, iOS project settings) and `npm run typecheck`.
- **Swift:** there's no Xcode here. `Kettle/Shared`, `Core` and `Tests` build and run in a scratch Swift package, and most of the SwiftUI typechecks against the macOS SDK. ActivityKit code compiles only in Codemagic. How: `docs/ios-build.md` → Checking locally without Xcode.

## Builds and deploys

- **App:** a push to `main` that changes `Kettle/`, `fixtures/` or `codemagic.yaml` makes Codemagic test, sign and upload it to TestFlight.
- **Worker:** the user runs `npm run deploy`, then `scripts/live-v2-test.sh <url>`. Nothing deploys by itself.
- When a change needs both, say which goes first: phones may be on an older build for a while.

## Where things are

| Path | What |
|---|---|
| `Kettle/App`, `Kettle/Core` | screens and iOS services; logic without UI, unit tested |
| `Kettle/Shared`, `Kettle/Widgets` | code shared with the extension; the Live Activities |
| `src/v2/` | the app's API: sign-in, groups, trips, pushes, cron |
| `src/tripMath.ts` | window maths and the hard end, for v1 and v2 |
| `src/index.ts` | every route, and the cron's entry point |
| `src/` (the rest) | mostly v1 |
| `migrations/`, `fixtures/`, `scripts/` | groups database; data shared by both test suites; configure and live tests |

## Which document to read

| For | Read |
|---|---|
| what the app does, why, and what's next | `NATIVE_APP_SPEC.md` |
| the v2 API, groups database, pushes, storage | `docs/households.md` |
| Codemagic, signing, checking Swift locally | `docs/ios-build.md` |
| tests on real phones | `docs/ios-test-*.md` |
| the web app, OwnTracks, widget and v1 routes | `docs/v1.md`, `docs/phone-setup.md` |
| running your own copy | `README.md` |
