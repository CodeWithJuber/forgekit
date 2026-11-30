// Tests for src/experiment.js: the maths for planning and reading an A/B test and a funnel.
// Known answers come from published worked examples (cited at each test) or from mpmath 1.3.0
// at 40 to 60 significant digits, run on 2026-11-30 — independent of the code under test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CONVERSION_MIX,
  chiSquareUpper,
  compare,
  funnel,
  gammaP,
  gammaQ,
  lintUtm,
  MAX_COUNT,
  MAX_FUNNEL_STEPS,
  MAX_URL_LENGTH,
  MAX_URLS,
  moverInterval,
  normalQuantile,
  SRM_P_THRESHOLD,
  sampleSize,
  srm,
  UTM_PARAMETERS,
  wilsonInterval,
} from "../src/experiment.js";
import { mulberry32 } from "../src/mathcore/sample.js";
import { binomTailGE } from "../src/mathcore/stats.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Reference values with more digits than a double holds are kept as text, as published or as
// mpmath printed them, and rounded once by Number().

/** |actual - expected| <= tol * max(1, |expected|): absolute near 0, relative beyond. */
function near(actual, expectedValue, tol, label = "") {
  const expected = Number(expectedValue);
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(
    Math.abs(actual - expected) <= tol * scale,
    `${label} expected ${expected}, got ${actual} (tolerance ${tol})`,
  );
}

/** Relative error check for values that may be tiny (tail probabilities). */
function rel(actual, expectedValue, tol, label = "") {
  const expected = Number(expectedValue);
  assert.ok(
    Math.abs(actual - expected) <= tol * Math.abs(expected),
    `${label} expected ${expected}, got ${actual} (relative tolerance ${tol})`,
  );
}

// ---------------------------------------------------------------------------------------------
// FR-001 normal quantile (Wichura AS 241)

// mpmath 1.3.0: sqrt(2)*erfinv(2p - 1) at 40 digits; for p <= 1e-10 findroot on
// log(erfc(-z/sqrt 2)/2) = log p at 60 digits (2p - 1 rounds to -1 otherwise).
const NORMAL_REF = [
  [0.5, 0],
  [0.975, "1.9599639845400542355"],
  [0.95, "1.6448536269514727149"],
  [0.9, "1.281551565544600467"],
  [0.8, "0.84162123357291420518"],
  [0.999, "3.0902323061678135415"],
  [0.999999, "4.7534243088228989482"],
  [0.025, "-1.9599639845400542355"],
  [0.3, "-0.52440051270804078404"],
  [0.0749, "-1.4402382675279636232"],
  [0.0751, "-1.4388253927525399831"],
  [0.9251, "1.4402382675279636232"],
  [0.0001, "-3.7190164854556805644"],
  [1e-10, "-6.3613409024040562047"],
  [1e-20, "-9.2623400897984075737"],
  [1e-100, "-21.273453560965324295"],
  [1e-300, "-37.047096299361199237"],
];

test("FR-001 normalQuantile matches 40-digit reference values to 1e-9", () => {
  for (const [p, z] of NORMAL_REF) near(normalQuantile(p), z, 1e-9, `p=${p}`);
});

test("FR-001 normalQuantile is antisymmetric about 0.5", () => {
  // Powers of two, so 1 - p is exact in floating point and only the algorithm is tested.
  for (const p of [0.25, 0.125, 0.4375, 2 ** -7, 2 ** -20, 2 ** -40]) {
    near(normalQuantile(1 - p) + normalQuantile(p), 0, 1e-14, `p=${p}`);
  }
});

test("FR-001 normalQuantile refuses p outside (0, 1) and non-numbers", () => {
  for (const p of [0, 1, -0.1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => normalQuantile(p), RangeError, `p=${p}`);
  }
  for (const p of ["0.5", null, undefined, {}, [0.5]]) {
    assert.throws(() => normalQuantile(p), TypeError, `p=${String(p)}`);
  }
});

// ---------------------------------------------------------------------------------------------
// FR-002 regularized incomplete gamma and the chi-square tail

test("FR-002 chi-square tail with 2 and 4 degrees of freedom equals the closed forms", () => {
  for (const x of [0.01, 1, 5.99, 20, 80]) {
    rel(chiSquareUpper(x, 2), Math.exp(-x / 2), 1e-12, `df=2 x=${x}`);
    rel(chiSquareUpper(x, 4), Math.exp(-x / 2) * (1 + x / 2), 1e-12, `df=4 x=${x}`);
  }
});

test("FR-002 chi-square tail with 1 degree of freedom is the two-sided normal tail", () => {
  for (const q of [0.5, 0.05, 1e-3, 1e-8]) {
    // z from the lower tail keeps q/2 exact; 1 - q/2 would round away digits of a small q.
    const z = normalQuantile(q / 2);
    rel(chiSquareUpper(z * z, 1), q, 1e-12, `q=${q}`);
  }
});

