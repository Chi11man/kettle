# Kettle (Road Home): estimated arrival time, shared both ways

An iPhone app for people who live or travel together, such as **Alex** and **Sam**. Whoever is travelling picks where they're going and taps **Go**. The people in the group they share it with see the destination and an arrival window on their Lock Screen (`Sam · Home 09:45–09:50`), and it keeps itself up to date. That's the whole product: no extra prompts or jokey copy, just the estimated arrival.

**The goal is a public App Store app** that anyone can download and set up, so nothing may assume one household or two particular people. For now it's on TestFlight for one household. It's a personal project: keep it simple and dependable, and don't over-engineer it.

**Reassurance, not surveillance.** This is the principle to test every feature against. The traveller chooses to share one journey, with people they've picked, and those people learn when to expect them: not where they are, where they've been, or how they're driving. When the app doesn't know, it says so rather than showing an old answer as if it were current. It never makes someone account for a journey they didn't share.

This file says what the app does, why, and what's next. The API, storage and pushes are in `docs/households.md`, and the standing rules in `CLAUDE.md`.

## Architecture

```
Traveller's iPhone                     Cloudflare Worker                    The others' iPhones
──────────────────                     ─────────────────                    ───────────────────
Go → location + MapKit → window  ──▶   /v2 API: checks the group in D1  ──▶  APNs → Live Activity
own Live Activity (run by the app)     trip, sessions, tokens in KV          (start, update, end)
arrived / End trip               ──▶   cron, every minute: late, hard end
```

- **One app, symmetrical.** Every phone can travel and watch, and several people can travel at once.
- **The phone works out the arrival time** and sends only times, when they change. That's what lets coordinates stay on the phone.
- **The Worker** decides who may see a trip, pushes it to them, and ends trips nobody ended.
- **KV and D1:** group membership is in D1, because KV can be a minute out of date and someone who leaves must be gone at the next check. For the same reason it's in D1 which trips are under way and which are over, but only as random ids with an expiry to the hour: D1's recovery copies last for weeks, and must never show who travelled or when. Everything else is in KV.
- v1 (`docs/v1.md`) runs on the same Worker, separately, until M8.

## People and groups

- **Sign in with Apple**, asking for a name only, never an email. The Worker checks Apple's token itself and gives each phone its own session token, kept in the Keychain. There's no shared token.
- **Groups:** someone creates one and invites people with a single-use code or link. Joining always takes a tap on **Join**, so a link alone can't put anyone in a group. A person can be in 5 groups, one of them their main one; a group holds 10 people.
- The creator can remove someone, which also cancels every unused invite, because they may have been given one. The removed person's app says so.
- **"\<name\> joined \<group\>"** shows on the main screen until dismissed. The phone works it out itself. There's no notification, because that would mean the Worker storing another token for each phone.

## Trips

- **One trip per person, shared with one group**, picked beside **Go**. It starts with the group last picked for that saved place, or the main group. The Worker accepts up to five groups, but the app sends one. Only the start names the group, so nothing sent later can change who sees a trip.
- **Who sees a trip is settled at Go. It can shrink, but never grow.** Someone who joins the group mid-trip, or leaves and rejoins, waits for the next trip. Someone who was in it already and gets a new phone still sees it.
- **What they're told about the place** is a saved place's own name. For anywhere else the traveller sees **They'll see: …** beside **Go** and can change it. It starts as a business, street or area, never with a house number or postcode, and only that text is sent.
- **Only Go starts a trip.** The Worker answers a start with the trip's `leftAt`, and every update, arrival or cancel names the trip by it. An update to a trip that's over is refused (410) and the phone drops it. This is what stops ghost trips: a phone still following an old trip can't bring it back. A trip is marked as over before anything else about its end happens, and that's checked on every read, save and push, so a late or overlapping update can't either.
- **The destination is fixed for the trip.** To go somewhere else, end it and start another.
- **Every trip has a hard end**, worked out the same way by the phone and the Worker: 45 minutes after the window. At the late end of the window the phone asks **Still heading to …?**, and **Yes, still going** keeps the trip open longer, up to a safety cap fixed at the start. The exact rule: `docs/households.md` → Hard end.
- **Who has been sent it:** the traveller sees "Sent to \<name\>", or why not. It means Apple accepted the push, not that anyone saw it.

