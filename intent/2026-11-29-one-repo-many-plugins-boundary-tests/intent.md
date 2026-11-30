---
title: One repo, many plugins: boundary tests
source: idea
status: draft
date: 2026-11-29
---

# One repo, many plugins: boundary tests

## Problem
The repository ships several plugins from one npm package. The guards under `global/` reach into
`src/` by relative path: 6 sites today (plan section 7, checked against the source). Nothing stops
a new one, and nothing stops `src/` from importing `global/` more often. Each new cross-import makes
a later split into separate packages harder. The package split is marked "deferred" in
`docs/audit/REMEDIATION.md` with no recorded decision. Source: plan sections 7 and 12 (U5).

## Proposed outcome
Two boundary tests exist and pass on the untouched tree. The first fails when a file under `global/`
gains a relative path into `src/`, or when a listed file loses its one. The second does the same for
files under `src/` that import from `global/`. Both lists can only shrink. The decision to keep one
repo and many plugins is recorded in ADR 0009 (status accepted), and `docs/audit/REMEDIATION.md`
links to it where the split was marked deferred. Measured by: the new tests pass, the no-workspaces
and single-`package.json` check passes, and the ADR and its link exist.
Later waves: `exports` subpaths for the guards, `global/guards/hook.mjs`, `src/guard_api.js`, and
the marketplace-entry rule.

## Affected users and systems
Maintainers of forgekit. Systems: `test/boundary.test.js` (new), `docs/adr/0009-one-repo-many-plugins.md`
(new) and `docs/audit/REMEDIATION.md`. Wave 1 changes no source file and no `package.json`. The CLI and
the plugins behave the same.

## Constraints
- No `workspaces` key in `package.json`, and exactly one tracked `package.json` (plan section 7).
- The tests use Node built-ins only, so `dependencies` stays empty.
- The frozen lists may only shrink. A new entry must fail the test, not be added to the list.
- Wave 1 records today's state. It does not move, rename or edit any guard or source file.

## Open questions
none