// mpmath 1.3.0 gammainc(df/2, x/2, inf, regularized=True) at 40 digits.
const CHI2_REF = [
  [1, 3.841458820694124, "0.050000000000000057435"],
  [3, 7.814727903251178, "0.050000000000000037632"],
  [3, 0.5, "0.91889141165467585936"],
  [5, 11.0705, "0.049999955428043651581"],
  [10, 2.0, "0.99634015317265628765"],
  [10, 25.0, "0.0053455054871340642993"],
  [50, 67.5, "0.050040651716103389242"],
  [100, 124.3421, "0.050000084601358530022"],
  [1, 40, "2.5396285894708649707e-10"],
  [2, 40, "2.061153622438557828e-9"],
  [4, 9.487729036781154, "0.050000000000000057239"],
  [7, 0.01, "0.99999999924305903403"],
  [1000, 1100, "0.014614408126295194045"],
  [3, 200, "4.2185411071920423377e-43"],
];

test("FR-002 chi-square tail matches 40-digit reference values", () => {
  for (const [df, x, q] of CHI2_REF) rel(chiSquareUpper(x, df), q, 1e-10, `df=${df} x=${x}`);
});

test("FR-002 gammaP matches reference values and P + Q = 1", () => {
  // mpmath gammainc(a, 0, x, regularized=True).
  const ref = [
    [0.5, 0.1, "0.34527915398142297956"],
    [2.5, 1.0, "0.15085496391539036377"],
    [10, 9.5, "0.47817397776279258911"],
    [100, 90, "0.1582209891864301681"],
    [0.1, 5, "0.99985606103415326601"],
  ];
  for (const [a, x, p] of ref) {
    rel(gammaP(a, x), p, 1e-10, `a=${a} x=${x}`);
    near(gammaP(a, x) + gammaQ(a, x), 1, 1e-14, `a=${a} x=${x}`);
  }
  assert.equal(gammaP(3, 0), 0);
  assert.equal(gammaQ(3, 0), 1);
  assert.equal(chiSquareUpper(0, 5), 1);
});

test("FR-002 incomplete gamma refuses bad arguments", () => {
  for (const [a, x] of [
    [0, 1],
    [-1, 1],
    [Number.NaN, 1],
    [1, -1],
    [1, Number.NaN],
    [1, Number.POSITIVE_INFINITY],
    [Number.POSITIVE_INFINITY, 1],
  ]) {
    assert.throws(() => gammaP(a, x), RangeError, `a=${a} x=${x}`);
    assert.throws(() => gammaQ(a, x), RangeError, `a=${a} x=${x}`);
  }
  assert.throws(() => gammaQ("1", 1), TypeError);
  assert.throws(() => chiSquareUpper(1, 0), RangeError);
  assert.throws(() => chiSquareUpper(-1, 1), RangeError);
});

// ---------------------------------------------------------------------------------------------
// FR-003 sample size

test("FR-003 sampleSize reproduces R's power.prop.test examples", () => {
  // R documentation, stats::power.prop.test, Examples (read 2026-11-30):
  //   power.prop.test(p1 = .50, p2 = .75, power = .90)  ## =>  n = 76.7
  const r1 = sampleSize({ baseline: 0.5, mde: 0.25, relative: false, power: 0.9 });
  assert.equal(r1.exact.a.toFixed(1), "76.7");
  assert.equal(r1.perArm.a, 77);
  assert.equal(r1.perArm.b, 77);
  assert.equal(r1.total, 154);
  //   power.prop.test(p1 = .5, p2 = 0.501, sig.level=.001, power=0.90)  ## => n = 10451937
  const r2 = sampleSize({ baseline: 0.5, mde: 0.001, relative: false, alpha: 0.001, power: 0.9 });
  assert.equal(Math.round(r2.exact.a), 10451937);
});

test("FR-003 sampleSize reproduces Stata's power twoproportions examples", () => {
  // Stata PSS manual, power twoproportions, examples 1 and 5 (read 2026-11-30).
  const balanced = sampleSize({ baseline: 0.015, mde: -0.014, relative: false });
  assert.equal(balanced.perArm.a, 635);
  assert.equal(balanced.perArm.b, 635);
  // Example 5, nratio(2): N1 = 412, N2 = 824. Stata solves the two-sided power equation by
  // iteration and its rounding rule for unequal groups is not on that page, so within 1.
  const unequal = sampleSize({ baseline: 0.015, mde: -0.014, relative: false, ratio: 2 });
  assert.ok(Math.abs(unequal.exact.a - 412) < 1, `n1 ${unequal.exact.a}`);
  assert.ok(Math.abs(unequal.exact.b - 824) < 1, `n2 ${unequal.exact.b}`);
  near(unequal.exact.b / unequal.exact.a, 2, 1e-12);
});

test("FR-003 a relative mde scales the baseline", () => {
  const r = sampleSize({ baseline: 0.05, mde: 0.1 });
  near(r.pB, 0.055, 1e-15);
  near(r.relativeDifference, 0.1, 1e-12);
  const same = sampleSize({ baseline: 0.05, mde: 0.005, relative: false });
  assert.deepEqual(same.perArm, r.perArm);
});

