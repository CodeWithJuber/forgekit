# Plan: Near-duplicate pages for discover-audit

## Files that change

- `src/discover_dupes.js` — new: page blocks, boilerplate removal, shingles, MinHash, LSH banding, union-find groups and `dupeFindings(site, opts)`.
- `test/discover_dupes.test.js` — new: template site, different pages, nav and footer, canonicals, seeds, brute force against LSH, caps, hostile input, a 2,000-page site, the audit() contract.

## Order of the work

1. Write the tests and see them fail without the module (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013) — `test/discover_dupes.test.js`
2. Write the page-block walk and the boilerplate rule (FR-001, FR-002) — `src/discover_dupes.js`
3. Write shingles, exact Jaccard, MinHash signatures, `lshParams` and `lshBuckets` (FR-003, FR-004, FR-005, FR-006) — `src/discover_dupes.js`
4. Write canonical resolution, the bucket walk with union-find, findings, summary and caps (FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013) — `src/discover_dupes.js`

## Tests that prove it

- Blocks skip script, style, noscript, template, svg and title text, break on block tags, decode entities, mark nav/header/footer/aside and role landmarks as chrome, read the canonical and stop at the text cap (FR-001) — `test/discover_dupes.test.js`
- Shared navigation and footer, in landmarks or in plain divs, do not make pages with their own text duplicates, while the same pages without boilerplate removal would be (FR-002) — `test/discover_dupes.test.js`
- Exact Jaccard matches a hand count, is 0 for empty sets, and the MinHash estimate is close to it (FR-003, FR-004) — `test/discover_dupes.test.js`
- `lshParams(0.8)` is 25 bands of 5 rows with a miss chance under 0.001, and `candidateProbability` reproduces the book's b = 20, r = 5 table (FR-005) — `test/discover_dupes.test.js`
- On a small site, every pair a brute-force comparison finds at or above the threshold shares an LSH bucket, and the groups equal the brute-force connected components (FR-006) — `test/discover_dupes.test.js`
- 5 template pages that differ by a city name give one warning group, including on a site made only of template pages; genuinely different pages give none (FR-008) — `test/discover_dupes.test.js`
- A canonical to the original, relative or absolute, and canonicals naming one original suppress the pairs; a third uncanonicalised copy still groups (FR-007) — `test/discover_dupes.test.js`
- The summary has exactly its keys, and every cap that cuts the input shows in `capped` and an info finding (FR-009, FR-010) — `test/discover_dupes.test.js`
- The same seed gives the same result; bad options throw and name the option (FR-011) — `test/discover_dupes.test.js`
- Empty, null and script-only pages and `__proto__` addresses, text and canonicals are handled; a 2,000-page site and 2,000 identical pages finish quickly with far fewer checks than pairs (FR-012) — `test/discover_dupes.test.js`
- `audit()` accepts the check as an extra and carries its summary (FR-013) — `test/discover_dupes.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses Node built-ins and existing repo modules only, and `package.json` does not change.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; everything is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/discover_dupes.test.js` imports the new module and fails without it.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes; the coordinator wires the check into `src/discover_run.js`, with its docs and changelog entry, at integration.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module reads only the page HTML it is given and makes no network call.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the similarity threshold, shingle size, boilerplate share and minimum pages, lane budget, miss bound, seed, list length and every cap are exported constants labelled hand-set in the code and the spec.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; the bands and rows follow from a stated formula.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one new module and its test, with no edit to existing code.
