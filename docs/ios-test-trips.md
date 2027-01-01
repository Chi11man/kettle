# Testing trips on two phones (needs real phones, a walk and a drive)

Trips use real location, Apple Maps and the phone being locked, so this can't be tested in CI. You need two phones in the same household (docs/ios-test-households.md first), a TestFlight build with M3, and the Worker deployed with it (`npm run deploy`; cancelled trips show as Cancelled only after that).

**Traveller** is the phone making the trip; **watcher** is the other one, with Road Home open on the main screen.

## 1. A short walk (10–15 minutes)

Pick somewhere 5–10 minutes' walk away and back, e.g. a saved place, or a shop found with **Search for an address**.

- [ ] Traveller: **Go somewhere** → choose the destination → **Walk** → **Go**. The first time, iOS asks for location: choose **Allow While Using App**.
- [ ] Within a few seconds the traveller sees **You · \<place\>** and a window like `18:12–18:16`.
- [ ] Watcher: within 30 s, **On the way** shows **\<name\> · \<place\>**, the same window, **On the way · left 18:05**.
- [ ] Traveller: lock the phone and walk. The status bar shows the blue location pill (location on during the trip only).
- [ ] Watcher, after a few minutes: the window has **narrowed** (the margin shrinks as the trip goes on) or moved. It changes only when the minutes change: there's no update every few seconds.
- [ ] **Behind the house** (if your route passes close to the destination before reaching it, e.g. a back street): walking past it does **not** end the trip. The watcher still sees **On the way**.
- [ ] Arrive and stop at the door. **Without touching the traveller's phone**, within about 30 s the watcher sees **Arrived 18:15** in green (it needs you within 40 m, two good fixes, and Apple Maps agreeing under a minute is left). The traveller's blue pill goes away.
- [ ] 10 minutes later the watcher no longer sees the trip.
- [ ] If arrival wasn't detected: wait a minute near the door (outdoors if you can: indoors the location may be too rough to count). If still nothing, tap **I've arrived** and note where you were.

**Cancel:**
- [ ] Traveller: start another walk → **End trip** → confirm. The watcher sees **Cancelled** (for 10 minutes), and the blue pill goes away.

## 2. A drive (15+ minutes)

The passenger, or the driver *before setting off*, starts the trip. Nobody touches a phone while driving.

- [ ] Traveller: **Go somewhere** → a saved place (its usual mode is preselected) → **Drive** → **Go**. Then put the phone away, locked.
- [ ] Watcher: the window appears, and as you drive it narrows (e.g. `18:40–18:47` early on, `18:43–18:45` near the end). In traffic it moves later; if you're stuck past the window's end it says **Running late** in amber.
- [ ] Arrival: park at the destination. Within a minute or two the watcher sees **Arrived**. Note whether it fired before parking (it needs you within 80 m and Apple Maps saying under a minute by car), on parking, or only after.
- [ ] Afterwards: Settings → Battery. Road Home' use should be small for the trip's length.

## 3. Edge cases (any time)

- [ ] **Relaunch mid-trip:** during a trip, swipe Road Home away and reopen it. **Your trip** is still there, and updates and arrival still work.
- [ ] **Both travelling:** both phones start trips. Each sees its own under **Your trip** and the other's under **On the way**.
- [ ] **Transit:** a bus or Tube trip. If Apple Maps has no transit times there, it says so and suggests another way.
- [ ] **Precise Location off** (Settings → Road Home → Location → Precise Location): starting a trip shows a note that arrival isn't detected; **I've arrived** still works. Turn it back on afterwards.
- [ ] **Location denied:** Go explains how to allow it in Settings.
- [ ] **No signal at arrival** (if it happens): the trip stays, and ends by itself once there's a connection.
- [ ] **Sign out during a trip:** the trip is cancelled first; the watcher sees **Cancelled**.

## P0 batch, 28 Dec 2026 (deploy the Worker first, then update both phones)

