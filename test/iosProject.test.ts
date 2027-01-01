import { describe, expect, it } from "vitest";
import appIconSet from "../Kettle/App/Assets.xcassets/AppIcon.appiconset/Contents.json";
import codemagic from "../codemagic.yaml?raw";
import projectYml from "../Kettle/project.yml?raw";
import gettingStartedSwift from "../Kettle/App/GettingStartedViews.swift?raw";
import introSwift from "../Kettle/App/IntroView.swift?raw";
import configSwift from "../Kettle/Shared/Config.swift?raw";
import icon from "../Kettle/App/Assets.xcassets/AppIcon.appiconset/icon-light.png";
import bundle from "../Kettle/Widgets/KettleWidgetsBundle.swift?raw";
import { APP_NAME } from "../src/v2/joinPage";

const appFiles = import.meta.glob<string>("../Kettle/{App,Core,Shared,Widgets}/**/*.swift", { query: "?raw", import: "default", eager: true });
const workerFiles = import.meta.glob<string>("../src/**/*.{ts,js,html,json}", { query: "?raw", import: "default", eager: true });

// The iOS app can't be built on every machine, so check the settings that signing and TestFlight depend on.

describe("iOS project (Kettle/project.yml)", () => {
  it("keeps the real bundle ids, App Group and team needed for signing", () => {
    expect(projectYml).toMatch(/PRODUCT_BUNDLE_IDENTIFIER: com\.callum\.kettle\n/);
    expect(projectYml).toMatch(/PRODUCT_BUNDLE_IDENTIFIER: com\.callum\.kettle\.widgets\n/);
    expect(projectYml.match(/- group\.com\.callum\.kettle\n/g)).toHaveLength(2); // app and extension
    expect(projectYml).toMatch(/DEVELOPMENT_TEAM: A5BDLJ24M8\n/);
  });

  it("asks for Sign in with Apple on the app only, and opens invite links through the bundle id", () => {
    expect(projectYml.match(/com\.apple\.developer\.applesignin:\n\s+- Default\n/g)).toHaveLength(1);
    expect(projectYml.indexOf("applesignin")).toBeLessThan(projectYml.indexOf("KettleWidgets:\n    type"));
    expect(projectYml).toMatch(/CFBundleURLSchemes:\n\s+- \$\(PRODUCT_BUNDLE_IDENTIFIER\)/);
  });

  it("has Push Notifications (production APNs) on the app only, for the Worker-driven Live Activities", () => {
    expect(projectYml.match(/aps-environment: production\n/g)).toHaveLength(1);
    expect(projectYml.indexOf("aps-environment")).toBeLessThan(projectYml.indexOf("KettleWidgets:\n    type"));
    expect(projectYml).toMatch(/NSSupportsLiveActivities: true/);
    expect(codemagic).toMatch(/Print :Entitlements:aps-environment/); // the signing report shows it
  });

  it("asks for location only While Using, explains it, and may keep a trip going in the background", () => {
    expect(projectYml).toMatch(/NSLocationWhenInUseUsageDescription: >-\n\s+Only when you start a trip, to work out when you'll arrive\. It stops when you get there\./);
    expect(projectYml).not.toMatch(/NSLocationAlways/); // no Always: location is for trips only
    expect(projectYml).toMatch(/UIBackgroundModes:\n\s+- location\n/); // without it, background updates crash
  });

  it("names no maps provider while getting started, and explains location in the same words as iOS's question", () => {
    expect(introSwift).toContain("Only when you start a trip, to work out when you'll arrive. It stops when you get there.");
    const prompt = projectYml.slice(projectYml.indexOf("NSLocationWhenInUseUsageDescription"), projectYml.indexOf("LSApplicationQueriesSchemes"));
    for (const text of [introSwift, gettingStartedSwift, prompt]) expect(text).not.toMatch(/apple maps|google|waze|mapkit/i);
  });

  it("may ask iOS whether Google Maps and Waze are installed, for Navigate with", () => {
    expect(projectYml).toMatch(/LSApplicationQueriesSchemes:\n\s+- comgooglemaps\n\s+- waze\n/);
  });

  it("keeps app logic (Core) out of the widgets extension", () => {
    const widgets = projectYml.slice(projectYml.indexOf("KettleWidgets:\n    type"), projectYml.indexOf("KettleTests:\n    type"));
    expect(widgets).not.toMatch(/- Core/);
    expect(projectYml.match(/- Core\b/g)).toHaveLength(2); // the app and the tests
  });

  // Not final until the trade mark check is done (NATIVE_APP_SPEC.md, M7). If it changes, all of them change together.
  it("is Road Home on the Home Screen, app and extension alike, inside the app and on the invite page", () => {
    expect(projectYml.match(/CFBundleDisplayName: .*/g)).toEqual(['CFBundleDisplayName: "Road Home"', 'CFBundleDisplayName: "Road Home"']);
    expect(configSwift).toMatch(/static let appName = "Road Home"/);
    expect(APP_NAME).toBe("Road Home");
  });

  it("has its old name nowhere in the app or the Worker, but for the steps for Apple's own list", () => {
    const files = { ...appFiles, ...workerFiles, "../Kettle/project.yml": projectYml };
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["../Kettle/App/MainView.swift", "../Kettle/Widgets/LiveActivityViews.swift", "../src/v2/joinPage.ts"]));
    const found = Object.entries(files).flatMap(([path, text]) => (text.match(/.*(two|2)[^a-z0-9]*sugar.*/gi) ?? []).map((line) => `${path}: ${line}`));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^\.\.\/Kettle\/Core\/AccountDeleted\.swift: .*choose \\\(Config\.appName\) \(it may be listed as Two Sugars\), and tap Delete\./);
    expect(found[0]!.match(/sugar/gi)).toHaveLength(1);
  });

  it("has an app icon Apple accepts: 1024 x 1024 with no transparency, light only for now", () => {
    expect(projectYml).toMatch(/ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon\n/);
    expect(appIconSet.images).toEqual([{ filename: "icon-light.png", idiom: "universal", platform: "ios", size: "1024x1024" }]);
    const png = new DataView(icon);
    expect([png.getUint32(16), png.getUint32(20)]).toEqual([1024, 1024]);
    expect([2, 3]).toContain(png.getUint8(25)); // colour type RGB or palette: no alpha channel
    expect(new TextDecoder("latin1").decode(icon).includes("tRNS")).toBe(false);
  });

  it("declares no non-exempt encryption, so TestFlight builds skip the export-compliance question", () => {
    expect(projectYml).toMatch(/ITSAppUsesNonExemptEncryption: false\n/);
  });

  it("is iPhone-only on every target (XcodeGen's per-target default would make it universal)", () => {
    expect(projectYml.match(/TARGETED_DEVICE_FAMILY: "1"/g)).toHaveLength(3);
  });

  it("lets CI set the build number with agvtool", () => {
    expect(projectYml).toMatch(/VERSIONING_SYSTEM: apple-generic/);
    expect(projectYml.match(/CFBundleVersion: \$\(CURRENT_PROJECT_VERSION\)/g)).toHaveLength(2);
  });

  it("holds only a Live Activity in the extension (v2: no Home or Lock Screen widgets)", () => {
    const body = bundle.slice(bundle.indexOf("var body"));
    expect(body).toMatch(/KettleLiveActivity\(\)/);
    expect(body).not.toMatch(/StaticConfiguration|AppIntentConfiguration/);
  });
});

