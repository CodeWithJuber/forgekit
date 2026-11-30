# Intent: Restore-purchases check

`forge appstore scan` should warn when an iOS app sells In-App Purchases that can be restored and the code has no way to restore them. App Review rejects such apps under guideline 3.1.1.

## Why
Apple's App Review Guidelines, 3.1.1 "In-App Purchase" (https://developer.apple.com/app-store/review/guidelines/, read 2026-11-30): "Any credits or in-game currencies purchased via in-app purchase may not expire, and you should make sure you have a restore mechanism for any restorable in-app purchases."

## Success
A project with StoreKit, RevenueCat, react-native-iap or Flutter in_app_purchase code and no restore call gets one `ios.restore-purchases` warning that names the purchase call site. A project that restores, sells only consumables, or has no IAP gets none.
