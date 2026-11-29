# Spec: Hook latency benchmark and lazy imports

## Requirements

- **FR-001**: `npm run bench` reports the p50 and p95 start-up time for each hook event, with a bare `node` start as the floor; a test runs the hook suite once and checks that every event has both numbers.
- **FR-002**: The cortex hook entry in `capture` mode loads at most 25 modules; a test starts it in a child process and counts the loaded modules.
- **FR-003**: Every existing cortex hook test passes unchanged, so hook behaviour and output are the same.

## Design

`bench/hooks.mjs` starts each event's real hook chain from `hooks/hooks.json` on a fixed payload
in a temporary project, several cold runs per event, and reports the median and p95. It also
times `node -e 0` as the floor. `bench/bench.mjs` calls it as one more suite, so `npm run bench`
prints the rows.

`src/cortex_hook_main.js` keeps only the imports every mode needs at the top. A module that one
mode uses is loaded with `await import()` inside that mode's branch. `capture` mode no longer
loads `substrate.js` or what it pulls in.

The module count is measured in a child process that runs the hook entry in `capture` mode and
reports how many modules were loaded.

## Areas of concern

- A lazy import changes when a load error appears. Hooks fail open, so each lazy import sits inside the branch's existing error handling.
- Timing noise in CI. Tests assert counts only; milliseconds appear in the benchmark report, not in assertions.
- The 25-module limit is hand-set from the design measurement (89 modules today) and is recorded as hand-set, not calibrated.

## Clarifications

- 2026-11-29: Q should the benchmark results be written to `reports/benchmarks.md` in this change → A no; that shared file is updated once, when the wave is integrated.
