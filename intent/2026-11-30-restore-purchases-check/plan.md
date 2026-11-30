# Plan: Restore-purchases check

## Files that change

`src/appstore_rules.js`, `src/appstore.js`, `test/appstore.test.js`.

## Order of the work

1. Add the rule and the pattern constants (IAP_USE, RESTORE_PATH, IAP_CONSUMABLE, IAP_RESTORABLE) to `src/appstore_rules.js` (FR-001..FR-003, FR-005).
2. Add the check after `ios.external-purchase` in `iosFindings` in `src/appstore.js`, reusing `hit`, `firstHit` and `deps` (FR-002, FR-004..FR-007).
3. Add tests to `test/appstore.test.js` in the existing fixture style (FR-001..FR-008).
4. Run the unit check, lint and typecheck.

## Tests that prove it

`test/appstore.test.js`: five restore tests, which fail without the change because the rule id is unknown. FR-001, FR-008 are checked by the existing rules-table test and the full file passing.

Risk: false positives where restore lives outside the tree. Rollback: revert the commit; no other file depends on the rule.

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because no dependency is added.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the new tests expect a rule that does not exist before the change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass for the docs check, which does not list appstore rules; the skill and GUIDE text is left to the coordinator at integration.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the messages print no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the scan reads local files only.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the reason is Apple's published guideline 3.1.1; no skill is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the marker lists are labelled hand-set in the spec and the code has no numeric threshold.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is used.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one rule, one check and its tests.
