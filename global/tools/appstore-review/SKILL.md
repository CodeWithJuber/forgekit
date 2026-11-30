---
name: appstore-review
description: Check an iOS or Android app against App Store and Google Play rules before it is submitted. Use it before an App Store or Play submission, after a rejection (ITMS-91053, guideline 5.1.1, 4.8, 2.1, target API level, restricted permissions), or when the user asks about privacy manifests, purpose strings, required-reason APIs, Data safety, account deletion or app review readiness. It works for native iOS, native Android, React Native, Expo, Flutter and Capacitor projects. It runs `forge appstore scan`, fixes what the files can fix, and lists what a person still has to decide.
---

# appstore-review: get an app ready for review

Detect → scan → fix errors → check warnings against the cited rule → fill the store forms →
submit. A clean scan is not an approval. Reviewers test the running app, its metadata and its
business model, and no file scan sees those.

## Steps

1. **Detect.** Run `forge appstore scan --json` in the app's root. Read `kinds` (expo,
   react-native, flutter, capacitor, native-ios, native-android) and `platforms`. Scan only the
   platform being submitted with `--platform ios` or `--platform android`.
2. **Fix every error.** Each finding has a `fix` and a `source` (Apple's or Google's own page).
   - `ios.purpose-string`: add the key named in the message to Info.plist (Expo:
     `expo.ios.infoPlist` in app.json). Write a real sentence that says what the app does with the
     resource.
   - `ios.privacy-manifest` and `ios.required-reason`: add `PrivacyInfo.xcprivacy` to the app
     target and declare each category the message names, with the reason that matches the use.
     Pick the reason from the source page. Never pick one just to silence the check.
   - `ios.required-reason-code`: replace a reason code that is not approved for its category.
   - `android.target-sdk`: raise `targetSdk` to 36 (Expo: `expo-build-properties`), then build
     and test on Android 16, because behaviour changes come with the new target.
3. **Check each warning against its source.** Warnings are heuristics. For example, account
   creation is found by name, and a deletion path may exist under another name. Confirm in the
   code or the running app, fix what is real, and say why the rest are fine.
   - `ios.restore-purchases` (guideline 3.1.1: "you should make sure you have a restore
     mechanism for any restorable in-app purchases"): the app uses In-App Purchase (StoreKit,
     RevenueCat, react-native-iap, Flutter `in_app_purchase`, cordova-plugin-purchase) and no
     restore call was found. Fix it with a Restore Purchases control that calls
     `AppStore.sync()` (StoreKit 2) or `restoreCompletedTransactions` (StoreKit 1), or the
     library's `restorePurchases` or `getAvailablePurchases`. Apple says to call
     `AppStore.sync()` only after a user action. An app that sells only consumables is skipped,
     because consumables cannot be restored. Whether a product is restorable is set in App Store
     Connect, so a person confirms the product types there. The check has gaps:
     - an API name inside a string literal still counts as a restore path, so a real gap can be
       missed;
     - built-in restore UI (StoreKit's `SubscriptionStoreView`, RevenueCat paywalls) is not
       recognised, so an app that relies on it can still get the warning;
     - expo-in-app-purchases restores through `getPurchaseHistoryAsync`, which the check does
       not count, so such an app gets the warning.
4. **Fill the store forms from the findings.** The App Privacy answers in App Store Connect must
   match the privacy manifest. Google Play's Data safety form must cover each permission listed
   by `android.data-safety`. Restricted permissions (QUERY_ALL_PACKAGES, background location,
   photo and video, SMS and call log, all files access) need a declaration in Play Console, or
   should be removed.
5. **Run your own toolkit too, if you have one.** `--with "<command>"` runs a checker you
   installed yourself in the project folder, and adds its exit code and output to the report.
   forgekit ships none of its rules.
6. **Report.** List what was fixed, what was checked and found fine (with the reason), and what
   only a person can do: App Store Connect metadata, screenshots, demo account, review notes.

## Rules

- Never weaken a finding to pass. Never add a reason code or a purpose string that does not
  match what the app does. A wrong declaration is worse than a missing one.
- A rule at `info` level was not confirmed on the official page with its current wording.
  Read the cited guideline before you act on it.
- Store rules change. Every rule shows the date it was checked (`forge appstore rules`). When a
  rejection cites something newer, trust the rejection and the current page.

## Limits

- It reads files only. It cannot see server-side behaviour, in-app purchase setup, the content
  people see, or metadata. Many rejections come from those.
- Detection is by API names and known packages. Code reached through reflection, a remote
  config or an SDK's own native code can hide usage. SDKs need their own privacy manifests.
- Payment and storefront rules (3.1.1) depend on what is sold and where. The scan notes that a
  payment SDK is present and warns when In-App Purchase has no restore path. It cannot see which
  products App Store Connect defines.
