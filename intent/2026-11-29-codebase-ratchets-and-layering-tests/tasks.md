# Tasks: Codebase ratchets and layering tests

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Count today's values and write the ratchet test with one JSON file per metric (FR-002, FR-003, FR-004, FR-005, FR-006) — `test/ratchet.test.js`, `test/ratchets/`
- [x] T002 Derive the layer globs from the source, write the layer map and the allow-list, and write the layering test (FR-001) — `test/ratchets/layers.json`, `test/layering.test.js`. Blocked until the layer glob question in intent.md is answered.
- [x] T003 Run both test files on the untouched tree and record the result (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `test/layering.test.js`, `test/ratchet.test.js`
- [x] T004 Test: A module importing a higher layer fails unless the pair is on the allow-list, and the allow-list shrinks when an entry is gone (FR-001) — `test/layering.test.js`
- [x] T005 Test: A count above its recorded value fails for readJson definitions, files that spawn git, directory walkers and token estimators (FR-002) — `test/ratchet.test.js`
- [x] T006 Test: An empty `catch {}` count above its recorded value fails (FR-003) — `test/ratchet.test.js`
- [x] T007 Test: A strict-argument count below its recorded value fails (FR-004) — `test/ratchet.test.js`
- [x] T008 Test: A largest-file line count above its recorded value fails (FR-005) — `test/ratchet.test.js`
- [x] T009 Test: Each ratchet value is read from its own file under `test/ratchets/` (FR-006) — `test/ratchet.test.js`
