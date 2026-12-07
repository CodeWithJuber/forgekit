---
title: Child packages
source: idea
status: draft
date: 2026-12-07
---

# Child packages

## Problem
forgekit is one npm package with 104 commands, 39 MCP tools and about 150k lines. Some pieces are
useful to people who will never install the whole CLI (the agent drivers, the certified answers,
the email audit). Some commands, such as the email audit, have nothing to do with forgekit's core
job. Today the only way to get one piece is to install all of forgekit. ADR 0009 (accepted
2026-11-29) forbids sub-packages and `test/boundary.test.js` enforces it, so a split needs a new
decision that keeps that rule intact inside forgekit. Source: the owner's decision of 2026-12-07
and the approved plan for child packages.

## Proposed outcome
Three pilot packages are built from the forgekit tree, outside the repository, and each passes its
own tests there and installs from its own tarball: `agent-drivers`, `certify` (library only) and
`mail-audit` (library and CLI). forgekit still has one tracked `package.json`, no workspaces and an
empty `dependencies`. ADR 0012 records the decision and amends ADR 0009's last two consequences;
ADR 0009 stays accepted. `docs/PACKAGES.md` holds the catalogue and the runbook. Measured by:
`node scripts/children.mjs check --isolated` passes in the quality gate, `test/children.test.js`
and `test/boundary.test.js` pass, and `mail-audit` prints exactly what it prints today.
Later, not in this change: the job that pushes a child's tree to its own repository and publishes
it, the `certify` CLI, and waves 2 and 3 of the catalogue.

## Affected users and systems
Maintainers and contributors of forgekit, and later strangers who install one child. Systems: the
new `scripts/children.mjs` and `children/`, `test/children.test.js`, the quality gate workflow, the
docs, and a small set of `src/` files (two extractions for `mail-audit`, a command-name helper in
the brand layer, and a table of moved commands). forgekit's users see no change: no notice is
printed until a child's `published` field is set.

## Constraints
- One tracked `package.json`, no `workspaces` key and an empty `dependencies` (ADR 0009,
  `test/boundary.test.js`).
- forgekit never depends on a child. Code is edited only in forgekit; a child is a build output.
- The script uses Node built-ins only.
- A child may not claim to exist before it is published: the notice is off while `published` is
  null.
- At most three packages per wave; one npm trusted publisher per package.
- The push-and-publish job is not part of this change.

## Open questions
none
