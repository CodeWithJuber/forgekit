---
title: CLI time budgets, the Jev 0.20 cutoff, the npm guard
source: idea
status: draft
date: 2026-11-30
---

# CLI time budgets, the Jev 0.20 cutoff, the npm guard

## Problem
An outside review on 2026-11-30 found four defects:

- Explicit `forge vet` and `forge memory` commands use the hook time budgets (2500 ms). On the reviewer's connection public package APIs took 4.7-5.0 s and hosted Jev 4.39-6.40 s, and 6 of 8 Jev requests timed out. A person who typed the command waits for the answer; the hook must not.
- A timed-out lookup is reported as "unknown" with no sign of which lookup ran out or what budget it had.
- `confident()` in `src/jev_memory.js` tests `p <= 1 - 0.8`; in floating point `1 - 0.8` is 0.19999999999999996, so p = 0.20 is not read as a confident no although the module's docs say p <= 0.2 is.
- `npmInstall()` in `src/tool_adoption.js` spawns `node null install ...` when npm-cli.js is not beside the node binary.

## Proposed outcome
`forge vet --timeout <ms>` (default 10000) and `forge memory ... --timeout <ms>` (default 15000) set the budget of explicit commands; hooks keep 2500 and 800. A verdict or a memory result says when a lookup ran out of time and what the budget was. p = 0.2 is a confident no. `npmInstall()` fails with a typed error that names where npm was looked for, or uses `npm` from PATH.

## Affected users and systems
People running `forge vet`, `forge memory`, `forge tools adopt`. Code: `src/depgate.js`, `src/jev_memory.js`, `src/cli/jev_memory.js`, `src/tool_adoption.js`. The `vet` handler in `src/cli.js` needs a small edit by the coordinator.

## Constraints
- Zero runtime dependencies; offline tests with injected fetch, clocks and lookups.
- Hook budgets do not change (`DEFAULT_TIMEOUT_MS` 2500, `JEV_HOOK_TIMEOUT_MS` 800).
- Every new limit is a named constant labelled hand-set.
