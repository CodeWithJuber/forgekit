---
title: Expected tool-call checks
source: idea
status: draft
date: 2026-11-30
---

# Expected tool-call checks

## Problem
A harness run (`src/harness_loop.js`) records every tool call it runs: a write-once step file
per call with the tool name and its arguments (`steps/<n>.json`, written by `settle()`), and a
`tool.executed` or `tool.failed` event in the run's hash-chained `record.json`
(`src/harness_trace.js`). The verifier judges the run's final answer. Nothing judges the path the
agent took to get there:

- `auditHarnessRun()` only checks that each named tool executed at least once. It does not look
  at order, at how many times a tool ran, or at the arguments.
- So a run that reached a right answer by a wrong path (wrote before it read, skipped the test,
  edited the wrong file, called an unrelated tool) passes every check we have.

Agent evaluation practice scores the final answer and the trajectory separately:

- Google Vertex AI's Gen AI evaluation service defines `trajectory_exact_match` ("the exact same
  tool calls in the exact same order"), `trajectory_in_order_match` ("all the tool calls from the
  reference trajectory in the same order, and may also have extra tool calls"),
  `trajectory_any_order_match` ("the order doesn't matter"), `trajectory_precision` and
  `trajectory_recall`, and lists response and trajectory metrics as separate result sections.
  https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/evaluation-agents (read
  2026-11-30; the page shows no date).
- LangChain's agentevals (MIT) has strict, unordered, subset and superset trajectory match modes,
  and a separate tool-argument match mode (exact by default, or ignore, subset, superset, per
  tool overrides). https://github.com/langchain-ai/agentevals (README read 2026-11-30).

## Proposed outcome
A new module `src/trajectory.js`, pure functions plus one reader, no model:

- `checkTrajectory(expected, actual)` scores a list of tool calls against an expected trajectory
  in one of three modes (exact, in-order, any-order), with optional steps, argument checks by
  value or by regular expression, and a rule for extra calls. It returns pass or fail, which
  expected steps matched which calls, what is missing, out of order or unexpected, and a score:
  matched required steps divided by required steps.
- `validateExpected(obj)` refuses a malformed expected file with errors that name the field.
- `toolCallsFromRun(root, runId)` reads a recorded harness run through `src/harness_trace.js` and
  returns its tool calls in order, with their arguments. It runs nothing.

Measured by `test/trajectory.test.js`: each mode, optional steps, argument matching, extras,
out-of-order detection, empty trajectories, malformed files, and a run recorded by the real
harness loop in a temporary folder. A command-line entry is out of scope here; the coordinator
adds it later.

## Affected users and systems
People who write evals for harness runs, and the later CLI command that will call this module.
Code: `src/trajectory.js` and `test/trajectory.test.js` (both new). `src/harness_trace.js` is read
through its exported functions and does not change.

## Constraints
- Zero runtime dependencies; Node built-ins only.
- Deterministic: the same inputs give the same result; no model, no clock, no randomness.
- `toolCallsFromRun` only reads. It never executes a tool, never writes into the run, and reads
  the run through `src/harness_trace.js` (`readHarnessRun`, `listHarnessSteps`,
  `readHarnessStep`), so the run's checks (event chain, safe file shapes) still apply.
- A regular expression in an expected file must not be able to hang the process on input from a
  run. Patterns run on the module's own linear-time matcher (a Thompson NFA, no backtracking),
  with hand-set bounds on the pattern's length, its counted repeats, its NFA size and the text it
  is tested against, never on JavaScript's backtracking `RegExp` (see the spec's review
  clarification).
- No new empty `catch {}`, no new `readJson`, no new directory walker, no new git spawn
  (`test/ratchet.test.js`); no upward import (`test/layering.test.js`).
- Only the files this unit owns change.

## Open questions
none
