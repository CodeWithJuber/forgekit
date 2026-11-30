# Tasks: Atlas stat cache

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Add the benchmark and record the numbers before any change (FR-006) — `bench/atlas_stale.mjs`
- [ ] T002 Write the read-count, byte-identity, window and old-cache tests and see the read counts fail on the current code (FR-002, FR-003, FR-004, FR-005) — `test/atlas_stat_cache.test.js`
- [ ] T003 [P] Record size and mtime in the cache, skip the read in `build()` and `isStale()` for unchanged files outside the 2 s window, and accept the old cache format (FR-001, FR-003, FR-004, FR-005) — `src/atlas.js`
- [ ] T004 Run the benchmark again and the atlas test suites (FR-004, FR-006) — `bench/atlas_stale.mjs`
- [ ] T005 Test: An unchanged rebuild and `isStale()` read zero files on a fixture with old mtimes; after one same-size edit with a new mtime exactly one is read (FR-001, FR-003, FR-004) — `test/atlas_stat_cache.test.js`
- [ ] T006 Test: A same-size edit that restores an mtime inside the 2 s window is seen; outside the window it is not, the stated limit (FR-001) — `test/atlas_stat_cache.test.js`
- [ ] T007 Test: An unchanged rebuild, and a rebuild after an edit, write `atlas.json` byte-identical to a cold build (FR-002) — `test/atlas_stat_cache.test.js`
- [ ] T008 Test: `isStale()` still compares by content when the atlas it is given is older than the cache (FR-004) — `test/atlas_stat_cache.test.js`
- [ ] T009 Test: A cache in the old single-line format is accepted, re-hashed once, and then skipped (FR-005) — `test/atlas_stat_cache.test.js`
- [ ] T010 [P] Test: The existing atlas tests pass unchanged (FR-004) — `test/atlas.test.js`
- [ ] T011 Test: The benchmark prints three rows with medians (FR-006) — `bench/atlas_stale.mjs`
