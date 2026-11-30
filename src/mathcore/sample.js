// Seeded random draws: a uniform generator, Gamma and Dirichlet. `choose` samples plausible weight
// vectors from a Dirichlet centred on the weights a person stated, and the answer must not change
// between two runs, so nothing here touches Math.random: every draw comes from the `random`
// function the caller passes, and a seed fixes the whole output.

/**
 * mulberry32: one uint32 of state, uniform in [0, 1). The same generator as the private copies in
 * src/mathcore/drift.js, src/hnsw.js and src/ladder.js (draw for draw), so they can import this one
 * later without changing any seeded result.
 * @param {number} seed any finite number; it is truncated to an unsigned 32-bit integer
 * @returns {() => number}
 */
export function mulberry32(seed) {
  if (typeof seed !== "number" || !Number.isFinite(seed))
    throw new TypeError(`mulberry32 needs a finite number as its seed, got ${String(seed)}`);
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkRandom(random) {
  if (typeof random !== "function")
    throw new TypeError("random must be a function that returns a number in [0, 1)");
}

const isPositive = (x) => typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * A standard normal draw by the Box–Muller transform (Box & Muller 1958, Annals of Mathematical
 * Statistics 29(2)). Only the cosine half is used: keeping the sine half for the next call would
 * make a draw depend on which function asked last.
 */
function normal(random) {
  // 1 - random() is in (0, 1], so the logarithm never sees 0.
  const u1 = 1 - random();
  const u2 = random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * The natural logarithm of one Gamma(shape, 1) draw, by Marsaglia & Tsang, "A simple method for
 * generating gamma variables", ACM Transactions on Mathematical Software 26(3), 2000, 363–372.
 * The log is returned because the shape < 1 boost multiplies by U^(1/shape), which underflows to 0
 * for small shapes; in logs it stays finite, and a Dirichlet built from it never divides by 0.
 */
function logGammaDraw(shape, random) {
  if (shape < 1) {
    // The paper's boost: if X ~ Gamma(shape + 1) and U ~ Uniform(0, 1), X * U^(1/shape) ~ Gamma(shape).
    const lx = logGammaDraw(shape + 1, random);
    return lx + Math.log(1 - random()) / shape;
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x = normal(random);
    let v = 1 + c * x;
    while (v <= 0) {
      x = normal(random);
      v = 1 + c * x;
    }
    v = v * v * v;
    const u = random();
    const x2 = x * x;
    // The squeeze accepts most draws without a logarithm; the second test is the exact one.
    if (u < 1 - 0.0331 * x2 * x2) return Math.log(d * v);
    if (Math.log(u) < 0.5 * x2 + d * (1 - v + Math.log(v))) return Math.log(d * v);
  }
}

/**
 * One draw from Gamma(shape, 1).
 * @param {number} shape a finite number above 0
 * @param {() => number} random uniform in [0, 1), e.g. from mulberry32
 */
export function gammaSample(shape, random) {
  if (!isPositive(shape))
    throw new RangeError(`gamma shape must be a finite number above 0, got ${String(shape)}`);
  checkRandom(random);
  return Math.exp(logGammaDraw(shape, random));
}

/**
 * One draw from Dirichlet(alphas): independent Gamma(alpha_i, 1) draws divided by their sum.
 * The division is done after subtracting the largest log, so the entries sum to 1 to rounding.
 * @param {number[]} alphas each a finite number above 0
 * @param {() => number} random uniform in [0, 1), e.g. from mulberry32
 * @returns {number[]}
 */
export function dirichletSample(alphas, random) {
  if (!Array.isArray(alphas) || alphas.length === 0)
    throw new RangeError("Dirichlet needs a non-empty array of alphas");
  alphas.forEach((a, i) => {
    if (!isPositive(a))
      throw new RangeError(`alpha ${i} must be a finite number above 0, got ${String(a)}`);
  });
  checkRandom(random);
  const logs = alphas.map((a) => logGammaDraw(a, random));
  const top = Math.max(...logs);
  // Only an alpha so small that log(U)/alpha overflows can make every log -Infinity.
  if (!Number.isFinite(top)) throw new RangeError("alphas are too small to sample in doubles");
  const scaled = logs.map((l) => Math.exp(l - top));
  const sum = scaled.reduce((s, x) => s + x, 0);
  return scaled.map((x) => x / sum);
}