test("FR-003 sampleSize is monotone in mde, power and alpha", () => {
  let last = Number.POSITIVE_INFINITY;
  for (const mde of [0.05, 0.1, 0.2, 0.4]) {
    const n = sampleSize({ baseline: 0.1, mde }).exact.a;
    assert.ok(n < last, `mde ${mde}`);
    last = n;
  }
  last = 0;
  for (const power of [0.6, 0.7, 0.8, 0.9, 0.95]) {
    const n = sampleSize({ baseline: 0.1, mde: 0.1, power }).exact.a;
    assert.ok(n > last, `power ${power}`);
    last = n;
  }
  last = 0;
  for (const alpha of [0.2, 0.1, 0.05, 0.01]) {
    const n = sampleSize({ baseline: 0.1, mde: 0.1, alpha }).exact.a;
    assert.ok(n > last, `alpha ${alpha}`);
    last = n;
  }
});

test("FR-003 sampleSize refuses bad inputs", () => {
  const ok = { baseline: 0.1, mde: 0.1 };
  const bad = [
    { baseline: 0 },
    { baseline: 1 },
    { baseline: -0.1 },
    { baseline: Number.NaN },
    { mde: 0 },
    { mde: Number.NaN },
    { mde: Number.POSITIVE_INFINITY },
    { baseline: 0.6, mde: 1 }, // pB = 1.2
    { baseline: 0.5, mde: -1 }, // pB = 0
    { alpha: 0 },
    { alpha: 1 },
    { power: 1 },
    { power: 0 },
    { ratio: 0 },
    { ratio: -1 },
    { ratio: Number.POSITIVE_INFINITY },
  ];
  for (const change of bad) {
    assert.throws(() => sampleSize({ ...ok, ...change }), RangeError, JSON.stringify(change));
  }
  for (const change of [{ baseline: "0.1" }, { mde: null }, { relative: "yes" }, { ratio: "2" }]) {
    assert.throws(() => sampleSize({ ...ok, ...change }), TypeError, JSON.stringify(change));
  }
  assert.throws(() => sampleSize(), TypeError);
  assert.throws(() => sampleSize(null), TypeError);
});

// ---------------------------------------------------------------------------------------------
// FR-004 sample ratio mismatch

test("FR-004 srm reproduces the SRM checker FAQ's scipy results", () => {
  // https://lukasvermeer.nl/srm/docs/faq/ (read 2026-11-30):
  //   stats.chisquare([502,498],[500,500])[1]  -> 0.8993431885613663
  //   stats.chisquare([600,400],[500,500])[1]  -> 2.5396285894708634e-10
  const calm = srm({ observed: [502, 498], expected: [500, 500] });
  rel(calm.pValue, 0.8993431885613663, 1e-9);
  near(calm.statistic, 0.016, 1e-12);
  assert.equal(calm.df, 1);
  assert.equal(calm.mismatch, false);
  const broken = srm({ observed: [600, 400], expected: [500, 500] });
  rel(broken.pValue, 2.5396285894708634e-10, 1e-9);
  near(broken.statistic, 40, 1e-12);
  assert.equal(broken.mismatch, true);
  assert.equal(broken.threshold, SRM_P_THRESHOLD);
  assert.equal(SRM_P_THRESHOLD, 0.001);
});

test("FR-004 srm normalises weights, defaults to equal, and handles three arms", () => {
  const def = srm({ observed: [502, 498] });
  assert.deepEqual(def, srm({ observed: [502, 498], expected: [1, 1] }));
  const planned = srm({ observed: [200, 100], expected: [2, 1] });
  assert.equal(planned.statistic, 0);
  assert.equal(planned.pValue, 1);
  assert.deepEqual(planned.expectedCounts, [200, 100]);
  const three = srm({ observed: [1100, 1000, 900] });
  assert.equal(three.df, 2);
  near(three.statistic, 20, 1e-12);
  rel(three.pValue, Math.exp(-10), 1e-10); // the df = 2 closed form, exp(-x/2)
  assert.equal(three.total, 3000);
});

test("FR-004 srm takes a custom threshold and warns on small expected counts", () => {
  assert.equal(srm({ observed: [502, 498], threshold: 0.9 }).mismatch, true);
  const tiny = srm({ observed: [3, 1] });
  assert.equal(tiny.warnings.length, 1);
  assert.match(tiny.warnings[0], /expected/);
  assert.equal(srm({ observed: [30, 10] }).warnings.length, 0);
});

test("FR-004 srm refuses bad input", () => {
  const bad = [
    { observed: [5] },
    { observed: Array.from({ length: 101 }, () => 1) },
    { observed: [5, 5], expected: [1, 1, 1] },
    { observed: [5, -1] },
    { observed: [5, 1.5] },
    { observed: [5, Number.NaN] },
    { observed: [5, MAX_COUNT + 1] },
    { observed: [0, 0] },
    { observed: [5, 5], expected: [1, 0] },
    { observed: [5, 5], expected: [1, -1] },
    { observed: [5, 5], expected: [1, Number.NaN] },
    { observed: [5, 5], threshold: 0 },
    { observed: [5, 5], threshold: 1 },
  ];
  for (const input of bad) assert.throws(() => srm(input), RangeError, JSON.stringify(input));
  for (const input of [
    { observed: "5,5" },
    { observed: [5, "5"] },
    { observed: [5, null] },
    { observed: [5, 5], expected: "1,1" },
    { observed: [5, 5], threshold: "0.01" },
  ]) {
    assert.throws(() => srm(input), TypeError, JSON.stringify(input));
  }
  assert.throws(() => srm(), TypeError);
});