- [ ] **Stationary:** start a drive with Google Maps in front, then sit still for 6 minutes. **Testing → Trip log** (tap "Signed in with Apple as…" five times) has a `recalculated` line at least every 2 minutes, and the watcher's window moves later.
- [ ] **Who was sent it:** after **Go**, "Sent to \<name\>" is there as soon as the trip is (at worst "Sending to \<name\>…" first). `wrangler tail` has `sent status saved: <id> sent` under `POST /v2/groups/trip`. Turn Live Activities off on the watcher's phone, open the app there, and start again: "Couldn't reach \<name\>: notifications off".
- [ ] **App not set up:** with someone in the group who has never opened the app on a phone the traveller sees "Couldn't reach \<name\>: app not set up on their phone", not "Sending…".
- [ ] **Your own Live Activity:** the traveller's Lock Screen shows the window, "Sent to \<name\>", **I've arrived** and **End trip**, nothing cut off. Each button ends the trip with the phone locked, and the blue location pill goes.
- [ ] **Still heading?** Start a short walk and don't go. At the late end of the window the question appears; tapping it ends the trip. (The window stops sliding after 30 minutes standing still, so allow for that.)
- [ ] **Yes, still going:** let the question appear again. The Live Activity now has three buttons, all readable. Tap **Yes, still going** (once on the notification, once on the Live Activity): the trip carries on, the button goes, and Trip log says "still going: open until …" then "extension sent". The watcher sees no change.
- [ ] **At the limit** (4 hours for a short trip): keep tapping **Yes, still going**. Once the trip runs to its limit, the question offers only **I've arrived** and **End trip**. Tapping **Yes, still going** on an old question after that shows "This trip has reached its limit. Start a new one with Go."
- [ ] **Hard end:** start another and leave it. 45 minutes after the window, both phones say **Trip ended**, with no alert, and the blue pill goes.
- [ ] **Next day:** drive somewhere without starting a trip. Nothing appears on the watcher's phone.
- [ ] **Mode:** pick Walk, then a place whose usual mode is Drive: it stays Walk. The other way round works too.
- [ ] **Battery:** after a trip of 30 minutes or more, note Road Home' use in Settings → Battery.

## Ending a trip with no connection

