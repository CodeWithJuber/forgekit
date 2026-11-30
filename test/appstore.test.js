// forge appstore: pre-submission checks on small iOS, Android and Expo projects built in a temp
// folder. Each rule fires on the project that breaks it and stays quiet on the one that does not.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parsePrivacyManifest, plistValues, RULES, scan } from "../src/appstore.js";
import { REQUIRED_REASON } from "../src/appstore_rules.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");

/** A project folder from a {relativePath: content} map. */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), "forge-appstore-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const plist = (entries) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${entries}\n</dict>\n</plist>\n`;
const str = (k, v) => `  <key>${k}</key>\n  <string>${v}</string>`;
const manifest = (types, tracking = "") =>
  plist(
    `${tracking}  <key>NSPrivacyAccessedAPITypes</key>\n  <array>\n${types
      .map(
        ([t, reasons]) =>
          `    <dict>\n      <key>NSPrivacyAccessedAPIType</key>\n      <string>${t}</string>\n      <key>NSPrivacyAccessedAPITypeReasons</key>\n      <array>${reasons.map((r) => `<string>${r}</string>`).join("")}</array>\n    </dict>`,
      )
      .join("\n")}\n  </array>`,
  );
const rules = (r) => [...new Set(r.findings.map((f) => f.rule))].sort();
const find = (r, id) => r.findings.filter((f) => f.rule === id);

const IOS_BROKEN = {
  "App.xcodeproj/project.pbxproj": "// project\n",
  "App/Info.plist": plist(
    [
      str("CFBundleName", "App"),
      str("NSMicrophoneUsageDescription", " "),
      str("NSLocationWhenInUseUsageDescription", "Location"),
      "  <key>NSAppTransportSecurity</key>\n  <dict>\n    <key>NSAllowsArbitraryLoads</key>\n    <true/>\n  </dict>",
    ].join("\n"),
  ),
  "App/Camera.swift": "import AVFoundation\nlet session = AVCaptureSession()\n",
  "App/Store.swift":
    "let d = UserDefaults.standard\nlet up = ProcessInfo.processInfo.systemUptime\n",
  "App/Login.swift":
    "import GoogleSignIn\nGIDSignIn.sharedInstance.signIn()\nfunc createUser() {}\n",
  "App/en.lproj/Localizable.strings": '"about" = "Lorem ipsum dolor sit amet";\n',
  "AppTests/Fixture.swift": "let c = CNContactStore()\n",
};

