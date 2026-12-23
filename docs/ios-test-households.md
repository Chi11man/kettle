# Testing households on two phones (needs real phones)

The app shows as **Two Sugars** on the Home Screen ("Kettle" is the project and the web app).

Everything here needs real iPhones and TestFlight: Sign in with Apple doesn't work in CI, and invite links need Messages and Safari. Do it with both of you, on two phones, each signed in to their own Apple Account.

## Before you start

1. **The Worker has v2.** Deploy it (`npm run deploy` in this repo), then `scripts/live-v2-test.sh "$KETTLE_URL"`: everything passes, including **unknown signing key → 401** (the Worker can fetch Apple's keys) and the **invite link page**.
2. **Codemagic knows the Worker's address.** `KETTLE_SERVER_URL` is in the `appstore_credentials` group (docs/ios-build.md).
3. **The build has Sign in with Apple.** In the build log's *Report signing capabilities* step, `com.callum.kettle` lists `APPLE_ID_AUTH`, and the app's profile says **Sign in with Apple yes**. Install that build from TestFlight on both phones.

## Checklist

Phone A is whoever starts the household, phone B whoever joins.

**Sign in**
- [ ] A: opening Two Sugars shows three intro screens the first time, then **Sign in with Apple**. Sign in. Apple's sheet asks for your **name only**, not your email (on a first sign-in). You land on **Hi, \<name\>**.
- [ ] If Apple didn't share a name (you've used Sign in with Apple with this app before), a **Your name** screen appears. Enter a name and tap **Continue**.
- [ ] Close Two Sugars fully (swipe it away) and reopen it: you're still signed in.

**Start a household and invite**
- [ ] A: under **Create a household**, keep `Home` and tap **Create household**. After the notifications and Home questions (docs/ios-test-onboarding.md), the screen shows **Home**, with you marked **You**.
- [ ] A: tap **Invite someone**. You get a code like `K7PQ-M2XD` and an expiry time 48 h away. Tap **Share invite** and send it to B in Messages.

**Join with the link**
- [ ] B: install Two Sugars and sign in, so B is on **Hi, \<name\>**.
- [ ] B: in Messages, tap the link. Safari shows the invite page with the code. Tap **Open in Two Sugars**, then allow it to open.
- [ ] B: Two Sugars opens with the code **filled in** under Join with an invite code (which comes first), but **not joined yet**. Tap **Join**. After the same questions, B sees Home with both names.
- [ ] A: pull down to refresh, or switch away and back. B is listed.

**Codes and refusals**
- [ ] A: make another invite. B (already in Home) taps that link: Two Sugars says **You're already in Home** and joins nothing.
- [ ] Re-use the **first** code (on a third Apple Account, or after B leaves): **That invite code isn't valid**. Codes work once.
- [ ] Typing the code works too: lower case, without the dash, or pasting the whole shared message.

**Saved places** (once on each phone)
- [ ] **Saved places → Import from the Kettle web app**. Paste the household token from the web app's setup and tap **Import**. It says **Imported N places**, and the list matches the web app's places with their usual modes.
- [ ] Any place marked **Not found on the map**: tap it and set its address.
- [ ] Import again: no duplicates. A wrong token says **That household token wasn't accepted** and doesn't sign you out.
- [ ] The rest of Saved places: [ios-test-places.md](ios-test-places.md).

**Account**
- [ ] **Change name**: the new name shows on the other phone after a refresh.
- [ ] **Sign out**, then sign in again: you're back in Home.
- [ ] **Airplane mode**, then open Two Sugars: you see what was there, or **Can't reach Two Sugars** with **Try again**. No crash, and you're not signed out.
- [ ] Finally, on a **spare Apple Account** if you have one, rather than yours: **Delete account**, then confirm. Two Sugars returns to Sign in with Apple, and that person disappears from the household on the other phone. Leaving with **Leave Home** works the same way, without deleting the account.

## If something fails

- **Two Sugars can't start / doesn't know its server address**: `KETTLE_SERVER_URL` wasn't set for that build.
- **Sign in with Apple failed, reason wrongAudience**: `appleClientIds` in `config.local.json` doesn't include `com.callum.kettle`. Run `npm run configure` and redeploy.
- **Couldn't check the sign-in with Apple right now** (503): the Worker can't reach Apple's keys. Check `npx wrangler tail`.
- **The link opens Safari but the button does nothing**: Two Sugars isn't installed, or that build predates invite links.
- **The build fails at signing with an entitlement error**: see *Sign in with Apple* in docs/ios-build.md.