## The traveller's phone

- **Start:** a mode (Drive, Walk, Cycle, Transit, Train), then a saved place, an address search or a pasted Maps link. A saved place suggests its usual mode, but a mode someone picked themselves is never overwritten.
- **Cycle** uses Apple's own cycling times, and no other mode's ever stand in for them, not even near the door. Apple has no cycling routes in many places, so **Go** asks for one first, with New trip still open: if there's none it says so, and another mode can be picked. Nothing has started or been sent by then. Apple gives the same error for "no route" and "asked too often", so the message suggests trying again too. Offered on every iOS the app supports: Apple's documentation has MapKit's cycling from iOS 14, and it answered on macOS 15 (31 Dec 2026). **iOS 18 is untested until it's been tried on a phone.** Its numbers: the window is 2 minutes early to 3 minutes or 15% of what's left late (riders vary in speed more than cars do), arrival is within 50 m, and standing still counts as for the others.
- **Modes a build doesn't know** (`Kettle/Shared/TravelMode.swift`) show a neutral signpost with the right name, place and times, never another mode's symbol. A trip in the list that can't be read doesn't hide the others, and is never taken for one that's over.
- **Paste link from Maps** (also when saving a place): Apple's paste button, so the clipboard is read only on a tap. The place is shown on a map to confirm, then acts as a searched address, **They'll see:** included. A point is used only where it's clearly the place's own, never the middle of the map; with only words, **Which place?** opens with them typed in and lists what Apple Maps finds, for the person to choose. The link's own name is suggested to the others only if Apple Maps lists a business called that there, because it might be a house's. A searched or pasted place can be saved from the New trip screen.
- **Finding the place from words** (`Kettle/Core/LinkedText.swift`, `LinkedSearch.swift`): the name and address are kept apart, then searched for as the full text, name and postcode, name and town, and the address alone, stopping once the place itself is found. Results matching the postcode or town come first. If only the address is found, the screen says so. These use Apple's full search: its as-you-type suggestions find nothing for a whole name and address, so typed text falls back to the full search as well.
- **Reading the link:** on the phone. All the formats are in `Kettle/Core/MapLink.swift`, which says what's documented and what isn't. Only a short link goes online, to find where it redirects (`MapLinkFollower.swift`): HTTPS, map hosts only, no cookies, 5 seconds, 3 redirects at most. No page is loaded, so it stops at a consent page. Links, names and points are never logged.
- **Saved places** live on the phone only. The Worker gets a place's name when a trip starts, and nothing else about it.
- **The window** is a range, not a time, and it narrows on the way, because its margin is a share of the journey time left. The maths is in `Kettle/Shared/TripMath.swift` and `src/tripMath.ts`, held together by `fixtures/trip-math.json`.
- **Keeping it fresh:** MapKit is asked again at least every 2 minutes, moving or not, because in a queue the arrival slips while the phone stands still. The Worker hears when the window's minutes change or, if it has accepted nothing for 10 minutes, that the trip is still going ("still here", which nobody is sent). After standing still for a while (5 minutes near the destination, 30 elsewhere) the window stops sliding, so that a missed arrival can run late and end.
- **Arrival** is strict on purpose: in the first field test, a 150 m circle ended a walk on the street behind the house. It takes a small radius for the mode, accurate fixes, the phone staying there, and MapKit agreeing that under a minute is left. The numbers are in `Kettle/Core/Arrival.swift`. **I've arrived** is always there by hand, and is the only way with Precise Location off.
- **No connection:** **I've arrived** and **End trip** are kept with the trip and sent again until the Worker accepts them, or the trip reaches its hard end. They only ever apply to the trip they were tapped for.
- **Location lost or refused mid-trip:** nothing is worked out from the old position and no "still here" goes. The trip's card and the traveller's Live Activity say why. Being parked or in a queue isn't lost location: the phone is asked for a finer fix first, and only if none comes in 2 minutes is it called lost (`Kettle/Core/LocationHealth.swift`).
- **Signing out** works at once on the phone. If the Worker can't be reached, ending the trip, forgetting the phone and ending the session are kept in the Keychain and tried again until it accepts them. Until then any Live Activity the Worker still starts there is taken off again.
- **Navigation:** once the Worker has the trip, the app offers to open directions in Google Maps, Apple Maps or Waze, and the trip has a **Navigate** button. It asks only then because Road Home may not be on screen again. Waze only drives, so other journeys, cycling included, go to Apple Maps. The destination goes to that app on the phone, never to the Worker.

