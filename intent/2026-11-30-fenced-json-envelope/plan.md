# Plan: Fenced JSON envelope

## Files that change
- `src/harness_router.js`: add `unwrapFencedObject`, use it at the code step.
- `test/harness_fenced_envelope.test.js`, `test/fixtures/harness/fenced-envelope-reply.txt`: new.

## Order of the work
1. Fixture and tests, run them red (FR-001 to FR-006).
2. Add the helper and use it in `message()`.
3. Run the router tests, lint and typecheck.

## Tests that prove it
`test/harness_fenced_envelope.test.js` covers FR-001, FR-002, FR-003, FR-004, FR-005 and FR-006; `test/harness_router.test.js` keeps the unfenced behaviour.

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because no dependency is added.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the fenced-reply tests fail on the old code (the reply stayed raw) and pass now.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, variable or tool changes; the coordinator adds the changelog entry.
- C5 (MUST take brand strings from `src/brand.js`.): pass because no brand text is added.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because only the reply text is parsed.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because none is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold is added; the 2 MiB reply cap already exists.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned.
- C10 (SHOULD keep each change small enough to review alone.): pass because it is one helper and one test file.
