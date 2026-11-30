# Plan: Atlas stat cache

## Files that change

- `src/atlas.js` — the walk keeps each file's stat; the cache gets a stat-table first line; `build()` and `isStale()` skip unchanged files and take an optional `read`.
- `test/atlas_stat_cache.test.js` — new: read counts, byte-identical output, the window, old caches.
- `bench/atlas_stale.mjs` — new: medians of a cold build, an unchanged rebuild and `isStale()`.

## Order of the work

1. Add the benchmark and record the numbers before any change (FR-006) — `bench/atlas_stale.mjs`
2. Write the read-count, byte-identity, window and old-cache tests and see the read counts fail on the current code (FR-002, FR-003, FR-004, FR-005) — `test/atlas_stat_cache.test.js`
3. Record size and mtime in the cache, skip the read in `build()` and `isStale()` for unchanged files outside the 2 s window, and accept the old cache format (FR-001, FR-003, FR-004, FR-005) — `src/atlas.js`
4. Run the benchmark again and the atlas test suites (FR-004, FR-006) — `bench/atlas_stale.mjs`

## Tests that prove it

- An unchanged rebuild and `isStale()` read zero files on a fixture with old mtimes; after one same-size edit with a new mtime exactly one is read (FR-001, FR-003, FR-004) — `test/atlas_stat_cache.test.js`
- A same-size edit that restores an mtime inside the 2 s window is seen; outside the window it is not, the stated limit (FR-001) — `test/atlas_stat_cache.test.js`
- An unchanged rebuild, and a rebuild after an edit, write `atlas.json` byte-identical to a cold build (FR-002) — `test/atlas_stat_cache.test.js`
- `isStale()` still compares by content when the atlas it is given is older than the cache (FR-004) — `test/atlas_stat_cache.test.js`
- A cache in the old single-line format is accepted, re-hashed once, and then skipped (FR-005) — `test/atlas_stat_cache.test.js`
- The existing atlas tests pass unchanged (FR-004) — `test/atlas.test.js`
- The benchmark prints three rows with medians (FR-006) — `bench/atlas_stale.mjs`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses Node built-ins only and does not touch `package.json`.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the change is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the read-count tests in `test/atlas_stat_cache.test.js` fail on the current code, which reads every file.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes; the new `read` option is internal to the module's callers and tests.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no user-facing brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change reads only repository files and the atlas cache.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the 2-second window is labelled hand-set in the spec and in the code comment next to `RACY_MS`.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes; the content hash stays the check for every file the stat test does not clear.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module, one new test file and one new benchmark script.
