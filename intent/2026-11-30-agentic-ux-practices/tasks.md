# Tasks: agentic-UX practices (wave 10)

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Write the tests for the off switch and see them fail, then add `recallDisabled` and the guard check (FR-017) — `test/cortex_hook_main.test.js`
- [ ] T002 Build the gate test-first: one test per FAIL and WEAK trigger, the 16 matrix cells, the CLI exit codes (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/method_ux.js`
- [ ] T003 [P] Build the report test-first: fixtures for every rate, the zero-denominator rule, the tripwire and the revert log (FR-012, FR-013, FR-014, FR-015, FR-016) — `src/harness_ux.js`
- [ ] T004 [P] Write the skill and references from the four reports, with every number sourced (FR-001, FR-002, FR-003, FR-004) — `global/tools/agentic-ux/SKILL.md`
- [ ] T005 [P] Wire the registry in place, render the docs and write the changelog (FR-011, FR-016) — `src/commands.js`
- [ ] T006 Run the gate on the dogfood file and report its result (FR-008) — `intent/2026-11-30-agentic-ux-practices/agent-ux.json`
- [ ] T007 Add the fifth report's principles to the references and write the skill test first (FR-002, FR-003, FR-018, FR-019) — `test/agentic_ux_skill.test.js`
- [ ] T008 Add the Rule of Two FAIL and the new WEAKs to the gate, test-first (FR-020, FR-021) — `src/method_ux.js`
- [ ] T009 Declare the new fields in the dogfood file and run the gate again (FR-022) — `intent/2026-11-30-agentic-ux-practices/agent-ux.json`
- [ ] T010 Test: Each FAIL trigger, each WEAK trigger, every matrix cell, deep input and non-object input (FR-006, FR-007, FR-008, FR-009) — `test/method_ux.test.js`
- [ ] T011 Test: The CLI: missing file, invalid JSON, unknown subcommand, and PASS, WEAK and FAIL exit codes; `check value` unchanged (FR-010, FR-011) — `test/method_ux.test.js`
- [ ] T012 Test: END_STATES for every status, plus a drift guard over the loop's statuses (FR-013) — `test/harness_ux.test.js`
- [ ] T013 Test: Rates with num/den, null on a zero denominator, the tripwire below and above 20 samples, invalid limits, and idempotent revert (FR-012, FR-014, FR-015, FR-016) — `test/harness_ux.test.js`
- [ ] T014 Test: `FORGE_RECALL=0/false/off/NO` drops the lessons and keeps the orientation (FR-017) — `test/cortex_hook_main.test.js`
- [ ] T015 [P] Test: `recall-load.sh` prints nothing with `FORGE_RECALL=0` and the index otherwise (FR-017) — `test/hook_budget.test.js`
- [ ] T016 [P] Test: The skill passes the skill and intent suites (FR-001, FR-004, FR-005) — `test/skills.test.js`
- [ ] T017 Test: Every reference is linked and exists, SKILL.md stays within its size limits, every percentage paragraph carries a source, and each fifth-report principle has its anchor phrase in its reference (FR-001, FR-002, FR-003, FR-018, FR-019) — `test/agentic_ux_skill.test.js`
- [ ] T018 Test: The Rule of Two FAIL and each new WEAK fire alone, and a file without the new sections keeps its verdict (FR-020, FR-021) — `test/method_ux.test.js`
- [ ] T019 Test: The dogfood file runs through the gate in a test, and its verdict and named findings are pinned (FR-022) — `test/method_ux.test.js`
