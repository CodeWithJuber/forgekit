// The maths a marketer needs to plan and read an A/B test and a funnel: visitors per arm, a
// sample-ratio-mismatch check, a comparison of two arms (a fixed-sample interval and one that
// stays valid when the test is checked every day), funnel conversion with exact intervals, and a
// linter for UTM-tagged links. Pure: no network, no file system, no clock, no global random.
// Every formula and outside fact cites the page it was read from (2026-11-30); the derivations
// and the full source list are in intent/2026-11-30-funnel-and-ab-test-maths/spec.md.
//
// What "anytime-valid" assumes: each visitor counted has a known outcome when counted. A visitor
// who converts days later makes early looks undercount, so count only visitors whose conversion
// window has closed. Both kinds of interval also assume each arm's rate does not drift.
import { anytimeLower, anytimeUpper } from "./mathcore/sequential.js";
import { cpLower, cpUpper, logGamma } from "./mathcore/stats.js";

/**
 * SRM flag: a p-value below this means the traffic split does not match the plan. Hand-set to
 * the value Harness FME ("If the resulting p-value is less than 0.001, we flag a sample ratio
 * mismatch", https://developer.harness.io/feature-management-experimentation/use-fme/experimentation/experiment-results/analyzing-experiment-results/sample-ratio-check)
 * and Kameleoon (https://docs.kameleoon.com/user-manual/experiment-analytics/statistical-methods/sample-ratio-mismatch.md)
 * document, both read 2026-11-30. Microsoft's ExP uses 0.0005 and Lukas Vermeer's SRM checker
 * used 0.01; a caller can pass its own threshold.
 */
export const SRM_P_THRESHOLD = 0.001;
/** Expected count per arm below which the chi-square approximation is flagged. Hand-set (the usual rule of thumb). */
export const MIN_EXPECTED_COUNT = 5;
/**
 * Largest count accepted anywhere. Hand-set: the Clopper–Pearson bisection in
 * src/mathcore/stats.js converged up to 4e9 trials and failed at 1e12 in a probe on 2026-11-30.
 */
export const MAX_COUNT = 1e9;
/** Most arms an SRM check takes. Hand-set. */
export const MAX_ARMS = 100;
/** Most steps a funnel takes. Hand-set. */
export const MAX_FUNNEL_STEPS = 50;
/** Longest funnel step name. Hand-set. */
export const MAX_NAME_LENGTH = 200;
/** Most links one lintUtm call takes. Hand-set; bounds the work per call. */
export const MAX_URLS = 10000;
/** Longest link lintUtm parses. Hand-set: well above a tagged marketing link; bounds the work per link. */
export const MAX_URL_LENGTH = 4096;

/**
 * Bet fractions for the anytime-valid bounds: 2^-k for k = 0..15, weight 1/16 each. The default
 * mix in sequential.js bets at least a quarter of the range, which leaves the lower bound for a
 * 5% rate near 0.001 after 10000 visitors. Hand-set; in a probe on 2026-11-30 its half-width at
 * alpha/4 was 1.66 to 1.71 times the fixed-sample z half-width for rates 0.002 to 0.9 and 1e3 to
 * 1e7 visitors. A fixed mixture chosen before the data keeps the guarantee (sequential.js).
 */
export const CONVERSION_MIX = Object.freeze(
  Array.from({ length: 16 }, (_, k) => Object.freeze({ g: 2 ** -k, w: 1 / 16 })),
);

/**
 * The campaign parameters Google Analytics documents, from "URL builders: Collect campaign data
 * with custom URLs", https://support.google.com/analytics/answer/10917952 (read 2026-11-30).
 */
export const UTM_PARAMETERS = Object.freeze([
  "utm_id",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_source_platform",
  "utm_term",
  "utm_content",
  "utm_creative_format",
  "utm_marketing_tactic",
]);
/** Same page: "you should always use utm_source, utm_medium, and utm_campaign". */
const REQUIRED_UTM = Object.freeze(["utm_source", "utm_medium", "utm_campaign"]);

// ---------------------------------------------------------------------------------------------
// Input checks. Values are never coerced: "5" is not a count.

/** A short, safe description of any value for an error message. */
function describe(v) {
  if (typeof v === "string") return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v);
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined)
    return String(v);
  return Array.isArray(v) ? "an array" : `a ${typeof v}`;
}

function checkObject(name, v) {
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw new TypeError(`${name} must be an object, got ${describe(v)}`);
}

function checkArray(name, v, min, max) {
  if (!Array.isArray(v)) throw new TypeError(`${name} must be an array, got ${describe(v)}`);
  if (v.length < min || v.length > max)
    throw new RangeError(`${name} must have ${min} to ${max} entries, got ${v.length}`);
}

