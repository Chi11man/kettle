# Testing trains on two phones

You need two phones in the same household, both on a TestFlight build with M5, and the Worker deployed with it. Live Activity updates must already work (docs/ios-test-live-activity.md). The Worker needs its `RTT_TOKEN` secret, as for v1 trains.

**Traveller** is the phone making the trip; **watcher** is the other one, locked. Keep `npx wrangler tail` running in a terminal.

> Realtime Trains data is for **personal use only**. A commercial data licence is needed before any public release.

First: `scripts/live-train-test.sh <worker url> <FROM> <TO>` checks the new endpoints are there, then follows a real train through v1.

## (a) Sofa test: follow a live train from home

Pick a train leaving within 10 minutes, ideally with a journey of 20–40 minutes. You don't need to be on it.

- [ ] Traveller: **Go somewhere** → **Train** → **From**: search by name, then again by three-letter code. Both find the station.
- [ ] **Train**: the board shows time, destination, platform and On time / Exp / Cancelled. Compare it with realtimetrains.co.uk. Cancelled trains can't be tapped.
- [ ] **Getting off at**: only stops after your station.
- [ ] Leave **Then walk or drive home** off → **Go**. There's no location prompt and **no blue location pill**.
- [ ] Watcher: the alert, then the Live Activity with the station's name, a window starting at the expected arrival, and **On time** or **5 min late**, with the arrival platform if it's known.
- [ ] Close the app on the traveller's phone. The watcher still gets updates.
- [ ] When the expected arrival moves on realtimetrains.co.uk, the watcher's window follows within a minute or two. From 3 minutes late it's amber.
- [ ] `wrangler tail`: `train …: enRoute, …` and `APNs update → … 200` only when something changed, not every minute.
- [ ] The train arrives: **Arrived 12:34** on the watcher, gone about 5 minutes later. Open the traveller's app: the trip has ended by itself.
- [ ] Start another and **Cancel trip**: the watcher's Live Activity goes at once and doesn't come back in the next few minutes.

**Last leg button** (any train): start one with **Then walk or drive home** on.

- [ ] **Go** starts the trip without asking about navigation.
- [ ] The trip has **Navigate home** (or **Navigate to …** for another place). It opens directions there from where you are, walking or driving as chosen.

## (b) Replay each fixture (no train needed)

1. In `config.local.json` set `"trainReplay": true`, then `npm run deploy`.
2. Traveller: tap **Signed in with Apple as…** under Account five times. **Testing** appears.

Replays run 6 times faster than real time, so the **times shown run ahead of your clock**. The Worker looks every 20 seconds or so. The ring barely fills, because it follows the real clock.

Wait for the watcher's `push register: activity token` line in `wrangler tail` before expecting updates.

| Tap | The watcher sees | Takes about |
|---|---|---|
| **On time** | **On time · Platform 3**, then **Arrived …** | 5 min |
| **Delayed** | 2, 5, **12** and 9 min late, amber from 5, the window wider at 12; then **Arrived …** 9 minutes after the first time shown | 7 min |
| **Platform change** | **Platform 3** becomes **Platform 5** after 3 min; then **Arrived …** | 5 min |
| **Cancelled** | 4 min late, then **Train cancelled** · **Trip ended** in place of the window | 2 min |
| **Cut short before my station** | 3 min late, then **Train changed** · **Trip ended** in place of the window (the alert and the app say **Train now ends at Weston Junction**) | 3 min |
| **Overdue** | **On time · Platform 3**; then **Running late** in amber, once; then **Arrived …** 7 minutes after the first time shown | 7 min |

- [ ] Overdue: `wrangler tail` shows **one** `APNs update … priority 5` for Running late, not one every poll.
- [ ] On time
- [ ] Delayed
- [ ] Platform change
- [ ] Cancelled, with the watcher's phone locked: it lights up and makes a sound, with **"\<name\>'s train is cancelled"**. The Lock Screen says **Train cancelled** · **Trip ended** (**Train changed** when it's cut short) for 5 minutes. (Apple's guide shows alerts on starts and updates but not on ends, so note it if there's no alert.)
- [ ] Replay **Cancelled** again, then within 5 minutes of the cancellation start **On time**: the old Live Activity goes at once, leaving only the new one.
- [ ] Cut short: the same, and the traveller's app shows the reason
- [ ] Swap phones and repeat **Delayed**, so both have been the watcher.

**Afterwards:** set `"trainReplay": false` and `npm run deploy`. The replay buttons then say it's off.

## (c) A real commute

- [ ] At the station: **Train** → your train → your stop → **Then walk or drive home** on, to your place, **Walk** or **Drive**. The buffer is under **Trains** on the main screen (10 minutes to begin with). Allow location if asked.
- [ ] Lock the phone and don't touch it again. The blue pill shows (location is on, coarsely, so arriving home can be noticed).
- [ ] Watcher: the window is the train's arrival plus your buffer, and it follows delays.
- [ ] When the train gets in: **Train in at \<station\>**. The window stops changing.
- [ ] At your door, within a minute or so: **Arrived …**. The blue pill goes.
- [ ] If it doesn't notice: note how long the walk was, and tap **I've arrived**.
- [ ] Battery used by Two Sugars over the journey (Settings → Battery).

## What to send back

- The `train …` and `APNs …` lines around anything that looked wrong, with the time.
- A train where the window or status disagreed with realtimetrains.co.uk: the time, both stations and what each showed.
- Screenshots of the status line at its longest (`12 min late · Platform 10`) on the Lock Screen and in the Dynamic Island.
