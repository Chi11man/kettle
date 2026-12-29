# Kettle: phone setup

Do this on each traveller's iPhone, after deploying the Worker (see the README). It takes about 10 minutes per phone. The examples use a household of **Alex** and **Sam**; yours are the `travellers` in `config.local.json`.

| Part | What it does |
|---|---|
| **OwnTracks** (free, App Store) | Sends the phone's location to Kettle in the background, so the arrival window updates by itself. |
| **Kettle app** (a web app on your Home Screen) | Starts a trip in a few taps, shows your window, and texts the other person. |

You need:

- **Your Worker URL**, e.g. `https://kettle.<subdomain>.workers.dev` (printed by `npx wrangler deploy`). Below it's written `WORKER_URL`: replace it everywhere.
- **The household token** (the `HOUSEHOLD_TOKEN` secret, from your password manager). Written `TOKEN` below.
- **The Worker's secrets for the web app**, set once with `npx wrangler secret put <NAME>`, on top of those in the README: `HOUSEHOLD_TOKEN` (make one with `openssl rand -hex 32`), and an Apple Maps key as `APPLE_MAPS_KEY_P8` (the whole `.p8` file) and `APPLE_MAPS_KEY_ID`. Apple Maps gives every drive, walk and transit time and finds saved addresses. Without it the web app can't start those trips.
- **Your traveller id**: one of the `travellers` in `config.local.json`, e.g. `alex` on Alex's phone, `sam` on Sam's. Lower case.

> **Privacy, as agreed:** OwnTracks sends locations to Kettle all the time, but Kettle throws them away unless you have a trip running. During a trip it keeps only one point (overwritten, never a history), and deletes it when the trip ends. The Kettle app sends your position once, when you start a trip, so the first estimate starts from where you are; that becomes the trip's one point. Locations are never logged and never shown by any endpoint.

---

## 1. OwnTracks

### Install and allow location

1. Install **OwnTracks** from the App Store and open it. When iOS asks about location, allow it.
2. iPhone **Settings → OwnTracks → Location**: choose **Always**, and turn **Precise Location** on.
3. iPhone **Settings → General → Background App Refresh**: make sure it's on, and on for **OwnTracks**.

### Point it at Kettle

In OwnTracks, tap **ⓘ** (top left) → **Settings**:

| Setting | Value |
|---|---|
| Mode | **HTTP** |
| URL | `WORKER_URL/owntracks` |
| UserID (under Identification) | your traveller id: `alex` or `sam` |
| Password | `TOKEN` |
| Authentication | on (if your version shows this switch) |
| DeviceID / TrackerID | anything, e.g. `iphone` / `AL` (Kettle ignores them) |

### Choose the monitoring mode

On the map screen, tap the monitoring-mode button until it shows **Significant** (icon `|>`).

Significant mode reports after you've moved about **500 m**, at most every **5 minutes**. That's enough for good arrival windows and light on battery. Kettle recomputes at most every 2 minutes anyway.

### Optional: more frequent updates when you leave home

Want the window to update more often at the start of a trip? Add a region round home that switches to **Move** mode (a report every ~100 m or 5 min) when you leave, and back to Significant when you get home.

1. In OwnTracks, go to the **Regions** list (ⓘ → Regions) and add one at home, or tap and hold on the map at home.
2. Name it exactly **`Home|1|2`** and set the radius to about **150** m.
   (`|1|2` means "Significant on entering, Move on leaving". This needs OwnTracks version 16 or later.)
3. OwnTracks says the switch to Move "does not work reliably under all circumstances" and recommends also adding a region named **`+follow`** with any radius above 0. It wakes the app as you move.

Cost: Move mode uses about as much battery as a navigation app until you get home.

### Keep it working

- **Don't swipe OwnTracks away** in the app switcher. iOS doesn't restart a force-quit app for background location.
- If updates seem to stop, **open OwnTracks** for a moment. iOS can freeze background apps that haven't been opened for a while.
- **Low Power Mode** turns off Background App Refresh, so updates may be sparse while it's on.

### Check it

Tap the publish button in OwnTracks (the arrow). With no trip running, nothing visible happens. That's correct: Kettle replies `[]` and drops the point. A wrong password shows an error in OwnTracks (Kettle replies 401).

