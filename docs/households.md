# Groups (v2 API)

The v2 API is for the native iOS app (`NATIVE_APP_SPEC.md`): **Sign in with Apple**, a **per-person token** for each device, and **groups** (called households until 28 Dec 2026) that people join with an invite code. A trip reaches only the groups its traveller picks. The v1 endpoints (`/trip`, `/status`, `/owntracks`, `/places`, `/go`…) are unchanged and keep working with the household token until the native app replaces them.

## How it works

- **Sign in with Apple.** The app sends Apple's identity token and a nonce to `POST /v2/auth/apple`. The Worker checks the token itself:
  - the RS256 signature, against Apple's published keys (`https://appleid.apple.com/auth/keys`, cached and refreshed when Apple rotates them)
  - the issuer, `https://appleid.apple.com`
  - the audience, one of `appleClientIds` in `config.local.json` (the app's bundle id)
  - the expiry
  - the nonce: the app puts `SHA-256(hex)` of a random nonce in the Apple request, then sends the raw nonce to the Worker. Each nonce works once, so a captured token can't be replayed.
- **Per-person tokens.** Sign-in returns a session token, `kt2_…`, kept in the app's Keychain and sent as `Authorization: Bearer kt2_…`. One per device, up to 10 per person. Signing out ends that device's session only.
- **Groups.** Someone creates one and invites people with a single-use code like `K7PQ-M2XD` (valid 48 h, or until whoever made it leaves, or anyone is removed from the group; they or the group's creator can cancel it). A person can be in 5 groups, and a group holds 10 people. One of a person's groups is their main one, which only they see. Any member can rename a group.
- **Who sees a trip.** One trip per person, shared with the groups picked at the start and no others. The app picks one; the Worker accepts up to 5. Someone sees it only if they and the traveller are both in one of those groups **now**, and they were already in it when the trip started: the trip keeps the latest `memberships.seq` of its groups at the start (`audience`), and joining, or rejoining, gives a later one. So the audience can shrink but never grow. (A trip from before this was kept goes by the groups alone.) That's looked up in the groups database before every push, every trip list and every Live Activity registration, so leaving takes effect at the next one. Someone in two of the groups gets one Live Activity, one set of alerts and one "Sent to" line.
- **What watchers don't learn.** Nothing they're sent mentions groups: not which ones the traveller is in or picked, nor who else is in them. If a trip isn't for someone, every answer they get is the same as if there were no trip.
- **Group ids in requests** count only if the caller is in that group. Anything else is refused whole, never partly applied. Only a trip's start names groups, so an update can't change who sees it.
- **Removing someone.** Only a group's creator can (`isCreator`, which only they are told). It does what leaving does, for that group only, and every unused invite code for it stops working, whoever made it. If it was their main group, the one they've been in longest takes its place until they choose.
- **Leaving, or being removed, during a trip** stops sharing it with that group and takes it off those phones at once. It carries on for any other groups picked; if there are none, it ends. Rejoining doesn't bring it back.
- **Trips.** The phone works out the ETA with MapKit and sends only times (`etaEarly`, `etaLate`), never places or coordinates. The people it's shared with see it in `GET /v2/trips`.
- **Live Activities.** When someone sets off, the Worker starts a Live Activity on the phones of the people it's shared with, by APNs push-to-start, updates it when the window changes, and ends it on arrival (it stays 5 minutes) or cancel (it goes at once). See *Live Activity pushes* below.
- **Privacy.** The groups database holds each group's name and creator, who is in it and in what order they joined (so that a group whose creator leaves can pass to its longest-standing member, and a trip isn't shown to later joiners), each person's main group, open invites, and the trip ids described next. People appear there as ids, never names. KV stores no Apple user id (only its SHA-256), no session tokens (only their SHA-256), no email and no coordinates. It does keep each phone's APNs tokens, under its owner, so it can push to them. `POST /v2/me/delete` deletes the account, its memberships, its sessions, its push tokens and its trip.

## Endpoints

All JSON. Times are Unix seconds. Every route except sign-in needs `Authorization: Bearer kt2_…`.

| Method and path | Body | Answer |
|---|---|---|
| `POST /v2/auth/apple` | `{ identityToken, nonce, displayName? }` (`displayName` is required the first time) | as `GET /v2/me`, with `token` · 401 `{ error, reason }` · 429 |
| `POST /v2/auth/signout` | | `{ ok }` |
| `GET /v2/me` | | `{ user: { id, displayName }, groups: [{ id, name, isMain, isCreator, members: [{ id, displayName }] }], household }` (`household` is for old app builds: see below) |
| `POST /v2/me` | `{ displayName }` | as `GET /v2/me` |
| `POST /v2/me/delete` | `{ authorizationCode? }` | `{ ok, appleDisconnected }`: leaves every group and deletes the account (Deleting an account, below) |
| `POST /v2/groups` | `{ name }` | as `GET /v2/me` · 409 if already in 5 |
| `POST /v2/groups/rename` | `{ groupId, name }` | as `GET /v2/me` · 403 if not in that group (the same for every `groupId`) |
| `POST /v2/groups/invites` | `{ groupId }` | `{ code, expiresAt }` · 409 if it's full |
| `GET /v2/groups/invites?groupId=…` | | `{ invites: [{ code, createdBy, expiresAt }] }`: the unused codes the caller can cancel (their own, or all of them for the group's creator) |
| `POST /v2/groups/invites/cancel` | `{ groupId, code }` | `{ ok }` · 404 if there's no such code, or it isn't theirs to cancel (the same answer) |
| `POST /v2/groups/join` | `{ code }` (case, spaces and dashes don't matter) | as `GET /v2/me` · 404 invalid or expired · 409 already in it, it's full, or already in 5 · 429 |
| `POST /v2/groups/leave` | `{ groupId, newMainId? }`: `newMainId` is needed when leaving the main group with more than one other left | as `GET /v2/me` (an empty group is deleted) |
| `POST /v2/groups/remove` | `{ groupId, personId }`: only the group's creator can | as `GET /v2/me` · 403 for anyone else, or if `personId` isn't in it (the same answer) |
| `POST /v2/groups/main` | `{ groupId }` | as `GET /v2/me` |
| `POST /v2/groups/trip` | `{ destinationName, mode, etaEarly, etaLate, statusText?, start: true, groupIds }` to start, or with `leftAt` instead of `start` and `groupIds` to update that trip | `{ trip }`, with `trip.groupIds` and `trip.watchers`, and `trip.sentTo` (as in `GET /v2/trips`) in the answer to a start · 403 if any of the groups isn't the caller's · 410 if the trip being updated is over |
| `POST /v2/groups/trip` (a train) | `{ destinationName, mode: "train", train: { serviceId, runDate, fromCrs, toCrs }, lastLegSeconds?, start: true, groupIds }` | `{ trip }`: the Worker follows the train from here · 404 / 409 with the reason if it can't |
| `GET /v2/trains/stations` | | `{ stations: [{ crs, name }] }` (kept 7 days) |
| `GET /v2/trains/departures?from=XXX` | | `{ departures: [{ serviceId, runDate, destination, scheduled, expected, platform, cancelled, statusText }] }` |
| `GET /v2/trains/calls?serviceId=…&runDate=…&from=XXX` | | `{ calls: [{ crs, name, scheduled, expected, platform, cancelled }] }`: the stops after `from` |
| `POST /v2/debug/replay` | `{ scenario }`: `on-time`, `delayed`, `platform-change`, `cancelled`, `part-cancelled` or `overdue` | `{ trip }`: a made-up train as your trip · 404 unless `trainReplay` is on |
| `POST /v2/trip/extend` | `{ leftAt, until }` | `{ ok }`: the trip stays open until then, up to its cap · 410 if it's over |
| `POST /v2/trip/cancel` | `{ leftAt }` | `{ ok }` (shown as cancelled for 10 min). Does nothing if that trip isn't the one under way |
| `POST /v2/trip/arrived` | `{ leftAt }` | `{ ok }` (shown as arrived for 10 min) · 404 if that trip isn't the one under way |
| `GET /join/<code>` | (public, no token) | the invite link's page: the code and an **Open in Road Home** button (`<bundle id>://join?code=…`). It never looks the code up. |
| `POST /v2/push/register` | `{ deviceId, env, kind: "start", token }` (`token: null`: Live Activities are off on this phone) or `{ deviceId, env, kind: "activity", token, travellerId, leftAt }` | `{ ok }` · 403 if `travellerId` isn't someone you share a group with |
| `POST /v2/push/unregister` | `{ deviceId }` | `{ ok }`: this phone gets no more Live Activities (the app calls it on sign-out) |
| `POST /v2/push/test` | `{}` | `{ sent, results: [{ device, token: "…abcd", env, status, reason?, apnsId? }] }`: a test push-to-start (travellerId `test`) to the caller's **own** phones; 503 naming the missing settings if APNs isn't configured |
| `GET /v2/trips` | | `{ now, trips: [{ travellerId, traveller, destinationName, mode, leftAt, etaEarly, etaLate, window, leftText, status, statusText, updatedAt, mine, groupIds?, watchers?, sentTo? }] }`. `groupIds`, `watchers` (the ids of the people it's for) and `sentTo` are only on your own trip. `sentTo` is `[{ id, sent, reason? }]`, reason `noDevice`, `off`, `refused` or `unavailable` |

A new account without a name gets `400 { reason: "nameNeeded" }`; the app asks for a name and resends the same identity token and nonce (the nonce isn't used up by that answer).

`status` is `enRoute`, `late` (past `etaLate`), `arrived` or `cancelled`. Arrived and cancelled trips show for 10 min; a trip nobody ended shows as cancelled, "Trip ended", for 10 min after its hard end. The phone sends a trip when its window changes or, if nothing has been accepted for 10 minutes and its location still works, with the same window again: "still here". That moves `updatedAt`, the last sign of life, and nobody is sent anything.

**Only Go starts a trip.** The app sends `start: true` once, and every update names the trip by its `leftAt`. An update for a trip that has arrived, ended or expired gets 410 and the phone drops the trip, so a phone still following an old trip can't bring it back. (If the trip is under 5 minutes old and KV hasn't shown it yet, the answer is 503 and the phone tries again.) A request with neither field gets 410 "Please update the app": that path is how the ghost trip got in.

**A trip that's over stays over.** Ending one (arrived, cancelled, expired, replaced by a new one, its last group left, the account deleted) first marks it in D1: `ended_trips` holds the trip's random id (`id` in the trip record, made at Go and told to nobody), and that trip is over whatever KV says. The phone names a trip by `leftAt`; the Worker finds the id in the trip's record, then asks D1. With no record there's no id to ask about, so an update never makes a trip: only a start does. A start also ends the trip before it, found through `v2:latest-trip:…` in case KV hasn't shown its record there yet. The mark is checked on every read of a trip, before and after every save of one under way, before every push, and by the cron. After a save the groups are checked again too, and after the pushes once more, so someone who leaves, is removed or deletes their account while a request is under way is left with nothing that won't be ended. It's kept until about the trip's cap (12 hours at most, rounded up to the hour), after which the clock alone refuses it.

**If D1 can't be reached**, an update, extension, arrival or cancel gets a 503, never a 410, and nobody is sent anything. An update that was already saved is put back as it was, so that trying again sends it. (`src/v2/ledger.ts`; the overlaps are in `test/v2overlap.test.ts`.)

**Hard end** (`expiryTime` in `src/tripMath.ts`, `TripMath.expiry` in the app, both held to `fixtures/trip-math.json`): 45 min after `etaLate`, but never past a safety cap: twice the first journey time plus an hour, at least 4 h and at most 12 h after the start (always 12 h for a train). The first journey time is from the start to the middle of the first window; the cap is fixed then. **Yes, still going** (on the "Still heading to …?" notification, and on the traveller's Live Activity while that question is open) keeps the trip open for the journey time left plus 45 minutes, up to the cap. The window doesn't change, so the others see nothing new. The question comes back when the traveller should have arrived. The cron then sends the others one silent `end`, "Trip ended".

**Who was sent it.** The Worker sends the start pushes before it answers a start, and the answer says, per watcher, `sent` (Apple answered 200 for at least one of their phones) or why not. If Apple takes over 12 seconds, the answer leaves `sentTo` out and the sending carries on. Each watcher's status is also saved, in `v2:sent:<traveller>:<watcher>`, for `GET /v2/trips`; it's shown only to the traveller and deleted when the trip ends. KV can be a minute behind, so a start writes these without reading them first, and a missing status means "not known yet": the app says "Sending…" and looks again for 30 seconds. Someone with no status and no registered phone is reported as `noDevice` at once, without saving it. The app keeps the answer to Go, and a later read never takes back a "sent". `sent` says nothing about whether anyone saw it. Each save is logged as `sent status saved: <watcher id> <result>`.

Sign-in attempts are limited to 10 a minute per IP, and invite-code attempts to 10 a minute per person (the `AUTH_LIMITER` binding).

### Deleting an account

The app has the person confirm on Apple's own screen, and sends the one-time code that gives (`authorizationCode`, good for five minutes). The Worker deletes all our data first, then exchanges the code with Apple for a token and revokes that token at once (`src/v2/appleAccount.ts`). **No Apple code or token is ever stored or logged.**

- Cancelling Apple's screen deletes nothing.
- Our data goes whatever Apple says. If Apple can't be reached or refuses, the key isn't set, or an older build sent no code, the answer is `appleDisconnected: false`, and the app shows how to remove it by hand: Settings → your name → **Sign in with Apple** → Road Home (it may be listed as Two Sugars) → **Delete**.
- If Apple's screen itself fails, the app offers to delete anyway, with those same steps.
- If the code turns out to belong to another Apple Account, nothing is revoked.

### Modes

`mode` is `drive`, `walk`, `cycle`, `transit` or `train`. Anything else is refused with 400 and "mode must be one of …", before anything is stored or sent; the app looks for those words, to say that the Worker needs an update. v1's routes have no `cycle`.

**Before adding a mode, every phone needs a build that has it, or one from after cycling was added** (those show an unknown mode as "travelling"). Builds up to `7285dfc` can't read a trip or push with a mode they don't know. Both phones have had a later one since 1 Jan 2027, when the Worker began to accept `cycle`.

### Old app builds

App builds from before groups use `POST /v2/households`, `/invites`, `/join` and `/leave`, and `POST /v2/trip`. Those still work, but only for the person's **original household**: the one they were in when the groups database was set up, or made or joined with an old build. A trip from an old build goes to that household and nobody else; if the person has left it, the trip is refused. This, and the `original_group_id` column, go once every phone is updated.

## Groups database

A Cloudflare **D1** database, `kettle-groups`, bound as `GROUPS`. The tables and limits are in `migrations/`, the code in `src/v2/groups.ts` and, for which trips are under way or over, `src/v2/ledger.ts`. Trips, tokens and sessions stay in KV. Four times an hour the cron deletes what has expired: invites, and both kinds of trip row.
- **Nothing in it links a person to a trip or its times.** D1 can be restored to any minute of the last 30 days (7 on the free plan), so what it held outlives the trip. `under_way` and `ended_trips` hold a random trip id and an expiry rounded up to the hour, and nothing else. Whose trip an id is, is only in KV (`v2:trip-owner:…`, `v2:latest-trip:…` and the trip itself), deleted when the trip ends or expiring with it. Deleting an account leaves an id there that leads nowhere. What a recovery copy can still show, by comparing one minute with the next, is that *some* trip began or ended around then, not whose.

- **D1 rather than KV**, because KV can be a minute out of date, and two changes to one record at once can lose one of them. Leave **read replication off** (it's off unless you turn it on): then every read sees the last change.
- Each create, join, leave and change of main group is one transaction: all of it happens, or none. The limits of 5 and 10 are enforced inside it.
- **If the database can't be reached, nothing is shared:** no push goes out and `GET /v2/trips` answers 503. No trip is ended and nobody is taken to have left. The phone's next update, or the cron's next minute, tries again.

### Setting it up, and moving existing households over

Do this **before** deploying a Worker that has groups, while nobody is travelling. From the first `groups:move` until the deploy, nobody should join or leave a household.

```sh
npx wrangler d1 create kettle-groups --location weur --update-config false
```
Prints a `database_id`. Put it in `config.local.json` (gitignored) as `"groupsDatabaseId": "…"`. **Check:** `npx wrangler d1 list` shows `kettle-groups`.

```sh
npm run groups:schema
```
Creates the tables; answer yes. **Check:** every file in `migrations/` is listed with a ✅. Running it again says there are no migrations to apply. **Run it before deploying whenever `migrations/` has something new:** without its tables the Worker refuses every trip. The Worker that's already running isn't affected.

```sh
npm run groups:move -- --check
npm run groups:move
```
The first only counts: check that the number of people and households is what you expect. The second copies them, so each household becomes its members' first and main group. It reads KV and never writes to it. **Check:** it ends with `Everyone is in the groups database`. Running it again says `Still to move: 0`, and never changes anyone already moved, whatever they've done since. (New setups have nobody to move, and can skip it.)

```sh
npm run deploy
scripts/live-v2-test.sh "$KETTLE_URL"
npm run groups:move -- --check
```
**Check:** all the live tests pass, and still to move is 0. Then open the app on each phone: the same household, the same people, no new sign-in. If someone had been missed, they'd see "Can't check your groups right now", and `npm run groups:move` fixes it.

**Undo:** `npx wrangler rollback` puts the previous Worker back. It uses the old KV records, which are as they were on the day of the move, so any groups made since don't exist for it, and it can't see trips started since. Phones need the previous TestFlight build. Nobody should join or leave while it's undone. Deploying again picks up the groups database where it was.

## Trains

`src/v2/trains.ts` (endpoints), `trainParse.ts` (reads Realtime Trains), `trainRide.ts` (window and wording), `tripCron.ts` (follows them).

- **Every minute**, the cron asks Realtime Trains about each train being followed: **one request per service**, however many people are on it or watching. At most 10 services a minute (600 an hour, of the 750 allowed); above that they take turns. A 429 stops all requests until its `Retry-After` has passed (remembered in KV). Station boards are cached for 60 s, and each person is limited to 15 look-ups a minute (`TRAIN_LIMITER`).
- **Window:** from the expected arrival to a margin after it: 2 minutes plus a fifth of the delay, at most 10 minutes. A final leg (`lastLegSeconds`) moves both ends. This maths is only in the Worker, so it isn't in `fixtures/trip-math.json`.
- **Status line:** `On time` or `5 min late`, then the **arrival** platform when it's known (`5 min late · Platform 3`). Amber from 3 minutes late. A new platform, or turning late, is a high-priority push; a minute's drift is a routine one.
- **Endings:** the train's actual arrival (or 10 minutes after it was expected, if no arrival is ever reported). With a final leg, the trip carries on as `Train in at …` until the phone arrives. `Cancelled`, `Train now ends at …` or `Not stopping at …` ends the trip, with an alert and the default sound on the others' phones. The message stays on the Lock Screen for 5 minutes, or until the traveller sets off again.
- **Storage:** the cron writes the live train beside the trip (`v2:train:…`), never into it, so a poll can't undo a cancel.
- **Replay** (testing): `"trainReplay": true` in `config.local.json`, then deploy. It plays `fixtures/rtt/*.json` through a real trip, 6 times faster than the clock. It's off by default, and makes no Realtime Trains requests.

**Licence:** Realtime Trains data is free for **personal use only**. Any public release needs their commercial licence first (or another feed, such as National Rail's).

## Live Activity pushes

`src/v2/push.ts` and `src/v2/apns.ts`. Each phone registers, under the signed-in person: its **push-to-start token** (`kind: "start"`), and each running Live Activity's own **token** (`kind: "activity"`, with whose trip it shows and that trip's `leftAt`). `deviceId` is a random id the app makes on first launch; `env` is `production` for TestFlight and App Store builds, `development` for builds from Xcode, and picks the APNs host.

On every trip change (a start or update, `/cancel`, `/arrived`, or leaving a group mid-trip), for each person it's shared with, for each of their phones:

| Trip | That phone has… | Push |
|---|---|---|
| en route | no activity for this trip yet | `start` to the push-to-start token, with an alert ("Sam's heading home", the window). Once per trip. |
| en route | the activity's token | `update` if the window moved by a minute or the status or destination changed (otherwise nothing); priority 5, or 10 for a move of 5 min or more or a new status or destination |
| en route | an activity started, token not yet reported | nothing yet: when the phone reports the token, the Worker sends the missed `update` (or `end`, if the trip finished meanwhile) |
| arrived / cancelled | the activity's token | `end`, dismissed after 5 min (arrived) or at once (cancelled by the traveller). When the train itself was cancelled or cut short: an alert with sound, and dismissed after 5 min |
| any | an activity for this traveller's *earlier* trip | `end` it at once first |
| no longer shared with them (someone left the group, or a new trip has other groups) | an activity for it | `end` at once, saying nothing about any new trip |

**A phone that registers during a trip** is sent its start straight away, with the usual alert, if its owner can see the trip (so not someone who joined after Go). Only that phone is: their others are left alone. It happens only when the start token is new to the Worker, and not if that phone has already been sent the trip, so registering again does nothing. If the database can't be reached, the phone gets it at the next change of window instead. The traveller's "Sent to" line follows.

Every push carries `stale-date` = the middle of the window, where the ring's countdown ends: iOS redraws the activity then, which turns the ring's countdown into "Now" without a push. (It can redraw itself only once, so past the window's end it turns amber, "Running late", at the next push or redraw rather than by itself. The cron sends that push for every kind of trip: one `update` at priority 5 when the window has passed with no arrival, not repeated unless the window changes and that one passes too.) For this the Worker keeps two small things, which expire: `under_way` in D1, the ids of trips under way (id and expiry; a row each, so two people setting off together can't lose one), and the window end already announced (for a train, `lateToldFor` in its live data; for the rest, `v2:late:…`). A trip that ended early carries a `headline` (`Trip cancelled`, `Train cancelled`, `Train changed`, `Trip ended`) shown in place of the window, with `Trip ended` as the status. Recipients come from the groups database only, checked just before sending: never the traveller, never anyone outside the trip's groups. Apple's "token gone" answers (410, `BadDeviceToken`, `DeviceTokenNotForTopic`) delete that token. An `end` that can't reach Apple is tried once more. Every push is logged with the phone's random id, its status, Apple's reason and `apns-id`, and nothing of the token. Failures never fail the traveller's request. The Worker's "started" mark and the phone's token are separate KV keys, so neither write can erase the other. The content state's shape is pinned by `fixtures/live-activity.json`, which the Swift tests decode.

Secrets: `APNS_KEY_P8` (the whole `.p8`) and `APNS_KEY_ID`, from an APNs key (developer.apple.com → Keys, with Apple Push Notifications service). The team id is the existing `APPLE_TEAM_ID`; the topic is the first `appleClientIds` bundle id. Without them, trips work and no pushes are sent.

`APPLE_SIGN_IN_KEY_P8` and `APPLE_SIGN_IN_KEY_ID`, from a **separate** key with Sign in with Apple (`docs/ios-build.md` → One-time setup), are used only when an account is deleted. Without them, accounts are still deleted, and people are told to remove the app from their Apple Account themselves.

## Configuration

`config.local.json` → `"appleClientIds": ["<the app's bundle id>"]`. `npm run configure` turns it into the `APPLE_CLIENT_IDS` var. With an empty list, sign-in answers 503 and the rest of v2 is unreachable (no one can get a token).

## Logs

Our own lines hold random ids, status codes and result words: no names, places, times, links, bodies or any part of a token, and an error is logged by its kind, never its message (`test/v2logs.test.ts`). The train code's lines are still to be cleaned up.

**Workers Logs is off** (`wrangler.template.toml`), so Cloudflare keeps no logs of ours. It's on by default for new Workers, and its own line for each request holds the full address, which can include an invite code. `npx wrangler tail` shows logs live, with those addresses, and keeps nothing: don't paste its request lines anywhere. To check: Cloudflare dashboard → **Workers & Pages** → the Worker → **Settings** → **Observability**.

## Live tests

On phones: [docs/ios-test-households.md](ios-test-households.md).

A real sign-in needs an identity token from the iOS app, so these check everything up to that point. They create nothing.

```sh
scripts/live-v2-test.sh "$KETTLE_URL"
```

It checks:

- v1 `/status` still answers, and refuses a request without a token (401)
- v2 refuses missing and made-up tokens (401)
- a junk Apple token gets 401 `malformed`
- a well-formed token naming a key Apple doesn't have gets 401 `unknownKey`. That proves the Worker can fetch Apple's keys; a 503 means it couldn't.
- sign-in is rate-limited (a flood of attempts eventually gets a 429; Cloudflare's limiter is approximate)
- the invite link page answers, with an Open in Road Home button for the code, and refuses non-codes

The same by hand:

```sh
curl -s "$KETTLE_URL/v2/me"                                                       # {"error":"Unauthorised"} (401)
curl -s -X POST "$KETTLE_URL/v2/auth/apple" -H 'content-type: application/json' \
  --data '{"identityToken":"junk","nonce":"0123456789abcdef0123"}'                # {"error":"Sign in with Apple failed","reason":"malformed"}
curl -s "$KETTLE_URL/status"                                                      # v1: {"error":"Unauthorised"} (401)
```

Once the app can sign in, the full flow is: sign in on each phone → the first person creates the group → **Invite** → the other enters the code → a trip on one phone appears in `GET /v2/trips` on the other.

## Moving from v1 to households

What v1 holds in KV:

| Key | What | Moves to |
|---|---|---|
| `trip:<traveller>` | trips under way (expire within hours), with the destination's coordinates and the latest location | nothing: trips are short-lived, so there's a cut-over, not a copy |
| `places` | saved places: name, address, usual mode, station, last leg, and coordinates | each phone, imported by the app (v2: coordinates stay on the phone) |

The plan, in order:

1. **Deploy v2 alongside v1.** Nothing changes for the web app, OwnTracks or the widgets. v2 sits unused until the app signs in.
2. **Make the household.** When the app has Sign in with Apple, the first person signs in and creates the household (e.g. "Home"), taps **Invite**, and the other person joins with the code.
3. **Import saved places on each phone.** A one-off **Import from the Kettle web app** step in the app. The person pastes the household token; the app calls v1 `GET /places` once, which returns names, addresses, modes, stations and last legs but never coordinates. The app then finds each address on the phone with MapKit and saves the places in the phone's own storage. The token isn't kept afterwards. Run it on each phone.
4. **Cut over trips.** v1 and v2 trips are separate: a trip shows only to whoever uses the same version. Switch both phones to the app together, at a moment when nobody's travelling (`GET /status` shows `"trips": []`). From then on, start trips only in the app.
5. **Retire v1** after a week or so of the app working:
   - remove the Kettle web app from the Home Screens; delete OwnTracks (retired in v2) and any Scriptable widget (the Live Activity replaces it)
   - set `"statusPublic": false` ([v1.md](v1.md) → Who can read `/status`) and redeploy
   - remove the v1 routes and the `TRAVELLERS` setting; delete the KV keys `places` and any `trip:*`; delete the `HOUSEHOLD_TOKEN` secret

If the overlap in step 4 has to last longer, a small bridge could be added then: a one-time claim that links each v1 traveller id to a household member, so `GET /v2/trips` also shows v1 trips. It isn't built, because a same-day cut-over doesn't need it.

## The app side

`Kettle/App` and `Kettle/Core` (docs/ios-build.md):

- **Sign in with Apple** asks for the name only. The app makes a random nonce, gives Apple its SHA-256 and the Worker the raw nonce. The `kt2_…` token goes in the Keychain (after first unlock, this device only, not in backups).
- **Getting started** (`Kettle/Core/Onboarding.swift` decides which screen comes next): three intro screens → sign in → create a group or join one → notifications → Home → the main screen, with a one-line tip until the first trip. The next screen depends on how things are, not on the one before, so closing the app half-way or arriving by an invite link is fine. Notifications and Home can be skipped with **Not now**, and are offered once: the main screen then has a row to turn notifications on, and Saved places has Home. iOS is asked about notifications only from that screen or row, and about location only when a trip starts (or for "my current location" when saving a place). Someone who refuses location is told why it's needed, with a button to Settings. What's been shown is kept on the phone. On-phone tests: [ios-test-onboarding.md](ios-test-onboarding.md).
- **In no group yet**: create one, or join with a code or a pasted link or message. **In a group**: the main screen lists the groups; each opens to its members, **Invite someone** (code, expiry, Share), its name, **Make this my main group** and **Leave**. **Create or join a group** adds another. **Account**: change name, sign out, delete account.
- **Sharing** (`Kettle/Core/Sharing.swift`): the New trip screen shows **Sharing with: …** beside **Go**. A trip is shared with one group: tapping another replaces it. It starts with the group last picked for that saved place, or the main group if none ever was (always, for a searched address or a train with no last leg). If the person has left that group, nothing takes its place, and **Go** stays off until they pick. A place that remembers several, from the first build with groups, forgets them and uses the main group. The choices are in `sharing.json` on the phone, and sent nowhere.
- **Removing someone** (`Kettle/Core/RemovedGroups.swift`): a group's creator has a **Remove** button beside each person, and it asks first. The other person's app says **You're no longer in …** next time it's open, asks for a new main group if that was the main one, or offers to create or join a group if it was the only one. To notice, the phone keeps the groups it last showed (names, and members' ids), in `groups.json`, sent nowhere and deleted on sign-out.
- **Someone joining**: the main screen says **… joined …** until it's dismissed, in one message if there are several. It comes from the same file, so nobody who was there first is named, and there's no notification.
- **Unused invites** are listed in the group's screen, each with **Cancel**, for whoever made them and for the group's creator.
- **Invite links** go to the Worker's `/join/<code>` page; its button opens the app (custom URL scheme = bundle id), which fills in the code. Joining always takes a tap on **Join**, so a link alone can't put anyone in a group. Universal Links (opening the app straight from the link) need an Associated Domains capability and a domain of our own: later.
- **Saved places** live in a file on the phone and nowhere else: name, emoji, address, usual mode and the point on the map. Home is pinned to the top and can't be deleted; the rest can be reordered, and a swipe deletes with **Undo**. Addresses come from Apple Maps search or the phone's current location (one fix, asked for then), and a small map confirms the pin. The Worker gets a place's name when a trip starts, nothing else. Places from earlier versions carry over: one called "Home" becomes Home, and the old file is kept beside the new one as `places.backup.json`. **Import from the Kettle web app** does migration step 3 below. On-phone tests: [ios-test-places.md](ios-test-places.md).
- **Trips** (M3): **Go somewhere** → a saved place or **Search for an address** (Apple Maps) → Drive, Walk, Cycle or Transit → **Go**. For a place that isn't saved, **They'll see:** beside **Go** holds the name the others get, and only that is sent. It starts as the business, street or area, never with a house number or postcode, or "Destination" if Apple Maps gives nothing suitable, and the traveller can change it (`Kettle/Core/SharedName.swift`). The phone takes a location fix (only during the trip, "While Using", about 100 m accuracy, finer within 1 km of the destination), asks MapKit for the journey time, and sends the Worker the destination's name, the mode, the window and the chosen group's id. It recalculates at least every 2 minutes, moving or not, and sends only when the window's minutes change. After standing still for 5 minutes within 300 m of the destination, or 30 minutes anywhere, the window stops sliding, so a missed arrival can run late and end. At the late end of the window the traveller's phone asks **Still heading to …? Tap to end the trip.** Each recalculation and send is a line in **Testing → Trip log**, kept on the phone: times only, no places. Arrival is automatic only when all of these hold: within the mode's radius (walk 40 m, cycle 50 m, drive 80 m, transit 60 m), on fixes accurate to 25 m, two in a row or 30 s there, and MapKit saying under a minute of the journey is left (so a street behind the destination doesn't count). Location takes every fix at best accuracy only within twice that radius. **I've arrived** is the manual override. The others' trips show under **On the way**, refreshed every 30 s while the app is open. On-phone tests: [ios-test-trips.md](ios-test-trips.md).
- **Navigation** (M6): once the Worker has accepted a new trip, the app asks **Open in Google Maps?** (**Open** or **Not now**), naming the app chosen under **Navigate with** (Google Maps unless changed; Apple Maps if that isn't installed). **Don't open navigation** skips the question. The trip keeps a **Navigate** button either way. Waze only drives, so walks, rides and transit open in Apple Maps. Trains don't ask, but with a last leg the trip has a **Navigate home** button. The destination's coordinates go from Road Home to that app on the phone; the Worker gets nothing new. If the app doesn't open, the trip carries on and says so. The links are in `Kettle/Core/Navigation.swift`.
- **Ending a trip with no connection:** **I've arrived** and **End trip** are kept with the trip on the phone, and sent again every 15 seconds while the app is running, or when it's next opened. Each names its trip, so the Worker never ends a different one. Before a retry the app also checks `GET /v2/trips`: if that trip has ended, or a newer one has replaced it, the tap is dropped. It's dropped at the trip's hard end too (`Kettle/Core/SavedFinish.swift`).
- **Trains** (M5): **Go somewhere** → **Train** → station → train → where to get off → **Go**. Without a final leg the trip follows the train alone and location is never used. With **Then walk or drive home**, it adds a fixed buffer (10 minutes, changed under **Trains**), and location runs at its coarsest (about 1 km) until the train is due in, then as for other trips, to notice arriving home. It has to run from the start because iOS doesn't let an app with "While Using" permission turn it on in the background. On-phone tests: [ios-test-trains.md](ios-test-trains.md).
- **Live Activity** (M4): the others' trips appear on the Lock Screen and in the Dynamic Island without opening the app: a ring that fills from departure to the middle of the window (the minutes left inside it), name · destination, the window and the status, on deep teal with a mint ring and bar, amber when late. Compact Dynamic Island: ring + `18:40–55`; minimal: ring; expanded: name · destination, the big window, the road bar. A small layout for the Apple Watch Smart Stack. The app sends its tokens at launch (also when iOS wakes it in the background for a new activity), unregisters on sign-out (tried again until the Worker accepts it), and ends any activity whose trip has finished when it next loads trips (in case an end push was missed). Two-phone tests: [ios-test-live-activity.md](ios-test-live-activity.md).

## Known limits

- **Apple gets one chance.** An account's data is gone before Apple is asked, so if Apple can't be reached there's nothing to try again with: the person has to remove the app from their Apple Account settings.

- Workers KV is eventually consistent, so another phone can take up to about a minute to see a trip in its list. Who may see it isn't affected: that's in D1.
- Trains: direct services only, no changes.