function checkProbability(name, v) {
  const msg = `${name} must be a number between 0 and 1 (exclusive), got ${describe(v)}`;
  if (typeof v !== "number") throw new TypeError(msg);
  if (!(v > 0 && v < 1)) throw new RangeError(msg);
  return v;
}

function checkCount(name, v) {
  const msg = `${name} must be a whole number from 0 to ${MAX_COUNT}, got ${describe(v)}`;
  if (typeof v !== "number") throw new TypeError(msg);
  if (!Number.isSafeInteger(v) || v < 0 || v > MAX_COUNT) throw new RangeError(msg);
  // -0 passes the checks above; return +0 so it cannot leak into results (Object.is, 1 / x).
  return v === 0 ? 0 : v;
}

function checkPositive(name, v) {
  const msg = `${name} must be a finite number above 0, got ${describe(v)}`;
  if (typeof v !== "number") throw new TypeError(msg);
  if (!(Number.isFinite(v) && v > 0)) throw new RangeError(msg);
  return v;
}

// ---------------------------------------------------------------------------------------------
// Normal quantile: Wichura, "Algorithm AS 241: The Percentage Points of the Normal Distribution",
// Applied Statistics 37(3), 1988, 477–484 (PPND16, accurate to about 1 part in 10^16).
// Coefficients transcribed from the StatLib listing, http://lib.stat.cmu.edu/apstat/241 (read
// 2026-11-30), and checked digit for digit against CPython 3.12 statistics._normal_dist_inv_cdf.
// Each array is lowest power first; the denominators' constant term 1 is written out. The
// published 20-digit values are kept as text, digit for digit, and rounded to doubles once here.

const AS241_A = [
  "3.3871328727963666080e0",
  "1.3314166789178437745e2",
  "1.9715909503065514427e3",
  "1.3731693765509461125e4",
  "4.5921953931549871457e4",
  "6.7265770927008700853e4",
  "3.3430575583588128105e4",
  "2.5090809287301226727e3",
].map(Number);
const AS241_B = [
  "1",
  "4.2313330701600911252e1",
  "6.8718700749205790830e2",
  "5.3941960214247511077e3",
  "2.1213794301586595867e4",
  "3.9307895800092710610e4",
  "2.8729085735721942674e4",
  "5.2264952788528545610e3",
].map(Number);
const AS241_C = [
  "1.42343711074968357734e0",
  "4.63033784615654529590e0",
  "5.76949722146069140550e0",
  "3.64784832476320460504e0",
  "1.27045825245236838258e0",
  "2.41780725177450611770e-1",
  "2.27238449892691845833e-2",
  "7.74545014278341407640e-4",
].map(Number);
const AS241_D = [
  "1",
  "2.05319162663775882187e0",
  "1.67638483018380384940e0",
  "6.89767334985100004550e-1",
  "1.48103976427480074590e-1",
  "1.51986665636164571966e-2",
  "5.47593808499534494600e-4",
  "1.05075007164441684324e-9",
].map(Number);
const AS241_E = [
  "6.65790464350110377720e0",
  "5.46378491116411436990e0",
  "1.78482653991729133580e0",
  "2.96560571828504891230e-1",
  "2.65321895265761230930e-2",
  "1.24266094738807843860e-3",
  "2.71155556874348757815e-5",
  "2.01033439929228813265e-7",
].map(Number);
const AS241_F = [
  "1",
  "5.99832206555879376690e-1",
  "1.36929880922735805310e-1",
  "1.48753612908506148525e-2",
  "7.86869131145613259100e-4",
  "1.84631831751005468180e-5",
  "1.42151175831644588870e-7",
  "2.04426310338993978564e-15",
].map(Number);

/** Evaluates sum c[i] * x^i by Horner's rule. */
function poly(c, x) {
  let s = c[c.length - 1];
  for (let i = c.length - 2; i >= 0; i--) s = s * x + c[i];
  return s;
}

/**
 * Quantile of the standard normal distribution: the z with Phi(z) = p.
 * @param {number} p a probability in (0, 1)
 * @returns {number}
 */
export function normalQuantile(p) {
  checkProbability("p", p);
  const q = p - 0.5;
  if (Math.abs(q) <= 0.425) {
    const r = 0.180625 - q * q;
    return (q * poly(AS241_A, r)) / poly(AS241_B, r);
  }
  let r = Math.sqrt(-Math.log(q < 0 ? p : 1 - p));
  let x;
  if (r <= 5) {
    r -= 1.6;
    x = poly(AS241_C, r) / poly(AS241_D, r);
  } else {
    r -= 5;
    x = poly(AS241_E, r) / poly(AS241_F, r);
  }
  return q < 0 ? -x : x;
}