After you've started a trip in the Kettle app (below), publish again: `WORKER_URL/status` should show `"live": true` for you.

---

## 2. The Kettle app

### Add it to your Home Screen

1. In **Safari**, open `WORKER_URL/go`.
2. Tap **Share** (the square with an arrow) → **Add to Home Screen**. If you see **Open as Web App**, leave it on. Tap **Add**.
3. Open **Kettle** from the Home Screen (the white kettle on teal). From now on, always use the icon, not Safari: the installed app keeps its own settings, separate from Safari's.

### First run

1. Tap **Alex** or **Sam**.
2. Paste the household token and tap **Save**. Kettle checks it straight away and says so if it's wrong.

Both are kept only on this phone. The token is sent only in a request header, never in a web address. **Settings → Sign out of this phone** clears them.

### Allow location

When you start your first trip, iOS asks to share your location. Allow it.
If you tapped *Don't Allow*: iPhone **Settings → Privacy & Security → Location Services → Safari Websites → While Using the App**.

### Add your places

Tap **Settings** → **Add a place**:

| Field | Example | Notes |
|---|---|---|
| Name | `Home` | up to 30 characters; it's what the other person sees |
| Address | `12 Example Street, Reading RG1 1AA` | include the postcode; Kettle finds it with Apple Maps and says so if it can't |
| Usual way | 🚗 Drive | shown first when you pick this place |
| Nearest station code | `RDG` | only for trains: the 3-letter code on the station's page at nationalrail.co.uk or realtimetrains.co.uk |
| From the station | 🚶 Walk | only for trains: how you get from that station to here |

Places are shared: both phones see the same list. Tap a place in Settings to edit or delete it.

Also in Settings: **Sam's mobile** (or Alex's). Add it so **Tell Sam** opens a message already addressed to them.

### Start a trip

1. Tap the place.
2. Tap how you're going. Your usual way is the first, highlighted button.
3. **Train**: type the station you're leaving from (e.g. `PAD`; it's remembered), tap **Show trains**, then tap your train. You'll see up to 6 direct trains in the next hour, e.g. `18:12 → 18:44 · Plat 9 · On time`.
4. Kettle takes your location, asks Apple Maps how long it'll take, and shows the window, e.g. **18:40–18:55**.
5. Tap **Tell Sam** (or **Tell Alex**). Messages opens with *Heading home 🚗 Home between 18:40 and 18:55* filled in; tap send.

After that, nobody needs to touch a phone. OwnTracks updates the window, and arrival is detected within 150 m of the destination. **Start it before you set off.**

While the app is open, the window refreshes every 30 seconds. Opening it mid-trip takes you straight to your trip. **Cancel trip** removes it from the widget straight away.

---

## 3. Curl tests

Run these on the Mac to check the Worker. Start by setting the URL and token for this Terminal window. The token is typed hidden and isn't saved in your shell history.

```sh
export KETTLE_URL=https://kettle.<subdomain>.workers.dev
read -rs KETTLE_TOKEN; export KETTLE_TOKEN      # paste the token, press Return
```

**Status** (what the widget reads):

```sh
curl -s "$KETTLE_URL/status"
# {"now":1766255000,"trips":[]}
```

**Saved places** (list; add one, geocoded by the Worker):

```sh
curl -s "$KETTLE_URL/places" -H "Authorization: Bearer $KETTLE_TOKEN"
# {"places":[{"id":"…","name":"Home","address":"…","mode":"drive","station":"RDG","lastLeg":"walk"}]}
curl -s -X POST "$KETTLE_URL/places" -H "Authorization: Bearer $KETTLE_TOKEN" -H 'content-type: application/json' \
  --data '{"name":"Test station","address":"Reading Station, Reading RG1 1LZ","mode":"walk"}'
# {"place":{"id":"…","name":"Test station",…}}
```

**Start a trip** the way the app does (a place id from above, plus a starting point: the station at Reading):

```sh
curl -s -X POST "$KETTLE_URL/trip" -H "Authorization: Bearer $KETTLE_TOKEN" -H 'content-type: application/json' \
  --data '{"traveller":"alex","placeId":"PLACE_ID","mode":"drive","origin":{"lat":51.4588,"lon":-0.9718}}'
# {"window":"18:23–18:28","message":"Heading to Test station 🚗 Test station between 18:23 and 18:28","trip":{…}}
```

