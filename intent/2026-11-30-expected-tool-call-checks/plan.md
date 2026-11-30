# Plan: Expected tool-call checks

## Files that change

- `src/trajectory.js` — new: `validateExpected`, `checkTrajectory`, `toolCallsFromRun`, the pattern matcher (parser, Thompson NFA, state-set simulation) and the two trajectory matchers (alignment, one-to-one matching).
- `test/trajectory.test.js` — new: every mode, arguments, patterns, extras, empty and malformed input, and runs recorded in a temporary folder.

## Order of the work

1. Write the tests first and see them fail with the module absent (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008) — `test/trajectory.test.js`
2. Compile and validate the expected format; parse each pattern into a Thompson NFA within its hand-set bounds and match it by simulating sets of states, never with `RegExp` (FR-001, FR-005, FR-006) — `src/trajectory.js`
3. Score the calls: the order-preserving alignment for exact and in-order, the one-to-one matching for any-order, the result and score (FR-002, FR-003, FR-004, FR-007) — `src/trajectory.js`
4. Read a recorded run's tool calls through `src/harness_trace.js` (FR-008) — `src/trajectory.js`
5. Run the unit's checks, lint and typecheck (FR-001, FR-008) — `test/trajectory.test.js`

## Tests that prove it

- Malformed expected files are refused with errors that name the field, and bad calls with errors that name the index (FR-001) — `test/trajectory.test.js`
- exact: identical calls pass; an extra, a repeat, a missing step and a swap fail; an optional step may be absent; `[A optional, A]` against `[A]` passes (FR-002) — `test/trajectory.test.js`
- in-order: extras pass by default; with `allowExtra: false` an unrelated call fails and a repeat passes; a swap is out of order (FR-003) — `test/trajectory.test.js`
- any-order: order is ignored; a step listed twice needs two calls; a general step before a specific one still matches both; `allowExtra: false` (FR-004) — `test/trajectory.test.js`
- Argument values by deep equality, patterns on strings and on JSON text, unnamed keys ignored, missing keys and null arguments (FR-005) — `test/trajectory.test.js`
- Patterns that backtrack for minutes in `RegExp` are refused or finish against a 4096-character hostile value, under 2 s for the whole set; unsupported constructs and syntax errors are refused by name with the field path; the matcher agrees with `RegExp.test` on ordinary patterns × inputs and on every UTF-16 code unit for the class escapes; a longer value never matches (FR-006) — `test/trajectory.test.js`
- The result shape, the score with and without required steps, empty trajectories, the size limit and determinism (FR-007) — `test/trajectory.test.js`
- A run recorded by the harness loop gives its calls in order with arguments, without denied calls, and a check on it passes and fails as expected; a hand-written run with advisor steps, a denied inner call, cut arguments and a lost step file; a pruned run and an unknown run throw; the record is unchanged (FR-008) — `test/trajectory.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses Node built-ins only (`node:util`) and `package.json` does not change.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the module is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/trajectory.test.js` imports `src/trajectory.js`, which does not exist before this change, so every test in it fails without the change; and the regression test for FR-006 ran past a 30 s hard timeout on the first commit (a992414), where patterns ran on `RegExp`, and passes with the matcher.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool is added; the CLI command comes later with its own docs, and this spec documents the file format.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because it reads only the run's own record and step files, whose arguments the harness already redacted.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the 256-step, 10000-call, 256-character, 4096-character, 1000-repeat, 2048-state and 8192-compile-step limits and the alignment weights are labelled hand-set in the code and in the spec.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; the matching rules are fixed and stated.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one new module and its test file; the matcher is one section of that module.
