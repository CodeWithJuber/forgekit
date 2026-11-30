# Tasks: Persona state for synthetic users

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the schema and the examples (FR-001, FR-002, FR-003) — `data/personas/persona-state.schema.json`
- [x] T002 Write the tests and see them fail without the module (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/persona_state.test.js`
- [x] T003 Write the validator and the real-person check (FR-004, FR-005, FR-006, FR-007) — `src/persona_state.js`
- [x] T004 Write the prompt renderer, `applyEvent` and `personaStatus` (FR-008, FR-009, FR-010, FR-011) — `src/persona_state.js`
- [x] T012 Test: The rule and event shapes in the schema are exactly those of FR-002 and FR-009; the module header cites arXiv:2603.03303 (FR-002, FR-012) — `test/persona_state.test.js`
- [x] T005 Test: The schema uses only keywords the validator supports, and every example is valid and fictional, covers a novice, a hurried expert and 2 accessibility needs (FR-001, FR-003) — `test/persona_state.test.js`
- [x] T006 Test: Errors name the field path for a wrong type, a missing key, an unknown key, a bad enum, a range, a length and a duplicate id, and never throw on odd input (FR-004, FR-005) — `test/persona_state.test.js`
- [x] T007 Test: `__proto__`, `constructor` and `prototype` keys are reported by path and pollute nothing; a class instance is refused (FR-006) — `test/persona_state.test.js`
- [x] T008 Test: A full name, a title, an email, a handle, a profile address and a phone number are refused; the examples and common place names pass (FR-007) — `test/persona_state.test.js`
- [x] T009 Test: The prompt of a worst-case persona is within `MAX_PROMPT_CHARS`, and an invalid persona throws with paths (FR-008) — `test/persona_state.test.js`
- [x] T010 Test: `applyEvent` gives equal results twice, leaves its input unchanged, applies each rule effect, scales by severity, stays in bounds after 200 events and still validates (FR-009, FR-010) — `test/persona_state.test.js`
- [x] T011 Test: `personaStatus` returns given-up, done and active (FR-011) — `test/persona_state.test.js`
