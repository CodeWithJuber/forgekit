// Exact binomial bounds, checked against direct summation of the binomial tail — a calculation
// that shares no code with the incomplete-beta routine the bounds are computed from.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32 } from "../src/mathcore/sample.js";
import {
  betaInc,
  betaQuantile,
  binomTailGE,
  cpLower,
  cpUpper,
  minZeroFailureTrials,
  pairedBootstrap,
  wilsonInterval,
} from "../src/mathcore/stats.js";

test("stats: Clopper-Pearson bounds satisfy the binomial tail identity", () => {
  let worst = 0;
  let cases = 0;
  for (const alpha of [0.1, 0.05, 0.01])
    for (let n = 1; n <= 40; n++)
      for (let k = 0; k <= n; k++) {
        if (k > 0) {
          worst = Math.max(worst, Math.abs(binomTailGE(k, n, cpLower(k, n, alpha)) - alpha));
          cases++;
        }
        if (k < n) {
          worst = Math.max(
            worst,
            Math.abs(1 - binomTailGE(k + 1, n, cpUpper(k, n, alpha)) - alpha),
          );
          cases++;
        }
      }
  assert.equal(cases, 4920);
  assert.ok(worst < 1e-9, `binomial identity off by ${worst}`);
});

test("stats: the beta quantile inverts the incomplete beta function", () => {
  assert.ok(Math.abs(betaQuantile(0.5, 1, 1) - 0.5) < 1e-12);
  for (const [a, b] of [
    [0.5, 0.5],
    [2, 5],
    [30, 3],
    [1, 299],
  ])
    for (const p of [0.01, 0.05, 0.5, 0.95])
      assert.ok(Math.abs(betaInc(a, b, betaQuantile(p, a, b)) - p) < 1e-9, `a=${a} b=${b} p=${p}`);
  assert.throws(() => betaQuantile(1.2, 1, 1), /probability/);
});

test("stats: edge counts and invalid input", () => {
  assert.equal(cpLower(0, 10, 0.05), 0);
  assert.equal(cpUpper(10, 10, 0.05), 1);
  assert.equal(betaInc(2, 3, 0), 0);
  assert.equal(betaInc(2, 3, 1), 1);
  assert.throws(() => cpLower(5, 4, 0.05), /0 <= k <= n/);
  assert.throws(() => cpLower(1, 4, 1), /alpha/);
  assert.throws(() => minZeroFailureTrials(1, 0.05), /0 < q/);
});

test("stats: zero-failure trials needed for a requirement at 95%", () => {
  assert.equal(minZeroFailureTrials(0.5, 0.05), 5);
  assert.equal(minZeroFailureTrials(0.9, 0.05), 29);
  assert.equal(minZeroFailureTrials(0.99, 0.05), 299);
  assert.equal(minZeroFailureTrials(0.995, 0.05), 598);
  // The defining property: n is enough and n - 1 is not.
  for (const q of [0.5, 0.9, 0.99]) {
    const n = minZeroFailureTrials(q, 0.05);
    assert.ok(cpLower(n, n, 0.05) >= q);
    assert.ok(cpLower(n - 1, n - 1, 0.05) < q);
  }
});

// --- u66: Wilson score interval and paired percentile bootstrap (EXECUTED) ---
test("wilson: the Frontier Research v2 printed values [ESTABLISHED]", () => {
  const r2 = (x) => Math.round(x * 100) / 100;
  const a = wilsonInterval(8, 16);
  assert.deepEqual([r2(a.lower), r2(a.upper)], [0.28, 0.72]);
  const b = wilsonInterval(22, 30);
  assert.deepEqual([r2(b.lower), r2(b.upper)], [0.56, 0.86]);
  const c = wilsonInterval(0, 8);
  assert.equal(c.lower, 0);
  assert.equal(r2(c.upper), 0.32);
});

test("wilson: edges k = 0, k = n, n = 1 and n = 0", () => {
  const z = wilsonInterval(0, 10);
  assert.equal(z.lower, 0);
  assert.ok(z.upper > 0 && z.upper < 1);
  const f = wilsonInterval(10, 10);
  assert.equal(f.upper, 1);
  assert.ok(f.lower > 0 && f.lower < 1);
  // symmetry: swapping successes and failures mirrors the interval
  assert.ok(Math.abs(z.upper - (1 - f.lower)) < 1e-12);
  for (const k of [0, 1]) {
    const w = wilsonInterval(k, 1);
    assert.ok(w.lower >= 0 && w.upper <= 1 && w.lower <= w.upper);
  }
  assert.deepEqual(wilsonInterval(0, 0), { lower: 0, upper: 1 });
});

