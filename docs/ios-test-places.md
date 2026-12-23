# Testing saved places (needs a real phone)

Storage, migration and ordering are unit tested. These need a phone: Apple Maps search, location, and how it feels.

**Before updating**, open Saved places on the old build and take a screenshot.

## After the update
- [ ] Every place in the screenshot is still there, with the same address and usual way. One called **Home** is now at the top.
- [ ] No Home? The top row says **Set up Home**.

## Add, edit, reorder, delete
- [ ] **Add a place** → **Find the address**: suggestions appear as you type. Tap one: the address fills in and a small map shows a pin in the right spot. Give it a name and an emoji, then **Save**.
- [ ] Add another with **Use my current location**. iOS asks for location the first time (**Allow While Using App**). The pin is where you are, and the location arrow goes away afterwards.
- [ ] Don't allow location: it says so, and searching still works.
- [ ] Tap a place, change its name, emoji and address, **Save**: the list shows the changes.
- [ ] Hold and drag a place (or use **Edit**) to reorder. Home doesn't move, and nothing goes above it. Close and reopen the app: the order is kept.
- [ ] Swipe a place left → **Delete**. A bar says **Deleted …** with **Undo** for 6 seconds. **Undo** puts it back where it was.
- [ ] Home doesn't swipe, and has no delete button in **Edit**. Tapping it edits it.
- [ ] Airplane mode: searching says Apple Maps can't search just now. Nothing is lost.

## Starting a trip
- [ ] **Go somewhere** lists your places first, Home at the top, then **Search for an address**.
- [ ] Two places with the same name: only the one you tapped gets the tick.
- [ ] The other phone shows the place's name only, without the emoji.
- [ ] The other phone's Saved places are its own: nothing you added appears there.
