# Tasks: Capture hook without the verify closure

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Write the equivalence test for both import paths (FR-004) — `test/code_state.test.js`
- [ ] T002 Tighten the real-payload module-count test and see it fail on the current code (FR-003) — `test/hook_latency.test.js`
- [ ] T003 Move the evidence key reader and `evidenceMac` into the new leaf module and the code-state code into its own module, with re-exports from verify (FR-001, FR-005) — `src/evidence_mac.js`, `src/code_state.js`, `src/verify.js`
- [ ] T004 Point the session trail at the new modules (FR-002) — `src/session.js`
- [ ] T005 Run the ratchet, layering and boundary tests and the verify, session and gate suites (FR-005) — `test/ratchet.test.js`, `test/layering.test.js`, `test/boundary.test.js`
- [ ] T006 Test: `computeCodeState` and `evidenceMac` agree through both paths, and the re-exports are the same objects (FR-001, FR-004) — `test/code_state.test.js`
- [ ] T007 Test: `src/session.js` reaches neither `src/verify.js` nor its closure, seen through the capture module count (FR-002, FR-003) — `test/hook_latency.test.js`
- [ ] T008 Test: The ratchets, the layering allow-list and the boundary lists do not get worse (FR-005) — `test/ratchet.test.js`, `test/layering.test.js`, `test/boundary.test.js`
