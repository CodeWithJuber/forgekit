// src/hnsw.js (HNSW, Malkov & Yashunin) on its own: exact answers on tiny sets, refusals, recall
// on a seeded clustered set, determinism and persistence. Node built-ins and test/_prng.js only,
// so packages built from this repository run it too; the index's one consumer, the ANN path of
// embed.claimSim, is tested in test/hnsw.test.js.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HNSW } from "../src/hnsw.js";
import { rng as mulberry32 } from "./_prng.js";

const cos = (a, b) => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / Math.sqrt(na * nb);
};
const bruteTopK = (pool, q, k) =>
  pool
    .map((v, i) => ({ id: i, sim: cos(v, q) }))
    .sort((a, b) => b.sim - a.sim)
    .slice(0, k);

/** Seeded clustered vectors: 50 centres, a rank-12 latent shared basis, isotropic noise. */
function clustered(n, d, seed) {
  const rand = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const centres = Array.from({ length: 50 }, () => Array.from({ length: d }, gauss));
  const basis = Array.from({ length: 12 }, () => Array.from({ length: d }, gauss));
  return Array.from({ length: n }, () => {
    const c = centres[Math.floor(rand() * centres.length)];
    const z = basis.map(() => gauss() * 0.5);
    return c.map((x, j) => x + z.reduce((s, zr, r) => s + zr * basis[r][j], 0) + 0.3 * gauss());
  });
}
const build = (pool, opts) => {
  const h = new HNSW(opts);
  pool.forEach((v, i) => {
    h.add(i, v);
  });
  return h;
};
const recallAt10 = (h, pool, queries) => {
  let hit = 0;
  for (const q of queries) {
    const want = new Set(bruteTopK(pool, q, 10).map((r) => r.id));
    hit += h.search(q, 10).filter((r) => want.has(r.id)).length;
  }
  return hit / (10 * queries.length);
};

// --- the index ------------------------------------------------------------------------------

test("hnsw: tiny sets are answered exactly, best first, with cosine sims", () => {
  const h = new HNSW();
  assert.deepEqual(h.search([1, 0], 3), [], "empty index");
  h.add("x", [1, 0]);
  h.add("y", [0, 1]);
  h.add("xy", [1, 1]);
  const r = h.search([1, 0.1], 3);
  assert.deepEqual(
    r.map((e) => e.id),
    ["x", "xy", "y"],
  );
  assert.ok(Math.abs(r[0].sim - cos([1, 0], [1, 0.1])) < 1e-6);
  assert.equal(h.search([5, 0], 10).length, 3, "k above size returns everything");

  const pool = clustered(40, 6, 3);
  const small = build(pool);
  for (const q of clustered(10, 6, 4)) {
    const want = bruteTopK(pool, q, 5);
    const got = small.search(q, 5);
    assert.deepEqual(
      got.map((e) => e.id),
      want.map((e) => e.id),
    );
    got.forEach((e, i) => {
      assert.ok(Math.abs(e.sim - want[i].sim) < 1e-6, "sim is the cosine (float32 storage)");
    });
  }
});

test("hnsw: add is idempotent per id; bad vectors are refused without changing state", () => {
  const h = new HNSW();
  assert.equal(h.add("a", [3, 4]), true);
  assert.equal(h.add("a", [9, 9]), false, "known id → no-op");
  assert.equal(h.size, 1);
  assert.throws(() => h.add("b", [1, 2, 3]), /2-dimensional/);
  assert.throws(() => h.add("b", [Number.NaN, 1]), /non-finite/);
  assert.equal(h.size, 1);
  assert.deepEqual([h.has("a"), h.has("b")], [true, false], "a refused vector is not added");
  h.add("zero", [0, 0]); // a zero vector is stored, cosine 0 to everything (never NaN)
  h.add("huge", [1e200, 1e200]); // normalized without overflow
  const r = h.search([1, 1], 3);
  assert.equal(r[0].id, "huge");
  assert.ok(Math.abs(r[0].sim - 1) < 1e-6);
  assert.equal(r.find((e) => e.id === "zero").sim, 0);
  const fresh = new HNSW();
  assert.throws(() => fresh.add("nan", [Number.NaN, 1]));
  assert.equal(fresh.add("ok", [1, 2, 3]), true, "a refused first vector does not fix the dim");
});

const POOL = clustered(5000, 32, 11);
const QUERIES = clustered(100, 32, 12);

test("hnsw: recall@10 ≥ 0.95 on a seeded 5k clustered set (M=16, efSearch=64)", () => {
  const h = build(POOL);
  assert.equal(h.size, 5000);
  const r = recallAt10(h, POOL, QUERIES);
  assert.ok(r >= 0.95, `recall@10 ${r}`);
});

test("hnsw: the same seed builds an identical index (same JSON); another seed does not", () => {
  const pool = POOL.slice(0, 600);
  const a = JSON.stringify(build(pool, { seed: 7 }));
  assert.equal(JSON.stringify(build(pool, { seed: 7 })), a);
  assert.notEqual(JSON.stringify(build(pool, { seed: 8 })), a);
});

test("hnsw: toJSON/fromJSON round-trips exactly; malformed input throws", () => {
  const h = build(POOL.slice(0, 800));
  const json = JSON.stringify(h);
  const back = HNSW.fromJSON(JSON.parse(json));
  assert.equal(back.size, 800);
  assert.equal(JSON.stringify(back), json, "byte-identical re-serialization");
  for (const q of QUERIES.slice(0, 10)) assert.deepEqual(back.search(q, 10), h.search(q, 10));
  assert.equal(JSON.stringify(HNSW.fromJSON(new HNSW().toJSON())), JSON.stringify(new HNSW()));

  const o = () => JSON.parse(json);
  const broken = [
    null,
    { ...o(), format: 99 },
    { ...o(), vectors: o().vectors.slice(0, 100) },
    { ...o(), entry: 800 },
    { ...o(), maxLevel: o().maxLevel + 1 },
    { ...o(), ids: o().ids.slice(1) },
    { ...o(), links: o().links.map((l, i) => (i === 3 ? [[999999]] : l)) },
    { ...o(), M: "16" },
  ];
  for (const b of broken) assert.throws(() => HNSW.fromJSON(b), /corrupt index/);
});

test("hnsw: save → reload → add the rest equals one bulk build (graph, JSON, recall)", () => {
  const bulk = build(POOL.slice(0, 3000));
  const first = build(POOL.slice(0, 1500));
  const resumed = HNSW.fromJSON(JSON.parse(JSON.stringify(first)));
  for (let i = 1500; i < 3000; i++) resumed.add(i, POOL[i]);
  assert.equal(JSON.stringify(resumed), JSON.stringify(bulk), "PRNG state persists with it");
  const pool = POOL.slice(0, 3000);
  assert.equal(recallAt10(resumed, pool, QUERIES), recallAt10(bulk, pool, QUERIES));
});