test("iOS: missing, empty and vague purpose strings, no privacy manifest, and the review rules", () => {
  const r = scan(project(IOS_BROKEN));
  assert.deepEqual(r.kinds, ["native-ios"]);
  assert.deepEqual(rules(r), [
    "ios.account-deletion",
    "ios.ats",
    "ios.login-services",
    "ios.placeholder",
    "ios.privacy-manifest",
    "ios.privacy-policy",
    "ios.purpose-string",
    "ios.purpose-string-empty",
    "ios.purpose-string-vague",
  ]);
  const [camera] = find(r, "ios.purpose-string");
  assert.match(
    camera.message,
    /camera: used in App\/Camera\.swift:2, but no NSCameraUsageDescription/,
  );
  assert.equal(camera.file, "App/Camera.swift");
  // Code under a test folder does not count (CNContactStore is only in AppTests).
  assert.ok(!r.findings.some((f) => /contacts/.test(f.message)));
  assert.match(find(r, "ios.privacy-manifest")[0].message, /system boot time, user defaults/);
  assert.equal(r.ok, false);
  assert.ok(r.summary.error >= 3);
  assert.equal(r.findings[0].level, "error", "errors are listed first");
  for (const f of r.findings) assert.match(f.source, /^https:\/\/(developer\.apple\.com)\//);
});

test("iOS: the privacy manifest must declare each required-reason category with an approved reason", () => {
  const root = project({
    "App.xcodeproj/project.pbxproj": "",
    "App/Info.plist": plist(
      [
        str("NSCameraUsageDescription", "Scan the receipts you attach to an expense"),
        str("NSUserTrackingUsageDescription", "Show ads that match what you read here"),
      ].join("\n"),
    ),
    "App/PrivacyInfo.xcprivacy": manifest(
      [
        ["NSPrivacyAccessedAPICategoryUserDefaults", ["CA92.1"]],
        ["NSPrivacyAccessedAPICategoryFileTimestamp", ["XXXX.1"]],
        ["NSPrivacyAccessedAPICategoryDiskSpace", []],
      ],
      "  <key>NSPrivacyTracking</key>\n  <false/>\n",
    ),
    "App/Main.swift": [
      "let d = UserDefaults.standard",
      "let up = ProcessInfo.processInfo.systemUptime",
      "var st = stat(); stat(path, &st)",
      "let cam = AVCaptureDevice.default(for: .video)",
      "ATTrackingManager.requestTrackingAuthorization { _ in }",
      "GIDSignIn.sharedInstance.signIn()",
      "let apple = ASAuthorizationAppleIDProvider()",
      "func signUp() {} ; func deleteAccount() {}",
      'let policy = URL(string: "https://example.com/privacy")',
    ].join("\n"),
  });
  const r = scan(root);
  assert.deepEqual(rules(r), ["ios.required-reason", "ios.required-reason-code", "ios.tracking"]);
  assert.match(find(r, "ios.required-reason")[0].message, /system boot time/);
  assert.equal(find(r, "ios.required-reason")[0].line, 2);
  const codes = find(r, "ios.required-reason-code").map((f) => f.message);
  assert.ok(codes.some((m) => /FileTimestamp: XXXX\.1 is not an approved reason/.test(m)));
  assert.ok(codes.some((m) => /DiskSpace has no reason/.test(m)));
  assert.match(find(r, "ios.tracking")[0].message, /does not set NSPrivacyTracking/);
});

test("Android: Play's target API level, restricted permissions, debuggable, cleartext, Data safety", () => {
  const root = project({
    "settings.gradle": "include ':app'\n",
    "app/build.gradle":
      "plugins { id 'com.android.application' }\nandroid {\n  defaultConfig {\n    targetSdkVersion 34\n  }\n}\n",
    "app/src/main/AndroidManifest.xml": [
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
      '  <uses-permission android:name="android.permission.INTERNET" />',
      '  <uses-permission android:name="android.permission.QUERY_ALL_PACKAGES" />',
      '  <uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />',
      '  <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
      '  <uses-permission android:name="android.permission.READ_SMS" />',
      '  <uses-permission android:name="android.permission.CAMERA" />',
      '  <application android:debuggable="true" android:usesCleartextTraffic="true" />',
      "</manifest>",
    ].join("\n"),
    "app/src/debug/AndroidManifest.xml":
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:debuggable="true" /></manifest>',
  });
  const r = scan(root);
  assert.deepEqual(r.kinds, ["native-android"]);
  assert.deepEqual(rules(r), [
    "android.background-location",
    "android.cleartext",
    "android.data-safety",
    "android.debuggable",
    "android.photo-video",
    "android.query-all-packages",
    "android.sms-call-log",
    "android.target-sdk",
  ]);
  const [sdk] = find(r, "android.target-sdk");
  assert.match(sdk.message, /targetSdk 34; Google Play needs 36/);
  assert.deepEqual([sdk.file, sdk.line], ["app/build.gradle", 4]);
  assert.equal(find(r, "android.debuggable").length, 1, "the debug manifest is not flagged");
  assert.match(
    find(r, "android.data-safety")[0].message,
    /ACCESS_BACKGROUND_LOCATION, CAMERA, READ_MEDIA_IMAGES, READ_SMS/,
  );
  assert.equal(find(r, "android.sms-call-log")[0].line, 6);
  assert.equal(r.ok, false);
  // The platform filter leaves Android out entirely.
  assert.deepEqual(scan(root, { platform: "ios" }).findings, []);
});

test("Android: a targetSdk set through a variable is followed to where it is assigned", () => {
  const app =
    "plugins { id 'com.android.application' }\nandroid { defaultConfig { targetSdkVersion rootProject.ext.targetSdkVersion } }\n";
  const ok = scan(
    project({
      "build.gradle": "ext {\n  targetSdkVersion = 36\n}\n",
      "app/build.gradle": app,
      "app/src/main/AndroidManifest.xml": "<manifest />",
    }),
  );
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.ok, true);
  const old = scan(
    project({
      "gradle.properties": "android.targetSdkVersion=35\n",
      "app/build.gradle": app.replace(
        "rootProject.ext.targetSdkVersion",
        "findProperty('android.targetSdkVersion')",
      ),
      "app/src/main/AndroidManifest.xml": "<manifest />",
    }),
  );
  assert.deepEqual(rules(old), ["android.target-sdk"]);
  assert.equal(old.findings[0].file, "gradle.properties");
});

