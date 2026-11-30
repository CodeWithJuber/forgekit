# Plan: One repo, many plugins: boundary tests

## Files that change

- `test/boundary.test.js` — new: the frozen list of `global/` sites that reach into `src/`, the frozen list of `src/` importers of `../global/`, the `workspaces` and single-`package.json` checks, and the ADR check.
- `docs/adr/0009-one-repo-many-plugins.md` — new: records the decision to keep one repo and many plugins, with status accepted.
- `docs/audit/REMEDIATION.md` — one link to the ADR where the package split is marked deferred.

## Order of the work

1. Record the frozen lists from the tree as it is today and write the boundary checks (FR-001, FR-002, FR-003) — `test/boundary.test.js`
2. Write the ADR and link it where the split is marked deferred (FR-004) — `docs/adr/0009-one-repo-many-plugins.md`, `docs/audit/REMEDIATION.md`
3. Add the ADR check to the same test and run the test on the untouched tree (FR-004) — `test/boundary.test.js`

## Tests that prove it

- A file under `global/` with a relative path into `src/` that is not on the frozen list fails, and a listed file with no such path fails (FR-001) — `test/boundary.test.js`
- A file under `src/` importing `../global/` that is not on the frozen list fails, and a listed file with no such import fails (FR-002) — `test/boundary.test.js`
- `package.json` with a `workspaces` key fails, and a second tracked `package.json` fails (FR-003) — `test/boundary.test.js`
- The ADR fails while it is missing or its status is not accepted, and the REMEDIATION link fails while it is absent (FR-004) — `test/boundary.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the test uses Node built-ins only and no dependency is added.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the ADR check fails while the ADR or its link is absent, and each frozen list fails on any added or removed site.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the ADR and the REMEDIATION link land in this change, and `forge docs check` runs at integration.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no brand string; the test checks paths only.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the change adds no skill and no rule.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the frozen lists are counts taken from the tree on 2026-11-29, hand-set, and the change adds no weight or threshold.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no baseline is replaced.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one test file, one ADR and one link, with no source file changed.
