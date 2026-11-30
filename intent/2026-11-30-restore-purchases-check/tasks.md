# Tasks: Restore-purchases check

- [x] T001 Add the rule and pattern constants (FR-001, FR-002, FR-003, FR-005) — `src/appstore_rules.js`
- [x] T002 Add the detection in iosFindings (FR-002, FR-004, FR-005, FR-006, FR-007) — `src/appstore.js`
- [x] T003 Test: StoreKit 2 and 1 with and without a restore call; comment-only restore counts as missing (FR-003, FR-004) — `test/appstore.test.js`
- [x] T004 Test: RevenueCat, react-native-iap and Flutter, with and without restore; dependency-only message (FR-002, FR-004) — `test/appstore.test.js`
- [x] T005 Test: consumables only gives no finding, subscriptions fire, no IAP gives none, Android code ignored (FR-005, FR-006, FR-007) — `test/appstore.test.js`
- [x] T006 Run the unit check, lint and typecheck (FR-008) — `test/appstore.test.js`