test("Expo: app.json settings are read, and config-plugin defaults are not flagged as missing", () => {
  const r = scan(
    project({
      "package.json": JSON.stringify({ dependencies: { expo: "54.0.0", "expo-camera": "17.0.0" } }),
      "app.json": JSON.stringify({
        expo: {
          name: "demo",
          ios: { infoPlist: { NSCameraUsageDescription: "" } },
          android: {
            permissions: ["CAMERA", "READ_SMS"],
            blockedPermissions: ["android.permission.READ_SMS"],
          },
          plugins: [["expo-build-properties", { android: { targetSdkVersion: 35 } }]],
        },
      }),
      "App.tsx": 'export const policy = "https://example.com/privacy-policy";\n',
    }),
  );
  assert.deepEqual(r.kinds, ["expo"]);
  assert.deepEqual(r.platforms, { ios: true, android: true });
  assert.deepEqual(rules(r), [
    "android.data-safety",
    "android.target-sdk",
    "ios.purpose-string-empty",
  ]);
  assert.equal(find(r, "ios.purpose-string-empty")[0].file, "app.json");
  assert.equal(find(r, "android.target-sdk")[0].file, "app.json");
  assert.equal(
    find(r, "android.data-safety")[0].message,
    "CAMERA",
    "a blocked permission is left out",
  );
});

test("--with runs the user's own checker in the project folder and reports its exit code", () => {
  const root = project({ "app/src/main/AndroidManifest.xml": "<manifest />" });
  // Node itself as the checker, so the command runs the same under cmd.exe and /bin/sh.
  const node = `"${process.execPath}"`;
  const ok = scan(root, {
    with: `${node} -e "console.log(process.cwd()); console.log('checked')"`,
  });
  assert.equal(ok.external?.exit, 0);
  assert.match(ok.external?.output ?? "", /checked/);
  assert.ok(ok.external?.output.includes(basename(root)));
  const bad = scan(root, {
    with: `${node} -e "process.stdout.write(String.fromCharCode(27)+'[31mfailed'+String.fromCharCode(27)+'[0m'); process.exit(3)"`,
  });
  assert.equal(bad.external?.exit, 3);
  assert.equal(bad.external?.output, "failed", "terminal colour codes are stripped");
  assert.equal(bad.ok, false);
});

