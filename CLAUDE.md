# Kettle: tell the people you live with when you'll arrive

An iPhone app (**Road Home** on the Home Screen; Kettle is the project's name) and a Cloudflare Worker. Whoever is travelling picks a place and taps **Go**. The people in the group they share it with get a Live Activity with an arrival window (`Sam · Home 18:40–18:55`) that updates and ends by itself. Nobody touches a phone while driving.

It's on TestFlight for one household (examples use **Alex** and **Sam**), and heading for a public App Store release. **v1** (a web app and OwnTracks) still runs on the same Worker until M8: `docs/v1.md`.

## Rules

**Working together**
- Work only inside this folder. Never search outside it.
- Don't push until the user says so. A push to `main` can start a TestFlight build.
- Never deploy: the user deploys the Worker themselves, and sets its secrets.
- Say clearly what was only syntax-checked or typechecked, and what needs Codemagic or a real phone, drive or train. For those, give a short test script.
- If the code and a document disagree, the code is right: say so, and fix the document.

**Privacy**
- **Coordinates never leave the phone, and the Worker stores the minimum data needed.** Any change that would send or store more needs the user's explicit approval first: **ask before storing anything new on the Worker.** For the iPhone app it stores only this (KV: `src/v2/store.ts`; D1: `migrations/`):
  - **Person:** a random id, display name, when the account was made, and hashes of their Apple user id and session tokens (with when each session began).
  - **Current trip:** a random trip id, destination name, mode, status and status line, the ids of the groups it's shared with, the latest place in their joining order when it started, and its times (departure, window, last update, arrival or end, hard-end cap and extension). For a train, also what's listed under Trains.
  - **Phones:** a random device id, which Apple push server it uses, its push-to-start token and when it last registered; for each Live Activity, its push token, whose trip it shows, and when that trip and the activity started.
  - **Sending:** for each watcher, whether they were sent the trip, or why not.
  - **Housekeeping:** in D1, the random ids of trips under way and of ended ones, each with an expiry rounded up to the hour and nothing else; in KV, whose trip each trip id is, and each person's latest trip id, until the trip expires; which late window has been announced; hashes of used sign-in nonces.
  - **Groups (D1):** each group's id, name and creator; who is in it, in joining order; each person's main group; unused invite codes, with who made them and when they expire. Until roadmap item (e), also each person's original household id, and in KV the old household records.
- **Nothing in D1 may link a person to a trip or its times.** Its recovery copies outlive every trip, so the trip tables hold only random ids and expiries on the hour. What leads from an id to a person stays in KV and expires with the trip.
- Never log coordinates, and never return them from any endpoint. **Logs hold only random ids, status codes and result words**, errors included: no names, places, times, links, bodies or any part of a token. The train code is the exception until roadmap (c).
- Location is used only during a trip, for one fix when Go is tapped for a ride (to see if there's a route), or for one fix when someone saves a place as their current location.
- **Trips start only when someone chooses to start one.** No automatic starts. Every trip has a hard end, and one that's over can't be resumed: ending one marks its id in D1 first, and that's checked on every read, save and push.
- **An old estimate is never shown as current.** Not yet met: the phone does its part, but the Worker doesn't yet notice a trip that has gone quiet (roadmap (b)).
- **No analytics, advertising or crash-reporting services** without the user's explicit approval.
- v1 predates these rules and has narrower ones of its own (`docs/v1.md`). **Don't extend v1.**

**Secrets and the public repo**
- **Never ask for, print, log or commit secrets or coordinates.** Secrets are set only with `npx wrangler secret put`, by the user. `.dev.vars` and `*.p8` stay in `.gitignore`.
- **The repo is public. Never put real names, URLs, addresses, home details, station codes or coordinates in committed files**, tests and docs included: use the placeholders (Alex, Sam, `<your-subdomain>`, Reading examples). The bundle ids, App Group and Apple team id are committed because signing needs them. **One exception, for Tube mode: TfL's published station positions** may be in the repo and the app. It covers nobody's location or saved place.
- Everything household-specific lives in the gitignored `config.local.json` (see `config.example.json`). `npm run configure` writes the gitignored `wrangler.toml` from `wrangler.template.toml`. Change the template, never `wrangler.toml`.

**Keeping groups apart**
- A group id in a request counts only if D1 says the caller is in that group. Otherwise the whole request is refused.
- Check membership in D1 before every push, trip read and activity registration. If D1 can't be reached, share nothing, and answer with an error the phone retries, never that the trip is over. Never read membership from KV.
- **A trip's audience can shrink but never grow.** It's settled at Go: someone who joins, or leaves and rejoins, waits for the next trip.
- Watchers are never told anything about groups.
- **A change to privacy or access needs tests that refuse the wrong person**, not only ones that let the right person in.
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
- Stored for a train trip: the service id and date, the two stations, the last leg's length, and the live state (lateness, arrival platform, whether the train is in, why it ended early). Not about anyone: the station list, and when Realtime Trains asked us to pause.
- Replay mode (`trainReplay` in `config.local.json`, off by default) plays `fixtures/rtt`.

## Tests

- `npm test` (Worker, shared fixtures, iOS project settings) and `npm run typecheck`.
- **Swift:** there's no Xcode here. `Kettle/Shared`, `Core` and `Tests` build and run in a scratch Swift package, and most of the SwiftUI typechecks against the macOS SDK. ActivityKit code compiles only in Codemagic. How: `docs/ios-build.md` → Checking locally without Xcode.

## Builds and deploys

- **App:** a push to `main` that changes `Kettle/`, `fixtures/` or `codemagic.yaml` makes Codemagic test, sign and upload it to TestFlight.
- **Worker:** the user runs `npm run deploy`, then `scripts/live-v2-test.sh <url>`. Nothing deploys by itself.
- When a change needs both, say which goes first: phones may be on an older build for a while.
- **Cycle is live** on the Worker and both phones (1 Jan 2027). **Don't go back to a build from before it:** those up to `7285dfc` can't read `"cycle"`, and one ride hides everyone's trips there. Later builds cope with modes they don't know.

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
