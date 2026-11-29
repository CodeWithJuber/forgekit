# Tasks: Repo-derived test selection

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 Write the characterisation test for forgekit change sets and see it pass on the unchanged code (FR-001) — `test/test_select.test.js`
- [ ] T002 Add the repo profile with its tests (FR-003) — `src/repo_profile.js`, `test/repo_profile.test.js`
- [ ] T003 Make the classifier read a profile, move forgekit's patterns to the CI script, and pass the profile from the callers (FR-002, FR-004) — `src/test_select.js`, `src/development.js`, `scripts/smart-test-select.mjs`, `test/development.test.js`
- [ ] T004 Test: Pinned classification of a fixed sample of forgekit change sets (FR-001) — `test/test_select.test.js`
- [ ] T005 Test: No forgekit path pattern in `src/test_select.js` (FR-002) — `test/test_select.test.js`
- [ ] T006 Test: `profileOf` for JavaScript, Python and Go repositories in temporary folders (FR-003) — `test/repo_profile.test.js`
- [ ] T007 Test: One source file changed in a Python and in a Go repository classifies as `medium` (FR-004) — `test/repo_profile.test.js`