// ---------------------------------------------------------------------------------------------
// FR-005 fixed-sample comparison

test("FR-005 Wilson and MOVER reproduce Zou, Huang and Zhang (2009) Table 3", () => {
  // Computational Statistics and Data Analysis 53 (2009) 1080-1085, Table 3, Wilson row, read in
  // https://publish.uwo.ca/~gzou2/10MOVERs.pdf on 2026-11-30. The PDF text drops some minus signs;
  // the signs below follow from the printed estimates (see spec Clarifications).
  const groups = [
    [20, 30],
    [14, 30],
    [27, 30],
    [19, 30],
  ];
  const limits = groups.map(([k, n]) => ({ estimate: k / n, ...wilsonInterval(k, n, 0.05) }));
  const contrast = (coefs) => moverInterval(limits.map((l, i) => ({ coef: coefs[i], ...l })));
  const interaction = contrast([1, -1, -1, 1]);
  near(interaction.lower, -0.379, 1e-4);
  near(interaction.upper, 0.2386, 1e-4);
  const fiber = contrast([0.5, 0.5, -0.5, -0.5]);
  near(fiber.lower, -0.3459, 1e-4);
  near(fiber.upper, -0.0375, 1e-4);
  near(fiber.estimate, -0.2, 1e-12);
  const fat = contrast([0.5, -0.5, 0.5, -0.5]);
  near(fat.lower, 0.0691, 1e-4);
  near(fat.upper, 0.3773, 1e-4);
});

test("FR-005 relative lift reproduces Zou and Donner's (2008) risk-ratio example", () => {
  // Statistics in Medicine 27 (2008) 1693-1702, section 3.1: 6/22 against 112/841; Wilson limits
  // (0.132, 0.482) and (0.112, 0.158); risk ratio 95% interval 0.97 to 3.71.
  const w1 = wilsonInterval(6, 22, 0.05);
  near(w1.lower, 0.132, 5e-4);
  near(w1.upper, 0.482, 5e-4);
  const w2 = wilsonInterval(112, 841, 0.05);
  near(w2.lower, 0.112, 5e-4);
  near(w2.upper, 0.158, 5e-4);
  const r = compare({
    a: { conversions: 112, visitors: 841 },
    b: { conversions: 6, visitors: 22 },
  });
  near(r.relativeLift.estimate, 6 / 22 / (112 / 841) - 1, 1e-12);
  near(r.relativeLift.lower + 1, 0.97, 0.005);
  near(r.relativeLift.upper + 1, 3.71, 0.005);
});

test("FR-005 the p-value is the pooled two-proportion z test", () => {
  // mpmath: erfc(|z|/sqrt 2) with the pooled standard error, 40 digits.
  const cases = [
    [100, 1000, 150, 1000, "0.00072323271643019341669"],
    [500, 10000, 560, 10000, "0.058257806033516141912"],
    [30, 400, 20, 600, "0.0030590162109340689292"],
  ];
  for (const [xa, na, xb, nb, p] of cases) {
    const r = compare({
      a: { conversions: xa, visitors: na },
      b: { conversions: xb, visitors: nb },
    });
    rel(r.pValue, p, 1e-10, `${xa}/${na} vs ${xb}/${nb}`);
  }
});

test("FR-005 verdicts follow the difference interval", () => {
  const win = compare({
    a: { conversions: 100, visitors: 1000 },
    b: { conversions: 150, visitors: 1000 },
  });
  assert.equal(win.verdict, "b-better");
  assert.ok(win.difference.lower > 0);
  near(win.difference.estimate, 0.05, 1e-12);
  near(win.relativeLift.estimate, 0.5, 1e-12);
  const loss = compare({
    a: { conversions: 150, visitors: 1000 },
    b: { conversions: 100, visitors: 1000 },
  });
  assert.equal(loss.verdict, "a-better");
  // MOVER intervals are invariant to swapping the arms: [-U, -L].
  near(loss.difference.lower, -win.difference.upper, 1e-15);
  near(loss.difference.upper, -win.difference.lower, 1e-15);
  const tie = compare({
    a: { conversions: 100, visitors: 1000 },
    b: { conversions: 100, visitors: 1000 },
  });
  assert.equal(tie.verdict, "no-difference");
  assert.equal(tie.pValue, 1);
  assert.equal(tie.alpha, 0.05);
});

test("FR-005 zero conversions give no relative lift but a difference interval", () => {
  const r = compare({
    a: { conversions: 0, visitors: 1000 },
    b: { conversions: 5, visitors: 1000 },
  });
  assert.equal(r.relativeLift, null);
  assert.ok(r.notes.some((n) => /relative lift/.test(n)));
  assert.ok(r.difference.lower < r.difference.estimate && r.difference.upper > 0);
  const none = compare({
    a: { conversions: 0, visitors: 100 },
    b: { conversions: 0, visitors: 100 },
  });
  assert.equal(none.pValue, 1);
  assert.equal(none.difference.estimate, 0);
  assert.ok(none.difference.lower < 0 && none.difference.upper > 0);
  const all = compare({
    a: { conversions: 100, visitors: 100 },
    b: { conversions: 100, visitors: 100 },
  });
  assert.equal(all.pValue, 1);
  near(all.relativeLift.estimate, 0, 1e-15);
});

