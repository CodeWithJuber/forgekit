# Plan: Capture hook without the verify closure

## Files that change

- `src/evidence_mac.js` — new leaf module: the evidence key reader and `evidenceMac`, moved from `src/verify.js`.
- `src/code_state.js` — new: `computeCodeState`, its helpers, the git wrappers and `withVerificationGit`, moved from `src/verify.js`.
- `src/verify.js` — the moved code goes; it imports what it still calls and re-exports every moved name it exported before.
- `src/session.js` — imports from the two new modules instead of `src/verify.js`.
- `test/code_state.test.js` — new: both import paths give the same results and the same function objects.
- `test/hook_latency.test.js` — the real-payload test asserts at most 30 modules and none of the verify closure.
- `test/ratchets/layering-allowlist.json` — only if an allow-listed pair disappears; nothing is added.

## Order of the work

1. Write the equivalence test for both import paths (FR-004) — `test/code_state.test.js`
2. Tighten the real-payload module-count test and see it fail on the current code (FR-003) — `test/hook_latency.test.js`
3. Move the evidence key reader and `evidenceMac` into the new leaf module and the code-state code into its own module, with re-exports from verify (FR-001, FR-005) — `src/evidence_mac.js`, `src/code_state.js`, `src/verify.js`
4. Point the session trail at the new modules (FR-002) — `src/session.js`
5. Run the ratchet, layering and boundary tests and the verify, session and gate suites (FR-005) — `test/ratchet.test.js`, `test/layering.test.js`, `test/boundary.test.js`

## Tests that prove it

- `computeCodeState` and `evidenceMac` agree through both paths, and the re-exports are the same objects (FR-001, FR-004) — `test/code_state.test.js`
- `src/session.js` reaches neither `src/verify.js` nor its closure, seen through the capture module count (FR-002, FR-003) — `test/hook_latency.test.js`
- The ratchets, the layering allow-list and the boundary lists do not get worse (FR-005) — `test/ratchet.test.js`, `test/layering.test.js`, `test/boundary.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change only moves existing code between files and uses Node built-ins only.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added or touched.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the tightened module-count test fails on the current code (75 modules, `src/verify.js` loaded) and `test/code_state.test.js` cannot import `src/code_state.js` before it exists.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable, MCP tool or user-visible behaviour changes.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the moved code keeps its existing text byte-identical and the change adds no new brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the only key involved is the machine-local evidence key, read from the same path as before, and no vendor credential is touched.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the 30-module limit is labelled hand-set in the spec and in the test comment.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula or baseline changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because it is one move into two new modules, a one-line import change in `src/session.js` and two tests.
