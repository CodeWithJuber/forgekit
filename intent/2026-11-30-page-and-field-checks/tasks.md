# Tasks: Page and field checks for discover-audit

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the page-check tests and see them fail without the module (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/discover_page.test.js`
- [x] T002 [P] Write the page checks on `scan` and `attrs` from `src/discover_audit.js` (FR-001, FR-002, FR-003, FR-004, FR-005) — `src/discover_page.js`
- [x] T003 Write the field-data tests with a fake `fetch` and see them fail without the module (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/discover_crux.test.js`
- [x] T004 [P] Write the Chrome UX Report client: input checks, host check, request, ratings, failures, key redaction (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/discover_crux.js`
- [x] T005 Test: A shell page with an empty root, a script and 49 words is flagged; the same page with 50 words, without the script, or with a filled root is not; noscript and template text does not count (FR-001) — `test/discover_page.test.js`
- [x] T006 Test: A data table without `<th>` and one without `<caption>` are reported; a layout table, a one-row table and a nested table are judged on their own (FR-002) — `test/discover_page.test.js`
- [x] T007 Test: An `<img>` with no `alt` is counted, `alt=""` is not (FR-003) — `test/discover_page.test.js`
- [x] T008 Test: A page without a viewport, one with `user-scalable=no`, one with `maximum-scale=1.9` are flagged; `maximum-scale=2` and a plain viewport are not (FR-004) — `test/discover_page.test.js`
- [x] T009 Test: The summary has exactly its five keys, every finding has a pillar and a source, and an empty site gives no finding (FR-005) — `test/discover_page.test.js`
- [x] T010 Test: The request goes to the documented endpoint with the key as a query parameter and an `origin` or `url` body with `formFactor` and the three metrics (FR-006) — `test/discover_crux.test.js`
- [x] T011 Test: p75 at each good and poor threshold, and one step past it, gets the right band; a missing metric is an info finding (FR-007) — `test/discover_crux.test.js`
- [x] T012 Test: The documented 404 NOT_FOUND answer is an info finding, not an error (FR-008) — `test/discover_crux.test.js`
- [x] T013 Test: HTTP 403, a network failure, a timeout through an AbortController timer and a non-JSON body each give one error finding (FR-009) — `test/discover_crux.test.js`
- [x] T014 Test: The key is absent from every result and error, a wrong host or protocol is refused before `fetch` runs, and redirects are not followed (FR-010) — `test/discover_crux.test.js`
- [x] T015 Test: A missing key, a bad URL, a local or private host and an unknown form factor are refused before `fetch` runs (FR-011) — `test/discover_crux.test.js`