test("FR-005 compare refuses bad arms and alpha", () => {
  const a = { conversions: 10, visitors: 100 };
  for (const b of [
    { conversions: 101, visitors: 100 },
    { conversions: 0, visitors: 0 },
    { conversions: -1, visitors: 100 },
    { conversions: 1.5, visitors: 100 },
    { conversions: 10, visitors: MAX_COUNT + 1 },
    { conversions: 10, visitors: 2 ** 60 },
    { conversions: Number.NaN, visitors: 100 },
    { conversions: 10, visitors: Number.POSITIVE_INFINITY },
  ]) {
    assert.throws(() => compare({ a, b }), RangeError, JSON.stringify(b));
  }
  for (const b of [
    { conversions: "10", visitors: 100 },
    { conversions: 10, visitors: null },
    null,
    5,
    {},
  ]) {
    assert.throws(() => compare({ a, b }), TypeError, JSON.stringify(b));
  }
  assert.throws(() => compare({ a, b: a, alpha: 0 }), RangeError);
  assert.throws(() => compare({ a, b: a, alpha: "0.05" }), TypeError);
  assert.throws(() => compare({ a, b: { conversions: 101, visitors: 100 } }), /b\.conversions/);
});

// ---------------------------------------------------------------------------------------------
// FR-006 anytime-valid comparison

test("FR-006 the anytime mix is sixteen powers of two with equal weights", () => {
  assert.equal(CONVERSION_MIX.length, 16);
  CONVERSION_MIX.forEach(({ g, w }, k) => {
    assert.equal(g, 2 ** -k);
    assert.equal(w, 1 / 16);
  });
  assert.ok(Object.isFrozen(CONVERSION_MIX) && Object.isFrozen(CONVERSION_MIX[0]));
});

test("FR-006 the anytime interval is wider than the fixed one and calls a clear win", () => {
  const r = compare({
    a: { conversions: 500, visitors: 10000 },
    b: { conversions: 750, visitors: 10000 },
  });
  assert.equal(r.anytime.alpha, 0.05);
  assert.ok(r.anytime.lower < r.difference.lower && r.anytime.upper > r.difference.upper);
  assert.equal(r.anytime.verdict, "b-better");
  const flip = compare({
    a: { conversions: 750, visitors: 10000 },
    b: { conversions: 500, visitors: 10000 },
  });
  assert.equal(flip.anytime.verdict, "a-better");
  // A win the fixed-sample interval calls on one look is not yet a win when peeking is allowed.
  const early = compare({
    a: { conversions: 500, visitors: 10000 },
    b: { conversions: 600, visitors: 10000 },
  });
  assert.equal(early.verdict, "b-better");
  assert.equal(early.anytime.verdict, "keep-running");
  const small = compare({
    a: { conversions: 5, visitors: 100 },
    b: { conversions: 9, visitors: 100 },
  });
  assert.equal(small.anytime.verdict, "keep-running");
});

test("FR-006 peeking every day: anytime verdicts stay within alpha, fixed ones do not", () => {
  // 100 A/A tests (both arms convert at 10%), 300 visitors per arm per day, a look each day for 12
  // days. A test counts as wrong if any look declares a winner. Seeded, so the result is fixed.
  const random = mulberry32(20261130);
  const tests = 100;
  let anytimeWrong = 0;
  let fixedWrong = 0;
  for (let t = 0; t < tests; t++) {
    let ca = 0;
    let cb = 0;
    let n = 0;
    let anyWin = false;
    let fixedWin = false;
    for (let day = 0; day < 12; day++) {
      for (let i = 0; i < 300; i++) {
        if (random() < 0.1) ca++;
        if (random() < 0.1) cb++;
      }
      n += 300;
      const r = compare({
        a: { conversions: ca, visitors: n },
        b: { conversions: cb, visitors: n },
      });
      if (r.anytime.verdict !== "keep-running") anyWin = true;
      if (r.verdict !== "no-difference") fixedWin = true;
    }
    if (anyWin) anytimeWrong++;
    if (fixedWin) fixedWrong++;
  }
  assert.ok(anytimeWrong <= 0.05 * tests, `anytime wrong in ${anytimeWrong} of ${tests}`);
  assert.ok(fixedWrong > 0.1 * tests, `peeked fixed-sample wrong in ${fixedWrong} of ${tests}`);
});

// ---------------------------------------------------------------------------------------------
// FR-007 funnel

/** P(X <= k) for X ~ Binomial(n, p), from the independent direct sum in mathcore/stats.js. */
const binomCdf = (k, n, p) => 1 - binomTailGE(k + 1, n, p);

