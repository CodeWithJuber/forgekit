---
title: Release detection and action pins
source: review
status: draft
date: 2026-11-30
---

# Release detection and action pins

## Problem
`.github/workflows/bump.yml` decides that a push to master merged a release pull request by
reading the merge commit's 2nd parent and requiring its subject to be `chore(release): vX.Y.Z`.
The finalize job repeats the same check with `git log -1 --format=%s HEAD^2`. In PR #347
(v2.2.0) master had been merged into the release branch, so the 2nd parent was that merge
(3ab6d0f) and the release commit (4979b71) sat one level deeper. Detection said "not a release",
finalize was skipped, and v2.1.0 and v2.2.0 were never tagged or published (review evidence
`01-release/`: the `finalize` job conclusion is `skipped`, npm `latest` is 2.0.0 while master
says 2.2.0).

Two hardening findings from the same reviews ride along: 56 `uses:` references in the workflows
are mutable tags (one of them, `actions/dependency-review-action@v5`, does not even exist as a
tag), and `ci.yml` pastes `${{ needs.smart-select.outputs.tests }}` (built from changed file
names) and `${{ github.base_ref }}` straight into a shell script.

## Proposed outcome
A release merge is recognised by what GitHub says was merged, not by the shape of the merge
commit: a merged pull request whose merge commit is the pushed commit, from `release/vX.Y.Z` into
`master`, that contains the `chore(release): vX.Y.Z` commit, with `package.json` at X.Y.Z. The same
pure, tested function decides in the detect job and in the finalize guard. A re-run that finds the
tag already on this merge is a no-op for tagging; a tag elsewhere refuses. Every action is pinned
to a full commit SHA with its version in a comment, and CI expressions reach shell scripts only
through `env:`. Measured by `test/release_detect.test.js` and `test/release_workflow.test.js`.

## Affected users and systems
The maintainer and every npm user waiting on a release. Files: `.github/workflows/*.yml`,
`.github/dependabot.yml` (checked only), new `scripts/release_detect.mjs`, tests.

## Constraints
Zero runtime dependencies, ESM. No workflow is run, dispatched or re-run, no tag is created and
nothing is published by this change. Who tags and what is tagged (the merge commit) stay the same.
Recovering the untagged v2.1.0 and v2.2.0 is the owner's decision (it would publish to npm and
could move `latest`) and is out of scope.

## Open questions
none
