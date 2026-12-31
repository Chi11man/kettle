# iOS app: building in the cloud

The native app (plan: `NATIVE_APP_SPEC.md`) is built by **Codemagic**, not a local Xcode: a push to `main` generates the project with XcodeGen, runs the unit tests in an iOS simulator, signs, and uploads to **TestFlight**. See `codemagic.yaml`.

Builds run only when `Kettle/`, `codemagic.yaml` or `fixtures/` changed since the last *successful* build, so Worker-only commits don't use build minutes. To build anyway, start the workflow by hand in Codemagic.

Each build log has a **Report signing capabilities** step: the capabilities Apple has for both App IDs, and whether each installed profile includes Sign in with Apple and App Groups. If an entitlement the app asks for is missing from a profile, delete that profile on the Apple Developer site so the next build creates a fresh one.

| Path | What |
|---|---|
| `Kettle/project.yml` | XcodeGen spec, the source of truth. The `.xcodeproj`, `Info.plist`s and `.entitlements` are generated (gitignored). |
| `Kettle/App/` | SwiftUI app: screens, `Session` (state), Keychain, geocoding |
| `Kettle/Core/` | App logic without UI: the Worker API client, sign-in nonce, invite codes, saved places and their import. Compiled into the app and the tests, not the extension |
| `Kettle/Widgets/` | Live Activity extension (no Home or Lock Screen widgets) |
| `Kettle/Shared/` | Models, `TripMath`, `Config`: compiled into the app, the extension and the tests |
| `Kettle/Tests/` | Swift Testing unit tests |
| `fixtures/trip-math.json` | Window-maths fixtures shared with the Worker's tests, generated from `src/tripMath.ts` |
| `fixtures/live-activity.json` | One Live Activity push as the Worker builds it; the Swift tests decode it into `KettleTripAttributes` |

Identifiers: app `com.callum.kettle`, extension `com.callum.kettle.widgets`, App Group `group.com.callum.kettle`, team `A5BDLJ24M8`.

## One-time setup

**Apple Developer** (developer.apple.com → Certificates, Identifiers & Profiles):

1. **Identifiers → App Groups**: register `group.com.callum.kettle`.
2. **Identifiers → App IDs**: register `com.callum.kettle` and `com.callum.kettle.widgets` (explicit). On **both**, enable **App Groups** and assign `group.com.callum.kettle`. Also enable **Push Notifications** on the app now: the Live Activity (M4) needs it, and changing capabilities later means remaking the profiles.

**App Store Connect** (appstoreconnect.apple.com → Apps → **+** → New App): iOS, bundle ID `com.callum.kettle`, any SKU. The app record must exist before the first upload.

**Signing is done by the Codemagic CLI in the build** (`codemagic.yaml`): `app-store-connect fetch-signing-files --type IOS_APP_STORE --create` fetches, or creates, the Apple Distribution certificate and an App Store profile for each bundle ID. It needs the **`appstore_credentials`** environment group in Codemagic (app settings → Environment variables), with each variable marked **Secret**:

| Variable | Value |
|---|---|
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID, from App Store Connect → Users and Access → Integrations → App Store Connect API |
| `APP_STORE_CONNECT_KEY_IDENTIFIER` | the API key's Key ID (an *Admin* or *App Manager* key) |
| `APP_STORE_CONNECT_PRIVATE_KEY` | the whole `.p8` file, `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----` |
| `CERTIFICATE_PRIVATE_KEY` | an RSA key in PEM, the whole file. Make one with `ssh-keygen -t rsa -b 2048 -m PEM -f ~/Desktop/ios_distribution_private_key -q -N ""`. Keep it: every build needs the same key, or Codemagic makes a new certificate. |

The profiles include whatever capabilities the App IDs have *when they're created*. Set up App Groups (and Push) on both App IDs first. If you change capabilities later, delete the old profiles on the Apple Developer site so the next build creates fresh ones.

**The Worker's address**: add **`KETTLE_SERVER_URL`** to the same `appstore_credentials` group, set to the Worker's `https://…` address with no trailing path. It isn't secret, but this repo is public, so it isn't committed. The build writes it into the app's Info.plist (`KettleServerURL`). Without it the build still succeeds, but the app only says it doesn't know its server address.

**Sign in with Apple** must be enabled on the `com.callum.kettle` App ID (the app asks for the `com.apple.developer.applesignin` entitlement). The build log's *Report signing capabilities* step shows `APPLE_ID_AUTH` for the App ID and "Sign in with Apple yes" for the app's profile when it is. If the profile says **NO**, delete that profile on the Apple Developer site and run the build again.

**Push Notifications** must be enabled on the `com.callum.kettle` App ID (the app asks for `aps-environment: production`, for the Live Activity pushes). The *Report signing capabilities* step shows `PUSH_NOTIFICATIONS` for the App ID and "Push production" for the app's profile. If the profile says **Push NO**, enable Push Notifications on the App ID, delete that profile on the Apple Developer site, and run the build again: without it, signing fails.

**APNs key, for the Worker**: developer.apple.com → Keys → **+**, tick **Apple Push Notifications service (APNs)**, download the `.p8` (once only) and note its Key ID. Set them on the Worker with `npx wrangler secret put APNS_KEY_P8` and `npx wrangler secret put APNS_KEY_ID`. One key works for TestFlight (production) and Xcode (sandbox) builds.

**Sign in with Apple key, for the Worker** (disconnects deleted accounts): developer.apple.com → Certificates, Identifiers & Profiles → Keys → **+**, name it, tick **Sign in with Apple**, **Configure**, choose the app's own App ID (not the widgets') as the primary App ID, then Save, Continue, Register. Download the `.p8` (once only) and note its Key ID. Then, from this folder:

```sh
npx wrangler secret put APPLE_SIGN_IN_KEY_P8 < ~/Downloads/AuthKey_XXXXXXXXXX.p8
npx wrangler secret put APPLE_SIGN_IN_KEY_ID   # paste the Key ID when it asks
```

The first reads the file, so the key is never on screen or in the shell's history. Keep the `.p8` in a password manager and delete the download. Never put it in this folder.

Then push to `main`, or start the `iOS → TestFlight` workflow by hand.

## Checking locally without Xcode

The Swift in `Kettle/Shared`, `Kettle/Core` and `Kettle/Tests` builds and its tests run with the Command Line Tools' Swift (6.1+), in a scratch Swift package that links those files, so it can be checked on a Mac without Xcode. The SwiftUI in `Kettle/App` can be typechecked the same way against the macOS SDK, with a no-op stand-in for `textInputAutocapitalization` (iOS only). The Live Activity's views (`Kettle/Widgets/LiveActivityViews.swift`) typecheck that way too; the ActivityKit parts (`KettleLiveActivity.swift`, `App/LiveActivities.swift`) need the iOS SDK, so only CI compiles them. `npm test` also checks the settings signing depends on (`test/iosProject.test.ts`), and that the Worker's maths still matches the shared fixtures.

To regenerate the fixtures after changing the window maths, change **both** `src/tripMath.ts` and `Kettle/Shared/TripMath.swift`, update `fixtures/trip-math.json` from the TypeScript, and run `npm test` and the Swift tests.
