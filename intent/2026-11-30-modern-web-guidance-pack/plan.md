# Plan: Modern web guidance pack

## Files that change

- `src/skill_packs.js` — one new entry, `PACKS["modern-web"]`, with a comment (FR-001).
- `test/skill_packs.test.js` — new tests for the alias, the pin shape and the listing (FR-001, FR-002).

## Order of the work

1. Write the tests and see the alias and listing tests fail on the current code (FR-001, FR-002) — `test/skill_packs.test.js`
2. Add `PACKS["modern-web"]` at the commit that installed cleanly through the gate (FR-001) — `src/skill_packs.js`
3. Run the skill-pack tests, lint and typecheck (FR-002, FR-003) — `test/skill_packs.test.js`

## Tests that prove it

- `parseSource("modern-web")` returns the repository, URL and pinned commit, and `modern-web@<sha>` moves the pin (FR-001) — `test/skill_packs.test.js`
- Every curated pack has a 40-hex commit and a real `pinnedOn` date, and `gemini` and `modern-web` are both listed (FR-002) — `test/skill_packs.test.js`
- The existing skill-pack tests pass unchanged (FR-003) — `test/skill_packs.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because no dependency is added and `package.json` is untouched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the alias test calls `parseSource("modern-web")`, which throws without the new entry.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass with a note: no command, flag, environment variable or MCP tool changes; the GUIDE "Skill packs" mention and the changelog entry are the coordinator's, handed over in the report.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no user-facing brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the pack is fetched anonymously over https.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the alias installs nothing by itself; the pack was installed through the gate and its size and findings are recorded in the spec.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold or weight is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one table entry and its tests.
