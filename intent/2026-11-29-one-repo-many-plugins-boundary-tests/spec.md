# Spec: One repo, many plugins: boundary tests

## Requirements

- **FR-001**: `test/boundary.test.js` holds a frozen list of the files under `global/` that contain a relative path into `src/` (6 sites today). The test fails when a file not on the list has one, and when a listed file no longer has one, so the list can only shrink.
- **FR-002**: The same test holds a frozen list of the files under `src/` that import from `../global/`. It uses the same rule: the test fails on a new entry and on a stale entry, so the list can only shrink.
- **FR-003**: `package.json` has no `workspaces` key, and the repository tracks exactly one `package.json`.
- **FR-004**: `docs/adr/0009-one-repo-many-plugins.md` exists with status accepted, and `docs/audit/REMEDIATION.md` links to it where the package split was marked deferred.

## Design

One new test file, `test/boundary.test.js`, holds two frozen lists and checks the tree against them.
The first list covers the files under `global/` with a relative path into `src/`. The second covers
the files under `src/` that import from `../global/`. Each list is written into the test file itself,
so a change to it is visible in review. The test fails in both directions: a new site not on the list
fails, and a listed site that is gone also fails, which forces the list to shrink.

The `workspaces` and single-`package.json` checks sit in the same test file, which reads the
package manifest and the tracked file list.

The ADR is a new file. `docs/audit/REMEDIATION.md` gets one link where the split was marked deferred.
No other file changes in wave 1.

Later waves (not requirements here): `exports` subpaths for the guards, `global/guards/hook.mjs`,
`src/guard_api.js`, and the marketplace-entry rule.

## Areas of concern

- A list can be grown to make the test pass. Mitigation: the rule in FR-001 and FR-002 fails on a new
  entry, and review of `test/boundary.test.js` shows any added line.
- A shell guard under `global/` can hold a relative path in a form the test does not match. Mitigation:
  the test records the 6 sites found on 2026-11-29, and the count is checked in review of the first run.
- Wave 1 changes no source. A later move of a guard breaks the list on purpose. The list then shrinks
  in the same change, and the test shows it.

## Clarifications

- 2026-11-29: no questions were asked.
- 2026-11-29: Q how many crossings are there today → A 9 files under `global/` reach into `src/` and 9 files under `src/` reach into `global/`. An independent review found the first scan missed the four guards that build the path with `join(here, "..", "..", "src", …)`; the detector now matches both spellings and a test feeds it each one. The lists live in JSON files under `test/ratchets/`.
