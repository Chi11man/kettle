# Testing groups on two phones (needs real phones)

The app shows as **Road Home** on the Home Screen ("Kettle" is the project and the web app).

Everything here needs real iPhones and TestFlight: Sign in with Apple doesn't work in CI, and invite links need Messages and Safari. Do it with both of you, on two phones, each signed in to their own Apple Account.

## Before you start

1. **The Worker has v2.** Deploy it (`npm run deploy` in this repo), then `scripts/live-v2-test.sh "$KETTLE_URL"`: everything passes, including **unknown signing key → 401** (the Worker can fetch Apple's keys) and the **invite link page**.
2. **Codemagic knows the Worker's address.** `KETTLE_SERVER_URL` is in the `appstore_credentials` group (docs/ios-build.md).
3. **The build has Sign in with Apple.** In the build log's *Report signing capabilities* step, `com.callum.kettle` lists `APPLE_ID_AUTH`, and the app's profile says **Sign in with Apple yes**. Install that build from TestFlight on both phones.

## Checklist

Phone A is whoever starts the group, phone B whoever joins.

**Sign in**
- [ ] A: opening Road Home shows three intro screens the first time, then **Sign in with Apple**. Sign in. Apple's sheet asks for your **name only**, not your email (on a first sign-in). You land on **Hi, \<name\>**.
- [ ] If Apple didn't share a name (you've used Sign in with Apple with this app before), a **Your name** screen appears. Enter a name and tap **Continue**.
- [ ] Close Road Home fully (swipe it away) and reopen it: you're still signed in.

**Start a group and invite**
- [ ] A: under **Create a group**, keep `Home` and tap **Create group**. After the notifications and Home questions (docs/ios-test-onboarding.md), the main screen lists **Home** under Groups, marked **Main**. Open it: you're there, marked **You**.
- [ ] A: in **Home**, tap **Invite someone**. You get a code like `K7PQ-M2XD` and an expiry time 48 h away. Tap **Share invite** and send it to B in Messages.

**Join with the link**
- [ ] B: install Road Home and sign in, so B is on **Hi, \<name\>**.
- [ ] B: in Messages, tap the link. Safari shows the invite page with the code. Tap **Open in Road Home**, then allow it to open.
- [ ] B: Road Home opens with the code **filled in** under Join with an invite code (which comes first), but **not joined yet**. Tap **Join**. After the same questions, B has Home, with both names.
- [ ] A: pull down to refresh, or switch away and back. B is listed.

**Codes and refusals**
- [ ] A: make another invite. B (already in Home) taps that link and then **Join**: **You're already in that group**.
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
- [ ] **Airplane mode**, then open Road Home: you see what was there, or **Can't reach Road Home** with **Try again**. No crash, and you're not signed out.
- [ ] Finally, on a **spare Apple Account** if you have one, rather than yours, with `APPLE_SIGN_IN_KEY_P8` and `APPLE_SIGN_IN_KEY_ID` set on the Worker:
  - [ ] **Delete account**, confirm, then **cancel** Apple's screen: nothing is deleted, and there's no error.
  - [ ] **Delete account** again, and confirm with Apple this time. Road Home returns to Sign in with Apple and says the account is deleted and disconnected. That person disappears from every group on the other phone.
  - [ ] On that phone, Settings → your name → **Sign in with Apple** no longer lists Road Home (it may be listed as Two Sugars: note which). `wrangler tail` had `Apple disconnect: done`.
  - [ ] Sign in again: Apple offers to share the name as if for the first time.

