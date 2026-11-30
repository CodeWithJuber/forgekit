# Tasks: Five-pillar discovery report

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests for the pillar table, `pillarOf()`, the `pillars` counts, the `extra` hook and the corrected messages, and see them fail on the current code (FR-001, FR-002, FR-003, FR-004, FR-006, FR-007) — `test/discover_audit.test.js`
- [x] T002 Add `PILLARS`, `PILLAR_OF` and `pillarOf()`, put `pillar` on every finding and count `pillars` (FR-001, FR-002, FR-003) — `src/discover_audit.js`
- [x] T003 Add the `extra` option: run, validate, merge, keep summaries (FR-004) — `src/discover_audit.js`
- [x] T004 Correct the llms.txt, Article and FAQPage messages and cite Google's pages (FR-006, FR-007) — `src/discover_audit.js`
- [x] T005 Build the grouped lines in `pillarReport()` and print them from the handler (FR-005) — `src/discover_audit.js`, `src/cli/labs.js`
- [x] T006 [P] Rewrite the skill around the five pillars (FR-008) — `global/tools/discovery-visibility/SKILL.md`
- [x] T007 Test: Every finding on a site that triggers all 14 checks has a pillar from `PILLARS`, matching `PILLAR_OF` (FR-001) — `test/discover_audit.test.js`
- [x] T008 Test: `pillarOf()` throws for an unknown check, and every check name in the source's `add(` calls is in `PILLAR_OF` and the other way round (FR-002) — `test/discover_audit.test.js`
- [x] T009 Test: `pillars` has all five keys, zeros for an empty pillar, and sums to `counts` (FR-003) — `test/discover_audit.test.js`
- [x] T010 Test: An extra entry's findings are merged, sorted and counted, its summary is kept, and a malformed entry, result or finding throws with the entry's name (FR-004) — `test/discover_audit.test.js`
- [x] T011 Test: The CLI prints the five pillar headings in order with counts, the crawler table and the closing line (FR-005) — `test/discover_audit.test.js`
- [x] T012 Test: `pillarReport()` gives five headings with counts, each finding under its pillar, `where` cut at 8, colour only through `paint`, and the "no built-in check" line only for a pillar no check reaches (FR-005) — `test/discover_audit.test.js`
- [x] T013 [P] Test: `src/cli/labs.js` stays within its line ratchet (FR-005) — `test/ratchet.test.js`
- [x] T014 Test: The llms.txt note says Google ignores it and other engines are unverified; the FAQPage finding says Google no longer shows FAQ rich results; the Article finding does not claim answer engines cite by author (FR-006, FR-007) — `test/discover_audit.test.js`
- [x] T015 Test: The skill's frontmatter is valid, it names all five pillars, the Core Web Vitals thresholds and that Google ignores llms.txt (FR-008) — `test/discover_audit.test.js`
