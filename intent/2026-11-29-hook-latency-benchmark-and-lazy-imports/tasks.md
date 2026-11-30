# Tasks: Hook latency benchmark and lazy imports

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Add the hook start-up suite and its test, and record the numbers before any change (FR-001) — `bench/hooks.mjs`, `bench/bench.mjs`, `test/bench.test.js`
- [x] T002 Write the module-count test and see it fail on the current code (FR-002) — `test/hook_latency.test.js`
- [x] T003 [P] Move mode-specific imports into their branches until the count test passes, and run the existing cortex hook tests (FR-002, FR-003) — `src/cortex_hook_main.js`
- [x] T004 Test: The hook suite reports p50 and p95 for every event and a floor (FR-001) — `test/bench.test.js`
- [x] T005 Test: `capture` mode loads at most 25 modules (FR-002) — `test/hook_latency.test.js`
- [x] T006 [P] Test: The existing cortex hook tests pass unchanged (FR-003) — `test/cortex_hook_main.test.js`
