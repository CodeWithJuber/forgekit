---
title: Parameter registry
source: idea
status: draft
date: 2026-11-30
---

# Parameter registry

## Problem
The thresholds and weights that decide forgekit's behaviour are hand-set constants scattered
through the code: `BLAST_RADIUS_ESCALATION = 10` in `src/test_select.js`, the ask threshold
τ = 0.6 in `src/preflight.js` (and again in `src/substrate.js`), `TIER_CUTOFFS` in
`src/route.js`, and many more. None of them is calibrated, nothing lists them, and a user
cannot change one without editing the package. `docs/GUIDE.md` even says the ask threshold is
tuned in `source/substrate.json` → `defaults.askThreshold`, but no code reads that key, so the
documented knob does nothing. The owner approved one registry for such values on 2026-11-29.

## Proposed outcome
One registry, `source/params.json`, holds each parameter as data with its description, scope,
check and provenance (`uncalibrated`, `hand-set` today). `src/params.js` resolves the effective
value with the same layering as the routing policy: built-in default < the user's global
config < the repository's config. Three constants move into it with today's values, so
behaviour is unchanged. `forge doctor --params` lists every parameter, its effective value,
the layer it came from and its provenance, then the number still uncalibrated. Measured by the
five requirements in `spec.md`, each with a test.

## Affected users and systems
Anyone who runs `forge test-select`, `forge preflight`, `forge substrate`, `forge route` or the
per-prompt hooks that call them, and anyone reading `forge doctor`. Config lives in the files
the routing policy already uses: `<userStateDir>/forge.config.json` and the repository's
`.forge/forge.config.json`, under a new `params` key.

## Constraints
- Behaviour must not change: each migrated constant keeps today's value as its default.
- Zero runtime dependencies; `src/params.js` imports only Node built-ins, `src/brand.js` and
  `src/repo_config.js` (where the layer readers already live), so the hook path stays cheap.
- A value whose loosening would weaken a safety check (`scope: "user"`) must ignore the
  repository layer: a cloned repository must not be able to loosen it.
- Invalid layered values are ignored and recorded, never trusted.
- Plain `forge doctor` behaves exactly as before.

## Open questions
none
