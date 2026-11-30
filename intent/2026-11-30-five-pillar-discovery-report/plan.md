# Plan: Five-pillar discovery report

## Files that change

- `src/discover_audit.js` — `PILLARS`, `PILLAR_OF`, `pillarOf()`; `pillar` on every finding; `pillars` counts; the `extra` option with validation; `pillarReport()`, the grouped lines the CLI prints; the corrected llms.txt, Article and FAQPage messages and their sources.
- `src/cli/labs.js` — the discover-audit handler prints the lines of `pillarReport()`; the file gets shorter, as the line ratchet requires.
- `test/discover_audit.test.js` — tests for the table, the counts, the `extra` hook, the CLI grouping and the corrected messages.
- `global/tools/discovery-visibility/SKILL.md` — rewritten around the five pillars.

## Order of the work

1. Write the tests for the pillar table, `pillarOf()`, the `pillars` counts, the `extra` hook and the corrected messages, and see them fail on the current code (FR-001, FR-002, FR-003, FR-004, FR-006, FR-007) — `test/discover_audit.test.js`
2. Add `PILLARS`, `PILLAR_OF` and `pillarOf()`, put `pillar` on every finding and count `pillars` (FR-001, FR-002, FR-003) — `src/discover_audit.js`
3. Add the `extra` option: run, validate, merge, keep summaries (FR-004) — `src/discover_audit.js`
4. Correct the llms.txt, Article and FAQPage messages and cite Google's pages (FR-006, FR-007) — `src/discover_audit.js`
5. Build the grouped lines in `pillarReport()` and print them from the handler (FR-005) — `src/discover_audit.js`, `src/cli/labs.js`
6. Rewrite the skill around the five pillars (FR-008) — `global/tools/discovery-visibility/SKILL.md`

## Tests that prove it

- Every finding on a site that triggers all 14 checks has a pillar from `PILLARS`, matching `PILLAR_OF` (FR-001) — `test/discover_audit.test.js`
- `pillarOf()` throws for an unknown check, and every check name in the source's `add(` calls is in `PILLAR_OF` and the other way round (FR-002) — `test/discover_audit.test.js`
- `pillars` has all five keys, zeros for an empty pillar, and sums to `counts` (FR-003) — `test/discover_audit.test.js`
- An extra entry's findings are merged, sorted and counted, its summary is kept, and a malformed entry, result or finding throws with the entry's name (FR-004) — `test/discover_audit.test.js`
- The CLI prints the five pillar headings in order with counts, the crawler table and the closing line (FR-005) — `test/discover_audit.test.js`
- `pillarReport()` gives five headings with counts, each finding under its pillar, `where` cut at 8, colour only through `paint`, and the "no built-in check" line only for a pillar no check reaches (FR-005) — `test/discover_audit.test.js`
- `src/cli/labs.js` stays within its line ratchet (FR-005) — `test/ratchet.test.js`
- The llms.txt note says Google ignores it and other engines are unverified; the FAQPage finding says Google no longer shows FAQ rich results; the Article finding does not claim answer engines cite by author (FR-006, FR-007) — `test/discover_audit.test.js`
- The skill's frontmatter is valid, it names all five pillars, the Core Web Vitals thresholds and that Google ignores llms.txt (FR-008) — `test/discover_audit.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses Node built-ins only and does not touch `package.json`.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the change is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the pillar, `extra` and message tests in `test/discover_audit.test.js` fail on the current code, which has no `pillar`, `pillars` or `extra` and the old wording.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes, so the docs check has nothing new to match; the skill is updated here, and the guide's discover-audit prose (`docs/GUIDE.md`, owned by the integrating coordinator in this batch) is handed over with the pillar table.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the CLI output adds no brand text and the existing `BRAND.cli` usage is kept.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the audit reads only the site's own files or pages, as before.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added; the existing `discovery-visibility` skill is rewritten in place.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no new threshold is added to code; the Core Web Vitals thresholds in the skill are Google's published values, cited with their page and date.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is involved; the pillar table is a fixed mapping.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module, one CLI handler block, one test file and one skill.
