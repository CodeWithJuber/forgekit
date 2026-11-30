// The seeded sampler behind `choose`'s win share. The uniform generator is checked draw for draw
// against the mulberry32 copy the tests already use; Gamma and Dirichlet are checked by their
// known moments. Every tolerance is 5 standard errors of the estimate (hand-set: wide enough that
// a correct sampler passes for these fixed seeds, narrow enough that a wrong shape or a dropped
// boost fails by many errors).
import assert from "node:assert/strict";
import { test } from "node:test";
import { dirichletSample, gammaSample, mulberry32 } from "../src/mathcore/sample.js";
import { rng } from "./_prng.js";

const N = 20000;
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const variance = (xs) => {
  const m = mean(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
};

test("sample: mulberry32 is the same generator as the existing copies", () => {
  for (const seed of [0, 1, 42]) {
    const ours = mulberry32(seed);
    const theirs = rng(seed);
    for (let i = 0; i < 1000; i++) assert.equal(ours(), theirs(), `seed ${seed}, draw ${i}`);
  }
});

test("sample: mulberry32 draws lie in [0, 1) and a seed fixes the sequence", () => {
  const a = mulberry32(7);
  const b = mulberry32(7);
  const c = mulberry32(8);
  let differs = false;
  for (let i = 0; i < 5000; i++) {
    const x = a();
    assert.ok(x >= 0 && x < 1, `draw ${x} outside [0, 1)`);
    assert.equal(x, b());
    if (x !== c()) differs = true;
  }
  assert.ok(differs, "another seed gives another sequence");
});

test("sample: mulberry32 refuses a seed that is not a finite number", () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "1", undefined, null])
    assert.throws(() => mulberry32(/** @type {any} */ (bad)), TypeError, String(bad));
});

test("sample: gamma draws have mean and variance equal to the shape", () => {
  for (const shape of [0.3, 1, 2.5, 9]) {
    const random = mulberry32(1000 + Math.round(shape * 10));
    const xs = Array.from({ length: N }, () => gammaSample(shape, random));
    assert.ok(
      xs.every((x) => x > 0 && Number.isFinite(x)),
      `shape ${shape}: draws are positive`,
    );
    // Gamma(k, 1): mean k, variance k, fourth central moment 3k^2 + 6k.
    const seMean = Math.sqrt(shape / N);
    const seVar = Math.sqrt((2 * shape * shape + 6 * shape) / N);
    const m = mean(xs);
    const v = variance(xs);
    assert.ok(Math.abs(m - shape) < 5 * seMean, `shape ${shape}: mean ${m}`);
    assert.ok(Math.abs(v - shape) < 5 * seVar, `shape ${shape}: variance ${v}`);
  }
});

test("sample: gamma is deterministic for a seed", () => {
  const a = mulberry32(3);
  const b = mulberry32(3);
  for (let i = 0; i < 200; i++) assert.equal(gammaSample(0.5, a), gammaSample(0.5, b));
});

test("sample: gamma refuses a bad shape or generator", () => {
  const random = mulberry32(1);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "2"])
    assert.throws(() => gammaSample(/** @type {any} */ (bad), random), RangeError, String(bad));
  assert.throws(() => gammaSample(2, /** @type {any} */ (null)), TypeError);
});

test("sample: Dirichlet draws sum to 1 and their means are alpha over its sum", () => {
  for (const alphas of [
    [1, 1, 1],
    [12, 4, 20, 8],
    [0.5, 2],
  ]) {
    const random = mulberry32(alphas.length * 97);
    const a0 = alphas.reduce((s, a) => s + a, 0);
    const draws = Array.from({ length: N }, () => dirichletSample(alphas, random));
    for (const p of draws) {
      assert.equal(p.length, alphas.length);
      assert.ok(
        p.every((x) => x >= 0),
        "entries are not negative",
      );
      assert.ok(Math.abs(p.reduce((s, x) => s + x, 0) - 1) < 1e-12, "sums to 1");
    }
    alphas.forEach((a, i) => {
      const se = Math.sqrt((a * (a0 - a)) / (a0 * a0 * (a0 + 1)) / N);
      const m = mean(draws.map((p) => p[i]));
      assert.ok(Math.abs(m - a / a0) < 5 * se, `alphas ${alphas}: entry ${i} mean ${m}`);
    });
  }
});

test("sample: Dirichlet with tiny alphas still sums to 1 (the draw is kept in logs)", () => {
  const random = mulberry32(5);
  for (let i = 0; i < 500; i++) {
    const p = dirichletSample([1e-3, 1e-3, 1e-3], random);
    assert.ok(Math.abs(p.reduce((s, x) => s + x, 0) - 1) < 1e-12, `draw ${i}: ${p}`);
  }
});

test("sample: Dirichlet refuses bad alphas or generator", () => {
  const random = mulberry32(1);
  for (const bad of [[], "1,2", null, [1, 0], [1, -2], [1, Number.NaN], [Number.POSITIVE_INFINITY]])
    assert.throws(
      () => dirichletSample(/** @type {any} */ (bad), random),
      RangeError,
      JSON.stringify(bad),
    );
  assert.throws(() => dirichletSample([1, 2], /** @type {any} */ ("x")), TypeError);
});
