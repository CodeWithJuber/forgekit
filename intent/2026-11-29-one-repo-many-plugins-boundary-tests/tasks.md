# Tasks: One repo, many plugins: boundary tests

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Record the frozen lists from the tree as it is today and write the boundary checks (FR-001, FR-002, FR-003) — `test/boundary.test.js`
- [ ] T002 [P] Write the ADR and link it where the split is marked deferred (FR-004) — `docs/adr/0009-one-repo-many-plugins.md`, `docs/audit/REMEDIATION.md`
- [ ] T003 Add the ADR check to the same test and run the test on the untouched tree (FR-004) — `test/boundary.test.js`
- [ ] T004 Test: A file under `global/` with a relative path into `src/` that is not on the frozen list fails, and a listed file with no such path fails (FR-001) — `test/boundary.test.js`
- [ ] T005 Test: A file under `src/` importing `../global/` that is not on the frozen list fails, and a listed file with no such import fails (FR-002) — `test/boundary.test.js`
- [ ] T006 Test: `package.json` with a `workspaces` key fails, and a second tracked `package.json` fails (FR-003) — `test/boundary.test.js`
- [ ] T007 Test: The ADR fails while it is missing or its status is not accepted, and the REMEDIATION link fails while it is absent (FR-004) — `test/boundary.test.js`
