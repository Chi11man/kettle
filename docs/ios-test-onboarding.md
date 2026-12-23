# Testing the first launch (needs a real phone)

**Quick look, without deleting anything:** tap **Signed in with Apple as…** (under Account) five times, then **Testing → Show onboarding again**. It shows the intro, notifications and Home screens, then the main screen with the tip. You stay signed in, so it leaves out signing in and choosing a household. iOS doesn't repeat a permission question you've answered: **Continue** just moves on. **Set up Home** opens the Home you have: **Cancel**, then **Not now**, leaves it as it is.

**The real thing**, below, needs a fresh install. iOS asks for each permission once per install. To start again: **Sign out** in Two Sugars, delete the app, and install it again from TestFlight. If iOS still remembers the notification answer, it can take a day to forget; Settings → Two Sugars changes it at any time.

Saved places are deleted with the app. Do this on a phone without places you'd miss, or note them down first.

## All the way through
- [ ] Three short screens: what it does, privacy, and what will be asked for. **Next** and swiping both work. No permission question yet.
- [ ] **Get started** → Sign in with Apple → **Create a household** (named Home already) or **Join with an invite code**.
- [ ] **See trips on your Lock Screen** → **Continue**. Only now does iOS ask about notifications. Allow.
- [ ] **Where's home?** → **Set up Home** → find the address → **Save**. iOS doesn't ask for location.
- [ ] The main screen shows a one-line tip under **Go somewhere**.
- [ ] **Go somewhere** → Home → **Go**. Only now does iOS ask for location. The tip is gone after this trip.

## Saying no
- [ ] **Skip** on the first screen goes straight to signing in.
- [ ] **Not now** on notifications: you carry on, and the main screen has **Turn on notifications…**. Tap it: iOS asks.
- [ ] **Don't Allow** instead: you carry on, and that row opens Settings. Turn notifications on there and come back: the row goes.
- [ ] **Not now** on Home, or **Cancel** in its form then **Not now**: you reach the main screen. **Saved places** still offers Home.
- [ ] Refuse location on the first trip: a message says why it's needed, with **Open Settings**. Allow it there, and **Go** works.
- [ ] With location refused, a train trip without a last leg still works.

## Interruptions
- [ ] Close the app on each screen and reopen it: you're back where you were, not at the start.
- [ ] Open an invite link before creating a household: **Join with an invite code** comes first, with the code filled in.
- [ ] Largest text size (Settings → Accessibility): every screen scrolls, and the buttons stay reachable.

## Updating
- [ ] On a phone that's already set up, the update opens on the main screen with no intro. If it has no Home, it's asked for once.
