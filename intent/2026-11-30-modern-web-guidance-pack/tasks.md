# Tasks: Modern web guidance pack

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests and see the alias and listing tests fail on the current code (FR-001, FR-002) — `test/skill_packs.test.js`
- [x] T002 Add `PACKS["modern-web"]` at the commit that installed cleanly through the gate (FR-001) — `src/skill_packs.js`
- [x] T003 Run the skill-pack tests, lint and typecheck (FR-002, FR-003) — `test/skill_packs.test.js`
- [x] T004 Test: `parseSource("modern-web")` returns the repository, URL and pinned commit, and `modern-web@<sha>` moves the pin (FR-001) — `test/skill_packs.test.js`
- [x] T005 Test: Every curated pack has a 40-hex commit and a real `pinnedOn` date, and `gemini` and `modern-web` are both listed (FR-002) — `test/skill_packs.test.js`
- [x] T006 [P] Test: The existing skill-pack tests pass unchanged (FR-003) — `test/skill_packs.test.js`
