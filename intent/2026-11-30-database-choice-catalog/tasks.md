# Tasks: Database choice catalog

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 [P] Read each vendor's release page and documentation on 2026-11-30 and record the version and the facts each page states, with its URL (FR-003, FR-004) — `intent/2026-11-30-database-choice-catalog/spec.md`
- [x] T002 [P] Write the criteria, options, facts, questions and trial in the contract's shape, leaving out every fact no page confirmed (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `data/choices/databases.json`
- [x] T003 Write the contract check and the broken-copy cases, and run them (FR-007) — `test/choose_catalog.test.js`
- [x] T004 Test: The real catalog parses, has exactly the six top-level keys, and the contract check reports no problem (FR-001, FR-002, FR-004, FR-005, FR-006) — `test/choose_catalog.test.js`
- [x] T005 Test: The five named databases are present, each with a dotted numeric version, and at most eight options in all (FR-003) — `test/choose_catalog.test.js`
- [x] T006 Test: No fact is dated after the catalog's own check date, and an SSPL-only licence is recorded as not open source (FR-004) — `test/choose_catalog.test.js`
- [x] T007 Test: Each of 24 broken copies (unknown criterion, wrong value type, http source, future or impossible date, missing version, duplicate ids, an answer other than yes/no/unsure, a must on a number or under "unsure", a weight outside 1..5, an empty trial, an unknown top-level key, and more) is reported (FR-001, FR-002, FR-004, FR-005, FR-006, FR-007) — `test/choose_catalog.test.js`