- [ ] **I've arrived:** during a walk or drive, turn on airplane mode and tap **I've arrived** on the trip card. A message says it can't connect, and the card says it's waiting. Turn airplane mode off and lock the phone: within about a minute the watcher sees **Arrived**, and the traveller's Live Activity and blue pill go.
- [ ] **End trip:** the same; the watcher sees **Cancelled**.
- [ ] **From the Lock Screen:** the same, tapping the button on the Live Activity with the phone locked. (Nothing changes there until it's sent.)
- [ ] **Relaunch:** tap **I've arrived** offline, then swipe the app away. Turn airplane mode off and open the app: the trip ends and the watcher sees **Arrived**.
- [ ] **Train with no last leg:** tap **End trip** offline. The message says it's sent when there's a connection *and the app is open*. Go back online with the app open: the watcher sees **Cancelled**.
- [ ] **Never a later trip:** tap **End trip** offline and leave the phone offline. Sign in with the same Apple ID on a second phone, and start a new trip there. Put the first phone back online with the app open: the old trip goes from it, and the new trip carries on.
- [ ] **Expired:** tap **End trip** offline and leave it offline until 45 minutes after the window. The trip says it has ended. Go online and start a new trip: it isn't ended.

## What the others are told about a searched place

- [ ] **Go somewhere** → **Search for an address** → a home address with its number. **They'll see:** beside **Go** has the street only: no number, no postcode.
- [ ] Search for a postcode alone: it has a street or area, or **Destination**, never the postcode.
- [ ] Search for a shop or station: it has its name.
- [ ] Change the name, tap **Go**: the watcher's Live Activity and **On the way** show exactly what you typed.
- [ ] A saved place has no **They'll see:** row, and goes by its own name.

## A pasted Maps link

Copy each link in the Maps app (**Share** → **Copy**), then **Go somewhere** → **Paste link from Maps** → **Paste**. If one fails, note which app and what kind of place, not the link itself.

- [ ] **Google Maps, a shop:** its name and address, and the pin on the right building. Or, if the link had no point, **Which place?** opens with it typed in, and finds it: choose it, and the same screen follows.
- [ ] **Which place?**, from a Google Maps short link to a pub or shop (its name and whole address are typed in):
  - [ ] The place is listed first, under Apple's name for it, and nothing is chosen until you tap it.
  - [ ] A chain or a common pub name: the one at the link's address comes first, not one in another town.
  - [ ] Somewhere Apple Maps doesn't have (new, or renamed): "Couldn't find “…” there, only its address", with the address under it, not called by the link's name.
  - [ ] Change the text as soon as the screen opens: the results are for what you typed, and the link's never come back.
  - [ ] Type nonsense: "Nothing found", suggesting a town or postcode only if the text has neither.
  - [ ] Turn on airplane mode, then change the text: "The search failed…" with **Try again**, not "Nothing found". Turn it off and tap **Try again**: the results come.
- [ ] **Typing an address** in **Go somewhere** → search still suggests places as you type. A whole name and address typed or pasted in finds something too.
- [ ] **Google Maps, a home address:** the same. After **Use this place**, **They'll see:** has the street or area only: no number, no postcode, no house name.
- [ ] **Google Maps, a dropped pin**, and **directions**: the pin, and where the directions *end*.
- [ ] **Apple Maps, a shop, a home address and a dropped pin:** as above.
- [ ] **A message with the link in the middle of it** works too.
- [ ] **Nothing starts by itself:** **Cancel** on the map leaves the New trip screen as it was. After **Use this place**, only **Go** starts a trip, and the directions question follows as usual. The watcher sees exactly the **They'll see:** text.
- [ ] **Save this place** (under the pasted place): name it and save. It's ticked in the list, and **They'll see:** has gone.
- [ ] **Saved places** → **Add a place** → **Paste link from Maps:** fills in the address and map, and the name if it's a business.
- [ ] **Not a place:** copy some other link, or text with none. It says "Couldn't read that link. Search for the address instead." The same in airplane mode with a short link, within about 5 seconds.
- [ ] **The clipboard:** opening the screen shows no "pasted from" notice. Nothing is read until you tap **Paste**.

## Endings, and signing out offline

- [ ] **Ending during an update:** on a walk, tap **End trip** (then, another time, **I've arrived**) just as **Trip log** shows a `recalculated` line. The watcher's Live Activity ends and doesn't come back in the next 5 minutes.
- [ ] **Setting off together:** both phones tap **Go** within a few seconds, then leave the trips alone. Both end 45 minutes after their windows, on both phones.
- [ ] **Sign out offline:** during a trip, turn on airplane mode and **Sign out**. The phone is signed out at once and says the server hasn't been told. Turn airplane mode off with the app open: within 30 seconds the note goes, and the other phone sees **Cancelled**.
- [ ] **Nobody else's trips meanwhile:** sign out offline, close the app, turn airplane mode off, and set off on the other phone. If a Live Activity appears on the signed-out phone, it goes again by itself within moments. Open the app: the note goes, and the next trip shows nothing there.
- [ ] **Delete account offline** (a test account): it says it can't, and the trip is still there and still updating.

## Who sees a trip

- [ ] During a trip, someone new joins the group. They see nothing of it, now or when the window moves, and the traveller's "Sent to" list doesn't name them. They get the next trip.
- [ ] Someone in the group leaves mid-trip and rejoins: the trip goes from their phone and doesn't come back. They get the next one.

## A new phone during a trip

- [ ] Someone who was in the group at **Go** signs in on another phone (or signs out and in again) during the trip. Within moments the Live Activity appears there, with the current window, and their other phone doesn't buzz. It appears once only, also after closing and opening the app, and it updates and ends with the trip.
- [ ] Someone who joined the group *after* **Go** does the same: nothing appears until the next trip.

## Going quiet

- [ ] **Still here:** on a steady walk or drive of 20 minutes or more, if no window is sent for 10 minutes **Trip log** says `still here`. Nothing changes or buzzes on the watcher's phone.
- [ ] **Parked or in a queue** for 15 minutes with the phone locked: the card and Live Activity never say location has gone. **Trip log** may show `location: checking`, then `location: working`.
- [ ] **Permission withdrawn:** mid-trip, set Settings → Road Home → Location to **Never**, and go back to the app. The card says location is off and what to do, the Live Activity says **Location off: not updating**, fully readable, and **Trip log** has no more `recalculated`, `sent` or `still here`. Set it back to **While Using** and open the app: it carries on.
- [ ] **No signal at all** (a long tunnel, or deep underground, for over 5 minutes): the same, saying it can't find you, and it carries on by itself afterwards.

## What to send back

For each trip: the windows the watcher saw over time (a screenshot or two), how far from the destination arrival fired, and any time the window jumped oddly. The thresholds are one-line changes: how often the ETA is recalculated and finer location within 1 km in `Kettle/Core/Trips.swift`; the arrival radius per mode (walk 40 m, cycle 50 m, drive 80 m, transit 60 m), 25 m accuracy, 2 fixes or 30 s, and under 60 s left by Apple Maps in `Kettle/Core/Arrival.swift`.

## Cycling

**Release order. Don't deploy the Worker early:** a phone on an older build can't read a cycling trip, so one ride would hide everyone's trips there, and its Live Activity wouldn't show.

1. Push the app, and wait for the Codemagic build to pass.
2. Update **both** phones from TestFlight. On each, **Go somewhere** shows **Cycle**: that's how to tell it has the build.
3. Do the checks under *Before the Worker*.
4. Only then deploy the Worker (`npm run deploy`, then `scripts/live-v2-test.sh <url>`).
5. Do the checks under *After the Worker*.

If the Worker ever has to go back to an older version, cycling just stops being accepted; a ride under way stays as it was until it ends.

**Before the Worker**

- [ ] A normal **Walk** or **Drive** starts, updates and ends as before, on both phones.
- [ ] Choose **Cycle** and tap **Go**: it says "Cycle isn't available yet: the server needs an update first." There's no trip on either phone, no blue location pill, and a **Walk** then starts normally.

**After the Worker** (start it before setting off, and put the phone away)

- [ ] **Cycle** → **Go**: "Looking for a cycling route…", then the trip starts. The time is close to what Apple Maps says for cycling.
- [ ] The watcher's Live Activity (hold the Dynamic Island) and the trip in both apps show a **bicycle**. With VoiceOver, the trip's card ends with "Cycling".
- [ ] On the way the window moves and narrows. At traffic lights nothing odd happens.
- [ ] Arrive and stop at the door: **Arrived** within about 30 s. Note whether it came as you rode past or before you had stopped.
- [ ] **No route:** choose somewhere across the sea, then **Cycle** → **Go**. It says there's no cycling route, New trip stays open, and another mode can be picked. Nothing reaches the watcher.
- [ ] In airplane mode, **Cycle** → **Go** says to check the connection, and no trip starts.
- [ ] **Cancel** New trip while it says "Looking for a cycling route…": no trip starts afterwards.
- [ ] A saved place with **Usually go by: Cycle** preselects it, but not once you've picked a mode yourself.
- [ ] **Navigate** opens cycling directions in Google Maps and in Apple Maps. With Waze chosen, it offers Apple Maps.
- [ ] **On a phone with iOS 18**, if there is one: the same ride. Before iOS 18.4, check Apple Maps opens on cycling directions. Until this is done, iOS 18 is untested.

## The name Road Home

On a build from 1 Jan 2027 or later. The invite page needs the Worker deployed as well, **not before the steps under Cycling allow it**; until then it says Two Sugars, and its button still works.

- [ ] The app opens still signed in, with the same groups and saved places. The main screen's title and the sign-in screen (if you sign out) say **Road Home**.
- [ ] With **Larger Text** at its biggest setting, the main screen's title, the sign-in screen and the three intro screens can all be read, scrolling if need be.
- [ ] Location set to **Never**, then **Go**: the message names **Settings → Road Home → Location**, and that page exists. Set it back.
- [ ] An invite sent from this build says "Join … on Road Home". One sent **before** the update still opens the app with its code filled in, if it's less than 48 hours old and unused.
- [ ] A "still heading?" notification has the title **Road Home**.
- [ ] After the Worker is deployed: the invite page says **Open in Road Home**.
- [ ] Settings → your name → **Sign in with Apple**: note whether Apple lists it as Road Home or Two Sugars. Don't delete it there.

## A Tube trip, using Transit

Before Tube mode is built (`NATIVE_APP_SPEC.md` → roadmap, M6.5): this decides whether that comes before or after the beta. A trip with a good stretch underground and a walk at the end, the traveller's phone locked in a pocket.

- [ ] **Transit** → **Go** before going into the station. Note the first window.
- [ ] **Does the window freeze underground?** The watcher notes when it last changed, and when it moves again after the traveller is back above ground. Afterwards, the traveller's **Testing → Trip log** shows whether the app kept running: any gaps, `location:` lines, and `couldn't send` lines. Take a screenshot: the log goes when the app closes.
- [ ] **How far out is it?** Compare the first window, and the one just before going underground, with the time you got to the door.
- [ ] **Does it end properly at the door?** **Arrived** within about 30 s of stopping there, not at the station and not on the way past. If not, note what it said and when, then tap **I've arrived**.
- [ ] Note the lines used, any delays that day, and which stretches had phone signal. Keep that to yourself: no stations or times in this repo.

## Navigation

Under **Navigation**, **Navigate with** lists only the apps on this phone, plus **Don't open navigation**.

- [ ] Google Maps installed, nothing changed: **Drive** → **Go**. The trip starts, then a sheet asks **Open in Google Maps?** The watcher can already see the trip.
- [ ] **Open**: Google Maps shows driving directions to the right place.
- [ ] Without going back to Road Home, check the watcher: the window keeps updating as you move.
- [ ] **Not now** (or swipe the sheet away): the trip carries on. **Navigate** on the trip opens the same directions.
- [ ] **Walk**, **Cycle** and **Transit** open the right kind of directions.
- [ ] Repeat with **Apple Maps**, and **Waze** if you have it (for a walk or a ride, the sheet says Apple Maps).
- [ ] **Don't open navigation**: no sheet. **Navigate** is still on the trip.
- [ ] A phone without Google Maps: it isn't listed, and the sheet says Apple Maps.
- [ ] No connection: the trip doesn't start, you're told why, and there's no sheet.
- [ ] **Two trips:** with no connection, tap **I've arrived**, close the app, then start a trip on another phone signed in as the same person. Reconnect the first: the new trip isn't ended.
