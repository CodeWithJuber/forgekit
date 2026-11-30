# Tasks: Funnel and A/B test maths

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests and see them fail with the module missing (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010) — `test/experiment.test.js`
- [x] T002 [P] Write the numeric core: AS 241 normal quantile and the regularized incomplete gamma by series and continued fraction (FR-001, FR-002) — `src/experiment.js`
- [x] T003 Write `sampleSize` and `srm` with input checks (FR-003, FR-004, FR-009) — `src/experiment.js`
- [x] T004 Write `wilsonInterval`, `moverInterval` and `compare` with its fixed-sample and anytime parts (FR-005, FR-006, FR-009) — `src/experiment.js`
- [x] T005 Write `funnel` and `lintUtm` (FR-007, FR-008, FR-009) — `src/experiment.js`
- [x] T006 Run the unit's checks, lint and typecheck (FR-010) — `test/experiment.test.js`
- [x] T007 Test: Normal quantiles within 1e-9 of 40-digit mpmath values across the centre and both tails; symmetry; bad p throws (FR-001) — `test/experiment.test.js`
- [x] T008 Test: Chi-square tail equals the closed forms for df 1, 2 and 4 and mpmath at 14 points; P + Q = 1; bad a or x throws (FR-002) — `test/experiment.test.js`
- [x] T009 Test: Sample size reproduces R's and Stata's published examples; monotone in mde, power and alpha; bad inputs throw (FR-003) — `test/experiment.test.js`
- [x] T010 Test: SRM reproduces the SRM checker FAQ p-values; flags below 0.001; warns on small expected counts; bad inputs throw (FR-004) — `test/experiment.test.js`
- [x] T011 Test: Wilson and MOVER reproduce Zou, Huang and Zhang's Table 3 and Zou and Donner's risk-ratio example; compare verdicts and zero-conversion notes (FR-005) — `test/experiment.test.js`
- [x] T012 Test: In 100 seeded A/A tests peeked 12 times, the anytime verdict is wrong in at most 5% and the peeked fixed-sample verdict in more than 10% (FR-006) — `test/experiment.test.js`
- [x] T013 Test: Funnel rates and Clopper–Pearson intervals agree with binomial tail sums; biggest drop; a rising count throws naming the step (FR-007) — `test/experiment.test.js`
- [x] T014 Test: UTM lint flags missing, empty, duplicate, unknown and mis-cased keys, spaces, unencoded characters, bad escapes, case variants across links and multi-source campaigns; caps and `__proto__` keys hold (FR-008) — `test/experiment.test.js`
- [x] T015 Test: Strings, NaN, Infinity, null, negative, fractional and oversized counts are refused with the field named (FR-009) — `test/experiment.test.js`
- [x] T016 Test: The module imports no `node:` module and returns deep-equal output for the same input (FR-010) — `test/experiment.test.js`
