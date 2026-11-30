---
title: Capture hook without the verify closure
source: idea
status: draft
date: 2026-11-30
---

# Capture hook without the verify closure

## Problem
`src/cortex_hook_main.js` runs on every tool call of the user's coding agent. A measurement on
2026-11-29 (recorded in `intent/2026-11-29-hook-latency-benchmark-and-lazy-imports/spec.md`,
Clarifications) found that its `capture` mode loads 21 modules from `src/` for a payload without
a session id, but 75 for a real payload, which always carries one. With a session id, capture
calls `recordTrail` from `src/session.js`, and `src/session.js` imports `computeCodeState` and
`evidenceMac` from `src/verify.js` at the top. The import closure of `src/verify.js` pulls in the
atlas, the substrate, test integrity and more, none of which the trail needs.
`test/hook_latency.test.js` pins both numbers (25 and 75) with a comment naming this blocker.

## Proposed outcome
`capture` mode with a session id loads at most 30 modules from `src/`, and none of
`src/verify.js`, `src/atlas.js`, `src/substrate.js` or `src/test_integrity.js`. Behaviour does
not change: the two functions move to small modules of their own and `src/verify.js` re-exports
them, so every importer keeps working. Measured by the five requirements in `spec.md`.

## Affected users and systems
Everyone who runs the plugin's hooks: each tool call in the coding agent pays this start-up
cost. Touches `src/session.js`, `src/verify.js`, two new modules (`src/evidence_mac.js`,
`src/code_state.js`) and the hook-latency test.

## Constraints
- It is a move, not a rewrite: function bodies stay byte-identical apart from import lines.
- The code-state scheme constant, the evidence key file location, the MAC input layout and every
  error-handling path stay as they are; evidence signed before the change still verifies after it.
- `src/verify.js` keeps every export it has today under the same name, as the same function
  object, so no importer changes.
- No ratchet gets worse (`test/ratchet.test.js`), and no pair is added to the layering
  allow-list.
- Tests assert module counts, never milliseconds.
- No new dependency.

## Open questions
none
