# Testing the Live Activity on two phones (needs real phones and APNs)

Push-to-start, Live Activity pushes and the Dynamic Island only work on real phones with a TestFlight build, so none of this runs in CI. The tests do check that the Worker builds the pushes Apple expects and that the app decodes them (`fixtures/live-activity.json`).

**Traveller** is the phone making the trip; **watcher** is the other one. Both are signed in to the same household (docs/ios-test-households.md) and on a TestFlight build with M4.

## Before you start (once)

- [ ] Push Notifications is on for the `com.callum.kettle` App ID, and the Codemagic log's *Report signing capabilities* step says **Push production** for the app's profile (docs/ios-build.md).
- [ ] An APNs key exists, and the Worker has `APNS_KEY_P8` and `APNS_KEY_ID` (`npx wrangler secret put …`), with `APPLE_TEAM_ID` already set. Then `npm run deploy`.
- [ ] `scripts/live-v2-test.sh <worker url>`: section 6 passes (push registration needs a session).
- [ ] On **both** phones, open Two Sugars once after installing the M4 build (that registers the phone). Settings → Two Sugars → **Live Activities** is on (and **More Frequent Updates**).
- [ ] In a second terminal, keep `npx wrangler tail` running. Every push is a line: `APNs start → …`, `APNs update → …`, `APNs end → …`, with Apple's status and, for a refusal, the reason.

## 0. Check registration first

- [ ] On **both** phones: open Two Sugars, allow notifications when asked, then scroll to **Account**. The line under it says **Push token: registered ✓**. If it says *not registered*, the reason in brackets is the first thing missing:
  - *Live Activities are off in Settings*: Settings → Two Sugars → Live Activities.
  - *APNs registration failed: …*: the build's push entitlement or the App ID's Push Notifications (see Before you start).
  - *waiting for APNs registration* / *waiting for iOS to give a push-to-start token*: give it a minute, then force-quit and reopen. If it stays there, note which one.
  - *sending to server failed: …*: the Worker refused or couldn't be reached; the message is the Worker's.
