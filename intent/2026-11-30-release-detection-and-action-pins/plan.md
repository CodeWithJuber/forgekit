# Plan: Release detection and action pins

## Files that change

- `scripts/release_detect.mjs` (new): `detectRelease` (pure), `gatherReleaseInput` (I/O through an injected getter), the command line, hand-set retry constants.
- `test/release_detect.test.js` (new): decision, gathering and command tests, offline.
- `test/release_workflow.test.js`: workflow-text tests for `bump.yml`, the pins and the `run:` interpolation.
- `.github/workflows/bump.yml`: detect and finalize use the command; finalize tags only when the tag is not already on this merge.
- `.github/workflows/ci.yml`: smart-select and test pass expressions through `env:`.
- `.github/workflows/*.yml` (all 21): every `uses:` pinned to a commit SHA with a version comment; the Scorecard comment about tag pinning updated.
- `.github/dependabot.yml`: checked; it already has the `github-actions` ecosystem, so it does not change.

## Order of the work

1. Write the failing tests (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009) — `test/release_detect.test.js`, `test/release_workflow.test.js`
2. Add the detection module and command (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `scripts/release_detect.mjs`
3. Use it in the detect job and the finalize guard (FR-005, FR-007, FR-009) — `.github/workflows/bump.yml`
4. Move the CI expressions to `env:` (FR-009) — `.github/workflows/ci.yml`
5. Pin every action to a commit SHA (FR-008) — `.github/workflows/*.yml`

## Tests that prove it

- Unit: a clean release merge is a release (FR-001, FR-002)
- Unit: the PR #347 shape, release branch updated from master, is a release (FR-002)
- Unit: a re-run with the tag already on this merge, lightweight or annotated, is idempotent (FR-005, FR-006)
- Unit: a non-release merge, another head branch, another base, a fork, and an unmerged pull request are not releases (FR-003)
- Unit: a version mismatch, a missing release commit, a tag elsewhere, two candidates and malformed input refuse (FR-004)
- Unit: gathering pages pull request commits, filters matching refs to the exact tag, dereferences annotated tags, retries an empty association list a bounded number of times (FR-006)
- Command: outputs written to `$GITHUB_OUTPUT`, exit 1 on refusal and on an `--expect` mismatch (FR-004, FR-006)
- Workflow text: detect and finalize run the command, no 2nd-parent check, finalize skips tagging when `tag_exists` is true and still dispatches (FR-005, FR-007)
- Workflow text: every `uses:` pinned with a version comment; dependabot has `github-actions` (FR-008)
- Workflow text: no `${{` inside any `run:` script (FR-009)

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the script uses only Node built-ins and adds no dependency.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because there is no native helper; the change is pure JavaScript and YAML.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/release_detect.test.js` fails until the module exists and the workflow-text tests fail on the old workflows.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, env var or MCP tool changes; `docs/RELEASING.md` still names the 2nd parent and is outside this unit's files, so the coordinator edits it in the same integration change (named in the report).
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no brand string; the script prints only release terms.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the script never reads a token; in CI the `gh` command authenticates with the job's own `GITHUB_TOKEN`, exactly as the old step did, and the tests use a fake getter.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because it adds no skill or rule.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the retry count and delay are exported constants commented as hand-set.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is involved.
- C10 (SHOULD keep each change small enough to review alone.): pass because the logic is one new script with its tests; the pin edits are mechanical and listed in the spec table.
