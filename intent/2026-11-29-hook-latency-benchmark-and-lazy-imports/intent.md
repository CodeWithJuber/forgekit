---
title: Hook latency benchmark and lazy imports
source: idea
status: draft
date: 2026-11-29
---

# Hook latency benchmark and lazy imports

## Problem
One file edit starts 7 hook launchers (5 before the tool call and 2 after, per
`hooks/hooks.json`). A design measurement on the runner on 2026-11-29 found a bare `node` start
of about 61 ms and about 270 ms for the cortex hook's static imports, of which `substrate.js`
is about 251 ms although `capture` mode never uses it. The repository has no benchmark for hook
start-up, so the cost is not tracked and the question "would Rust help" has no numbers.

## Proposed outcome
`npm run bench` reports start-up time per hook event, and the cortex hook in `capture` mode
loads at most 25 modules. Behaviour does not change. Measured by the three requirements in
`spec.md`.

Later waves: one dispatcher process per event, Node twins for the shell guards, and the written
Rust gate decision in `reports/benchmarks.md`.

## Affected users and systems
Everyone who runs the plugin's hooks: each tool call in the coding agent pays this start-up
cost. Touches `src/cortex_hook_main.js` and the benchmark scripts.

## Constraints
- Tests assert module and process counts, never milliseconds, because CI timing is noisy.
- Hook behaviour and output stay identical; the existing cortex hook tests are the oracle.
- Hooks fail open by design; a lazy import that fails must not turn into a crash that blocks.
- No Rust and no new dependency in this change.

## Open questions
none
