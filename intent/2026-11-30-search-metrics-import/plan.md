# Plan: Search metrics import

## Files that change

- `src/discover_metrics.js` — new: `parseCsv`, `readExport`, `readExportFile`, `compareExports`, `renderMetrics`.
- `test/discover_metrics.test.js` — new: inline-CSV tests for each kind, quoting, BOM, CRLF, comments, parsing, deltas and errors.

## Order of the work

1. Write the tests for parsing, kind detection, comparison and errors and see them fail because the module does not exist (FR-001, FR-002, FR-003, FR-004) — `test/discover_metrics.test.js`
2. Implement `parseCsv` and `readExport` with the header table (FR-001, FR-002, FR-003, FR-007) — `src/discover_metrics.js`
3. Implement `compareExports` and `renderMetrics` (FR-004, FR-005, FR-006) — `src/discover_metrics.js`
4. Run the tests, lint and typecheck (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `test/discover_metrics.test.js`

## Tests that prove it

- Each kind parses from an inline CSV, including a BOM, CRLF line ends and GA4 `#` comment lines (FR-001, FR-002) — `test/discover_metrics.test.js`
- Quoted fields with commas, doubled quotes and line breaks parse; an unterminated quote throws (FR-001) — `test/discover_metrics.test.js`
- Percent and thousands separators parse; a bad number throws with its line (FR-002) — `test/discover_metrics.test.js`
- An unknown header throws and lists the expected headers for each kind (FR-003) — `test/discover_metrics.test.js`
- Comparison gives the right totals, deltas and ordering; a kind mismatch and a repeated key throw (FR-004, FR-005) — `test/discover_metrics.test.js`
- The rendered lines say lower position is better and show the SXO figures for GA4 (FR-005, FR-006) — `test/discover_metrics.test.js`
- A missing file gives an error naming the path (FR-007) — `test/discover_metrics.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses Node built-ins only and does not touch `package.json`.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the module is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the tests import the new module, which does not exist before the change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because this change adds no command, flag, environment variable or MCP tool; the CLI subcommand that calls the module, with its docs, is a separate change.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module reads only a CSV file the person exported and makes no request.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the module has no threshold; the position weighting is by impressions, the definition Search Console uses for an average.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is used; totals are sums and ratios.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module and one test file.