## Live Activities

The only thing shown outside the app: **no Home Screen or Lock Screen widgets**. Like a food-delivery app, it appears while someone's travelling and goes afterwards.

- **On the others' phones:** started by APNs push-to-start, so they don't need to open the app, then updated and ended by push. It stays 5 minutes after an arrival, and goes at once when the traveller ends the trip. What is pushed when, and at what priority: `docs/households.md` → Live Activity pushes.
- **On the traveller's own phone:** their window, who has been sent the trip, **I've arrived** and **End trip**, and **Yes, still going** while that question is open. The app runs it, not pushes. The buttons work with the phone locked.
- **Design, the "little clock":** a ring that fills from departure to the middle of the window, with the minutes left inside (`30m`, `1m`, then `Now`), and a tick on arrival. Deep teal ground, white ink, mint ring and road bar, amber for late.
- **Layouts:** compact is the ring and `18:40–55`; minimal is the ring; expanded and the Lock Screen add name · destination, the window in large type, the status and the road bar. The others' has a small layout for the Apple Watch Smart Stack, and StandBy uses the Lock Screen one. The traveller's has buttons in place of the road bar, to stay under iOS's height limit.
- The ring counts down by itself. Read the notes in `Kettle/Widgets/LiveActivityViews.swift` before changing it: the system redraws only some formats.

## Location and privacy

- **No location outside a trip.** It starts on Go and stops on arrival, End trip or the hard end. For a ride, Go first takes one fix to ask for a route; if there's none, no trip starts and location is off again. The one exception is a single fix when someone saves a place as their current location. The app asks for "While Using", never "Always".
- **Coordinates never leave the phone for the Worker.** MapKit's requests go to Apple, as the Maps app's do. A pasted short link is looked up with Google or Apple.
- **Battery:** about 100 m accuracy on the way, finer within 1 km, best at the door. There's no distance filter, because with one iOS may suspend the app while the phone stands still, and then nothing is recalculated.
- What the Worker keeps: the list in `CLAUDE.md` → Privacy. Trips expire by themselves, and there's no trip history. Deleting the account deletes the person's memberships, sessions, push tokens and trip with it.
- **Before a public release (UK GDPR):** a privacy policy, in-app consent, a short data-protection assessment, and a justification of background location for App Store review. Account deletion is built, and disconnects Sign in with Apple (`docs/households.md` → Deleting an account).

## Trains

Everything about trains is in this section, apart from the roadmap. Apple's transit times are timetable-only and don't know which train you're on, so National Rail trips follow the live train. Transit covers Tube, bus and the rest.

- **Source:** Realtime Trains, called only by the Worker (`RTT_TOKEN`). It's free for **personal use only**, so a public release needs their commercial terms or another feed. Limits and rules: `CLAUDE.md` → Trains.
- **Picking one:** boarding station → train → where to get off. Direct services only.
- **Following it:** the phone sends the train and stations, no times. The Worker's cron looks every minute, works out the window and pushes changes: delays, the arrival platform, cancellations, and a train cut short. The trip ends when the train gets in. Details, wording and the window's margin: `docs/households.md` → Trains. The code: `src/v2/trains.ts`, `trainParse.ts`, `trainRide.ts`, `tripCron.ts`, with the shared client in `src/rtt.ts`; on the phone, `Kettle/Core/Trains.swift` and `Kettle/App/TrainPickerViews.swift`.
- **Last leg (optional):** **Then walk or drive home** adds a fixed buffer (10 minutes unless changed) and notices the arrival at the door.
- **Location:** never used without a last leg. With one, it runs from the start, as coarsely as it can (about 1 km, with a distance filter), until the train is due in. iOS doesn't let an app with "While Using" permission turn it on in the background later.
- **The traveller's own Live Activity and "Still heading to …?"** appear only with a last leg. Without one the app is asleep, so they'd go out of date.
- **Hard end:** the safety cap is always 12 hours, because trains can run hours late.
- **If it's cancelled or cut short**, the trip ends and the others get an alert. The traveller starts another trip on the next train.
- **Testing without a train:** replay mode plays `fixtures/rtt` through a real trip (`docs/ios-test-trains.md`).

