# Tasks: Parameter registry

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Write the registry tests and the doctor tests, and see them fail (FR-001, FR-002, FR-004, FR-005) — `test/params.test.js`, `test/doctor.test.js`
- [ ] T002 Add the registry and its resolver (FR-001, FR-002, FR-005) — `source/params.json`, `src/params.js`
- [ ] T003 [P] Move the blast-radius escalation threshold into the registry and run its module's tests (FR-003) — `src/test_select.js`
- [ ] T004 [P] Move the ask threshold into the registry and run its module's tests (FR-003) — `src/preflight.js`
- [ ] T005 [P] Move the tier cutoffs into the registry and run its module's tests (FR-003) — `src/route.js`
- [ ] T006 [P] Add `forge doctor --params`, render the docs and document the registry (FR-004) — `src/doctor.js`, `src/commands.js`, `global/commands/skills/doctor/SKILL.md`, `docs/GUIDE.md`, `README.md`, `docs/EVIDENCE.md`
- [ ] T007 Test: Defaults, a valid project override, an invalid override ignored and recorded, the report shape, an unknown id throws (FR-001) — `test/params.test.js`
- [ ] T008 Test: A `scope: "user"` parameter ignores the project layer with a warning and still takes the global layer (FR-002) — `test/params.test.js`
- [ ] T009 Test: Each registry default equals the constant it replaced, and the module tests pass unchanged (FR-003) — `test/params.test.js`
- [ ] T010 Test: `doctorParams` lists every parameter with value, layer and provenance and counts the uncalibrated ones; the rendering ends with that count (FR-004) — `test/doctor.test.js`
- [ ] T011 Test: `src/params.js` imports only Node built-ins, `src/brand.js` and `src/repo_config.js` (FR-005) — `test/params.test.js`
