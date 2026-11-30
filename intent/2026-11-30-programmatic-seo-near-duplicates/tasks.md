# Tasks: Near-duplicate pages for discover-audit

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests and see them fail without the module (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013) — `test/discover_dupes.test.js`
- [x] T002 [P] Write the page-block walk and the boilerplate rule (FR-001, FR-002) — `src/discover_dupes.js`
- [x] T003 Write shingles, exact Jaccard, MinHash signatures, `lshParams` and `lshBuckets` (FR-003, FR-004, FR-005, FR-006) — `src/discover_dupes.js`
- [x] T004 Write canonical resolution, the bucket walk with union-find, findings, summary and caps (FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013) — `src/discover_dupes.js`
- [x] T005 Test: Blocks skip script, style, noscript, template, svg and title text, break on block tags, decode entities, mark nav/header/footer/aside and role landmarks as chrome, read the canonical and stop at the text cap (FR-001) — `test/discover_dupes.test.js`
- [x] T006 Test: Shared navigation and footer, in landmarks or in plain divs, do not make pages with their own text duplicates, while the same pages without boilerplate removal would be (FR-002) — `test/discover_dupes.test.js`
- [x] T007 Test: Exact Jaccard matches a hand count, is 0 for empty sets, and the MinHash estimate is close to it (FR-003, FR-004) — `test/discover_dupes.test.js`
- [x] T008 Test: `lshParams(0.8)` is 25 bands of 5 rows with a miss chance under 0.001, and `candidateProbability` reproduces the book's b = 20, r = 5 table (FR-005) — `test/discover_dupes.test.js`
- [x] T009 Test: On a small site, every pair a brute-force comparison finds at or above the threshold shares an LSH bucket, and the groups equal the brute-force connected components (FR-006) — `test/discover_dupes.test.js`
- [x] T010 Test: 5 template pages that differ by a city name give one warning group, including on a site made only of template pages; genuinely different pages give none (FR-008) — `test/discover_dupes.test.js`
- [x] T011 Test: A canonical to the original, relative or absolute, and canonicals naming one original suppress the pairs; a third uncanonicalised copy still groups (FR-007) — `test/discover_dupes.test.js`
- [x] T012 Test: The summary has exactly its keys, and every cap that cuts the input shows in `capped` and an info finding (FR-009, FR-010) — `test/discover_dupes.test.js`
- [x] T013 Test: The same seed gives the same result; bad options throw and name the option (FR-011) — `test/discover_dupes.test.js`
- [x] T014 Test: Empty, null and script-only pages and `__proto__` addresses, text and canonicals are handled; a 2,000-page site and 2,000 identical pages finish quickly with far fewer checks than pairs (FR-012) — `test/discover_dupes.test.js`
- [x] T015 Test: `audit()` accepts the check as an extra and carries its summary (FR-013) — `test/discover_dupes.test.js`