## Project layout

`Kettle/` is the app and `src/` the Worker; there's a table in `CLAUDE.md`, and more on the app's folders in `docs/ios-build.md`. Swift 6, SwiftUI, iOS 18 or later, iPhone only, no third-party dependencies. `Kettle/project.yml` (XcodeGen) is the source of truth for the project, its capabilities and its Info.plist.

**Builds:** the Mac this is written on can't run Xcode 27, so **Codemagic** generates the project, runs the Swift tests, signs and uploads to **TestFlight**. It does that on a push to `main` that touches the app, its fixtures or `codemagic.yaml`. The Worker's address comes from Codemagic, not the repo. The Worker is deployed by hand.

## Roadmap

Stop after each milestone, and say exactly what to test on a phone.

**Done**

- **M0–M4:** scaffold and Codemagic builds, Sign in with Apple, trips from the phone, the Live Activity.
- **M5 Trains:** built. The sofa test with a real train is still to do (`docs/ios-test-trains.md`, part a).
- **M5.5:** Live Activity tweaks, saved places, onboarding.
- **M6.1:** Go opens navigation.
- **Old v2 start path removed:** `POST /v2/trip` with neither `start` nor `leftAt`, which let the ghost trip in.

**Done and tested on phones**

- Several groups for each person.
- One group per trip.
- Removing someone from a group.
- Cancelling unused invites.
- "\<name\> joined \<group\>".
- A picked mode is never overwritten.
- The ring counts to the middle of the window.
- "Sent to \<name\>" on the traveller's phone.
- The app icon.

**Built, still to be tested on phones** (`docs/ios-test-trips.md`)

- A real drive that ends by itself, with no ghost trip the next day.
- Ending a trip with no connection.
- The ETA refreshed at least every 2 minutes (needs a real drive).
- The safety cap, and no "Yes, still going" once a trip reaches it (needs a real drive).
- The pre-beta fixes of 29 Dec 2026: the name the others get, endings, signing out offline, who sees a trip, and going quiet.
- The pre-beta jobs of 31 Dec 2026: a new phone is sent the trip under way, and deleting an account disconnects Sign in with Apple.
- Cycling, and modes a build doesn't know. Live on the Worker and both phones since 1 Jan 2027; a real ride is still to be tested (`docs/ios-test-trips.md` → Cycling).
- No phone test recorded yet: "app not set up on their phone", and "arrived" and "cancel" naming their trip.

**M6.3 Start from a Maps link:** built as a pasted Google Maps or Apple Maps link; needs its phone tests (`docs/ios-test-trips.md` → A pasted Maps link), above all with real short links. A share extension only if the user asks for it.

**Next, in this order**

- **(a) M6.4 Darwin:** National Rail's own train feed, in place of Realtime Trains, whose licence is for personal use only. It's on the `darwin` branch, waiting for the user's key; then a check with real trains.
- **M6.5 Tube mode: planned, not started.** After Darwin and after the beta, unless the Transit test trip shows a serious problem that Tube mode would fix (`docs/ios-test-trips.md` → A Tube trip, using Transit). Research and build plan: `docs/tube-plan.md`.
  - **Agreed:**
    - The traveller picks where they get on and off. Those stations, the line and the route stay on the phone. They are never sent to the Worker, TfL or the people watching, and never logged.
    - The phone works out the journey time from Tube timings built into the app.
    - The phone gets the status of every Tube line at once, through our Worker, so the request doesn't show which line is being used and TfL never sees the phone.
    - The Worker gets only what a drive or walk sends: destination name, mode and window. The two additions are `tube` as a value in the existing mode field, and one on/off "delays" flag. No free text, line, station or reason is sent, stored or logged, and the flag expires with the trip.
    - The people watching see "Tube delays", never the line or station. The Worker adds those words itself when the flag is on. They may hint at the line when only one has delays: accepted.
    - The first version is the Tube only, without the DLR, Elizabeth line or Overground.
    - TfL's published station positions may be in the repo and the app (`CLAUDE.md` → Secrets and the public repo).
    - Delays widen the window or push it later. No exact train is followed.
    - The walk home finishes the trip, and arrival is noticed at the door.
    - With no signal, the window can't update until the phone reconnects.
  - **Open questions:**
    - Does iOS keep the app running underground, with little or no location?
    - How long do interchanges take? TfL's data has the train times, and its terms allow them in the app, but no source was found for this, so they start as our own estimates.
  - **TfL's terms** need three credits: "Powered by TfL Open Data", "Contains OS data © Crown copyright and database rights 2016" and "Geomni UK Map data © and database rights [2019]". TfL's logos can't be used without permission. **Check the terms again before release.**