- [ ] `npx wrangler tail` shows **`push register: start token …abcd, production, device xxxxxxxx`** once per phone.
- [ ] Show the testing tools: tap **Signed in with Apple as…** under Account five times. Then Testing → **Send me a test Live Activity**. The alert says *accepted by Apple* for each of your phones; lock the phone and a **Test** Live Activity appears within seconds (it goes by itself after 10 minutes). A *503 … missing APNS_KEY_P8* means the Worker can't push at all (Before you start).
- [ ] `wrangler tail` lines to look for, on every trip change:
  - `push decision: trip enRoute (leftAt …): 1 watcher(s), 1 device(s), 1 start token(s)`
  - `APNs start → device xxxxxxxx token …abcd (production, priority 10): 200 apns-id=…` (a refusal shows Apple's reason, e.g. `400 BadDeviceToken`)
  - `push skipped (…): APNs isn't configured on the Worker; missing …` means no secret, nothing sent.

## 1. Start: the watcher doesn't open anything (a short walk)

- [ ] Watcher: lock the phone and put it down. Don't open Two Sugars.
- [ ] Traveller: **Go somewhere** → a place 5–10 minutes' walk away → **Walk** → **Go**.
- [ ] Watcher, within a few seconds: an alert, **"\<name\>'s heading to \<place\>"** (or **"…heading home"**) with the window, and a Live Activity on the Lock Screen:
  - [ ] **Left**: a mint ring with the minutes left until the middle of the window inside it (e.g. `7m`), barely filled.
  - [ ] **Right**: **\<name\> · \<place\>**, the window in large type (`18:12–18:16`), and **On the way**.
  - [ ] **Bottom**: the mint road bar. Deep teal ground, white text.
- [ ] Watcher, unlocked, on the Home Screen (iPhones with a Dynamic Island):
  - [ ] **Compact**: the ring on the left with the minutes inside, readable at that size; `18:12–16` on the right.
  - [ ] **Long-press** it, for the expanded view: the ring, **\<name\> · \<place\>**, the big window, a mode icon, the status and the road bar.
  - [ ] With another app's Live Activity running too (a timer from Clock, say), the **minimal** view: just the ring, with the minutes.
- [ ] Over the walk, without any update arriving, the ring and the bar fill a little more each time you look. They're full at the middle of the window.
- [ ] **The minutes count down by themselves**, `3m`, `2m`, `1m`, changing on the clock's minute with no `APNs update` line in between, on the Lock Screen and in the Dynamic Island. Then **Now** at the middle of the window. (If it stops at a number, or says `0m` instead of **Now**, note which.)
- [ ] The traveller's own phone shows its own Live Activity: **You · \<place\>**, the window, **Sent to \<name\>**, **I've arrived** and **End trip**. The app runs it, so it adds no `APNs` lines. (A train with no last leg has none.)

## 2. Updates

- [ ] When the traveller's window changes (it narrows as the walk goes on), the watcher's Live Activity shows the new window within a minute or so, with the screen locked and the app closed.
- [ ] Pull up the watcher's app: **On the way** shows the same window as the Live Activity.

In `wrangler tail`, for one trip, in this order:

- [ ] `APNs start → device xxxxxxxx token …abcd (production, priority 10): 200 apns-id=…`
- [ ] Within a few seconds, with the watcher's phone locked: `push register: activity token …wxyz, production, device xxxxxxxx`. **This is the line that makes updates possible.** If it never comes, the watcher's app wasn't woken or couldn't reach the Worker: opening the app sends it.
- [ ] If the window moved before that token arrived: `APNs update (catch-up) → … 200` straight after it.
- [ ] On each window change: `APNs update → device xxxxxxxx token …wxyz (production, priority 5): 200 apns-id=…` (priority 10 for a move of 5 minutes or more, or a new status). An unchanged window says `window and state unchanged; nothing sent`.
- [ ] On arrival or cancel: `APNs end → device xxxxxxxx token …wxyz (production, priority 10): 200 apns-id=…`

A quick check without going far: start a **Walk**, wait for the `push register: activity token` line, then **End trip**. The Live Activity goes at once: that proves the token and the end push. An update needs the window to change, so walk for 5 minutes or so.

## 3. End on arrival

- [ ] The traveller arrives (automatically, or with **I've arrived**). The watcher's Live Activity changes to **Arrived**, with **At 18:15** under it, a full mint ring and a tick.
- [ ] About **5 minutes** later it leaves the Lock Screen by itself.

## 4. End at once on cancel

- [ ] Traveller: start another trip; the watcher gets the Live Activity again (a new one, not the old one back).
- [ ] Traveller: **End trip** → confirm. The watcher's Live Activity disappears straight away (if you catch it, it says **Trip cancelled** · **Trip ended**).

## 5. A drive, and running late

- [ ] Passenger or driver *before setting off*: a **Drive** trip. Watcher: the alert and the Live Activity, the car icon in the expanded view.
- [ ] If you're held up past the window's end without a new window (e.g. stop for a few minutes just before arriving): the ring says **Now**. Within a minute or so of the window's end, one push (`APNs update … priority 5`) turns it amber with **Running late**. It isn't repeated each minute.
- [ ] When a new window arrives, it goes back to mint.

## 6. Both travelling, and other places

- [ ] Both phones start trips at once: each shows two Live Activities, the **other's** trip and its own (**You · \<place\>**, with the buttons).
- [ ] **StandBy** (watcher on charge, on its side, locked): the Live Activity shows large, readable.
- [ ] **Apple Watch** (if paired with the watcher): the Smart Stack shows a small ring with **\<name\> · \<place\>** and the window.

## 7. Edge cases

- [ ] **Watcher's app swiped away** before the traveller sets off: the Live Activity still starts, and still updates (iOS briefly wakes the app to send the activity's token). If it starts but **never updates**, note it: that's the one case the design can't cover without the app (`wrangler tail` says `activity started, no update token`). Opening the app sends the token, and the Worker catches up at once.
- [ ] **Watcher offline at the end** (airplane mode when the traveller arrives, then back on): the activity may stay. Open Two Sugars: it ends itself within a moment (the app checks the trips).
- [ ] **Sign out on the watcher** mid-trip: its Live Activity goes at once, and the traveller's next update doesn't bring it back.
- [ ] **Traveller leaves the group** mid-trip: the watcher's Live Activity goes at once.

## What to send back

- Screenshots: Lock Screen banner, compact, expanded and minimal Dynamic Island, and running late, if you can catch it.
- Whether the ring and bar **filled over time** by themselves. If they stay empty or full, the system's timer progress view isn't drawing in the ring as hoped. That's a small change to a drawn ring.
- How long the start alert took after **Go**, and the updates after a window change.
- Any `APNs …` lines from `wrangler tail`.
