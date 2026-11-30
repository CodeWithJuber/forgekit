# Plan: Database choice catalog

## Files that change

- `data/choices/databases.json` — new: criteria, five options with sourced facts, the questionnaire and the trial sentence.
- `test/choose_catalog.test.js` — new: the contract check, run on the real catalog and on 24 broken copies, with no network.
- `intent/2026-11-30-database-choice-catalog/spec.md` — new: requirements, versions and their sources, the facts left out.

## Order of the work

1. Read each vendor's release page and documentation on 2026-11-30 and record the version and the facts each page states, with its URL (FR-003, FR-004) — `intent/2026-11-30-database-choice-catalog/spec.md`
2. Write the criteria, options, facts, questions and trial in the contract's shape, leaving out every fact no page confirmed (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `data/choices/databases.json`
3. Write the contract check and the broken-copy cases, and run them (FR-007) — `test/choose_catalog.test.js`

## Tests that prove it

- The real catalog parses, has exactly the six top-level keys, and the contract check reports no problem (FR-001, FR-002, FR-004, FR-005, FR-006) — `test/choose_catalog.test.js`
- The five named databases are present, each with a dotted numeric version, and at most eight options in all (FR-003) — `test/choose_catalog.test.js`
- No fact is dated after the catalog's own check date, and an SSPL-only licence is recorded as not open source (FR-004) — `test/choose_catalog.test.js`
- Each of 24 broken copies (unknown criterion, wrong value type, http source, future or impossible date, missing version, duplicate ids, an answer other than yes/no/unsure, a must on a number or under "unsure", a weight outside 1..5, an empty trial, an unknown top-level key, and more) is reported (FR-001, FR-002, FR-004, FR-005, FR-006, FR-007) — `test/choose_catalog.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change adds a JSON file and a test that uses Node built-ins only, and does not touch `package.json`.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/choose_catalog.test.js` fails without `data/choices/databases.json` (the file cannot be read) and fails on each broken copy, and passes on the catalog in this change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes; the catalog is data for a command that does not exist yet.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the test prints no brand text and the catalog names no brand.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the pages read are public documentation, read without a login, and the test reads no network.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because every question weight and must is labelled hand-set (2026-11-30) in `spec.md`, which also says no dataset exists yet to calibrate them.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is added or replaced.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one data file, one test file and the four intent files.
