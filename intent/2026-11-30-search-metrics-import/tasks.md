# Tasks: Search metrics import

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests for parsing, kind detection, comparison and errors and see them fail because the module does not exist (FR-001, FR-002, FR-003, FR-004) — `test/discover_metrics.test.js`
- [x] T002 Implement `parseCsv` and `readExport` with the header table (FR-001, FR-002, FR-003, FR-007) — `src/discover_metrics.js`
- [x] T003 Implement `compareExports` and `renderMetrics` (FR-004, FR-005, FR-006) — `src/discover_metrics.js`
- [x] T004 Run the tests, lint and typecheck (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006) — `test/discover_metrics.test.js`
- [x] T005 Test: Each kind parses from an inline CSV, including a BOM, CRLF line ends and GA4 `#` comment lines (FR-001, FR-002) — `test/discover_metrics.test.js`
- [x] T006 Test: Quoted fields with commas, doubled quotes and line breaks parse; an unterminated quote throws (FR-001) — `test/discover_metrics.test.js`
- [x] T007 Test: Percent and thousands separators parse; a bad number throws with its line (FR-002) — `test/discover_metrics.test.js`
- [x] T008 Test: An unknown header throws and lists the expected headers for each kind (FR-003) — `test/discover_metrics.test.js`
- [x] T009 Test: Comparison gives the right totals, deltas and ordering; a kind mismatch and a repeated key throw (FR-004, FR-005) — `test/discover_metrics.test.js`
- [x] T010 Test: The rendered lines say lower position is better and show the SXO figures for GA4 (FR-005, FR-006) — `test/discover_metrics.test.js`
- [x] T011 Test: A missing file gives an error naming the path (FR-007) — `test/discover_metrics.test.js`
