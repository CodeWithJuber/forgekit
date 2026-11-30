# Tasks: Choose decision engine

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the sampler tests and see them fail with the module missing (FR-001, FR-002, FR-003) — `test/mathcore_sample.test.js`
- [x] T002 [P] Write the sampler: mulberry32, Marsaglia–Tsang gamma in log form with the boost, Dirichlet by normalised gammas (FR-001, FR-002, FR-003) — `src/mathcore/sample.js`
- [x] T003 Write the engine tests on small invented catalogs and see them fail with the module missing (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/choose.test.js`
- [x] T004 [P] Write the engine: resolve options and criteria, eliminate on musts, scale and score, closed-form flips, Dirichlet win share, verdict (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/choose.js`
- [x] T005 Run the unit's checks, lint and typecheck (FR-011) — `test/choose.test.js`
- [x] T006 Test: The first 1000 draws equal the existing mulberry32 for seeds 0, 1 and 42; a bad seed throws (FR-001) — `test/mathcore_sample.test.js`
- [x] T007 Test: Gamma mean and variance within 5 standard errors for shapes 0.3, 1, 2.5 and 9; bad shape or generator throws (FR-002) — `test/mathcore_sample.test.js`
- [x] T008 Test: Dirichlet draws sum to 1 and their means match alpha over its sum; bad alphas throw (FR-003) — `test/mathcore_sample.test.js`
- [x] T009 Test: Answers map to criteria, explicit criteria override them, and unknown ids throw naming the id (FR-004) — `test/choose.test.js`
- [x] T010 Test: A failed boolean must and a missing fact on a must remove the option with the right reason and source (FR-005) — `test/choose.test.js`
- [x] T011 Test: Inverted criteria, all-equal numbers, missing facts and contributions that sum to the score (FR-006) — `test/choose.test.js`
- [x] T012 Test: Closed-form flips equal a brute-force scan of each weight with step 0.001 (FR-007) — `test/choose.test.js`
- [x] T013 Test: Win shares sum to 1 and a dominating option wins every draw (FR-008) — `test/choose.test.js`
- [x] T014 Test: Verdicts none, single, clear and close at their boundaries; trial copied from the catalog (FR-009) — `test/choose.test.js`
- [x] T015 Test: Ratings replace facts, are listed under `own`, and a rating with no weight throws (FR-010) — `test/choose.test.js`
- [x] T016 Test: The same seed gives deep-equal output and the modules import no I/O module (FR-011) — `test/choose.test.js`
- [x] T017 Test: Option ids `__proto__`, `constructor`, `toString` and `hasOwnProperty` get no rating they were not given, list the right unknowns and score finite numbers (FR-004, FR-010) — `test/choose.test.js`
- [x] T018 Test: `unknownInLeader` names a clear leader's missing facts, and is empty for a full leader, a single option and no option (FR-009) — `test/choose.test.js`
