# Plan: Repo-derived test selection

## Files that change

- `src/repo_profile.js` — new: `profileOf(root)` (from the detected stack) and the default profile.
- `src/test_select.js` — the classifier reads its patterns from a profile; forgekit paths removed.
- `src/development.js` — passes the repository's profile to the classifier.
- `scripts/smart-test-select.mjs` — keeps forgekit's own patterns for forgekit's CI.
- `test/test_select.test.js` — the characterisation test and the no-forgekit-paths scan.
- `test/repo_profile.test.js` — new: profiles and classification for temporary repositories.
- `test/development.test.js` — updated only if the changed call needs it.

## Order of the work

1. Write the characterisation test for forgekit change sets and see it pass on the unchanged code (FR-001) — `test/test_select.test.js`
2. Add the repo profile with its tests (FR-003) — `src/repo_profile.js`, `test/repo_profile.test.js`
3. Make the classifier read a profile, move forgekit's patterns to the CI script, and pass the profile from the callers (FR-002, FR-004) — `src/test_select.js`, `src/development.js`, `scripts/smart-test-select.mjs`, `test/development.test.js`

## Tests that prove it

- Pinned classification of a fixed sample of forgekit change sets (FR-001) — `test/test_select.test.js`
- No forgekit path pattern in `src/test_select.js` (FR-002) — `test/test_select.test.js`
- `profileOf` for JavaScript, Python and Go repositories in temporary folders (FR-003) — `test/repo_profile.test.js`
- One source file changed in a Python and in a Go repository classifies as `medium` (FR-004) — `test/repo_profile.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses Node built-ins and existing modules only.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the Python and Go classification tests fail on the current code.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no user-facing brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credentials.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the existing blast-radius threshold is unchanged and no new one is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one new module, one edited classifier and its callers.