test("rules: every rule cites an official page and a check date; the plist readers", () => {
  const ids = RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const r of RULES) {
    assert.match(
      r.source,
      /^https:\/\/(developer\.apple\.com|developer\.android\.com|support\.google\.com\/googleplay)\//,
      r.id,
    );
    assert.equal(r.checked, "2026-11-29");
    assert.ok(["error", "warn", "info"].includes(r.level));
  }
  assert.deepEqual(
    REQUIRED_REASON.map((c) => c.category.replace("NSPrivacyAccessedAPICategory", "")),
    ["FileTimestamp", "SystemBootTime", "DiskSpace", "ActiveKeyboards", "UserDefaults"],
  );
  const pm = parsePrivacyManifest(
    manifest(
      [["NSPrivacyAccessedAPICategoryUserDefaults", ["CA92.1"]]],
      "  <key>NSPrivacyTracking</key>\n  <true/>\n",
    ),
  );
  assert.deepEqual([...pm.types], [["NSPrivacyAccessedAPICategoryUserDefaults", ["CA92.1"]]]);
  assert.equal(pm.tracking, true);
  const v = plistValues(plist(`${str("A", "x &amp; y")}\n  <key>B</key>\n  <false/>`));
  assert.equal(v.get("A"), "x & y");
  assert.equal(v.get("B"), false);
});

test("forge appstore through the CLI: exit 1 on an error, 0 when clean, refusals", () => {
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "appstore", ...args], { encoding: "utf8" });
  const broken = cli("scan", project(IOS_BROKEN));
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /error ios\.purpose-string/);
  assert.match(broken.stdout, /A clean scan is not an approval/);
  const clean = project({
    "app/build.gradle":
      "plugins { id 'com.android.application' }\nandroid { defaultConfig { targetSdk = 36 } }\n",
    "app/src/main/AndroidManifest.xml":
      '<manifest><uses-permission android:name="android.permission.INTERNET" /></manifest>',
  });
  const ok = cli("scan", clean, "--json");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).summary, { error: 0, warn: 0, info: 0 });
  const listed = JSON.parse(cli("rules", "--platform", "ios", "--json").stdout);
  assert.ok(listed.length > 5 && listed.every((r) => r.platform === "ios"));
  for (const [args, want] of [
    [["scan", clean, "--platform", "web"], /--platform is ios, android or all/],
    [["lint"], /unknown subcommand lint/],
    [[], /needs scan or rules/],
    [["scan", join(clean, "missing")], /not a folder/],
  ]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, want);
  }
});

test("iOS: build-setting keys, other platforms' native code, comments and maybe-APIs (review fixes)", () => {
  // Xcode's generated Info.plist: purpose strings live in project.pbxproj as INFOPLIST_KEY_*.
  const generated = scan(
    project({
      "App.xcodeproj/project.pbxproj":
        'GENERATE_INFOPLIST_FILE = YES;\nINFOPLIST_KEY_NSCameraUsageDescription = "We scan the receipts you attach";\n',
      "App/V.swift": 'let s = AVCaptureSession()\nlet policy = "https://example.com/privacy"\n',
    }),
  );
  assert.deepEqual(rules(generated), []);
  // A Flutter app: macos/ and windows/ runners are not iOS code; a comment is not a use.
  const flutter = scan(
    project({
      "pubspec.yaml": "name: demo\ndependencies:\n  flutter:\n    sdk: flutter\n",
      "ios/Runner/Info.plist": plist(str("CFBundleName", "Runner")),
      "ios/Runner/AppDelegate.swift":
        "// UserDefaults and systemUptime are not used here\nimport Flutter\n",
      "macos/Runner/AppDelegate.swift": "let d = UserDefaults.standard\n",
      "windows/runner/main.cpp": "struct stat st; stat(path, &st);\n",
      "lib/main.dart": "const policy = 'https://example.com/privacy';\n",
    }),
  );
  assert.deepEqual(flutter.kinds, ["flutter"]);
  assert.deepEqual(rules(flutter), []);
  // LAContext without biometrics, or a package that may ask: a warning, not an error.
  const maybe = scan(
    project({
      "package.json": JSON.stringify({
        dependencies: { "react-native": "0.80.0", "react-native-image-picker": "8.0.0" },
      }),
      "ios/App/Info.plist": plist(str("CFBundleName", "App")),
      "ios/App/Auth.swift":
        "let ctx = LAContext()\nctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: r) { _, _ in }\n",
      "App.tsx": "export const policy = 'https://example.com/privacy';\n",
    }),
  );
  assert.deepEqual(rules(maybe), ["ios.purpose-string-likely"]);
  assert.equal(maybe.summary.error, 0);
  assert.ok(
    find(maybe, "ios.purpose-string-likely").some((f) =>
      /Face ID: ios\/App\/Auth\.swift:1 may ask/.test(f.message),
    ),
  );
});