- **(b) "No update since …":** the Worker notices when a trip has gone quiet (`updatedAt`, now the last sign of life) and the others are told, so that an old estimate is never shown as current. The phone's half is built.
- **(c) Train log clean-up:** the train code's logs still hold train statuses (which can name a station) and service ids. Everything else logs random ids, status codes and result words only, with Workers Logs off.
- **(d) M8 Retire v1, before the beta:** first, the places import must stop using v1 `GET /places`, or be removed, and the code v2 shares with v1 (`Deps`, `pemToDer`, the routes and cron in `src/index.ts`) must move. Then `docs/v1.md` → Retiring it.
- **(e) Remove the original household id and the old routes**, after a few days' use with both phones on a build with groups: the `original_group_id` column, `household` in `GET /v2/me`, `POST /v2/trip` and `/v2/households…`. Two test scripts use the old routes and must change with them: `scripts/live-train-test.sh` starts its app trip with `POST /v2/trip` (it needs `/v2/groups/trip` and a group id), and `scripts/live-v2-test.sh` checks `/v2/households/join`. Then delete the old KV records (listed at the top of `src/v2/store.ts`), which ends the way back.
- **(f) Beta preparation:** outside-interests check, ICO, privacy policy, domain, external TestFlight, and the rest of the list under Location and privacy.
- **(g) M7 Brand:** Trialling the name Road Home; not final until the trade mark check is done. It's used everywhere a person sees it: the Home Screen (`Kettle/project.yml`, app and extension), the app (`Config.appName`), the invite page (`APP_NAME` in `src/v2/joinPage.ts`) and the docs. **If it changes again, they all change together**, and `test/iosProject.test.ts` holds them to it. App Store Connect, which names the app in TestFlight, is changed by hand. The old name, Two Sugars, stays only in the steps for removing the app from an Apple Account, as Apple may still list it.

**After the beta:** scaling, App Store submission.

**Later, if testers ask**

- **M6.2** Siri and the Action button: built but not tested on phones, then shelved on 28 Dec 2026. The code is on the branch `shelved/m6.2-siri` (local only, not pushed).

**Business track:** next job from the calendar, customer text with a live web link (no app needed), job-app integrations.

**Not planned:** automatic trip starts (geofencing, CarPlay or Focus automations). Trips only start when someone chooses to start one.

## Working rules for Claude

The rules are in `CLAUDE.md`, and all of them apply here. For the app in particular:

- Nothing on this Mac can build the app. Run `npm test`, build and test the Swift that can be (`docs/ios-build.md` → Checking locally without Xcode), and say which files only Codemagic compiles.
- Keep changes small. After any push that starts a build, check the Codemagic result before building on the change.
- Background location, pushes, Live Activities and Sign in with Apple only work on real phones. Say so plainly, and add the test to the matching `docs/ios-test-*.md`.

## Human-only steps

1. **Apple:** the App IDs, App Group, capabilities, the App Store Connect record and API key, and an APNs key (`docs/ios-build.md`).
2. **Codemagic:** connect the repo, and add the signing variables and `KETTLE_SERVER_URL` (same file).
3. **Cloudflare:** `wrangler login`, the KV namespace and the D1 database, `config.local.json`, and the secrets: `APPLE_TEAM_ID`, `APNS_KEY_P8`, `APNS_KEY_ID`, `APPLE_SIGN_IN_KEY_P8`, `APPLE_SIGN_IN_KEY_ID`, and the one under Trains (`README.md`, `docs/households.md`).
4. **Every change:** push, deploy the Worker, check with `scripts/live-v2-test.sh`, and update both phones from TestFlight.
5. **On each phone:** sign in, create or join a group, allow notifications, set up Home, and allow location ("While Using") on the first trip.
