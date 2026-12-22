import { describe, expect, it } from "vitest";
import codemagic from "../codemagic.yaml?raw";
import projectYml from "../Kettle/project.yml?raw";
import bundle from "../Kettle/Widgets/KettleWidgetsBundle.swift?raw";

// The iOS app can't be built on every machine, so check the settings that signing and TestFlight depend on.

describe("iOS project (Kettle/project.yml)", () => {
  it("keeps the real bundle ids, App Group and team needed for signing", () => {
    expect(projectYml).toMatch(/PRODUCT_BUNDLE_IDENTIFIER: com\.callum\.kettle\n/);
    expect(projectYml).toMatch(/PRODUCT_BUNDLE_IDENTIFIER: com\.callum\.kettle\.widgets\n/);
    expect(projectYml.match(/- group\.com\.callum\.kettle\n/g)).toHaveLength(2); // app and extension
    expect(projectYml).toMatch(/DEVELOPMENT_TEAM: A5BDLJ24M8\n/);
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
  it("uses an Xcode 27 machine and the kettle_asc integration", () => {
    expect(codemagic).toMatch(/\n\s+xcode: 27\.\d+/);
    expect(codemagic).toMatch(/app_store_connect: kettle_asc/);
    expect(codemagic).toMatch(/distribution_type: app_store/);
    expect(codemagic).toMatch(/bundle_identifier: com\.callum\.kettle\n/);
  });

  it("generates, tests, signs, numbers and builds in that order", () => {
    const order = ["brew install xcodegen", "xcodegen generate", "xcodebuild test", "use-profiles", 'agvtool new-version -all "$BUILD_NUMBER"', "build-ipa"];
    const positions = order.map((step) => codemagic.indexOf(step));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("runs on every push to main and uploads to App Store Connect", () => {
    expect(codemagic).toMatch(/events:\n\s+- push/);
    expect(codemagic).toMatch(/- pattern: main\n\s+include: true/);
    expect(codemagic).toMatch(/publishing:\n\s+app_store_connect:\n\s+auth: integration/);
  });
});
