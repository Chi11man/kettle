# iOS app: building in the cloud

The native app (plan: `NATIVE_APP_SPEC.md`) is built by **Codemagic**, not a local Xcode: every push to `main` generates the project with XcodeGen, runs the unit tests in an iOS simulator, signs, and uploads to **TestFlight**. See `codemagic.yaml`.

| Path | What |
|---|---|
| `Kettle/project.yml` | XcodeGen spec, the source of truth. The `.xcodeproj`, `Info.plist`s and `.entitlements` are generated (gitignored). |
| `Kettle/App/` | SwiftUI app |
| `Kettle/Widgets/` | Live Activity extension (no Home or Lock Screen widgets) |
| `Kettle/Shared/` | Models, `TripMath`, `Config`: compiled into the app, the extension and the tests |
| `Kettle/Tests/` | Swift Testing unit tests |
| `fixtures/trip-math.json` | Window-maths fixtures shared with the Worker's tests, generated from `src/tripMath.ts` |

Identifiers: app `com.callum.kettle`, extension `com.callum.kettle.widgets`, App Group `group.com.callum.kettle`, team `A5BDLJ24M8`.

## One-time setup

**Apple Developer** (developer.apple.com → Certificates, Identifiers & Profiles):

1. **Identifiers → App Groups**: register `group.com.callum.kettle`.
2. **Identifiers → App IDs**: register `com.callum.kettle` and `com.callum.kettle.widgets` (explicit). On **both**, enable **App Groups** and assign `group.com.callum.kettle`. Also enable **Push Notifications** on the app now: it's needed in M5, and changing capabilities later means remaking the profiles.

**App Store Connect** (appstoreconnect.apple.com → Apps → **+** → New App): iOS, bundle ID `com.callum.kettle`, any SKU. The app record must exist before the first upload.

**Codemagic** (Team settings → Code signing identities):

1. **iOS certificates** → **Generate certificate**: type *Apple Distribution*, using the `kettle_asc` key. Codemagic can only fetch certificates it generated.
2. Back in the Apple Developer site, **Profiles → +** → *App Store Connect*: make one for `com.callum.kettle` and one for `com.callum.kettle.widgets`, both with that distribution certificate.
3. **iOS provisioning profiles** → **Fetch profiles**: fetch both.

Then push to `main`, or start the `iOS → TestFlight` workflow by hand.

## Checking locally without Xcode

The Swift in `Kettle/Shared` and `Kettle/Tests` builds with the Command Line Tools' Swift (6.1+), so it can be checked on a Mac without Xcode. The Live Activity needs the iOS SDK, so only CI compiles it. `npm test` also checks the settings signing depends on (`test/iosProject.test.ts`), and that the Worker's maths still matches the shared fixtures.

To regenerate the fixtures after changing the window maths, change **both** `src/tripMath.ts` and `Kettle/Shared/TripMath.swift`, update `fixtures/trip-math.json` from the TypeScript, and run `npm test` and the Swift tests.
