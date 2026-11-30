# Tasks: Agent drivers for vendor CLIs

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the four driver rows and the validation function, with the required-field list from `intent.md` (FR-001) — `src/drivers/table.js`, `test/drivers_table.test.js`
- [x] T002 Write one JSONL fixture per vendor from the documented formats; the Claude and Kimi formats are settled first, as `intent.md` open questions require (FR-002) — `test/fixtures/drivers/`
- [x] T003 Write one parse function per vendor and the `raw` fallback, so no call throws (FR-002) — `src/drivers/parsers.js`, `test/drivers_parsers.test.js`
- [x] T004 Write the subscription-mode launcher: scrub key variables, resolve the binary outside the project, build arguments without `--bare` or a bypass flag (FR-003) — `src/drivers/launch.js`, `test/drivers_launch.test.js`
- [x] T005 Test: A row missing a required field fails validation; the four rows pass; the model-id scan finds nothing under `src/drivers/` (FR-001, FR-004) — `test/drivers_table.test.js`
- [x] T006 Test: Every fixture line parses to the shared event shape, and an unknown or non-JSON line becomes `raw` without throwing (FR-002) — `test/drivers_parsers.test.js`
- [x] T007 Test: With key variables set in the parent, the child environment has none; the binary resolves outside the project; the arguments have no `--bare` or bypass flag (FR-003) — `test/drivers_launch.test.js`
