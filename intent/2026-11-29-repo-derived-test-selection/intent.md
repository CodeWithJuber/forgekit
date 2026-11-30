---
title: Repo-derived test selection
source: idea
status: draft
date: 2026-11-29
---

# Repo-derived test selection

## Problem
`src/test_select.js` decides how risky a change is from path patterns that describe forgekit's
own layout: `^src/cli\.js$`, `^global/hooks/`, `^(docs|mintlify|landing)/`, `^biome\.json$`,
`^bin/` and `^src/`. `src/development.js` imports that classifier and applies it to whatever
repository the user is in, so a Python or Go project is judged by forgekit's folders. The owner
asked on 2026-11-29 for static rules to be made generic; this is the clearest case found.

## Proposed outcome
The classifier takes its patterns from a profile of the repository it runs in. A change to one
source file in a Python or Go repository classifies as `medium`, and forgekit's own results do
not change. Measured by the four requirements in `spec.md`, each with a test.

Later waves: the parameter registry, decision ids on metric lines, calibration, single model
and host tables, and the atlas stat cache.

## Affected users and systems
Anyone who runs `forge test-select`, `forge develop` or `forge ship` outside forgekit's own
repository. Forgekit's CI keeps its own patterns through `scripts/smart-test-select.mjs`.

## Constraints
- Forgekit's own classification must not change; a characterisation test is written first.
- The exported functions keep working for existing callers: `src/development.js`,
  `src/ship.js`, `src/batch.js`, `src/cli/verification.js` and `scripts/smart-test-select.mjs`.
- No new dependency. Stack detection reuses `detectStack` in `src/stack.js`.
- A repository's own config must never lower the risk of its own change.

## Open questions
none
