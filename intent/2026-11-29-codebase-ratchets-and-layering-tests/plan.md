# Plan: Codebase ratchets and layering tests

## Files that change

- `test/ratchet.test.js` — new: reads each ratchet file and compares the current count with the recorded value.
- `test/ratchets/` — new: one JSON file per metric (readJson definitions, files that spawn git, directory walkers, token estimators, empty catches, strict argument specs, largest file), each holding its recorded value.
- `test/layering.test.js` — new: reads the layer map and fails on an upward import that is not on the allow-list.
- `test/ratchets/layers.json` — new: maps path globs to the layers core, engine, feature, host, cli, in that order.

## Order of the work

1. Count today's values and write the ratchet test with one JSON file per metric (FR-002, FR-003, FR-004, FR-005, FR-006) — `test/ratchet.test.js`, `test/ratchets/`
2. Derive the layer globs from the source, write the layer map and the allow-list, and write the layering test (FR-001) — `test/ratchets/layers.json`, `test/layering.test.js`. Blocked until the layer glob question in intent.md is answered.
3. Run both test files on the untouched tree and record the result (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `test/layering.test.js`, `test/ratchet.test.js`

## Tests that prove it

- A module importing a higher layer fails unless the pair is on the allow-list, and the allow-list shrinks when an entry is gone (FR-001) — `test/layering.test.js`
- A count above its recorded value fails for readJson definitions, files that spawn git, directory walkers and token estimators (FR-002) — `test/ratchet.test.js`
- An empty `catch {}` count above its recorded value fails (FR-003) — `test/ratchet.test.js`
- A strict-argument count below its recorded value fails (FR-004) — `test/ratchet.test.js`
- A largest-file line count above its recorded value fails (FR-005) — `test/ratchet.test.js`
- Each ratchet value is read from its own file under `test/ratchets/` (FR-006) — `test/ratchet.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because both tests use Node built-ins only and no dependency is added.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each ratchet fails when its count moves past the recorded value, and the layering test fails on an upward import not on the allow-list.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the change adds no command, env var, MCP tool or changelog entry; the program's changelog file is written at integration (plan section 12).
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no brand string; the tests read paths and counts only.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the change adds no skill and no rule.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because every ratchet value is a count taken from the tree on 2026-11-29, hand-set, and the allow-list is a list, not a weight.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no baseline is replaced and no formula is added.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is two test files, one layer map and the ratchet JSON files, with no source file changed.