// ---------------------------------------------------------------------------------------------
// Regularized incomplete gamma P(a, x) = gamma(a, x) / Gamma(a) and Q = 1 - P (DLMF 8.2.4–8.2.5,
// https://dlmf.nist.gov/8.2). Below x = a + 1 the series of DLMF 8.7.1 (https://dlmf.nist.gov/8.7)
// converges fast; above it the continued fraction of DLMF 8.9.2 (https://dlmf.nist.gov/8.9) does,
// evaluated in its even-contracted form by the modified Lentz method. The switch point is the one
// in Numerical Recipes in C (2nd ed., 1992), section 6.2. All read 2026-11-30.

const GAMMA_EPS = 1e-16;
const GAMMA_TINY = 1e-300;
// A safety stop, not a tuning knob: both expansions need about sqrt(a) terms near x = a.
const GAMMA_MAX_TERMS = 1e6;

function checkGammaArgs(a, x) {
  if (typeof a !== "number" || typeof x !== "number")
    throw new TypeError(`incomplete gamma needs numbers, got a=${describe(a)}, x=${describe(x)}`);
  if (!(Number.isFinite(a) && a > 0))
    throw new RangeError(`a must be finite and above 0, got ${a}`);
  if (!(Number.isFinite(x) && x >= 0))
    throw new RangeError(`x must be finite and at least 0, got ${x}`);
}

/** x^a e^-x / Gamma(a), in logs so large a and x do not overflow. */
const gammaFront = (a, x) => Math.exp(a * Math.log(x) - x - logGamma(a));

/** P(a, x) by the series; used for x < a + 1. */
function gammaSeries(a, x) {
  let ap = a;
  let term = 1 / a;
  let sum = term;
  for (let n = 1; n <= GAMMA_MAX_TERMS; n++) {
    ap += 1;
    term *= x / ap;
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * GAMMA_EPS) return sum * gammaFront(a, x);
  }
  throw new Error(`incomplete gamma series did not converge for a=${a}, x=${x}`);
}

/** Q(a, x) by the continued fraction; used for x >= a + 1. */
function gammaContinuedFraction(a, x) {
  let b = x + 1 - a;
  let c = 1 / GAMMA_TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= GAMMA_MAX_TERMS; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < GAMMA_TINY) d = GAMMA_TINY;
    c = b + an / c;
    if (Math.abs(c) < GAMMA_TINY) c = GAMMA_TINY;
    d = 1 / d;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < GAMMA_EPS) return gammaFront(a, x) * h;
  }
  throw new Error(`incomplete gamma continued fraction did not converge for a=${a}, x=${x}`);
}

/**
 * Rounding can carry a probability a few ulps past its range (P(7.7e-15, 0.5524) came out as
 * 1 + 1.3e-15 unclamped), which would give a negative Q and a p-value above 1.
 */
const clampUnit = (v) => Math.min(1, Math.max(0, v));

/**
 * Regularized lower incomplete gamma P(a, x), clamped to [0, 1].
 * @param {number} a shape, finite and above 0
 * @param {number} x finite and at least 0
 */
export function gammaP(a, x) {
  checkGammaArgs(a, x);
  if (x === 0) return 0;
  return clampUnit(x < a + 1 ? gammaSeries(a, x) : 1 - gammaContinuedFraction(a, x));
}

/**
 * Regularized upper incomplete gamma Q(a, x) = 1 - P(a, x), clamped to [0, 1].
 * @param {number} a shape, finite and above 0
 * @param {number} x finite and at least 0
 */
export function gammaQ(a, x) {
  checkGammaArgs(a, x);
  if (x === 0) return 1;
  return clampUnit(x < a + 1 ? 1 - gammaSeries(a, x) : gammaContinuedFraction(a, x));
}

/**
 * Upper tail P(X >= x) of a chi-square distribution with df degrees of freedom: Q(df/2, x/2)
 * (NIST/SEMATECH e-Handbook 1.3.6.6.6, https://www.itl.nist.gov/div898/handbook/eda/section3/eda3666.htm, read 2026-11-30).
 * @param {number} x the statistic, finite and at least 0
 * @param {number} df degrees of freedom, finite and above 0
 */
export function chiSquareUpper(x, df) {
  checkPositive("df", df);
  if (typeof x !== "number") throw new TypeError(`x must be a number, got ${describe(x)}`);
  if (!(Number.isFinite(x) && x >= 0))
    throw new RangeError(`x must be finite and at least 0, got ${x}`);
  return gammaQ(df / 2, x / 2);
}

// ---------------------------------------------------------------------------------------------
// Sample size

