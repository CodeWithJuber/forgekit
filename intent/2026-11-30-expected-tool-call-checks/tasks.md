# Tasks: Expected tool-call checks

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests first and see them fail with the module absent (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008) — `test/trajectory.test.js`
- [x] T002 Compile and validate the expected format, with the one-pass pattern check and its limits (FR-001, FR-005, FR-006) — `src/trajectory.js`
- [x] T003 Score the calls: the order-preserving alignment for exact and in-order, the one-to-one matching for any-order, the result and score (FR-002, FR-003, FR-004, FR-007) — `src/trajectory.js`
- [x] T004 Read a recorded run's tool calls through `src/harness_trace.js` (FR-008) — `src/trajectory.js`
- [x] T005 Run the unit's checks, lint and typecheck (FR-001, FR-008) — `test/trajectory.test.js`
- [x] T006 Test: Malformed expected files are refused with errors that name the field, and bad calls with errors that name the index (FR-001) — `test/trajectory.test.js`
- [x] T007 Test: exact: identical calls pass; an extra, a repeat, a missing step and a swap fail; an optional step may be absent; `[A optional, A]` against `[A]` passes (FR-002) — `test/trajectory.test.js`
- [x] T008 Test: in-order: extras pass by default; with `allowExtra: false` an unrelated call fails and a repeat passes; a swap is out of order (FR-003) — `test/trajectory.test.js`
- [x] T009 Test: any-order: order is ignored; a step listed twice needs two calls; a general step before a specific one still matches both; `allowExtra: false` (FR-004) — `test/trajectory.test.js`
- [x] T010 Test: Argument values by deep equality, patterns on strings and on JSON text, unnamed keys ignored, missing keys and null arguments (FR-005) — `test/trajectory.test.js`
- [x] T011 Test: Refused pattern shapes (nested quantifier, repeated alternation, backreference, too long, invalid) and accepted ones; a hostile 4096-character value finishes in under 2 s; a longer value never matches (FR-006) — `test/trajectory.test.js`
- [x] T012 Test: The result shape, the score with and without required steps, empty trajectories, the size limit and determinism (FR-007) — `test/trajectory.test.js`
- [x] T013 Test: A run recorded by the harness loop gives its calls in order with arguments, without denied calls, and a check on it passes and fails as expected; a hand-written run with advisor steps, a denied inner call, cut arguments and a lost step file; a pruned run and an unknown run throw; the record is unchanged (FR-008) — `test/trajectory.test.js`
