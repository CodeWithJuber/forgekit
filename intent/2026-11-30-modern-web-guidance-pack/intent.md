---
title: Modern web guidance pack
source: idea
status: draft
date: 2026-11-30
---

# Modern web guidance pack

## Problem
`forge skills add` installs a skill pack only from an explicit `owner/repo@<commit>` or from a
curated alias in `PACKS` (`src/skill_packs.js`). One alias exists, `gemini`. People who build web
front ends with an agent have to find and pin a source of current web-platform guidance by hand,
and a hand-typed pin is the step most likely to be a moving branch or an unreviewed commit.

`GoogleChrome/modern-web-guidance` is such a source: Apache-2.0, published by the Chrome team and
stewarded together with the Edge, Firefox and MDN teams, with Agent Skills under `skills/`. As
read on 2026-11-30 it has two skills, `modern-web-guidance` (214 files) and `chrome-extensions`
(26 files), about 2.2 MB together, and release tags up to `v1.0.2`.

## Proposed outcome
`forge skills add modern-web` installs that repository at one reviewed commit through the same
skill-gate, size cap, hash verification and lockfile as every other pack. Measured by the tests in
`test/skill_packs.test.js` (alias parses to the pinned commit) and by a real install into an empty
git repository, recorded in the spec.

## Affected users and systems
People who run `forge skills add` for web work. Code: the `PACKS` table in `src/skill_packs.js`
and its tests. No installer change.

## Constraints
- Zero runtime dependencies; no change to the skill-gate, `MAX_PACK_BYTES` or the pinning rule.
- The pin is a full 40-character commit that was read and installed through the gate before it
  was written down; the alias never follows a branch.
- Tests do not touch the network.
- Docs (`docs/GUIDE.md`, the changelog) belong to the coordinator, not this change.

## Open questions
none
