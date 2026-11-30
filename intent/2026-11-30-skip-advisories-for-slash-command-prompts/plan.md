# Plan: Skip advisories for slash-command prompts

## Files that change

- `src/prompt_wrappers.js` (new): the wrapper-tag list, `isWrapperPrompt`, `slashCommand`, `promptTask`. Imports nothing.
- `src/deja.js`: `isHarnessPrompt` and `dejaAdvisory` use the module; the private regex is removed.
- `src/cortex_hook_main.js`: `HARNESS_PROMPT` removed; preflight and first-request recording use `promptTask`.
- `test/prompt_wrappers.test.js` (new): unit tests and an end-to-end hook run.

## Order of the work

1. Write the failing tests (FR-001, FR-002, FR-003, FR-004) — `test/prompt_wrappers.test.js`
2. Add the leaf module (FR-001, FR-002, FR-003) — `src/prompt_wrappers.js`
3. Switch `src/deja.js` to the module (FR-001, FR-003) — `src/deja.js`
4. Switch the hook entry to the module and pass the task text to every producer (FR-001, FR-002, FR-004) — `src/cortex_hook_main.js`

## Tests that prove it

- Unit tests of wrapper detection, raw and expanded slash-command parsing, and paths and sentences that are not commands (FR-001, FR-003)
- Unit tests of `promptTask` for a bare command, a command with arguments, a wrapper and an ordinary prompt (FR-002)
- End-to-end: the real preflight hook entry on a bare slash-command payload prints nothing, in both forms, and an ordinary prompt still prints an advisory (FR-002, FR-003)
- `test/hook_latency.test.js` unchanged and passing (FR-004)

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses only Node built-ins and adds no dependency.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because there is no native helper; the change is pure JavaScript.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/prompt_wrappers.test.js` is written first and fails until the module exists.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, env var or MCP tool changes, so nothing the docs check tracks drifts; the changelog file is added by the batch owner outside this unit.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no brand string; the tests read the brand from `src/brand.js`.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change only inspects the prompt text and touches no credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because it adds no skill or rule; it removes model-visible advice.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the change adds no threshold or weight.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is involved; matching is by regex.
- C10 (SHOULD keep each change small enough to review alone.): pass because it touches two source files and adds one small module and one test file.
