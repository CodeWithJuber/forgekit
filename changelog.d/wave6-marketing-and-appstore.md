### Added

- **`forge discover-audit` finds near-duplicate pages**, such as programmatic SEO pages built from
  one template with a city or product swapped. Text most pages share (navigation, footer) is left
  out, pages are compared by word 4-shingles with MinHash and LSH banding, and each candidate
  pair is confirmed by exact Jaccard similarity of at least 0.8 (hand-set). Each group is a
  warning that cites Google's canonicalization page and spam policies. A pair that a canonical
  settles is not reported; canonicals are matched by path only, ignoring the host. Only the first
  2,000 shingles of a page are compared, and a note says when that cap may have made a group
  wrong. The audit reads 50 pages from a folder and 20 from a URL by default, so a large template
  section is judged on a sample.
- **`forge appstore` warns when In-App Purchase has no restore path** (`ios.restore-purchases`,
  guideline 3.1.1: "you should make sure you have a restore mechanism for any restorable in-app
  purchases"). It finds StoreKit 2 and 1, RevenueCat, react-native-iap, expo-iap,
  expo-in-app-purchases, Flutter `in_app_purchase` and cordova-plugin-purchase, and accepts
  `AppStore.sync()`, `restoreCompletedTransactions`, `restorePurchases` or
  `getAvailablePurchases` as the restore path. Consumables-only apps are skipped. Built-in
  restore UI (StoreKit's `SubscriptionStoreView`, RevenueCat paywalls) is not recognised, and an
  API name inside a string still counts, so a person confirms in App Store Connect which
  products are restorable.
