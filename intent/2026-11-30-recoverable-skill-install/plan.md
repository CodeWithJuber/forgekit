# Plan: Recoverable skill install

## Files that change

- `src/skill_packs.js` — lock written per installed skill; byte-identical leftover folders adopted.
- `test/skill_packs_recovery.test.js` — new: stop between skills, adoption, one changed byte, extra file.

## Order of the work

1. Write the tests and see them fail on master (FR-001, FR-002, FR-003) — `test/skill_packs_recovery.test.js`
2. Write the lock after each installed skill (FR-001) — `src/skill_packs.js`
3. Adopt a folder whose files all match and that has no extra file (FR-002, FR-003, FR-004) — `src/skill_packs.js`
4. Run the tests, lint and typecheck (FR-001, FR-002, FR-003, FR-004) — `test/skill_packs_recovery.test.js`

## Tests that prove it

- A run stopped after the first skill keeps its lock entry; the retry completes both (FR-001) — `test/skill_packs_recovery.test.js`
- A matching folder with no lock entry is adopted and locked (FR-002) — `test/skill_packs_recovery.test.js`
- One changed byte, or one extra file, is refused and the file is untouched (FR-003) — `test/skill_packs_recovery.test.js`
- The existing suite still passes, covering caps and scans (FR-004) — `test/skill_packs.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because only Node built-ins are used.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the recovery tests fail on the old code, which reports the finished folder as a conflict.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, variable or tool changes.
- C5 (MUST take brand strings from `src/brand.js`.): pass because no new brand text is added.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because no credentials are touched.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because no threshold is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is used.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is two small edits and one test file.
