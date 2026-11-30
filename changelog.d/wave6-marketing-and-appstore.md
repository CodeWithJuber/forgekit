### Added

- **`forge experiment`** plans and reads an A/B test and a funnel with the maths shown, and
  prints the answer first, then the method. `size` gives visitors per arm for a two-proportion
  z test; `srm` checks the traffic split against the plan with Pearson's chi-square and exits 1 on
  a mismatch (p below 0.001); `compare` gives the difference and relative lift with score
  intervals, the p-value, and a second, anytime-valid interval that stays valid however often you
  look; `funnel` gives each step's conversion with exact intervals and the biggest drop, from
  `name:count,…`, a JSON file or a CSV file; `utm` lints UTM-tagged links against GA4's nine
  campaign parameters and exits 1 on an error. Rates may be written as `5%`; `--json` everywhere.
  No network and no model.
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
- **`forge mail-audit <domain> [--selector <s>]…`** checks whether a domain's mail can be
  delivered and trusted, from DNS: MX and null MX (RFC 7505), SPF (one record, the 10-lookup and
  2-void-lookup limits counted through every include and redirect, loops, `+all`, `ptr`), DKIM
  keys at the selectors you name (revoked, RSA under 1024 or 2048 bits, Ed25519 size), DMARC
  (RFC 9989: policy, a `rua` with a valid `mailto:` or `https:` URI, repeated tags, `pct`, `t=y`,
  alignment), Google's and Yahoo's sender rules, MTA-STS (the record, the policy file and its
  `mx` lines against the real MX hosts), TLS-RPT and BIMI. Each finding cites its RFC or the
  vendor's page; it exits 1 on an error. It makes live DNS queries and, only when the domain
  publishes an MTA-STS record and the policy host resolves to public addresses, one HTTPS GET of
  the policy file, without following redirects.