test("FR-007 funnel rates, Clopper-Pearson intervals and the biggest drop", () => {
  const r = funnel([
    { name: "visit", count: 10000 },
    { name: "cart", count: 1200 },
    { name: "checkout", count: 600 },
    { name: "paid", count: 450 },
  ]);
  assert.equal(r.alpha, 0.05);
  assert.equal(r.steps[0].fromPrevious, null);
  assert.equal(r.steps[0].fromStart.rate, 1);
  const rates = r.steps.slice(1).map((s) => s.fromPrevious.rate);
  assert.deepEqual(rates, [0.12, 0.5, 0.75]);
  assert.deepEqual(
    r.steps.map((s) => s.lost),
    [0, 8800, 600, 150],
  );
  near(r.steps[3].fromStart.rate, 0.045, 1e-15);
  assert.deepEqual(r.overall, r.steps[3].fromStart);
  assert.deepEqual(r.biggestDrop, { index: 1, name: "cart", rate: 0.12, lost: 8800 });
  // Each two-sided limit puts alpha/2 in its tail, checked against the binomial sum.
  const pairs = [
    [1200, 10000, r.steps[1].fromPrevious],
    [600, 1200, r.steps[2].fromPrevious],
    [450, 600, r.steps[3].fromPrevious],
    [450, 10000, r.overall],
  ];
  for (const [k, n, iv] of pairs) {
    near(binomTailGE(k, n, iv.lower), 0.025, 1e-6, `lower ${k}/${n}`);
    near(binomCdf(k, n, iv.upper), 0.025, 1e-6, `upper ${k}/${n}`);
    assert.ok(iv.lower < k / n && k / n < iv.upper);
  }
});

test("FR-007 funnel ties, no drop, zero steps and alpha", () => {
  const tie = funnel([
    { name: "a", count: 100 },
    { name: "b", count: 50 },
    { name: "c", count: 25 },
  ]);
  assert.equal(tie.biggestDrop.index, 1);
  const flat = funnel([
    { name: "a", count: 100 },
    { name: "b", count: 100 },
  ]);
  assert.equal(flat.biggestDrop, null);
  assert.equal(flat.steps[1].fromPrevious.upper, 1);
  const empty = funnel([
    { name: "a", count: 100 },
    { name: "b", count: 0 },
    { name: "c", count: 0 },
  ]);
  assert.equal(empty.steps[1].fromPrevious.rate, 0);
  assert.equal(empty.steps[1].fromPrevious.lower, 0);
  assert.equal(empty.steps[2].fromPrevious, null);
  assert.equal(empty.steps[2].fromStart.rate, 0);
  assert.equal(empty.biggestDrop.index, 1);
  const wide = funnel(
    [
      { name: "a", count: 1000 },
      { name: "b", count: 100 },
    ],
    { alpha: 0.01 },
  );
  const narrow = funnel([
    { name: "a", count: 1000 },
    { name: "b", count: 100 },
  ]);
  assert.ok(wide.overall.lower < narrow.overall.lower && wide.overall.upper > narrow.overall.upper);
  const proto = funnel([
    { name: "__proto__", count: 10 },
    { name: "constructor", count: 5 },
  ]);
  assert.equal(proto.steps[0].name, "__proto__");
});

test("FR-007 funnel refuses counts that rise and other bad steps", () => {
  assert.throws(
    () =>
      funnel([
        { name: "visit", count: 100 },
        { name: "checkout", count: 120 },
      ]),
    /checkout/,
  );
  const bad = [
    [{ name: "a", count: 5 }],
    Array.from({ length: MAX_FUNNEL_STEPS + 1 }, (_, i) => ({ name: `s${i}`, count: 1 })),
    [
      { name: "a", count: 0 },
      { name: "b", count: 0 },
    ],
    [
      { name: "", count: 5 },
      { name: "b", count: 1 },
    ],
    [
      { name: "x".repeat(201), count: 5 },
      { name: "b", count: 1 },
    ],
    [
      { name: "a", count: 5 },
      { name: "b", count: -1 },
    ],
    [
      { name: "a", count: 5.5 },
      { name: "b", count: 1 },
    ],
    [
      { name: "a", count: MAX_COUNT + 1 },
      { name: "b", count: 1 },
    ],
  ];
  for (const steps of bad) assert.throws(() => funnel(steps), RangeError);
  for (const steps of [
    "a,b",
    null,
    [
      { name: "a", count: "5" },
      { name: "b", count: 1 },
    ],
    [
      { name: 5, count: 5 },
      { name: "b", count: 1 },
    ],
    [null, { name: "b", count: 1 }],
  ]) {
    assert.throws(() => funnel(steps), TypeError);
  }
  assert.throws(
    () =>
      funnel(
        [
          { name: "a", count: 5 },
          { name: "b", count: 1 },
        ],
        { alpha: 2 },
      ),
    RangeError,
  );
});

// ---------------------------------------------------------------------------------------------
// FR-008 UTM lint

const GOOD = "https://example.com/?utm_source=newsletter&utm_medium=email&utm_campaign=spring_sale";
const codes = (result, index = 0) => result.urls[index].issues.map((i) => i.code).sort();

test("FR-008 the documented GA4 parameters are known", () => {
  assert.deepEqual([...UTM_PARAMETERS].sort(), [
    "utm_campaign",
    "utm_content",
    "utm_creative_format",
    "utm_id",
    "utm_marketing_tactic",
    "utm_medium",
    "utm_source",
    "utm_source_platform",
    "utm_term",
  ]);
});

