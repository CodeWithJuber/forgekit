# Plan
1. Tests first (test/bench.test.js): copy from checkouts named `bench` and `other`, same count;
   empty-atlas refusal; loadavg recorded.
2. bench/bench.mjs: export `copyRepo(root)` with relative-path filter, `assertAtlasIndexed`,
   catch in main, add `loadavg` to environment().
3. Run `npm run bench`; fix the prose F1 in reports/benchmarks.md.
Rollback: revert the commit.

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because only Node built-ins are used.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because test/bench.test.js covers FR-001 to FR-007 and fails before the change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, MCP tool or env var is added; reports/benchmarks.md is regenerated.
- C5 (MUST take brand strings from `src/brand.js`.): pass because no brand string is printed.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because nothing touches credentials.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold or weight is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because one script and its test change.