**Start a trip** the original way (inline destination and your own travel time; still supported):

```sh
curl -s -X POST "$KETTLE_URL/trip" -H "Authorization: Bearer $KETTLE_TOKEN" -H 'content-type: application/json' \
  --data '{"traveller":"alex","destinationName":"Test","destination":{"lat":51.4414,"lon":-0.9418},"mode":"drive","travelSeconds":1500}'
```

**Fake an OwnTracks location** (as the phone would):

```sh
curl -s -X POST "$KETTLE_URL/owntracks" -u "alex:$KETTLE_TOKEN" -H 'content-type: application/json' \
  --data "{\"_type\":\"location\",\"lat\":51.4588,\"lon\":-0.9718,\"tst\":$(date +%s),\"acc\":10}"
# []          (then /status shows "live": true)
```

**Trains** (next direct trains Paddington → Reading):

```sh
curl -s "$KETTLE_URL/trains?from=PAD&to=RDG" -H "Authorization: Bearer $KETTLE_TOKEN"
# [{"label":"18:12 → 18:44 · Plat 9 · On time","serviceId":"…","runDate":"2026-12-20","fromCrs":"PAD","toCrs":"RDG"}, …]
```

**Arrived** (backup signal; auto-arrive normally handles it):

```sh
curl -s -X POST "$KETTLE_URL/trip/arrived" -H "Authorization: Bearer $KETTLE_TOKEN" \
  -H 'content-type: application/json' --data '{"traveller":"alex"}'
```

**Cancel**, then delete the test place:

```sh
curl -s -X POST "$KETTLE_URL/trip/cancel" -H "Authorization: Bearer $KETTLE_TOKEN" \
  -H 'content-type: application/json' --data '{"traveller":"alex"}'
curl -s -X POST "$KETTLE_URL/places/delete" -H "Authorization: Bearer $KETTLE_TOKEN" \
  -H 'content-type: application/json' --data '{"id":"PLACE_ID"}'
```

**The app** is public (it holds no secrets):

```sh
curl -sI "$KETTLE_URL/go" | grep -iE '^(HTTP|content-type|content-security-policy)'
```

Longer checks, already in the repo. They expect a private `/status` (`"statusPublic": false`), and read it with the token:

- `scripts/live-test.sh "$KETTLE_URL"`: auth checks, a fake 7-minute drive with the window updating, auto-arrive, no coordinates in `/status`.
- `scripts/live-train-test.sh "$KETTLE_URL" PAD RDG 5`: **needs a real train running** (nobody has to travel). It follows a real train for 5 minutes.

---

## 4. Real-world tests (need real phones)

These can't be faked from the Mac. Tick them off once:

