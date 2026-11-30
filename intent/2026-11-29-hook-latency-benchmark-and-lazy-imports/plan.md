# Plan: Hook latency benchmark and lazy imports

## Files that change

- `bench/hooks.mjs` — new: the hook start-up suite.
- `bench/bench.mjs` — runs the hook suite with the others.
- `src/cortex_hook_main.js` — mode-specific modules load lazily.
- `test/bench.test.js` — the hook suite reports p50 and p95 per event.
- `test/hook_latency.test.js` — new: the module count for `capture` mode.

## Order of the work

1. Add the hook start-up suite and its test, and record the numbers before any change (FR-001) — `bench/hooks.mjs`, `bench/bench.mjs`, `test/bench.test.js`
2. Write the module-count test and see it fail on the current code (FR-002) — `test/hook_latency.test.js`
3. Move mode-specific imports into their branches until the count test passes, and run the existing cortex hook tests (FR-002, FR-003) — `src/cortex_hook_main.js`

## Tests that prove it

- The hook suite reports p50 and p95 for every event and a floor (FR-001) — `test/bench.test.js`
- `capture` mode loads at most 25 modules (FR-002) — `test/hook_latency.test.js`
- The existing cortex hook tests pass unchanged (FR-003) — `test/cortex_hook_main.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses Node built-ins only.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; this change only measures and trims the JS path.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the module-count test fails on the current code.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no user-facing brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credentials.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the 25-module limit is labelled hand-set in the spec and in the test.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one benchmark file, one edited entry point and two tests.