test("FR-008 a clean link has no issues", () => {
  const r = lintUtm([GOOD, `${GOOD}&utm_id=42&utm_term=shoes&utm_content=hero#utm_term=ignored`]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { error: 0, warn: 0, info: 0 });
  assert.deepEqual(codes(r, 0), []);
  assert.deepEqual(codes(r, 1), []);
  assert.deepEqual(r.findings, []);
});

test("FR-008 missing, empty, repeated, unknown and mis-cased keys", () => {
  const r = lintUtm([
    "https://example.com/?utm_source=a&utm_campaign=c",
    "https://example.com/?utm_source=&utm_medium=b&utm_campaign=c",
    `${GOOD}&utm_source=again`,
    `${GOOD}&utm_foo=1&UTM_Bar=2&ref=x`,
    "https://example.com/?UTM_SOURCE=a&utm_medium=b&utm_campaign=c",
  ]);
  assert.deepEqual(codes(r, 0), ["missing-parameter"]);
  assert.equal(r.urls[0].issues[0].key, "utm_medium");
  assert.equal(r.urls[0].issues[0].severity, "error");
  assert.deepEqual(codes(r, 1), ["empty-value"]);
  assert.deepEqual(codes(r, 2), ["duplicate-parameter"]);
  assert.deepEqual(codes(r, 3), ["unknown-parameter", "unknown-parameter"]);
  assert.deepEqual(codes(r, 4), ["key-case", "missing-parameter"]);
  assert.equal(r.ok, false);
});

test("FR-008 spaces, unencoded characters and broken escapes", () => {
  const base = "https://example.com/?utm_source=a&utm_medium=b&utm_campaign=";
  const r = lintUtm([
    `${base}spring sale`,
    `${base}spring%20sale`,
    `${base}spring+sale`,
    `${base}café`,
    `${base}a"b`,
    `${base}<x>`,
    `${base}50%off`,
    `${base}%E0%A4%A`,
    `${base}a-b_c.d~e!f*(g)`,
  ]);
  assert.deepEqual(codes(r, 0), ["space-in-value", "unencoded-character"]);
  assert.deepEqual(codes(r, 1), ["space-in-value"]);
  assert.deepEqual(codes(r, 2), ["space-in-value"]);
  assert.deepEqual(codes(r, 3), ["unencoded-character"]);
  assert.deepEqual(codes(r, 4), ["unencoded-character"]);
  assert.deepEqual(codes(r, 5), ["unencoded-character"]);
  assert.deepEqual(codes(r, 6), ["bad-percent-escape"]);
  assert.deepEqual(codes(r, 7), ["bad-percent-escape"]);
  assert.deepEqual(codes(r, 8), []);
});

test("FR-008 bad links are errors", () => {
  const r = lintUtm([
    "not a url",
    "/relative?utm_source=a",
    "javascript:alert(1)",
    `https://example.com/?${"a".repeat(MAX_URL_LENGTH)}`,
    42,
    null,
  ]);
  assert.deepEqual(
    r.urls.map((u) => u.issues.map((i) => i.code)),
    [
      ["invalid-url"],
      ["invalid-url"],
      ["not-http"],
      ["too-long"],
      ["not-a-string"],
      ["not-a-string"],
    ],
  );
  assert.equal(r.counts.error, 6);
});

test("FR-008 case variants across links and campaigns with several sources", () => {
  const r = lintUtm([
    "https://example.com/?utm_source=Facebook&utm_medium=social&utm_campaign=spring",
    "https://example.com/?utm_source=facebook&utm_medium=social&utm_campaign=spring",
    "https://example.com/?utm_source=newsletter&utm_medium=email&utm_campaign=spring",
    "https://example.com/?utm_source=newsletter&utm_medium=email&utm_campaign=autumn",
  ]);
  const variants = r.findings.filter((f) => f.code === "case-variants");
  assert.equal(variants.length, 1);
  assert.equal(variants[0].key, "utm_source");
  assert.deepEqual(variants[0].values, ["Facebook", "facebook"]);
  assert.deepEqual(variants[0].indexes, [0, 1]);
  assert.equal(variants[0].severity, "warn");
  const multi = r.findings.filter((f) => f.code === "campaign-several-sources");
  assert.equal(multi.length, 1);
  assert.equal(multi[0].campaign, "spring");
  assert.deepEqual(multi[0].sources, ["Facebook", "facebook", "newsletter"]);
  assert.equal(multi[0].severity, "info");
  assert.deepEqual(r.counts, { error: 0, warn: 1, info: 1 });
  assert.equal(r.ok, true);
});

test("FR-008 prototype keys are ordinary keys and the caps hold", () => {
  const r = lintUtm([
    "https://example.com/?__proto__=x&utm_source=__proto__&utm_medium=constructor&utm_campaign=toString",
    "https://example.com/?utm_source=hasOwnProperty&utm_medium=b&utm_campaign=toString&constructor=1",
  ]);
  assert.equal(/** @type {any} */ ({}).x, undefined);
  assert.deepEqual(codes(r, 0), []);
  const multi = r.findings.find((f) => f.code === "campaign-several-sources");
  assert.equal(multi.campaign, "toString");
  assert.deepEqual(multi.sources, ["__proto__", "hasOwnProperty"]);
  assert.throws(() => lintUtm(Array.from({ length: MAX_URLS + 1 }, () => GOOD)), RangeError);
  assert.throws(() => lintUtm(GOOD), TypeError);
  assert.throws(() => lintUtm(null), TypeError);
  const many = lintUtm(Array.from({ length: MAX_URLS }, (_, i) => `${GOOD}&utm_content=${i}`));
  assert.equal(many.urls.length, MAX_URLS);
  assert.equal(many.ok, true);
});