test("Android: Wear OS minimum, library modules and commented-out targetSdk (review fixes)", () => {
  const wear = scan(
    project({
      "app/build.gradle":
        "plugins { id 'com.android.application' }\nandroid { defaultConfig { targetSdk 35 } }\n",
      "app/src/main/AndroidManifest.xml":
        '<manifest><uses-feature android:name="android.hardware.type.watch" /></manifest>',
    }),
  );
  assert.deepEqual(wear.findings, []);
  const modules = scan(
    project({
      "build.gradle": "ext {\n  targetSdkVersion = 36\n}\n",
      "lib/build.gradle":
        "plugins { id 'com.android.library' }\nandroid { defaultConfig { targetSdkVersion = 30 } }\n",
      "app/build.gradle":
        "plugins { alias(libs.plugins.android.application) }\nandroid { defaultConfig {\n  // targetSdkVersion 34\n  targetSdkVersion rootProject.ext.targetSdkVersion\n} }\n",
      "app/src/main/AndroidManifest.xml": "<manifest />",
    }),
  );
  assert.deepEqual(modules.findings, []);
  const catalog = scan(
    project({
      "gradle/libs.versions.toml": '[versions]\ntargetSdk = "35"\n',
      "app/build.gradle.kts":
        'plugins { id("com.android.application") }\nandroid { defaultConfig { targetSdk = libs.versions.targetSdk.get().toInt() } }\n',
      "app/src/main/AndroidManifest.xml": "<manifest />",
    }),
  );
  assert.deepEqual(rules(catalog), ["android.target-sdk"]);
  assert.equal(catalog.findings[0].file, "gradle/libs.versions.toml");
});

// ios.restore-purchases (3.1.1): IAP use without a restore path. Each project is a minimal iOS app.
const IAP_PLIST = { "App/Info.plist": plist(str("CFBundleName", "App")) };
const iap = (files) => rules(scan(project({ ...IAP_PLIST, ...files })));
const SK2_BUY =
  'import StoreKit\nlet ps = try await Product.products(for: ["pro"])\nlet r = try await ps[0].purchase()\n';

