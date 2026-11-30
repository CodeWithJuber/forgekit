# Plan: Graph engineering mapping

## Files that change
- `docs/GRAPH-ENGINEERING.md` (new)
- `intent/2026-11-30-graph-engineering-mapping/` (this folder)

## Order of the work
1. Read the talk page and each source file.
2. Write the intent, spec, plan and tasks.
3. Write the guide.
4. Run the docs check and the repo tests named in the brief.

## Tests that prove it
`node src/cli.js docs check`, then `test/ratchet.test.js`, `test/layering.test.js` and `test/boundary.test.js`.

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because only a Markdown file is added.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): not applicable because no code changes; `forge docs check` validates the doc's links, and the repo ratchet, layering and boundary tests run unchanged.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the change is a doc and the check is run on it; the coordinator adds index links.
- C5 (MUST take brand strings from `src/brand.js`.): pass because no code is written; the doc names commands as they exist today.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because nothing reads or stores a credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold is added; the doc only cites existing ones.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one Markdown file plus its intent folder.