// ---------------------------------------------------------------------------------------------
// FR-009 and FR-010

test("FR-009 counts are refused, never coerced", () => {
  for (const v of ["5", null, true, {}, [5], undefined]) {
    assert.throws(() => srm({ observed: [5, v] }), TypeError, String(v));
  }
  for (const v of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0.5, 2 ** 53, MAX_COUNT + 1]) {
    assert.throws(() => srm({ observed: [5, v] }), RangeError, String(v));
  }
  assert.throws(() => srm({ observed: [5, -1] }), /observed\[1\]/);
  assert.throws(
    () =>
      funnel([
        { name: "a", count: 5 },
        { name: "b", count: -1 },
      ]),
    /steps\[1\]\.count/,
  );
});

test("FR-010 the module imports only mathcore and is deterministic", () => {
  const source = readFileSync(join(ROOT, "src", "experiment.js"), "utf8");
  const imports = [...source.matchAll(/^import[^;]*from\s+"([^"]+)";?$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["./mathcore/sequential.js", "./mathcore/stats.js"]);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  const input = {
    a: { conversions: 120, visitors: 2400 },
    b: { conversions: 150, visitors: 2410 },
  };
  assert.deepEqual(compare(input), compare(input));
  const steps = [
    { name: "a", count: 900 },
    { name: "b", count: 300 },
  ];
  assert.deepEqual(funnel(steps), funnel(steps));
  assert.deepEqual(lintUtm([GOOD, "x"]), lintUtm([GOOD, "x"]));
  assert.deepEqual(
    sampleSize({ baseline: 0.1, mde: 0.1 }),
    sampleSize({ baseline: 0.1, mde: 0.1 }),
  );
});

// Review notes applied at integration (wave 6).

test("review: gammaP and gammaQ stay in [0, 1] where rounding pushed them out", () => {
  // Unclamped, the series gave P = 1 + 1.3e-15 and Q = -1.3e-15 at this point (probe 2026-11-30).
  const a = 7.7e-15;
  const x = 0.5524129112657954;
  assert.equal(gammaP(a, x), 1);
  assert.equal(gammaQ(a, x), 0);
  for (const [s, t] of [
    [1e-12, 1e-6],
    [1e-12, 0.4],
    [1e-6, 0.9],
    [0.5, 1e-9],
    [1e4, 1e4],
    [1e4, 2e4],
  ]) {
    for (const v of [gammaP(s, t), gammaQ(s, t)]) assert.ok(v >= 0 && v <= 1, `${s}, ${t}: ${v}`);
  }
  assert.ok(chiSquareUpper(1e-300, 1e-14) <= 1);
});

test("review: srm refuses expected counts that underflow and a statistic that is not finite", () => {
  // 1e-300 / 1e300 underflows to 0: 0/0 is NaN, 10/0 is Infinity.
  assert.throws(() => srm({ observed: [0, 10], expected: [1e-300, 1e300] }), /expected\[0\]/);
  assert.throws(() => srm({ observed: [10, 10], expected: [1e-300, 1e300] }), /expected\[0\]/);
  // A subnormal expected count is above 0 but squares to Infinity in the statistic.
  assert.throws(
    () => srm({ observed: [10, 10], expected: [5e-324, 1] }),
    (err) =>
      err instanceof RangeError && /expected/.test(err.message) && !/x must be/.test(err.message),
  );
});

test("review: sampleSize refuses a size past Number.MAX_SAFE_INTEGER", () => {
  // 0.5 against 0.500000001 needs about 3.9e18 visitors per arm.
  assert.throws(
    () => sampleSize({ baseline: 0.5, mde: 1e-9, relative: false }),
    (err) => err instanceof RangeError && /9007199254740991/.test(err.message),
  );
  // A tiny effect that still fits is answered.
  const ok = sampleSize({ baseline: 0.5, mde: 1e-6, relative: false });
  assert.ok(Number.isSafeInteger(ok.total));
});

test("review: -0 counts come back as 0", () => {
  const s = srm({ observed: [-0, 10] });
  assert.ok(Object.is(s.total, 10));
  const c = compare({
    a: { conversions: -0, visitors: 100 },
    b: { conversions: 5, visitors: 100 },
  });
  assert.ok(Object.is(c.a.conversions, 0));
  assert.ok(Object.is(c.a.rate, 0));
  const f = funnel([
    { name: "visit", count: 10 },
    { name: "buy", count: -0 },
  ]);
  assert.ok(Object.is(f.steps[1].count, 0));
  assert.ok(Object.is(f.overall.rate, 0));
  assert.ok(Object.is(wilsonInterval(-0, 10, 0.05).estimate, 0));
});