test("iOS restore: native StoreKit 2 needs AppStore.sync or currentEntitlements", () => {
  const without = scan(project({ ...IAP_PLIST, "App/Store.swift": SK2_BUY }));
  const [f] = find(without, "ios.restore-purchases");
  assert.equal(f.file, "App/Store.swift");
  assert.equal(f.line, 2);
  assert.equal(f.level, "warn");
  assert.match(f.message, /confirm whether any product is restorable/);
  assert.match(f.source, /developer\.apple\.com.*#in-app-purchase$/);
  for (const restore of [
    "func restore() async { try? await AppStore.sync() }",
    "for await t in Transaction.currentEntitlements {}",
  ])
    assert.ok(
      !iap({ "App/Store.swift": SK2_BUY, "App/Restore.swift": restore }).includes(
        "ios.restore-purchases",
      ),
    );
  const sk1 = iap({ "App/Store.m": "[[SKPaymentQueue defaultQueue] addPayment:p];\n" });
  assert.ok(sk1.includes("ios.restore-purchases"));
  assert.ok(
    !iap({
      "App/Store.m":
        "[[SKPaymentQueue defaultQueue] addPayment:p];\n[[SKPaymentQueue defaultQueue] restoreCompletedTransactions];\n",
    }).includes("ios.restore-purchases"),
  );
});

test("iOS restore: a restore call only in a comment still counts as missing", () => {
  const r = scan(
    project({
      ...IAP_PLIST,
      "App/Store.swift": `${SK2_BUY}// TODO: try await AppStore.sync()\n/* Transaction.currentEntitlements */\n`,
    }),
  );
  assert.equal(find(r, "ios.restore-purchases").length, 1);
});

test("iOS restore: consumables only do not fire; subscriptions and unknown types do", () => {
  const consumable = `${SK2_BUY}let t = Product.ProductType.consumable\n`;
  assert.ok(!iap({ "App/Store.swift": consumable }).includes("ios.restore-purchases"));
  const sub = scan(
    project({
      ...IAP_PLIST,
      "App/Store.swift": `${consumable}let s = Product.ProductType.autoRenewable\n`,
    }),
  );
  assert.match(
    find(sub, "ios.restore-purchases")[0].message,
    /sells non-consumable or subscription/,
  );
  const flutterCons = {
    "pubspec.yaml": "dependencies:\n  in_app_purchase: ^3.0.0\n",
    "ios/Runner/Info.plist": plist(str("CFBundleName", "App")),
    "lib/shop.dart":
      "import 'package:in_app_purchase/in_app_purchase.dart';\nfinal x = InAppPurchase.instance.buyConsumable(purchaseParam: p);\n",
  };
  assert.ok(!iap(flutterCons).includes("ios.restore-purchases"));
});

test("iOS restore: RevenueCat, react-native-iap and Flutter", () => {
  const rn = (src, dep = "react-native-iap") => ({
    "package.json": JSON.stringify({ dependencies: { "react-native": "0.76.0", [dep]: "1.0.0" } }),
    "ios/App/Info.plist": plist(str("CFBundleName", "App")),
    "src/Shop.tsx": src,
  });
  const rcBuy =
    "import Purchases from 'react-native-purchases';\nPurchases.purchasePackage(pkg);\n";
  const rc = scan(project(rn(rcBuy, "react-native-purchases")));
  assert.equal(find(rc, "ios.restore-purchases")[0].file, "src/Shop.tsx");
  assert.match(
    find(rc, "ios.restore-purchases")[0].message,
    /sells non-consumable or subscription/,
  );
  assert.ok(
    !iap(rn(`${rcBuy}Purchases.restorePurchases();\n`, "react-native-purchases")).includes(
      "ios.restore-purchases",
    ),
  );
  const rniap = "import { requestPurchase } from 'react-native-iap';\nrequestPurchase({ sku });\n";
  assert.ok(iap(rn(rniap)).includes("ios.restore-purchases"));
  assert.ok(
    !iap(rn(`${rniap}const p = await getAvailablePurchases();\n`)).includes(
      "ios.restore-purchases",
    ),
  );
  // Dependency only, no call site: names the package.
  const dep = scan(project(rn("export const x = 1;\n")));
  assert.match(find(dep, "ios.restore-purchases")[0].message, /the react-native-iap package/);
  const flutter = (extra = "") => ({
    "pubspec.yaml": "dependencies:\n  in_app_purchase: ^3.0.0\n",
    "ios/Runner/Info.plist": plist(str("CFBundleName", "App")),
    "lib/shop.dart": `import 'package:in_app_purchase/in_app_purchase.dart';\nInAppPurchase.instance.buyNonConsumable(purchaseParam: p);\n${extra}`,
  });
  assert.ok(iap(flutter()).includes("ios.restore-purchases"));
  assert.ok(
    !iap(flutter("InAppPurchase.instance.restorePurchases();\n")).includes("ios.restore-purchases"),
  );
});

test("iOS restore: an app with no IAP, or restore only in Android code, is judged correctly", () => {
  assert.ok(
    !iap({
      "App/Main.swift": "import StoreKit\nSKStoreReviewController.requestReview()\n",
    }).includes("ios.restore-purchases"),
  );
  assert.ok(
    iap({
      "App/Store.swift": SK2_BUY,
      "android/app/src/Billing.kt": "fun restorePurchases() {}\n",
    }).includes("ios.restore-purchases"),
  );
});
