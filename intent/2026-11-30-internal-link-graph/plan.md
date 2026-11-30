# Plan: Internal link graph

## Files that change

- `src/discover_links.js` — new: `linkFindings(site)`, page keys, href resolution, breadth-first depth, the four checks.
- `test/discover_links.test.js` — new: small in-memory sites for depth, orphans, broken links, generic anchors, folder and url mode, and the edge cases.

## Order of the work

1. Write the tests for depth, orphans, broken links and anchors and see them fail because the module is missing (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/discover_links.test.js`
2. Add `linkFindings` with page keys and href resolution, then the depth, orphan, broken-link and anchor checks (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007) — `src/discover_links.js`
3. Add the partial-read downgrade to `info` and run the lint, the type check and the tests (FR-008) — `src/discover_links.js`

## Tests that prove it

- A chain past 3 clicks warns with the depth of each page, a page at exactly 3 does not (FR-002) — `test/discover_links.test.js`
- A page with no inbound link is an orphan even when it links to itself; a page reached only from an unreachable page is unreachable (FR-003) — `test/discover_links.test.js`
- Broken links are counted in folder mode and never reported in url mode; pdf, css and image targets are not judged (FR-004) — `test/discover_links.test.js`
- Generic anchors are counted per phrase, ignoring case and punctuation; image-only links are not counted (FR-005) — `test/discover_links.test.js`
- Fragments, mailto, tel, javascript, query-only and external links are ignored; a nofollow link does not make a page reachable (FR-006) — `test/discover_links.test.js`
- Relative, root, `x/`, `x/index.html`, `x.html`, query, fragment and percent-encoded links resolve, and a `../` past the root is ignored (FR-007) — `test/discover_links.test.js`
- A site read in part reports its checks as info with the page counts (FR-008) — `test/discover_links.test.js`
- The finding and summary shapes match the contract (FR-001) — `test/discover_links.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module imports only `src/discover_audit.js`.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/discover_links.test.js` imports a module that does not exist before the change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes; the hook that makes the checks visible in `forge discover-audit` is a separate change that owns its docs.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module works on pages already in memory.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because `MAX_CLICKS` and the generic phrase list are labelled hand-set in the code and in the spec.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is learned.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module and one test file.
