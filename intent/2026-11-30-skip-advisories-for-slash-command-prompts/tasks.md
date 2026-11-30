# Tasks: Skip advisories for slash-command prompts

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 [P] Write the failing tests (FR-001, FR-002, FR-003, FR-004) — `test/prompt_wrappers.test.js`
- [ ] T002 [P] Add the leaf module (FR-001, FR-002, FR-003) — `src/prompt_wrappers.js`
- [ ] T003 [P] Switch `src/deja.js` to the module (FR-001, FR-003) — `src/deja.js`
- [ ] T004 [P] Switch the hook entry to the module and pass the task text to every producer (FR-001, FR-002, FR-004) — `src/cortex_hook_main.js`
- [ ] T005 Test: Unit tests of wrapper detection, raw and expanded slash-command parsing, and paths and sentences that are not commands (FR-001, FR-003)
- [ ] T006 Test: Unit tests of `promptTask` for a bare command, a command with arguments, a wrapper and an ordinary prompt (FR-002)
- [ ] T007 Test: End-to-end: the real preflight hook entry on a bare slash-command payload prints nothing, in both forms, and an ordinary prompt still prints an advisory (FR-002, FR-003)
- [ ] T008 [P] Test: `test/hook_latency.test.js` unchanged and passing (FR-004)