| Test | Needs | Expect |
|---|---|---|
| App installs | each phone | Home Screen icon opens Kettle full-screen; first run asks who you are and the token |
| Places geocode | one phone | adding Home with its postcode works; a nonsense address says it can't be found |
| Start from location | one phone, location allowed | a window appears a few seconds after tapping the mode |
| Tell | both phones | **Tell Sam/Alex** opens Messages with the text filled in |
| OwnTracks reaches Kettle | one phone | after starting a trip, tap publish in OwnTracks → `/status` shows `"live": true` |
| Updates by itself | a real drive or walk of 10+ min, phone in pocket | `updatedAt` on `/status` changes during the trip without touching the phone |
| Auto-arrive | arriving at the destination | status becomes `arrived` within a few minutes; the widget shows *Arrived 18:52* for 10 min |
| Train trip | a real train journey | statusText goes *18:12 train · on time* → *On the train · …* → *Walking from the station* → *Arrived …* |
| Home region (if set up) | leaving home | OwnTracks shows Move mode after leaving, Significant again at home |
| Scriptable widget | a phone with the widget, someone else travelling | Lock Screen shows *🚗 Alex → Home* and the window; it changes to *Arrived …* after arrival (allow for iOS's refresh delay) |

---

## 5. For the widget: `GET /status`

Lock and Home Screen widgets read `WORKER_URL/status`: use the Scriptable script in section 6, or have one made against this shape (e.g. in the Claude iPhone app). This shape is stable:

```jsonc
{ "now": 1766255000,                       // unix seconds
  "trips": [ {
    "traveller": "Sam",                   // display name
    "destinationName": "Home",
    "mode": "drive",                       // drive | walk | transit | train
    "leftAt": 1766253100,
    "etaEarly": 1766255400, "etaLate": 1766255700,   // null if the train was cancelled
    "window": "18:50–18:55",               // Europe/London; null if cancelled
    "leftText": "left 18:12",
    "status": "enRoute",                   // enRoute | late | cancelled | arrived
    "statusText": "On the way",            // ready to show, e.g. "On the train · 7 min late"
    "updatedAt": 1766254980,
    "live": true                           // a location or train update in the last 10 min
  } ] }
```

- It lists trips under way, plus arrived trips for 10 minutes. The list is empty when no one's travelling.
- It never includes coordinates.

**Public or private?** By default `/status` needs no token (`"statusPublic": true` in `config.local.json`), because a widget can't keep a secret safely. Anyone who learns the URL could see first names, place names such as "Home", and times, but never locations. It's rate-limited and cached for 60 s.

To lock it down, set `"statusPublic": false` and redeploy (`npm run deploy`). The widget must then send `Authorization: Bearer TOKEN`, which means storing the token in the widget. (The Kettle app already sends the token, so it works either way.)

---

## 6. The Scriptable widget (no Claude account needed)

A Lock Screen and Home Screen widget for the free **Scriptable** app: `widgets/kettle-scriptable.js`. It reads the public `WORKER_URL/status`, so it needs no token, and shows:

- who's travelling and where to, e.g. **🚗 Alex → Home**
- the arrival window, e.g. **18:40–18:55**, with a progress bar (a ring on the round Lock Screen widget)
- **late**, **Cancelled** (trains) and **Arrived 18:52**
- **No one on the way** when nobody is

Sizes: Lock Screen **rectangular** and **circular**, and Home Screen **small**.

### Get the script onto the phone (on the Mac)

`npm run configure` (which `npm run deploy` also runs) writes `widgets/kettle-scriptable.local.js`: the script with your Worker URL filled in. It's gitignored. Copy it:

```sh
npm run configure
pbcopy < widgets/kettle-scriptable.local.js
```

Paste it into a message or a shared note to yourself or the other person. The whole script must arrive unchanged, from the first `//` line to `Script.complete();`.

### On the iPhone

1. Install **Scriptable** from the App Store (free).
2. Copy the whole script from the message or note.
3. Open Scriptable, tap **+**, paste. Tap the title at the top and name it **Kettle**. Tap **Done**.
4. Tap the **Kettle** script once to run it. A preview of the small widget appears. If nobody's travelling, it says *No one on the way*; that's correct.

### Add it to the Lock Screen

1. Unlock the phone (Face ID), then touch and hold the Lock Screen → **Customize** → **Lock Screen**.
2. Tap the widget area under the clock → find **Scriptable** → choose the **wide** (rectangular) or **round** (circular) widget.
3. Tap the Scriptable widget you just added:
   - **Script**: Kettle
   - **Parameter**: your own name, e.g. `Sam` (shows the other person's trip first if you're both travelling)
4. Tap outside, then **Done**.

### Add it to the Home Screen (optional)

1. Touch and hold an empty part of the Home Screen → **Edit** → **Add Widget** → **Scriptable** → **Small** → **Add Widget**.
2. Touch and hold the new widget → **Edit Widget** → **Script**: Kettle, **Parameter**: your name.

### Good to know

- **iOS decides when widgets refresh.** The script asks for an update every 5 minutes while someone is travelling, but iOS may take longer. The window can be a few minutes behind. Opening Scriptable and running the script updates it straight away.
- If there's no signal, the Home Screen widget keeps showing the last answer for up to 30 minutes, marked **offline**. After that it says *Can't reach Kettle*.
- If `/status` is made private (`"statusPublic": false`), the widget says *Kettle needs a token*. It needs a public `/status`.
- The Lock Screen shows widgets in one colour, so late, cancelled and arrived appear as words there (*late*, *Cancelled*, *Arrived 18:52*). The Home Screen widget also colours them: amber, red and green.
