# Plan: Funnel and A/B test maths

## Files that change

- `src/experiment.js` — new: `normalQuantile`, `gammaP`, `gammaQ`, `chiSquareUpper`, `wilsonInterval`, `moverInterval`, `sampleSize`, `srm`, `compare`, `funnel`, `lintUtm`, and the hand-set constants `SRM_P_THRESHOLD`, `MIN_EXPECTED_COUNT`, `MAX_COUNT`, `MAX_ARMS`, `MAX_FUNNEL_STEPS`, `MAX_NAME_LENGTH`, `MAX_URLS`, `MAX_URL_LENGTH`, `CONVERSION_MIX`, and the GA4 list `UTM_PARAMETERS`.
- `test/experiment.test.js` — new: known answers, closed forms, properties, the A/A peeking simulation, edge cases and hostile input.

## Order of the work

1. Write the tests and see them fail with the module missing (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010) — `test/experiment.test.js`
2. Write the numeric core: AS 241 normal quantile and the regularized incomplete gamma by series and continued fraction (FR-001, FR-002) — `src/experiment.js`
3. Write `sampleSize` and `srm` with input checks (FR-003, FR-004, FR-009) — `src/experiment.js`
4. Write `wilsonInterval`, `moverInterval` and `compare` with its fixed-sample and anytime parts (FR-005, FR-006, FR-009) — `src/experiment.js`
5. Write `funnel` and `lintUtm` (FR-007, FR-008, FR-009) — `src/experiment.js`
6. Run the unit's checks, lint and typecheck (FR-010) — `test/experiment.test.js`

## Tests that prove it

- Normal quantiles within 1e-9 of 40-digit mpmath values across the centre and both tails; symmetry; bad p throws (FR-001) — `test/experiment.test.js`
- Chi-square tail equals the closed forms for df 1, 2 and 4 and mpmath at 14 points; P + Q = 1; bad a or x throws (FR-002) — `test/experiment.test.js`
- Sample size reproduces R's and Stata's published examples; monotone in mde, power and alpha; bad inputs throw (FR-003) — `test/experiment.test.js`
- SRM reproduces the SRM checker FAQ p-values; flags below 0.001; warns on small expected counts; bad inputs throw (FR-004) — `test/experiment.test.js`
- Wilson and MOVER reproduce Zou, Huang and Zhang's Table 3 and Zou and Donner's risk-ratio example; compare verdicts and zero-conversion notes (FR-005) — `test/experiment.test.js`
- In 100 seeded A/A tests peeked 12 times, the anytime verdict is wrong in at most 5% and the peeked fixed-sample verdict in more than 10% (FR-006) — `test/experiment.test.js`
- Funnel rates and Clopper–Pearson intervals agree with binomial tail sums; biggest drop; a rising count throws naming the step (FR-007) — `test/experiment.test.js`
- UTM lint flags missing, empty, duplicate, unknown and mis-cased keys, spaces, unencoded characters, bad escapes, case variants across links and multi-source campaigns; caps and `__proto__` keys hold (FR-008) — `test/experiment.test.js`
- Strings, NaN, Infinity, null, negative, fractional and oversized counts are refused with the field named (FR-009) — `test/experiment.test.js`
- The module imports no `node:` module and returns deep-equal output for the same input (FR-010) — `test/experiment.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses plain JavaScript and imports only two existing mathcore files; `package.json` is not touched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/experiment.test.js` imports `src/experiment.js`, which does not exist before this change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool is added; the coordinator wires the command and its docs later.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints nothing and holds no brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module does no I/O and reads only the values it is given.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because `SRM_P_THRESHOLD`, `MIN_EXPECTED_COUNT`, `MAX_COUNT`, `MAX_ARMS`, `MAX_FUNNEL_STEPS`, `MAX_NAME_LENGTH`, `MAX_URLS`, `MAX_URL_LENGTH` and `CONVERSION_MIX` are labelled hand-set in the code and the spec, with the sources or probe behind each.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; every formula is a published one.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one new module and its test, with no edit to existing code.
