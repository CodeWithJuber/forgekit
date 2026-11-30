# Plan: Agent drivers for vendor CLIs

## Files that change

- `src/drivers/table.js` — new: the four driver rows and their validation function.
- `src/drivers/parsers.js` — new: one parse function per vendor, with the `raw` fallback.
- `src/drivers/launch.js` — new: builds the subscription-mode child process specification.
- `test/fixtures/drivers/` — new: one recorded JSONL file per vendor.
- `test/drivers_table.test.js` — new: FR-001 and the model-id scan (FR-004).
- `test/drivers_parsers.test.js` — new: FR-002.
- `test/drivers_launch.test.js` — new: FR-003.

No existing file changes in wave 1. The harness, the router, `src/batch.js`, `src/portable_team.js`
and the dashboard are not touched.

## Order of the work

1. Write the four driver rows and the validation function, with the required-field list from `intent.md` (FR-001) — `src/drivers/table.js`, `test/drivers_table.test.js`
2. Write one JSONL fixture per vendor from the documented formats; the Claude and Kimi formats are settled first, as `intent.md` open questions require (FR-002) — `test/fixtures/drivers/`
3. Write one parse function per vendor and the `raw` fallback, so no call throws (FR-002) — `src/drivers/parsers.js`, `test/drivers_parsers.test.js`
4. Write the subscription-mode launcher: scrub key variables, resolve the binary outside the project, build arguments without `--bare` or a bypass flag (FR-003) — `src/drivers/launch.js`, `test/drivers_launch.test.js`

Steps 1, 2 and 4 share no file with each other, so they may run in parallel. Step 3 needs the fixtures from step 2.

## Tests that prove it

- A row missing a required field fails validation; the four rows pass; the model-id scan finds nothing under `src/drivers/` (FR-001, FR-004) — `test/drivers_table.test.js`
- Every fixture line parses to the shared event shape, and an unknown or non-JSON line becomes `raw` without throwing (FR-002) — `test/drivers_parsers.test.js`
- With key variables set in the parent, the child environment has none; the binary resolves outside the project; the arguments have no `--bare` or bypass flag (FR-003) — `test/drivers_launch.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the three modules use Node built-ins only and `package.json` is not touched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each FR has a test that fails while its module is missing.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because this change adds no command, MCP tool or env var, and the wave-1 changelog entry is written at integration (plan section 12).
- C5 (MUST take brand strings from `src/brand.js`.): pass because the new modules print no brand string.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the launcher removes the vendor's key variables from the child environment and never reads credential files.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the change adds no threshold or weight.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula or baseline changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is new files only, with no existing module edited.