**More than one group** (28 Dec 2026; a third person or a spare Apple Account, C, makes this a proper test)
- [ ] **After the update**, before anything else: each phone still has its old household as its one group, marked **Main**, with the same people and saved places, and no new sign-in.
- [ ] A: **Create or join a group** → create `Work`. It's listed below Home, without **Main**. Invite C (not B).
- [ ] An invite link opened by someone already in a group goes to **Create or join** with the code filled in. It still takes a tap on **Join**.
- [ ] A: **Go somewhere** → a saved place. Beside Go: **Sharing with: Home**. Tap it, then Work: the tick moves from Home to Work, and tapping Work again keeps it. Go back: **Sharing with: Work**. **Go**. C gets the trip; B gets nothing: no Live Activity, and nothing under **On the way**.
- [ ] A: end it, and start again to the same place: it says **Sharing with: Work**. Another place, or a searched address, says **Home**.
- [ ] **Updating from the first build with groups:** a place last shared with several groups says **Sharing with: Home** (the main group) again.
- [ ] B sees no sign of Work or C anywhere. C, during a trip shared with Work, sees no sign of Home.
- [ ] Someone in **both** groups gets one Live Activity and one alert, whichever is picked.
- [ ] B, during a trip from A shared only with Home: **Leave Home**. It goes from B's Lock Screen, and A's next update doesn't bring it back.
- [ ] A, during a trip shared with Work: open Work → **Leave Work**. It says this ends the trip, and it does, on both phones.
- [ ] After that, the place that remembered Work says **Choose a group** in amber, and **Go** is off until one is picked.
- [ ] **Make this my main group**: the **Main** mark moves on that phone and nobody else's. Leaving the main group with two others left asks which is main next.
- [ ] **Change the group's name**: the others see it after a refresh.
- [ ] A sixth group: **You can be in at most 5 groups**.

**Removing someone, and invites** (deploy the Worker first; A created Work, and C is in it)
- [ ] A: open Work. **Remove** is beside C, and not beside A. C opens Work: no **Remove** anywhere.
- [ ] A: tap **Remove**, then dismiss the question: C is still there.
- [ ] C makes an invite for Work and keeps the code. A sees it under **Unused invites**, "Made by C". C sees only their own there.
- [ ] A makes one too, then taps **Cancel** beside it: it goes, and joining with that code says it isn't valid.
- [ ] A and C both start trips shared with Work, and each sees the other's Live Activity. A removes C (the question says all unused invites to Work will stop working) and confirms. Both Live Activities go at once; C's trip ends, and A's carries on.
- [ ] C opens the app: **You're no longer in Work**. Close the app before tapping OK and open it again: it's still there. After **OK** it doesn't come back.
- [ ] C tries the code they kept, and one A made before the removal: neither is valid, and A's **Unused invites** is empty. A's next trip shared with Work doesn't reach C.
- [ ] Remove someone whose **main** group it was and who has two others: they're asked which is main now, with no way past it. With the New trip screen open, that closes first.
- [ ] Remove someone from their **only** group: the notice, then the screen to create or join one.
- [ ] Remove someone during a trip they've shared with a **different** group: that trip carries on.
- [ ] **Leave** a group yourself: no "no longer in" notice, straight after or a minute later.

**Someone joining**
- [ ] **After the update**, before anyone joins: nothing about joining on any phone.
- [ ] C joins Work. Within 30 seconds A's main screen says **C joined Work**; C's says nothing about A. No notification anywhere.
- [ ] A closes the app and opens it: it's still there. A taps the cross: it goes, and doesn't come back.
- [ ] With A's app closed, two people join Home: A sees them both in one message.
- [ ] A signs out and in again: nothing about joining.

## If something fails

- **Road Home can't start / doesn't know its server address**: `KETTLE_SERVER_URL` wasn't set for that build.
- **Sign in with Apple failed, reason wrongAudience**: `appleClientIds` in `config.local.json` doesn't include `com.callum.kettle`. Run `npm run configure` and redeploy.
- **Couldn't check the sign-in with Apple right now** (503): the Worker can't reach Apple's keys. Check `npx wrangler tail`.
- **The link opens Safari but the button does nothing**: Road Home isn't installed, or that build predates invite links.
- **The build fails at signing with an entitlement error**: see *Sign in with Apple* in docs/ios-build.md.
