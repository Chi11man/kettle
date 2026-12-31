# Kettle

**"Sam · Home 18:40–18:55."** Tell the people you live with when you'll arrive, once, and let it keep itself up to date.

Whoever is travelling picks a place and taps **Go**. Everyone in the groups they share it with gets a Live Activity on their Lock Screen and in the Dynamic Island: who, where to, and an arrival window that narrows as the journey goes on. Nobody has to open an app to see it, and nobody touches a phone while driving. National Rail trips follow the live train, delays and cancellations included.

It's an iPhone app (it appears on the Home Screen as **Two Sugars**) and a small Cloudflare Worker. This is a personal project for one household, shared so that you can read it or run your own. It isn't on the App Store.

## How it works

```
Traveller's iPhone                      Cloudflare Worker                 Everyone else's iPhone
works out the arrival time    ──────▶   keeps names, times, tokens   ──────▶   Live Activity, by push
(location and Apple Maps)     times     follows live trains             times   (starts and ends by itself)
```

- **Driving, walking, cycling, transit:** the traveller's phone works out the journey time with Apple Maps, and sends a new arrival window only when it changes. It notices the arrival by itself. Once the trip has started, it offers to open directions in Google Maps, Apple Maps or Waze.
- **Trains:** the Worker follows the chosen service every minute. The phone's location isn't used at all, unless you add a last leg home from the station.
- **Watching:** Apple's push service starts, updates and ends the Live Activity. The countdown runs on the phone, so few pushes are needed.
- **Groups:** sign in with Apple, create a group, and invite people with a single-use code. You can be in several, and pick which one sees each trip.

## Privacy

**In the app, coordinates never leave the phone for the Worker, and the Worker stores the minimum it needs.**

| Stays on the phone | Kept by the Worker |
|---|---|
| Where you are | Your display name, and which groups you're in |
| Saved places: addresses and map positions | The current trip: destination *name*, mode, arrival times, which train, and which groups it's shared with |
| The route, the distance left, and the group you last picked for each place, and your groups' names and who you've seen in them | Push tokens, and hashes of sign-in tokens and of your Apple user id |

- Location is used only during a trip, or once if you save a place as "my current location". It stops when the trip ends.
- Journey times and address searches use Apple Maps on the phone, so Apple handles those requests, as it does for the Maps app.
- If you paste a link from Google Maps or Apple Maps, the app reads the clipboard only when you tap Apple's **Paste** button, and reads the link on the phone. A *short* link (`maps.app.goo.gl` or `maps.apple`) doesn't say where it leads, so the phone asks Google or Apple, which tells them it was opened from your internet address. It sends no cookies and loads no page. The place is then looked up with Apple Maps, like a search. Our server never gets the link, and the app doesn't keep it.
- If you choose to open navigation, the destination is passed to the app you picked (Google Maps, Apple Maps or Waze) on the phone, never to our server. That app then handles it under its own privacy policy.
- Trips expire by themselves. There's no trip history, no analytics and no third-party code in the app.
- Only the group you pick sees a trip, and it isn't told about your other groups. People can delete their account from the app, which also disconnects it from their Apple Account.

**The older web app is different.** The first version (`/go`, with OwnTracks) still runs alongside the app until it's retired. It sends the traveller's location to the Worker, which keeps only the latest point of a trip under way and deletes it when the trip ends. The Worker also stores that version's saved places with their coordinates. If you only want the iPhone app, don't set it up.

## Build your own

You'll need:

- a **Cloudflare** account (the free plan should do for a household) and a current Node.js LTS
- a paid **Apple Developer** membership, for push notifications, Sign in with Apple and TestFlight
- a **[Codemagic](https://codemagic.io)** account, which builds the app in the cloud, so you don't need Xcode
- optionally, a **Realtime Trains** API token for train trips (see [Train data](#train-data))
- iPhones on iOS 18 or later

### 1. The Worker

```sh
git clone https://github.com/<you>/kettle.git && cd kettle
npm install
npx wrangler login
npx wrangler kv namespace create KETTLE        # note the id it prints
npx wrangler d1 create kettle-groups           # and this one's database_id
cp config.example.json config.local.json       # then fill it in
```

`config.local.json` is gitignored and holds everything specific to you:

| Setting | What it is |
|---|---|
| `workerName`, `workerUrl` | the Worker's name and its `https://…workers.dev` address |
| `kvNamespaceId`, `groupsDatabaseId` | the ids printed above |
| `appleClientIds` | your app's bundle id, in a list |
| `travellers`, `statusPublic` | used by the older web app only. Keep a placeholder in `travellers`, and set `statusPublic` to `false` |
| `trainReplay` | testing only: plays made-up trains |

Set the secrets. Each command asks for its value, so nothing lands in your shell history:

```sh
npx wrangler secret put APPLE_TEAM_ID
npx wrangler secret put APNS_KEY_P8      # the whole .p8 file of an APNs key
npx wrangler secret put APNS_KEY_ID
npx wrangler secret put APPLE_SIGN_IN_KEY_P8 < /path/to/AuthKey_XXXXXXXXXX.p8  # a Sign in with Apple key, for deleting accounts
npx wrangler secret put APPLE_SIGN_IN_KEY_ID
npx wrangler secret put RTT_TOKEN        # optional: trains
```

Then create the groups database's tables, deploy, and check it:

```sh
npm run groups:schema
npm run deploy
scripts/live-v2-test.sh https://kettle.<your-subdomain>.workers.dev
```

### 2. The app

1. Fork this repo, and replace the bundle ids, App Group and team id with your own. They're in `Kettle/project.yml`, `Kettle/Shared/Config.swift`, `codemagic.yaml` and `test/iosProject.test.ts`.
2. Follow [docs/ios-build.md](docs/ios-build.md): register the ids with Apple, connect Codemagic, and add its signing keys and your Worker's address.
3. Push to `main`. Codemagic tests the app, signs it and uploads it to TestFlight.
4. Install it on each phone, sign in, create a group and invite the others.

To check everything on real phones, there are lists for [getting started](docs/ios-test-onboarding.md), [groups](docs/ios-test-households.md), [places](docs/ios-test-places.md), [trips](docs/ios-test-trips.md), [Live Activities](docs/ios-test-live-activity.md) and [trains](docs/ios-test-trains.md).

The older web app needs a few more secrets (`HOUSEHOLD_TOKEN`, and an Apple Maps key): see [docs/phone-setup.md](docs/phone-setup.md).

## Train data

Live trains come from [Realtime Trains](https://www.realtimetrains.co.uk) through its [API](https://realtimetrains.github.io/api-specification/). Access is free **for personal use only**. If you offer this to the public, you need their commercial licence first, or another source of National Rail data. The licence below covers this code, not the train data. Everything except train trips works without a token.

## Develop

```sh
npm test            # the Worker, and checks on the iOS project's settings
npm run typecheck
npm run dev         # a local Worker; put secrets in .dev.vars (gitignored)
```

The Swift tests run in Codemagic, and also on a Mac without Xcode: see [docs/ios-build.md](docs/ios-build.md). The files in `fixtures/` are shared by both test suites, so the Worker and the app can't drift apart. [docs/households.md](docs/households.md) describes the API, the pushes and what's stored; `CLAUDE.md` has the ground rules.

## Limits

- UK-centred: London time, and National Rail trains (direct services only).
- Up to 10 people in a group, and 5 groups for a person.
- iPhone only.

## Licence

[MIT](LICENSE)