/**
 * Visitors per arm for a two-sided test of two proportions at level alpha with the given power:
 * the pooled-variance normal approximation with allocation ratio R = nB/nA, as printed in Stata's
 * "power twoproportions" manual, Methods and formulas, eq. (2), "based on Fleiss, Levin, and Paik
 * (2003)" (https://www.stata.com/manuals/pss-2powertwoproportions.pdf, read 2026-11-30), with
 * z(1 - alpha/2) for the two-sided test and no continuity correction. With R = 1 it is R's
 * power.prop.test(strict = FALSE). Arm A is the baseline (control).
 * @param {{baseline: number, mde: number, relative?: boolean, alpha?: number, power?: number, ratio?: number}} input
 */
export function sampleSize(input) {
  checkObject("sampleSize input", input);
  const { baseline, mde, relative = true, alpha = 0.05, power = 0.8, ratio = 1 } = input;
  checkProbability("baseline", baseline);
  if (typeof mde !== "number") throw new TypeError(`mde must be a number, got ${describe(mde)}`);
  if (!Number.isFinite(mde) || mde === 0)
    throw new RangeError(`mde must be a finite number other than 0, got ${mde}`);
  if (typeof relative !== "boolean")
    throw new TypeError(`relative must be true or false, got ${describe(relative)}`);
  checkProbability("alpha", alpha);
  checkProbability("power", power);
  checkPositive("ratio", ratio);
  const pA = baseline;
  const pB = relative ? baseline * (1 + mde) : baseline + mde;
  if (!(pB > 0 && pB < 1) || pB === pA)
    throw new RangeError(
      `baseline ${baseline} with ${relative ? "relative" : "absolute"} mde ${mde} gives a treatment rate of ${pB}; it must be between 0 and 1 and differ from the baseline`,
    );
  const w1 = 1 / (1 + ratio);
  const w2 = ratio / (1 + ratio);
  const pBar = w1 * pA + w2 * pB;
  const zAlpha = -normalQuantile(alpha / 2);
  const zPower = normalQuantile(power);
  const root =
    zAlpha * Math.sqrt(pBar * (1 - pBar)) +
    zPower * Math.sqrt(w2 * pA * (1 - pA) + w1 * pB * (1 - pB));
  if (!(root > 0))
    throw new RangeError(`power ${power} is too low for alpha ${alpha}: no sample size gives it`);
  const total = (root * root) / (w1 * w2 * (pB - pA) ** 2);
  const exact = { a: total * w1, b: total * w2 };
  if (!(Number.isFinite(exact.a) && Number.isFinite(exact.b) && exact.a > 0 && exact.b > 0))
    throw new RangeError(`the sample size is not a finite number (ratio ${ratio} is too extreme)`);
  const perArm = { a: Math.ceil(exact.a), b: Math.ceil(exact.b) };
  // Past 2^53 - 1 whole numbers are no longer exact, so the size could not be stated.
  if (!Number.isSafeInteger(perArm.a + perArm.b))
    throw new RangeError(
      `the sample size (${(perArm.a + perArm.b).toExponential(2)} visitors) is more than ${Number.MAX_SAFE_INTEGER}; the effect is too small to test`,
    );
  return {
    pA,
    pB,
    difference: pB - pA,
    relativeDifference: pB / pA - 1,
    alpha,
    power,
    ratio,
    perArm,
    total: perArm.a + perArm.b,
    exact,
    method:
      "two-sided two-proportion z test, pooled variance, normal approximation, no continuity correction (Fleiss, Levin and Paik 2003)",
  };
}

// ---------------------------------------------------------------------------------------------
// Sample ratio mismatch

/**
 * Pearson chi-square goodness-of-fit test of the observed visitors per arm against the planned
 * split. `expected` holds weights (any scale); it defaults to an equal split.
 * @param {{observed: number[], expected?: number[], threshold?: number}} input
 */
