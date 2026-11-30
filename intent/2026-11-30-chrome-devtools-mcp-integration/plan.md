# Plan: Chrome DevTools MCP integration

## Files that change

- `src/integrations.js` — add the `devtools` entry to `INTEGRATIONS`.
- `test/integrations_devtools.test.js` — new: entry shape, exact pin, privacy flags, listing.

## Order of the work

1. Write the tests and see them fail on the current code (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/integrations_devtools.test.js`
2. Add the pinned entry with the privacy and isolation flags (FR-001, FR-002, FR-003, FR-004, FR-005) — `src/integrations.js`

## Tests that prove it

- The entry exists with an exact version and no `latest` or range (FR-001) — `test/integrations_devtools.test.js`
- Both privacy flags and `--isolated` are in the arguments (FR-001) — `test/integrations_devtools.test.js`
- `pkg` equals the package argument (FR-002) — `test/integrations_devtools.test.js`
- The network line names the browser, the package download and the switched-off telemetry (FR-003) — `test/integrations_devtools.test.js`
- `why` names the four capabilities (FR-004) — `test/integrations_devtools.test.js`
- `listIntegrations()` includes it and still lists the old two (FR-005) — `test/integrations_devtools.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because only an `npx` command string is added; `package.json` is untouched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the new tests look up `INTEGRATIONS.devtools`, which does not exist today.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass with a note: the coordinator updates the docs, guide and changelog in the same batch; this unit adds no command, flag or environment variable of forge.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the entry has no forge CLI name.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the entry stores no credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is involved.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one table entry and one test file.
