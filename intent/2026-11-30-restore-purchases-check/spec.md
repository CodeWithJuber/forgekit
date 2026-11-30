# Spec: Restore-purchases check

## Sources (read 2026-11-30)
- Guideline 3.1.1, quoted in intent.md. The page does not say which purchase types are "restorable"; the type split below comes from the StoreKit pages.
- StoreKit `AppStore.sync()` (developer.apple.com/documentation/storekit/appstore/sync()): "Include some mechanism in your app, such as a Restore Purchases button, to let users restore their Apple In-App Purchases." Call it only after an explicit user action.
- `Transaction.currentEntitlements`: emits non-consumable purchases and current subscriptions; "Consumable Apple In-App Purchases also don't appear".
- `SKPaymentQueue.restoreCompletedTransactions()`: "Asks the payment queue to restore previously completed purchases." It has no effect on consumables.
- RevenueCat https://www.revenuecat.com/docs/getting-started/restoring-purchases: `restorePurchases` on iOS, React Native, Flutter, Capacitor, Cordova.
- react-native-iap https://hyochan.github.io/react-native-iap/docs/api/methods/core-methods: `getAvailablePurchases()` "Restore non-consumables and subscriptions"; the `useIAP` hook returns `restorePurchases`.
- Flutter https://pub.dev/packages/in_app_purchase: `InAppPurchase.instance.restorePurchases()`, `buyConsumable`, `buyNonConsumable`.
- cordova-plugin-purchase API doc: `restorePurchases()`, "This method exists to cover an Apple AppStore requirement."
- Not confirmed on any page I could read, so not used as restore evidence: expo-iap, expo-in-app-purchases (`getPurchaseHistoryAsync`) and the capacitor-community plugin names. expo-iap and expo-in-app-purchases are detected as IAP use by package name only. The Apple pages and the README of react-native-iap were read through the documentation JSON or the docs site; the WebFetch tool summarised them.

## Requirements
- FR-001: (tested by the rules-table test and the restore tests) Rule `ios.restore-purchases` (platform ios, level warn, source the 3.1.1 anchor) exists in RULES with the same fields as its neighbours.
- FR-002: IAP use is found from native StoreKit 2 (`Product.products(`), StoreKit 1 (`SKPaymentQueue`, `SKProductsRequest`), RevenueCat iOS (`import RevenueCat`), imports of the cross-platform libraries in JS, TS and Dart, and the same libraries as package.json or pubspec.yaml dependencies. `import StoreKit` alone is not IAP use.
- FR-003: A restore path is any of `AppStore.sync(`, `Transaction.currentEntitlements`, `restoreCompletedTransactions`, `restorePurchases`, `restoreTransactions`, `getAvailablePurchases` in app code outside test folders. Comments do not count.
- FR-004: IAP use and no restore path gives one finding that names the call site (or the package when only a dependency exists).
- FR-005: Consumables-only (a consumable marker and no non-consumable, subscription or RevenueCat marker) gives no finding.
- FR-006: Consumable status unknown gives the warning with text asking to confirm whether any product is restorable; clear non-consumable or subscription use says so.
- FR-007: Code in android/, macos/, linux/, windows/ and web/ folders neither shows IAP use nor counts as a restore path.
- FR-008: Existing rules and tests are unchanged (the existing tests in test/appstore.test.js still pass).

## Design
New rule `ios.restore-purchases` in `src/appstore_rules.js`, with the constants IAP_USE, RESTORE_PATH, IAP_CONSUMABLE and IAP_RESTORABLE. `iosFindings` in `src/appstore.js` uses the same `hit`/`firstHit`/`deps` helpers as `ios.external-purchase`. Comments are stripped before matching. The marker lists are hand-set.

## Areas of concern
- Regex on source cannot see which products App Store Connect defines; the rule is a warning, not an error.
- `Transaction.currentEntitlements` alone reads entitlements and may lack a user-facing button; Apple's pages treat it as the way to know what a customer owns, so it counts as a restore path.
- A restore call in a dependency or a shared module outside the scanned tree is missed (false positive).

## Clarifications
- Severity: warn, because the rule cannot prove the products are restorable.
- Consumables detection is a hand-set marker list (IAP_CONSUMABLE, IAP_RESTORABLE in src/appstore_rules.js), not calibrated.