export function srm(input) {
  checkObject("srm input", input);
  const { observed, expected, threshold = SRM_P_THRESHOLD } = input;
  checkArray("observed", observed, 2, MAX_ARMS);
  const counts = observed.map((v, i) => checkCount(`observed[${i}]`, v));
  let weights;
  if (expected === undefined) weights = counts.map(() => 1);
  else {
    checkArray("expected", expected, 2, MAX_ARMS);
    if (expected.length !== counts.length)
      throw new RangeError(
        `expected has ${expected.length} weights but observed has ${counts.length} arms`,
      );
    weights = expected.map((w, i) => checkPositive(`expected[${i}]`, w));
  }
  checkProbability("threshold", threshold);
  const total = counts.reduce((s, v) => s + v, 0);
  if (total === 0) throw new RangeError("observed has no visitors in any arm");
  const weightSum = weights.reduce((s, v) => s + v, 0);
  if (!Number.isFinite(weightSum)) throw new RangeError("the expected weights sum to infinity");
  const expectedCounts = weights.map((w) => (total * w) / weightSum);
  // Weights far apart (1e-300 against 1e300) make an expected count underflow to 0, and 0/0 or
  // x/0 would reach the chi-square tail as NaN or Infinity.
  expectedCounts.forEach((e, i) => {
    if (!(Number.isFinite(e) && e > 0))
      throw new RangeError(
        `expected[${i}] gives an expected count of ${e} visitors; the expected weights are too far apart`,
      );
  });
  let statistic = 0;
  for (let i = 0; i < counts.length; i++)
    statistic += (counts[i] - expectedCounts[i]) ** 2 / expectedCounts[i];
  if (!Number.isFinite(statistic))
    throw new RangeError(
      "the chi-square statistic is not finite; an expected weight is too small next to the others",
    );
  const df = counts.length - 1;
  const pValue = chiSquareUpper(statistic, df);
  const warnings = [];
  const small = expectedCounts.flatMap((e, i) => (e < MIN_EXPECTED_COUNT ? [i] : []));
  if (small.length)
    warnings.push(
      `expected count below ${MIN_EXPECTED_COUNT} in arm(s) ${small.join(", ")}: the chi-square approximation is rough with so few visitors`,
    );
  return {
    statistic,
    df,
    pValue,
    mismatch: pValue < threshold,
    threshold,
    expectedCounts,
    total,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// Two-arm comparison. Wilson score limits per arm and MOVER (method of variance estimates
// recovery) to combine them: Zou, Huang and Zhang, Computational Statistics and Data Analysis 53
// (2009) 1080–1085, the Wilson formula and eq. (2); for a difference this is Newcombe's (1998)
// hybrid score interval. Relative lift: the same on the log scale, Zou and Donner, Statistics in
// Medicine 27 (2008) 1693–1702, section 3.1. Both read 2026-11-30 at
// https://publish.uwo.ca/~gzou2/10MOVERs.pdf.

function wilsonZ(k, n, z) {
  const p = k / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const denom = 1 + z2 / n;
  // The closed form gives exactly 0 and 1 at k = 0 and k = n except for rounding; pin them.
  const lower = k === 0 ? 0 : Math.max(0, (centre - half) / denom);
  const upper = k === n ? 1 : Math.min(1, (centre + half) / denom);
  return { estimate: p, lower, upper };
}

/**
 * Two-sided 1 - alpha Wilson score interval for k successes in n trials.
 * @param {number} k successes
 * @param {number} n trials, above 0
 * @param {number} alpha
 */
export function wilsonInterval(k, n, alpha) {
  const successes = checkCount("k", k);
  const trials = checkCount("n", n);
  if (trials === 0 || successes > trials)
    throw new RangeError(`need 0 <= k <= n and n > 0, got k=${k}, n=${n}`);
  checkProbability("alpha", alpha);
  return wilsonZ(successes, trials, -normalQuantile(alpha / 2));
}

/**
 * MOVER interval for sum(coef_i * theta_i) from separate limits (lower_i, upper_i) of each
 * theta_i (Zou, Huang and Zhang 2009, eq. 2).
 * @param {{coef: number, estimate: number, lower: number, upper: number}[]} terms
 */
export function moverInterval(terms) {
  checkArray("terms", terms, 1, MAX_ARMS);
  let estimate = 0;
  let below = 0;
  let above = 0;
  terms.forEach((t, i) => {
    checkObject(`terms[${i}]`, t);
    for (const field of ["coef", "estimate", "lower", "upper"]) {
      const v = t[field];
      if (typeof v !== "number")
        throw new TypeError(`terms[${i}].${field} must be a number, got ${describe(v)}`);
      if (!Number.isFinite(v))
        throw new RangeError(`terms[${i}].${field} must be finite, got ${v}`);
    }
    if (!(t.lower <= t.estimate && t.estimate <= t.upper))
      throw new RangeError(`terms[${i}] needs lower <= estimate <= upper`);
    const est = t.coef * t.estimate;
    const lo = Math.min(t.coef * t.lower, t.coef * t.upper);
    const hi = Math.max(t.coef * t.lower, t.coef * t.upper);
    estimate += est;
    below += (est - lo) ** 2;
    above += (est - hi) ** 2;
  });
  return { estimate, lower: estimate - Math.sqrt(below), upper: estimate + Math.sqrt(above) };
}

function checkArm(name, arm) {
  checkObject(name, arm);
  const conversions = checkCount(`${name}.conversions`, arm.conversions);
  const visitors = checkCount(`${name}.visitors`, arm.visitors);
  if (visitors === 0) throw new RangeError(`${name}.visitors must be above 0`);
  if (conversions > visitors)
    throw new RangeError(
      `${name}.conversions (${conversions}) is more than ${name}.visitors (${visitors})`,
    );
  return { conversions, visitors, rate: conversions / visitors };
}

/** "b-better" when the interval for pB - pA is above 0, "a-better" when below, else `otherwise`. */
const verdictOf = (lower, upper, otherwise) =>
  lower > 0 ? "b-better" : upper < 0 ? "a-better" : otherwise;

/**
 * Compares two arms of an A/B test. The fixed-sample parts (difference, relativeLift, pValue,
 * verdict) are valid for one look at a sample size fixed in advance. The `anytime` part stays
 * valid however often it is read: each arm gets anytime-valid lower and upper bounds from
 * sequential.js at alpha/4, so all four hold at every time with probability at least 1 - alpha
 * and [lowerB - upperA, upperB - lowerA] covers pB - pA throughout. sequential.js's CanaryTest is
 * not used: it needs matched pairs in arrival order, which aggregate counts do not carry.
 * @param {{a: {conversions: number, visitors: number}, b: {conversions: number, visitors: number}, alpha?: number}} input
 */
export function compare(input) {
  checkObject("compare input", input);
  const { alpha = 0.05 } = input;
  checkProbability("alpha", alpha);
  const a = checkArm("a", input.a);
  const b = checkArm("b", input.b);
  const z = -normalQuantile(alpha / 2);
  const wa = wilsonZ(a.conversions, a.visitors, z);
  const wb = wilsonZ(b.conversions, b.visitors, z);
  const difference = moverInterval([
    { coef: 1, ...wb },
    { coef: -1, ...wa },
  ]);
  const notes = [];
  let relativeLift = null;
  if (a.conversions === 0 || b.conversions === 0) {
    notes.push(
      "relative lift has no interval when an arm has 0 conversions (the log of its rate is minus infinity); read the difference instead",
    );
  } else {
    const logs = (w) => ({
      estimate: Math.log(w.estimate),
      lower: Math.log(w.lower),
      upper: Math.log(w.upper),
    });
    const logRatio = moverInterval([
      { coef: 1, ...logs(wb) },
      { coef: -1, ...logs(wa) },
    ]);
    relativeLift = {
      estimate: b.rate / a.rate - 1,
      lower: Math.exp(logRatio.lower) - 1,
      upper: Math.exp(logRatio.upper) - 1,
    };
  }
  // Pooled two-proportion z test; z^2 is Pearson's chi-square with 1 degree of freedom.
  const pooled = (a.conversions + b.conversions) / (a.visitors + b.visitors);
  const variance = pooled * (1 - pooled) * (1 / a.visitors + 1 / b.visitors);
  const pValue = variance === 0 ? 1 : chiSquareUpper((b.rate - a.rate) ** 2 / variance, 1);

  const q = alpha / 4;
  const bound = (arm) => {
    const s = arm.conversions;
    const f = arm.visitors - arm.conversions;
    return {
      lower: anytimeLower(s, f, q, CONVERSION_MIX),
      upper: anytimeUpper(s, f, q, CONVERSION_MIX),
    };
  };
  const ba = bound(a);
  const bb = bound(b);
  const anyLower = bb.lower - ba.upper;
  const anyUpper = bb.upper - ba.lower;
  return {
    a,
    b,
    alpha,
    difference,
    relativeLift,
    notes,
    pValue,
    verdict: verdictOf(difference.lower, difference.upper, "no-difference"),
    anytime: {
      lower: anyLower,
      upper: anyUpper,
      verdict: verdictOf(anyLower, anyUpper, "keep-running"),
      alpha,
    },
    method: {
      difference: "MOVER with Wilson score limits (Newcombe 1998 hybrid score interval)",
      relativeLift: "MOVER on the log scale with Wilson score limits (Zou and Donner 2008)",
      pValue: "pooled two-proportion z test (Pearson chi-square, 1 df, no continuity correction)",
      anytime:
        "per-arm anytime-valid bounds at alpha/4 joined by a union bound (mathcore/sequential.js)",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Funnel

function checkName(name, v) {
  if (typeof v !== "string") throw new TypeError(`${name} must be a string, got ${describe(v)}`);
  if (v.trim().length === 0 || v.length > MAX_NAME_LENGTH)
    throw new RangeError(`${name} must be 1 to ${MAX_NAME_LENGTH} characters and not blank`);
  return v;
}

/**
 * Step-to-step and overall conversion of a funnel, each with a two-sided 1 - alpha
 * Clopper–Pearson interval (cpLower and cpUpper at alpha/2), and the step that loses the
 * largest share of people.
 * @param {{name: string, count: number}[]} steps first step first
 * @param {{alpha?: number}} [options]
 */
export function funnel(steps, options = {}) {
  checkArray("steps", steps, 2, MAX_FUNNEL_STEPS);
  checkObject("options", options);
  const { alpha = 0.05 } = options;
  checkProbability("alpha", alpha);
  const clean = steps.map((s, i) => {
    checkObject(`steps[${i}]`, s);
    return {
      name: checkName(`steps[${i}].name`, s.name),
      count: checkCount(`steps[${i}].count`, s.count),
    };
  });
  if (clean[0].count === 0) throw new RangeError("steps[0].count must be above 0");
  for (let i = 1; i < clean.length; i++) {
    if (clean[i].count > clean[i - 1].count)
      throw new RangeError(
        `steps[${i}].count for ${JSON.stringify(clean[i].name)} (${clean[i].count}) is higher than the step before, ${JSON.stringify(clean[i - 1].name)} (${clean[i - 1].count}); a funnel step cannot have more people than the step before it, so check that every step counts the same people over the same dates`,
      );
  }
  const interval = (k, n) =>
    n === 0
      ? null
      : { rate: k / n, lower: cpLower(k, n, alpha / 2), upper: cpUpper(k, n, alpha / 2) };
  const first = clean[0].count;
  const out = clean.map((s, i) => ({
    name: s.name,
    count: s.count,
    lost: i === 0 ? 0 : clean[i - 1].count - s.count,
    fromPrevious: i === 0 ? null : interval(s.count, clean[i - 1].count),
    fromStart: interval(s.count, first),
  }));
  let biggestDrop = null;
  for (let i = 1; i < out.length; i++) {
    const step = out[i];
    if (step.lost === 0 || step.fromPrevious === null) continue;
    if (biggestDrop === null || step.fromPrevious.rate < biggestDrop.rate)
      biggestDrop = { index: i, name: step.name, rate: step.fromPrevious.rate, lost: step.lost };
  }
  return { alpha, steps: out, overall: out[out.length - 1].fromStart, biggestDrop };
}

// ---------------------------------------------------------------------------------------------
// UTM lint. Raw query values may hold RFC 3986 query characters (section 3.4 query, 3.3 pchar,
// 2.2 sub-delims, 2.3 unreserved; https://www.rfc-editor.org/rfc/rfc3986, read 2026-11-30); "&"
// cannot appear because it separates the pairs, and "%" is checked as an escape on its own.
// Anything else should have been percent-encoded. These patterns are fixed here and run in
// linear time; no user string is ever compiled as a pattern.
const RAW_VALUE_OK = /^[A-Za-z0-9\-._~!$'()*+,;=:@/?%]*$/;
const BAD_ESCAPE = /%(?![0-9A-Fa-f]{2})/;
const WHITESPACE = /\s/;
const KNOWN_UTM = new Set(UTM_PARAMETERS);

/** Form-style decoding: "+" is a space, then percent-decoding. `bad` marks a broken escape. */
function formDecode(raw) {
  const spaced = raw.replaceAll("+", " ");
  if (BAD_ESCAPE.test(spaced)) return { text: spaced, bad: true };
  try {
    return { text: decodeURIComponent(spaced), bad: false };
  } catch (err) {
    // Well-formed escapes that are not valid UTF-8 (a cut-off multi-byte sequence).
    if (err instanceof URIError) return { text: spaced, bad: true };
    throw err;
  }
}

/** The query of the link as typed, split by hand: `new URL` would re-encode spaces and hide them. */
function rawQueryPairs(link) {
  const hash = link.indexOf("#");
  const beforeHash = hash === -1 ? link : link.slice(0, hash);
  const mark = beforeHash.indexOf("?");
  if (mark === -1) return [];
  const pairs = [];
  for (const segment of beforeHash.slice(mark + 1).split("&")) {
    if (segment === "") continue;
    const eq = segment.indexOf("=");
    const rawValue = eq === -1 ? "" : segment.slice(eq + 1);
    const key = formDecode(eq === -1 ? segment : segment.slice(0, eq)).text;
    pairs.push({ key, rawValue, value: formDecode(rawValue) });
  }
  return pairs;
}

const issue = (code, severity, message, extra = {}) => ({ code, severity, ...extra, message });

/**
 * Lints UTM-tagged marketing links against the GA4 campaign parameters. Per-link issues come back
 * by input index; cross-link findings (case variants of one value, a campaign tagged with several
 * sources) come back in `findings`.
 * @param {unknown[]} urls
 */
export function lintUtm(urls) {
  if (!Array.isArray(urls)) throw new TypeError(`urls must be an array, got ${describe(urls)}`);
  if (urls.length > MAX_URLS)
    throw new RangeError(`at most ${MAX_URLS} links per call, got ${urls.length}`);
  /** key -> lower-cased value -> { spellings, indexes } */
  const byValue = new Map(UTM_PARAMETERS.map((k) => [k, new Map()]));
  /** campaign -> { sources, indexes } */
  const campaigns = new Map();
  const results = [];
  for (let index = 0; index < urls.length; index++) {
    const link = urls[index];
    const issues = [];
    results.push({ index, issues });
    if (typeof link !== "string") {
      issues.push(
        issue("not-a-string", "error", `link ${index} is ${describe(link)}, not a string`),
      );
      continue;
    }
    if (link.length > MAX_URL_LENGTH) {
      issues.push(
        issue("too-long", "error", `link ${index} is longer than ${MAX_URL_LENGTH} characters`),
      );
      continue;
    }
    let url;
    try {
      url = new URL(link);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      issues.push(issue("invalid-url", "error", `link ${index} is not an absolute URL`));
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      issues.push(
        issue("not-http", "error", `link ${index} uses ${url.protocol}, not http or https`),
      );
      continue;
    }
    /** first decoded value of each documented key */
    const first = new Map();
    const repeated = new Set();
    for (const { key, rawValue, value } of rawQueryPairs(link)) {
      const lower = key.toLowerCase();
      if (!lower.startsWith("utm_")) continue;
      if (!KNOWN_UTM.has(key)) {
        if (KNOWN_UTM.has(lower))
          issues.push(
            issue(
              "key-case",
              "warn",
              `${key} should be written ${lower}; GA4 documents the names in lower case`,
              { key },
            ),
          );
        else
          issues.push(
            issue("unknown-parameter", "warn", `${key} is not a GA4 campaign parameter`, { key }),
          );
        continue;
      }
      if (first.has(key)) {
        if (!repeated.has(key)) {
          repeated.add(key);
          issues.push(
            issue("duplicate-parameter", "warn", `${key} appears more than once`, { key }),
          );
        }
        continue;
      }
      first.set(key, value.text);
      if (value.text === "") {
        issues.push(issue("empty-value", "warn", `${key} is empty`, { key }));
        continue;
      }
      if (WHITESPACE.test(value.text))
        issues.push(
          issue(
            "space-in-value",
            "warn",
            `${key} contains a space; use - or _ so reports stay tidy`,
            {
              key,
              value: value.text,
            },
          ),
        );
      if (!RAW_VALUE_OK.test(rawValue))
        issues.push(
          issue(
            "unencoded-character",
            "warn",
            `${key} has a character that should be percent-encoded`,
            {
              key,
              value: rawValue,
            },
          ),
        );
      if (value.bad)
        issues.push(
          issue("bad-percent-escape", "warn", `${key} has a % that does not start a valid escape`, {
            key,
            value: rawValue,
          }),
        );
    }
    for (const key of REQUIRED_UTM) {
      if (!first.has(key))
        issues.push(
          issue("missing-parameter", "error", `${key} is missing; GA4 says to always set it`, {
            key,
          }),
        );
    }
    for (const [key, value] of first) {
      if (value === "") continue;
      const groups = byValue.get(key);
      const folded = value.toLowerCase();
      if (!groups.has(folded)) groups.set(folded, { spellings: [], indexes: [] });
      const g = groups.get(folded);
      if (!g.spellings.includes(value)) g.spellings.push(value);
      g.indexes.push(index);
    }
    const campaign = first.get("utm_campaign");
    const source = first.get("utm_source");
    if (campaign && source) {
      if (!campaigns.has(campaign)) campaigns.set(campaign, { sources: [], indexes: [] });
      const c = campaigns.get(campaign);
      if (!c.sources.includes(source)) c.sources.push(source);
      c.indexes.push(index);
    }
  }
  const findings = [];
  for (const [key, groups] of byValue) {
    for (const g of groups.values()) {
      if (g.spellings.length < 2) continue;
      findings.push({
        code: "case-variants",
        severity: "warn",
        key,
        values: g.spellings,
        indexes: g.indexes,
        message: `${key} is spelled ${g.spellings.map((s) => JSON.stringify(s)).join(" and ")}; GA4 values are case sensitive, so these land in separate rows`,
      });
    }
  }
  for (const [campaign, c] of campaigns) {
    if (c.sources.length < 2) continue;
    findings.push({
      code: "campaign-several-sources",
      severity: "info",
      key: "utm_campaign",
      campaign,
      sources: c.sources,
      indexes: c.indexes,
      message: `campaign ${JSON.stringify(campaign)} is tagged with ${c.sources.length} sources; fine for a multi-channel campaign, worth a look for typos`,
    });
  }
  const counts = { error: 0, warn: 0, info: 0 };
  for (const r of results) for (const i of r.issues) counts[i.severity]++;
  for (const f of findings) counts[f.severity]++;
  return { urls: results, findings, counts, ok: counts.error === 0 };
}
