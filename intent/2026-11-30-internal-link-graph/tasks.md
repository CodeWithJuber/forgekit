# Tasks: Internal link graph

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests for depth, orphans, broken links and anchors and see them fail because the module is missing (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/discover_links.test.js`
- [x] T002 Add `linkFindings` with page keys and href resolution, then the depth, orphan, broken-link and anchor checks (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007) — `src/discover_links.js`
- [x] T003 Add the partial-read downgrade to `info` and run the lint, the type check and the tests (FR-008) — `src/discover_links.js`
- [x] T004 Test: A chain past 3 clicks warns with the depth of each page, a page at exactly 3 does not (FR-002) — `test/discover_links.test.js`
- [x] T005 Test: A page with no inbound link is an orphan even when it links to itself; a page reached only from an unreachable page is unreachable (FR-003) — `test/discover_links.test.js`
- [x] T006 Test: Broken links are counted in folder mode and never reported in url mode; pdf, css and image targets are not judged (FR-004) — `test/discover_links.test.js`
- [x] T007 Test: Generic anchors are counted per phrase, ignoring case and punctuation; image-only links are not counted (FR-005) — `test/discover_links.test.js`
- [x] T008 Test: Fragments, mailto, tel, javascript, query-only and external links are ignored; a nofollow link does not make a page reachable (FR-006) — `test/discover_links.test.js`
- [x] T009 Test: Relative, root, `x/`, `x/index.html`, `x.html`, query, fragment and percent-encoded links resolve, and a `../` past the root is ignored (FR-007) — `test/discover_links.test.js`
- [x] T010 Test: A site read in part reports its checks as info with the page counts (FR-008) — `test/discover_links.test.js`
- [x] T011 Test: The finding and summary shapes match the contract (FR-001) — `test/discover_links.test.js`
