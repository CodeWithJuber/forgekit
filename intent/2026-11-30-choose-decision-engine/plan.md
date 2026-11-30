# Plan: Choose decision engine

## Files that change

- `src/mathcore/sample.js` — new: `mulberry32`, `gammaSample` (Marsaglia–Tsang with the shape < 1 boost), `dirichletSample`.
- `src/choose.js` — new: `resolveDecision`, `choose`, and the hand-set constants `DEFAULT_WEIGHT`, `CONCENTRATION`, `CLEAR_SHARE`.
- `test/mathcore_sample.test.js` — new: the sampler's sequence, moments and input checks.
- `test/choose.test.js` — new: elimination, scaling, flips against brute force, win share, verdicts, resolving, ratings, determinism.

## Order of the work

1. Write the sampler tests and see them fail with the module missing (FR-001, FR-002, FR-003) — `test/mathcore_sample.test.js`
2. Write the sampler: mulberry32, Marsaglia–Tsang gamma in log form with the boost, Dirichlet by normalised gammas (FR-001, FR-002, FR-003) — `src/mathcore/sample.js`
3. Write the engine tests on small invented catalogs and see them fail with the module missing (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/choose.test.js`
4. Write the engine: resolve options and criteria, eliminate on musts, scale and score, closed-form flips, Dirichlet win share, verdict (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/choose.js`
5. Run the unit's checks, lint and typecheck (FR-011) — `test/choose.test.js`

## Tests that prove it

- The first 1000 draws equal the existing mulberry32 for seeds 0, 1 and 42; a bad seed throws (FR-001) — `test/mathcore_sample.test.js`
- Gamma mean and variance within 5 standard errors for shapes 0.3, 1, 2.5 and 9; bad shape or generator throws (FR-002) — `test/mathcore_sample.test.js`
- Dirichlet draws sum to 1 and their means match alpha over its sum; bad alphas throw (FR-003) — `test/mathcore_sample.test.js`
- Answers map to criteria, explicit criteria override them, and unknown ids throw naming the id (FR-004) — `test/choose.test.js`
- A failed boolean must and a missing fact on a must remove the option with the right reason and source (FR-005) — `test/choose.test.js`
- Inverted criteria, all-equal numbers, missing facts and contributions that sum to the score (FR-006) — `test/choose.test.js`
- Closed-form flips equal a brute-force scan of each weight with step 0.001 (FR-007) — `test/choose.test.js`
- Win shares sum to 1 and a dominating option wins every draw (FR-008) — `test/choose.test.js`
- Verdicts none, single, clear and close at their boundaries; trial copied from the catalog (FR-009) — `test/choose.test.js`
- Ratings replace facts, are listed under `own`, and a rating with no weight throws (FR-010) — `test/choose.test.js`
- The same seed gives deep-equal output and the modules import no I/O module (FR-011) — `test/choose.test.js`
- Option ids `__proto__`, `constructor`, `toString` and `hasOwnProperty` get no rating they were not given, list the right unknowns and score finite numbers (FR-004, FR-010) — `test/choose.test.js`
- `unknownInLeader` names a clear leader's missing facts, and is empty for a full leader, a single option and no option (FR-009) — `test/choose.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because both modules use plain JavaScript only and `package.json` is not touched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the whole change is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/choose.test.js` and `test/mathcore_sample.test.js` import modules that do not exist before this change, so both fail without it.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool is added; the `forge choose` command and its docs come with the coordinator's later change.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the modules print nothing and hold no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the engine reads only the objects it is given and does no I/O.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because `DEFAULT_WEIGHT` (3), `CONCENTRATION` (4) and `CLEAR_SHARE` (0.8) are labelled hand-set in the spec and in the code comments, and the tests label their 5-standard-error tolerances hand-set.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned: the score is the person's own weighted sum, and no existing formula is replaced.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is two new modules and their two tests, with no edit to existing code.
