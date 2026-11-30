# Tasks: Release detection and action pins

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the failing tests (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009) — `test/release_detect.test.js`, `test/release_workflow.test.js`
- [x] T002 [P] Add the detection module and command (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `scripts/release_detect.mjs`
- [x] T003 Use it in the detect job and the finalize guard (FR-005, FR-007, FR-009) — `.github/workflows/bump.yml`
- [x] T004 [P] Move the CI expressions to `env:` (FR-009) — `.github/workflows/ci.yml`
- [x] T005 Pin every action to a commit SHA (FR-008) — `.github/workflows/*.yml`
- [x] T006 Test: a clean release merge is a release (FR-001, FR-002)
- [x] T007 Test: the PR #347 shape, release branch updated from master, is a release (FR-002)
- [x] T008 Test: a re-run with the tag already on this merge, lightweight or annotated, is idempotent (FR-005, FR-006)
- [x] T009 Test: a non-release merge, another head branch, another base, a fork, and an unmerged pull request are not releases (FR-003)
- [x] T010 Test: a version mismatch, a missing release commit, a tag elsewhere, two candidates and malformed input refuse (FR-004)
- [x] T011 Test: gathering pages pull request commits, filters matching refs to the exact tag, dereferences annotated tags, retries an empty association list a bounded number of times (FR-006)
- [x] T012 Test: command outputs written to `$GITHUB_OUTPUT`, exit 1 on refusal and on an `--expect` mismatch (FR-004, FR-006)
- [x] T013 Test: detect and finalize run the command, no 2nd-parent check, finalize skips tagging when `tag_exists` is true and still dispatches (FR-005, FR-007)
- [x] T014 Test: every `uses:` pinned with a version comment; dependabot has `github-actions` (FR-008)
- [x] T015 Test: no `${{` inside any `run:` script (FR-009)
