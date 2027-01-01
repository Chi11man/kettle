# Tube mode: research and build plan

Written 31 Dec 2026. **Planned, not started: no code exists.** The agreed decisions are in `NATIVE_APP_SPEC.md` → M6.5; this has the research behind them and says how it would be built.

**Confirmed** means read in the source linked, or measured that day. **Guess** means exactly that. TfL was asked without a key or an account, for whole lines only, never for a journey.

## In short

- **Build it for the Tube only, after Darwin and after the beta.** TfL's timings can go in the app, and they're tiny.
- **The biggest risk is iOS, not the data:** nobody can say from documents whether the app keeps running underground. The Transit test trip (`docs/ios-test-trips.md`) comes before any code.
- **The phone sends two new things: `tube` as the mode, and one on/off "delays" flag.** The Worker turns the flag into the words "Tube delays".

## 1. Timings

| What | Source | Confirmed |
|---|---|---|
| Station to station | [`/Line/{line}/Timetable/{station}`](https://api.tfl.gov.uk/swagger/docs/v1) | Whole minutes. 43 requests covered every Tube and DLR line from the ends of its routes. 790 of 846 links came back with a time |
| Frequency | the same answers | For some periods only, as a range ("every 2 to 6 minutes"); exact departures for others |
| Order of stations | `/Line/{line}/Route/Sequence/{direction}` | 272 Tube stations, 754 links counting each direction |
| Interchange times | **none found** | The public [station files](https://api.tfl.gov.uk/stationdata/tfl-stationdata-detailed.zip) have paths without times, and 114 step-free interchanges with a distance |
| Everything, in bulk | [Journey Planner timetables](https://tfl.gov.uk/info-for/open-data-users/our-open-data) | Refreshed every 7 days, no engineering works. XML that includes every bus: more than this needs |

- **The gaps:** 56 links had no time: 36 on the Circle (one direction wouldn't answer), the rest on the Central, District, DLR, Metropolitan and Piccadilly. Most share track with a line that does, or have the other direction. The build script must fill them by a written rule, or stop.
- **Size:** a trial file of station names and links was **35 KB, 6 KB compressed**. Positions and frequencies would add some: well under 200 KB (guess).
- **Interchanges are our own numbers.** Start with 5 minutes everywhere and a short list of slow ones, corrected from real trips (guess).

**Licence.** [TfL's terms](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service) allow copying, adapting and commercial use, "including it in Your own product or application". That covers a public App Store app. This is a reading of the terms, not legal advice. They ask for:

- "Powered by TfL Open Data", and the Ordnance Survey and Geomni credits, word for word.
- No TfL logos, and nothing that suggests TfL endorses the app.
- At most 500 requests a minute.
- They run from "the date of registration", so **register before the public release**. TfL can change them without notice and doesn't promise to keep the data coming.

**Keeping it up to date.** A script, `scripts/make-tube.mjs`, rebuilds the file by hand, like darwin's `make-stations.mjs`. Run it before each release and after a timetable change. It refuses a result with missing stations, untimed links or a big change in any time. Old timings can only be replaced by an app update; run times rarely change much (guess), and the file carries its date.

## 2. Line status

Confirmed by asking `https://api.tfl.gov.uk/Line/Mode/tube/Status`:

- **One request returns all 11 lines**, about 13 KB. Each has a severity from 0 to 20 (10 is Good Service, 9 Minor Delays, 6 Severe Delays, 5 Part Closure, 2 Suspended), dates, and the reason in words. A line can have several at once.
- **No key needed.** [TfL's forum](https://techforum.tfl.gov.uk/t/what-is-the-rate-limit-or-quota-for-the-api/22) gives 50 requests a minute without one, 500 with a free one.
- TfL lets it be cached for 60 seconds.
- **Which stations a problem covers isn't reliable.** With `?detail=true` some lines listed them and others gave none, only words. So the app can't always tell whether the traveller's stretch is affected.
- Planned closures are listed too, some not in force yet: check the dates, not just the severity.

**Through the Worker:** `GET /v2/tube/status`, for signed-in people, with no parameters: anything in the query is refused, so no build can send a line by mistake.

- One copy for everyone, for 60 seconds, in [Cloudflare's Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/), under a fixed key that says nothing about who asked. Each data centre has its own copy, so TfL sees a request or so a minute. KV isn't needed: it would add something stored, and its free plan allows [1,000 writes a day](https://developers.cloudflare.com/kv/platform/limits/). To check after a deploy: that this cache works on a `workers.dev` address (Cloudflare's page is unclear). If it doesn't, everything still works, with more requests to TfL.
- The answer is cut to line id, severity, dates and TfL's reason. TfL sees the Worker, with nothing passed on from the phone.
- Nothing is logged but a status code and a result word. The Worker does learn that someone on a Tube trip asked, which the mode already says.
- If TfL fails: 503, and the trip carries on without delay information. The app never says "good service" when it doesn't know.

## 3. Running underground

**What our code does now** (`LocationFeed.swift`, `LocationHealth.swift`, `TripController.swift`), using Transit:

- It looks every 15 s and recalculates every 100 s. After 2 minutes without a fix it asks for a finer one; 2 more and location counts as lost. Then nothing is recalculated, no "still here" is sent, and the watchers keep the last window.
- With location but no signal, Apple gives no new time, and the old estimate is kept. A failed send is tried again at the next recalculation. "I've arrived" and "End trip" are saved and retried every 15 s.
- When location returns, the next look recalculates.
- The hard end is worked out on both sides, so a phone that vanishes still has its trip ended.

**What Apple says.** Confirmed:

- With background location on and started on screen, Core Location ["configures the system to keep the app running"](https://developer.apple.com/documentation/corelocation/cllocationmanager/allowsbackgroundlocationupdates). We do this.
- iOS ["can terminate apps at any time"](https://developer.apple.com/documentation/corelocation/handling-location-updates-in-the-background) to free memory. Our permission is "While Using", and the app can't restart location from the background, so that trip waits until the app is opened.
- Pausing can end a "While Using" app's updates for good; we [turn it off](https://developer.apple.com/documentation/corelocation/cllocationmanager/pauseslocationupdatesautomatically).

Second-hand (search summaries: Apple's forum pages wouldn't open here):

- Since iOS 16.4, apps asking for worse than 100 m, or with a distance filter, [may be suspended](https://developer.apple.com/forums/thread/726945). Ours asks for 100 m with no filter.
- Another subway operator found [location slow to change between stations](https://developer.apple.com/forums/thread/774029).
- One developer reports [updates stopping after 2 to 5 minutes on iOS 27](https://developer.apple.com/forums/thread/844579), with the right settings.

**Apple doesn't say what happens when location is on but no fix can be found.** Our guess is that the app stays running.

**Signal:** 62 of the 121 underground stations had it [in January 2026](https://www.computing.co.uk/news/2026/tube-4g-and-5g-rollout-gathers-pace), and TfL was reported to be [just missing its end-of-2026 target](https://www.ianvisits.co.uk/articles/tfl-to-miss-end-of-year-deadline-to-complete-mobile-phone-coverage-rollout-95075/) for the rest. So signal may be common, but not to be counted on.

**Only a real trip can prove:** whether the app keeps running with the phone locked, how often fixes come and how wrong they are, how long after coming up the window moves, and whether arrival is noticed. One trip on one phone and iOS version is evidence, not proof.

## 4. Coverage

| | Status feed | Timings from the same source | Extra work |
|---|---|---|---|
| **Tube** | yes | yes | none |
| DLR | yes | yes, 85 of 92 links | small |
| Elizabeth line | yes | **none**: the one station tried came back empty | a second source |
| Overground (6 lines) | yes | **none**: the same | a second source |

**Decided: Tube only**, without the DLR. The mode is called Tube, the watchers see "Tube delays", and one source covers it. The DLR is the obvious next step. The Elizabeth line and Overground are National Rail services, so Train may already do for them once Darwin is in. The cost: a journey that changes onto one of those can't be planned, and the app should say so and suggest Transit.

## 5. The plan

**Starting a trip.** On **Go somewhere**, choose **Tube**, then:

1. **To:** the saved place or search result, as for a walk.
2. **From** and **Getting off at:** a station picker, offline, with recent ones first.
3. **Route:** the quickest, worked out on the phone, with up to two others by line. One is already chosen.
4. **Status** of the lines on that route, on this phone only. A closed or suspended line is shown with TfL's words, and Go asks "Still going this way?".
5. **Go.**

**The window.** The time to go is these added up:

| Part | Where from |
|---|---|
| To the platform | straight-line distance to the station, at walking pace, plus 2 minutes; just 2 if already there |
| Wait | half the usual gap between trains, at each boarding |
| Ride | the built-in timings |
| Changes | 5 minutes, or the station's own number |
| Out to the street | 2 minutes |
| Walk home | straight-line distance with a detour allowance |

- **Early end:** the same with no waiting, less 1 minute. **Late end:** a full gap at each boarding, plus 3 minutes or 10% of what's left, whichever is more. Rounded outwards to whole minutes, like the others. All of these numbers are guesses to be tuned.
- **It's a timetable, not a countdown from here.** With no signal the last window is still a fair estimate, unless there are delays. That's the gain over Transit.
- **On the way:** two fixes in a row near a station on the route move the timetable to match. Still at the first station when the train should have gone: the window moves later. No location: it's left alone, never slid along as if it were fresh, and no "still here" is sent. If it passes, the trip shows as late and ends by the usual rules.
- When location comes back, recalculate at once rather than within 100 s.

**Delays,** only on the lines being used, and only on the part still ahead:

| Status | Window |
|---|---|
| Minor Delays, Reduced Service | late end 5 minutes later, or 25% of the ride on that line if that's more |
| Severe Delays | the whole window 10 minutes later, and the late end 10 more |
| Part closed or suspended, mid-trip | as Severe, and the traveller is told to check the route |
| Unknown | no change, and the traveller sees "Line status unavailable" |

Asked for at Go and about every 2 minutes. The numbers are guesses. TfL's word for a line isn't a measured delay.

**Telling the watchers.** While any of the first three rows applies, the phone's trip start or update says `"delays": true`; otherwise it says nothing, which means off. A change in the flag is sent even if the window hasn't moved.

- The Worker keeps the flag in the trip in KV, so it expires with it, and shows "Tube delays" as the trip's status line. Those words are in the Worker's code, never in a request.
- It takes only true or false, and only for `tube`. For a Tube trip it also refuses the free-text `statusText` that the trip route accepts.
- An update without the flag clears it. Nothing about it is logged.

**The walk home.** It begins at two good fixes by the last station after the ride could have finished, or anywhere nearer home. From there it *is* a walk: Apple's walking time from the phone's own position, the walk window, finer location within 1 km.

**Arrival.** Walk's rules exactly: within 40 m, 25 m accuracy, settled, and Apple giving under a minute. Location is ignored for arrival until the walk begins, so a train passing under the house doesn't count.

**From the darwin branch** (read at `dfefd96`):

- *Reused:* the From / Getting off at / clear-the-other logic in `TrainSections`; the list, search and recents in `StationPickerView`; `StationSearch.find`; the shape of `make-stations.mjs`.
- *Changed:* the picker gets its list from the Worker and shows three-letter codes. For the Tube it must take a list built into the app, show lines instead of codes, and keep recents under a key of its own. Best done as one change to the shared picker after Darwin is merged.
- *Not reused:* anything that asks the Worker about stations or trains.

**Files**

| | New | Changed |
|---|---|---|
| App logic | `Core/TubeNetwork.swift` (data, routes), `Core/TubePlan.swift` (timetable, window, delays), `Core/TubeStatus.swift` | `Trips.swift`, `Arrival.swift`, `LocationHealth.swift`, `KettleAPI.swift`, `Trains.swift`, `Navigation.swift`, `ModeChoice.swift` |
| Shared | | `TravelMode.swift`, `TripMath.swift`, `Config.swift` |
| Screens | `App/TubePickerViews.swift` | `StartTripView.swift`, `TripController.swift`, `TrainPickerViews.swift`, `LocationFeed.swift`, `TripCards.swift`, a credits line |
| Data | `Kettle/Core/tube.json`, `scripts/make-tube.mjs` | `project.yml`, `fixtures/trip-math.json`, `fixtures/live-activity.json` |
| Worker | `src/v2/tube.ts` | `types.ts`, `validate.ts`, `tripMath.ts`, `index.ts`, `v2/handlers.ts` (routes, the flag), `v2/store.ts`, `v2/tripView.ts` (the words), `scripts/live-v2-test.sh` |

**Tests**

- *Data:* every station can be reached, every link has a time in each direction, no time is absurd, the file has its date and credit.
- *Routes and window:* made-up networks, then the real file; branches, loops, stations with two halves; each part of the sum; the shared fixture for the caps and the walk.
- *On the way:* no location, no signal, one stray fix, still at the first station, coming up at the wrong station, a relaunch mid-trip.
- *Delays:* each severity, two at once, a closure not yet in force, a line not being used, an unknown severity number.
- *Privacy:* the body of every request in a Tube trip has the allowed keys and no station or line name in it; the same for the trip log; the status route refuses a query; the Worker's logs for a failure hold no names.
- *The flag:* on, off and on again; on with an unchanged window; refused for other modes and for anything but true or false; `statusText` refused for `tube`; gone when the trip is; watchers get "Tube delays" and nothing else new.
- *Worker:* `tube` accepted for v2 and refused for v1; signed out is refused; cached once for two people; TfL failing.
- *Only Codemagic:* ActivityKit code. *Only a phone:* section 3.

**Release order**

1. Every phone must have the build with cycling (`01267d5`) or later: those show an unknown mode as travelling. Older ones break. Both phones have had it since 1 Jan 2027; check any phone added since.
2. Deploy the Worker, with `tube`, the flag and the status route. Nothing uses them yet.
3. Push the app, wait for the build, update the phones, check a normal trip.
4. One Tube trip above ground, then one below.
5. Before the public release: register with TfL, read the terms again, rebuild the timings.

If the app went first, choosing Tube would be refused with the message Cycle has, and no trip would start.

**Size:** bigger than Cycle, smaller than Darwin. About 900 lines of app code, 150 of Worker and 800 of tests (guess), in four parts that can each be committed: the data and script; routes and window; the Worker route; screens and the trip itself. The code is perhaps an hour or two of Claude's time. The real time goes on test trips, one or two for each round of tuning.

## 6. Against the privacy rules

| Rule | Plan |
|---|---|
| No station, line or route leaves the phone | Timings, routes and choices are on the phone. The status request is the same for everyone |
| None is logged | Worker: nothing to log. **The trip log on the phone can be shared**, so it gets "tube plan moved 3 min later", never names |
| The saved trip | The plan is kept in the trip's own file, for a relaunch, and goes with it. Recent stations stay in this phone's settings |
| Only what was agreed is sent | `tube` as the mode, and the on/off flag. No free text, line, station or reason |
| Only what was agreed is stored | The same two, in the trip in KV, expiring with it. Nothing in D1. When it's built, add the flag to the list in `CLAUDE.md` |
| Coordinates stay on the phone | Yes. Apple gets the phone's position for the walk home, as for any walk |
| Nothing new stored about anyone | Yes. The cached status is TfL's public data |
| An old estimate is never shown as current | Better than Transit, not solved: watchers aren't told that a trip has gone quiet until roadmap (b) |

- **Apple would learn the last station** if it were asked for the walk from there before the traveller arrives. So that stretch is estimated on the phone, and Apple is asked only from where the phone really is. The first window is a bit rougher for it.
- **The destination's name is sent, as always.** Someone who picks a station as where they're going sends its name.
- **"Tube delays" may hint at the line** when only one has delays: a watcher could look it up. Accepted.
- **Station positions will be committed,** under a narrow exception in `CLAUDE.md`. They're TfL's published list of every station, so they say nothing about anyone. No person's location or saved place is covered.

## Decided on 31 Dec 2026

1. **Delays reach the watchers through one on/off flag** on a Tube trip. The Worker adds the words "Tube delays" itself. No free text, line, station or reason is sent, stored or logged, and the flag expires with the trip.
2. **"Tube delays" may hint at the line** when only one line has delays. Accepted.
3. **The first version is Tube only,** without the DLR.
4. **TfL's published station positions may be in the repo and the app.** No person's location or saved place is covered.
5. **It's built after Darwin and after the beta,** unless the Transit test trip shows a serious problem that Tube mode would fix. If the app itself stops underground, Tube mode wouldn't fix that: the window would hold up better, but arrival would still be missed.
