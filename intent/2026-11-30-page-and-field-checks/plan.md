# Plan: Page and field checks for discover-audit

## Files that change

- `src/discover_page.js` — new: `pageFindings(site)` with the text-before-JavaScript, tables, images and viewport checks.
- `src/discover_crux.js` — new: `cruxFindings({ target, formFactor, key, fetch })` for Chrome UX Report field data.
- `test/discover_page.test.js` — new: each page check, its boundary and its quiet case.
- `test/discover_crux.test.js` — new: request shape, ratings at the thresholds, no data, failures, the key in no output, a wrong host refused.

## Order of the work

1. Write the page-check tests and see them fail without the module (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/discover_page.test.js`
2. Write the page checks on `scan` and `attrs` from `src/discover_audit.js` (FR-001, FR-002, FR-003, FR-004, FR-005) — `src/discover_page.js`
3. Write the field-data tests with a fake `fetch` and see them fail without the module (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/discover_crux.test.js`
4. Write the Chrome UX Report client: input checks, host check, request, ratings, failures, key redaction (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/discover_crux.js`

## Tests that prove it

- A shell page with an empty root, a script and 49 words is flagged; the same page with 50 words, without the script, or with a filled root is not; noscript and template text does not count (FR-001) — `test/discover_page.test.js`
- A data table without `<th>` and one without `<caption>` are reported; a layout table, a one-row table and a nested table are judged on their own (FR-002) — `test/discover_page.test.js`
- An `<img>` with no `alt` is counted, `alt=""` is not (FR-003) — `test/discover_page.test.js`
- A page without a viewport, one with `user-scalable=no`, one with `maximum-scale=1.9` are flagged; `maximum-scale=2` and a plain viewport are not (FR-004) — `test/discover_page.test.js`
- The summary has exactly its five keys, every finding has a pillar and a source, and an empty site gives no finding (FR-005) — `test/discover_page.test.js`
- The request goes to the documented endpoint with the key as a query parameter and an `origin` or `url` body with `formFactor` and the three metrics (FR-006) — `test/discover_crux.test.js`
- p75 at each good and poor threshold, and one step past it, gets the right band; a missing metric is an info finding (FR-007) — `test/discover_crux.test.js`
- The documented 404 NOT_FOUND answer is an info finding, not an error (FR-008) — `test/discover_crux.test.js`
- HTTP 403, a network failure, a timeout through an AbortController timer and a non-JSON body each give one error finding (FR-009) — `test/discover_crux.test.js`
- The key is absent from every result and error, a wrong host or protocol is refused before `fetch` runs, and redirects are not followed (FR-010) — `test/discover_crux.test.js`
- A missing key, a bad URL, a local or private host and an unknown form factor are refused before `fetch` runs (FR-011) — `test/discover_crux.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because both modules use Node built-ins and `src/discover_audit.js` only, and `package.json` does not change.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; both modules are pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/discover_page.test.js` and `test/discover_crux.test.js` import the new modules and fail without them.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes here; the coordinator wires the modules into `audit()` and the CLI, with their docs, in its own change.
- C5 (MUST take brand strings from `src/brand.js`.): pass because neither module prints the CLI's name or any brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module reads no credential itself and touches no vendor login: the caller passes the site owner's own Google API key, which goes only to the Google host that issued it (the documented CrUX endpoint, checked before sending) and is never stored, logged, proxied or returned. The coordinator should confirm this reading of C6 when it wires the environment variable.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the 50-word threshold, the app root ids, the 2-row by 2-cell data-table test and the 10 s timeout are labelled hand-set in the spec and the code; the 2× zoom floor and the LCP, INP and CLS thresholds are quoted from MDN and web.dev with their links.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is learned; every rule is a fixed check.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is two new modules and their two test files, with no edit to existing code.
