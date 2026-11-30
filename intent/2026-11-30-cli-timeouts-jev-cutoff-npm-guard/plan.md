# Plan: CLI time budgets, the Jev 0.20 cutoff, the npm guard

## Files that change

- `src/jev_memory.js` — `confident`, the explicit-command scope, timeout recording.
- `src/cli/jev_memory.js` — reads `--timeout`, wraps the dry run, prints the timeout line.
- `src/depgate.js` — CLI budget constant, `parseVetFlags`, timeout provenance in evidence.
- `src/tool_adoption.js` — `npmCommand()` and the guard in `npmInstall()`.
- `test/cli_timeouts.test.js` — new; `test/depgate.test.js`, `test/jev_memory.test.js`, `test/tool_adoption.test.js` — regressions.

## Order of the work

1. Write the failing tests (FR-001 to FR-008) — `test/cli_timeouts.test.js`
2. Fix `confident` and add the scope (FR-001 to FR-004) — `src/jev_memory.js`
3. Wire the memory CLI (FR-005) — `src/cli/jev_memory.js`
4. Vet flags and provenance (FR-006, FR-007) — `src/depgate.js`
5. npm guard (FR-008) — `src/tool_adoption.js`

## Tests that prove it

- confident at 0.2, 0.8 and just inside and outside each (FR-001) — `test/jev_memory.test.js`
- Scope budget, hook budget and timeout record with a fake clock (FR-002 to FR-004) — `test/cli_timeouts.test.js`
- Flag parsing, bounds, defaults (FR-005, FR-006) — `test/cli_timeouts.test.js`
- Evidence provenance with an injected fetch that aborts on its signal (FR-007) — `test/cli_timeouts.test.js`
- npmCommand with the lookup injected (FR-008) — `test/tool_adoption.test.js`

## Constitution check

- C1 (zero dependencies): pass, built-ins only.
- C3 (a test that fails without the change): pass, the new tests fail on the current code.
- C4 (docs in the same change): pass for these files; the registry entries are already committed and the coordinator updates docs and the changelog.
- C2 (pure-JS reference path): pass, no native helper.
- C5 (brand strings from `src/brand.js`): pass, the new line uses the existing output helpers and adds no brand text.
- C6 (no vendor login or token): pass, only the existing Jev key path is used and nothing new is read or sent.
- C7 (no model-visible skill or rule): pass, none added.
- C9 (no learned baseline replacement): pass, no formula is learned; the rubric still stands on a timeout.
- C10 (small change): pass, four source modules, each edit local.
- C8 (label thresholds): pass, both budgets are labelled hand-set.