describe("Codemagic (codemagic.yaml)", () => {
  it("uses an Xcode 27 machine and the appstore_credentials group, not the UI-based signing", () => {
    expect(codemagic).toMatch(/\n\s+xcode: 27\.\d+/);
    expect(codemagic).toMatch(/groups:\n(\s+#.*\n)*\s+- appstore_credentials\n/);
    expect(codemagic).not.toMatch(/ios_signing:|integrations:/);
  });

  it("fetches or creates App Store signing files for the app and the extension, one bundle ID each", () => {
    expect(codemagic).toMatch(/for BUNDLE_ID in com\.callum\.kettle com\.callum\.kettle\.widgets; do/);
    expect(codemagic).toMatch(/fetch-signing-files "\$BUNDLE_ID" \\\n\s+--type IOS_APP_STORE \\\n\s+--strict-match-identifier \\\n\s+--create/);
  });

  it("generates, tests, signs, numbers and builds in that order", () => {
    const order = ["brew install xcodegen", "xcodegen generate", "xcodebuild test", "keychain initialize", "fetch-signing-files",
      "keychain add-certificates", "use-profiles", 'agvtool new-version -all "$BUILD_NUMBER"', "build-ipa"];
    const positions = order.map((step) => codemagic.indexOf(step));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("takes the Worker address from KETTLE_SERVER_URL (not the repo) into Info.plist, before the tests", () => {
    expect(codemagic).toMatch(/plutil -replace KettleServerURL -string "\$KETTLE_SERVER_URL" App\/Info\.plist/);
    expect(codemagic.indexOf("KettleServerURL")).toBeLessThan(codemagic.indexOf("xcodebuild test"));
  });

  it("skips Worker-only commits: builds only when the iOS app, its fixtures or this file change", () => {
    expect(codemagic).toMatch(/when:\n\s+changeset:\n\s+includes:\n\s+- 'Kettle\/'\n\s+- 'codemagic\.yaml'\n\s+- 'fixtures\/'/);
  });

  it("runs on every push to main and uploads to App Store Connect", () => {
    expect(codemagic).toMatch(/events:\n\s+- push/);
    expect(codemagic).toMatch(/- pattern: main\n\s+include: true/);
    expect(codemagic).toMatch(/publishing:\n\s+app_store_connect:\n(\s+#.*\n)*\s+api_key: \$APP_STORE_CONNECT_PRIVATE_KEY\n\s+key_id: \$APP_STORE_CONNECT_KEY_IDENTIFIER\n\s+issuer_id: \$APP_STORE_CONNECT_ISSUER_ID/);
  });
});