test("wilson: center, z option and input validation", () => {
  const w = wilsonInterval(8, 16);
  assert.ok(Math.abs(w.center - 0.5) < 1e-12);
  const wide = wilsonInterval(8, 16, { z: 2.5758293035489004 });
  assert.ok(wide.lower < w.lower && wide.upper > w.upper);
  for (const [k, n] of [
    [-1, 5],
    [6, 5],
    [1.5, 5],
    [1, 5.5],
    [1, -2],
    [Number.NaN, 5],
  ])
    assert.throws(() => wilsonInterval(k, n), `k=${k} n=${n}`);
});

test("bootstrap: deterministic for a seed, different across seeds", () => {
  const rnd = mulberry32(7);
  const a = Array.from({ length: 40 }, () => rnd());
  const b = Array.from({ length: 40 }, () => rnd());
  const x = pairedBootstrap(a, b, { seed: 11, resamples: 500 });
  assert.deepEqual(pairedBootstrap(a, b, { seed: 11, resamples: 500 }), x);
  const y = pairedBootstrap(a, b, { seed: 12, resamples: 500 });
  assert.notEqual(y.lower, x.lower);
  assert.equal(x.resamples, 500);
  assert.ok(x.lower <= x.estimate && x.estimate <= x.upper);
});

test("bootstrap: identical inputs give exactly zero width", () => {
  const a = [0.3, 1.7, 2.2, 9, -4, 0.01];
  const r = pairedBootstrap(a, a.slice(), { seed: 3 });
  assert.deepEqual([r.estimate, r.lower, r.upper], [0, 0, 0]);
});

test("bootstrap: a constant shift is recovered", () => {
  const b = [1, 4, 2, 8, 5, 7, 3];
  const a = b.map((v) => v + 2.5);
  const r = pairedBootstrap(a, b, { seed: 5, resamples: 300 });
  for (const v of [r.estimate, r.lower, r.upper]) assert.ok(Math.abs(v - 2.5) < 1e-9);
});

test("bootstrap: covers the true mean difference on a large sample", () => {
  const rnd = mulberry32(2024);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const b = Array.from({ length: 2000 }, () => gauss());
  const a = b.map((v) => v + 0.3 + 0.2 * gauss()); // true mean difference 0.3
  const r = pairedBootstrap(a, b, { seed: 9 });
  assert.equal(r.resamples, 5000);
  assert.ok(r.lower < 0.3 && 0.3 < r.upper, `[${r.lower}, ${r.upper}]`);
  assert.ok(r.upper - r.lower < 0.05);
});

test("bootstrap: custom statistic, alpha, and input validation", () => {
  const med = (v) => [...v].sort((p, q) => p - q)[Math.floor(v.length / 2)];
  const r = pairedBootstrap([5, 6, 7, 8, 9], [1, 2, 3, 4, 5], { seed: 1, statistic: med });
  assert.equal(r.estimate, 4);
  const w90 = pairedBootstrap([1, 3, 2, 8, 5], [0, 1, 2, 3, 1], { seed: 1, alpha: 0.5 });
  const w95 = pairedBootstrap([1, 3, 2, 8, 5], [0, 1, 2, 3, 1], { seed: 1, alpha: 0.05 });
  assert.ok(w90.upper - w90.lower <= w95.upper - w95.lower);
  assert.throws(() => pairedBootstrap([1, 2], [1]));
  assert.throws(() => pairedBootstrap([], []));
  assert.throws(() => pairedBootstrap([1], [1], { alpha: 1 }));
  assert.throws(() => pairedBootstrap([1], [1], { resamples: 0 }));
});

test("bootstrap: non-numeric input and a non-finite statistic are TypeErrors", () => {
  // Regression: pairedBootstrap did not validate its numbers, so ["2"] concatenated as a string
  // and NaN flowed through to the interval.
  const badPairs = [
    [
      [1, "2"],
      [1, 2],
    ],
    [
      [1, 2],
      [1, Number.NaN],
    ],
    [
      [1, Number.POSITIVE_INFINITY],
      [1, 2],
    ],
    [
      [1, null],
      [1, 2],
    ],
    [
      [1, 2],
      [1, undefined],
    ],
    [
      [{}, 1],
      [1, 2],
    ],
  ];
  for (const [a, b] of badPairs) {
    assert.throws(() => pairedBootstrap(a, b), TypeError, JSON.stringify([a, b]));
  }
  const ok = [1, 2, 3];
  for (const statistic of [
    () => Number.NaN,
    () => "1",
    () => Number.POSITIVE_INFINITY,
    () => undefined,
  ]) {
    assert.throws(() => pairedBootstrap(ok, ok, { statistic }), TypeError, String(statistic));
  }
  // A statistic that goes non-finite only on some resample is caught too.
  let calls = 0;
  const flaky = (v) => (++calls === 50 ? Number.NaN : v[0]);
  assert.throws(() => pairedBootstrap(ok, ok, { statistic: flaky, resamples: 100 }), TypeError);
  assert.throws(() => pairedBootstrap(ok, ok, { statistic: "mean" }), TypeError);
});
