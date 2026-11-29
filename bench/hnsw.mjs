// forge bench — src/hnsw.js against exhaustive cosine: where does an ANN index pay?
// Not run by `npm test`. Run: `node bench/hnsw.mjs [--n=1000,5000,20000,50000]
// [--d=384,1024] [--queries=200]`. Same discipline as bench/bench.mjs: every number is
// measured on the machine that runs it, seeded fixtures, no projections.
//
// Fixture: synthetic clustered vectors shaped like sentence embeddings. Per dimension the
// variance splits into a component shared by every vector (0.5 — the anisotropy that puts
// unrelated texts at cosine ≈ 0.5), a cluster centre (0.25; n/100 clusters), a rank-32
// latent shared basis (0.2 — the intrinsic dimension the neighbours differ in) and
// isotropic noise (0.05). Queries come from the same mixture and are not in the pool.
//
// Per (n, d) it reports: build (incremental add of all n), the persisted index (JSON size
// and the parse + fromJSON a fresh process pays), exhaustive top-10 per query over
// pre-normalized Float32 vectors (the FAIR baseline — same storage and dot as the index)
// and with embed.js cosine() (what claimSim runs today), HNSW per query and recall@10.
// Then the shortlist claimSim uses (top-C, C = 200): how often the exact top-10 is inside
// it, and how the Eq. 3 bound in ledger.retrieve works out on a synthetic rec/val/scope mix.
import { cpus } from "node:os";
import { performance } from "node:perf_hooks";
import { cacheEntry, cacheMaxBytes, cacheVector, cosine } from "../src/embed.js";
import { HNSW } from "../src/hnsw.js";
import { EQ3_WEIGHTS } from "../src/ledger.js";
import { fmtMs, formatTable, mulberry32 } from "./bench.mjs";

const arg = (name, dflt) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a
    ? a
        .slice(name.length + 3)
        .split(",")
        .map(Number)
    : dflt;
};
const NS = arg("n", [1000, 5000, 20000, 50000]);
const DS = arg("d", [384, 1024]);
const [QUERIES] = arg("queries", [200]);
const TODAY_QUERIES = 20; // embed.js cosine() is slow at 50k×1024; 20 queries are plenty
const K = 10;
const C = 200;
const EF_LADDER = [64, 128, 256, 512];

function fixture(n, q, d, seed) {
  const rand = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const R = 32;
  const common = Float64Array.from({ length: d }, () => gauss() * Math.sqrt(0.5));
  const centres = Array.from({ length: Math.ceil(n / 100) }, () =>
    Float64Array.from({ length: d }, () => gauss() * Math.sqrt(0.25)),
  );
  const basis = Array.from({ length: R }, () => Float64Array.from({ length: d }, gauss));
  const out = new Float32Array((n + q) * d);
  const z = new Float64Array(R);
  for (let p = 0; p < n + q; p++) {
    const c = centres[Math.floor(rand() * centres.length)];
    for (let r = 0; r < R; r++) z[r] = gauss() * Math.sqrt(0.2 / R);
    for (let j = 0; j < d; j++) {
      let x = common[j] + c[j] + gauss() * Math.sqrt(0.05);
      for (let r = 0; r < R; r++) x += z[r] * basis[r][j];
      out[p * d + j] = x;
    }
  }
  return { pool: out.subarray(0, n * d), queries: out.subarray(n * d) };
}

const normalize = (v, d) => {
  const out = new Float32Array(v.length);
  for (let o = 0; o < v.length; o += d) {
    let s = 0;
    for (let j = 0; j < d; j++) s += v[o + j] * v[o + j];
    const k = 1 / Math.sqrt(s);
    for (let j = 0; j < d; j++) out[o + j] = v[o + j] * k;
  }
  return out;
};

// The same 4-accumulator dot as src/hnsw.js, so the baseline is not handicapped.
function dot(a, ao, b, bo, d) {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let i = 0;
  for (; i + 3 < d; i += 4) {
    s0 += a[ao + i] * b[bo + i];
    s1 += a[ao + i + 1] * b[bo + i + 1];
    s2 += a[ao + i + 2] * b[bo + i + 2];
    s3 += a[ao + i + 3] * b[bo + i + 3];
  }
  for (; i < d; i++) s0 += a[ao + i] * b[bo + i];
  return s0 + s1 + s2 + s3;
}

/** Exhaustive top-k: every cosine, then a bounded insertion list. */
function exactTopK(normPool, n, d, nq, qo, k) {
  const best = [];
  for (let i = 0; i < n; i++) {
    const s = dot(normPool, i * d, nq, qo, d);
    if (best.length === k && s <= best[k - 1].s) continue;
    let j = best.length < k ? best.length : k - 1;
    if (best.length < k) best.push(null);
    while (j > 0 && best[j - 1].s < s) {
      best[j] = best[j - 1];
      j--;
    }
    best[j] = { i, s };
  }
  return best;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1];

function run(n, d) {
  const { pool, queries } = fixture(n, QUERIES, d, 0x5eed ^ n ^ d);
  const normPool = normalize(pool, d);
  const normQ = normalize(queries, d);
  const qv = (i) => queries.subarray(i * d, (i + 1) * d);

  let t = performance.now();
  const index = new HNSW();
  for (let i = 0; i < n; i++) index.add(i, pool.subarray(i * d, (i + 1) * d));
  const buildMs = performance.now() - t;

  const json = JSON.stringify(index);
  const loads = [];
  for (let r = 0; r < 3; r++) {
    t = performance.now();
    HNSW.fromJSON(JSON.parse(json));
    loads.push(performance.now() - t);
  }
  const loadMs = Math.min(...loads);

  // Exhaustive, fair: pre-normalized Float32, same dot.
  const truth = [];
  t = performance.now();
  for (let q = 0; q < QUERIES; q++) truth.push(exactTopK(normPool, n, d, normQ, q * d, K));
  const exactMs = (performance.now() - t) / QUERIES;
  // Exhaustive, today: embed.js cosine() per candidate (scale pass + dot pass).
  const views = Array.from({ length: n }, (_, i) => pool.subarray(i * d, (i + 1) * d));
  t = performance.now();
  let sink = 0;
  for (let q = 0; q < TODAY_QUERIES; q++) {
    const a = qv(q);
    for (const v of views) sink += cosine(a, v);
  }
  const todayMs = (performance.now() - t) / TODAY_QUERIES;

  const recallAt = (res, q) => {
    const want = new Set(truth[q].map((x) => x.i));
    return res.filter((r) => want.has(r.id)).length / K;
  };
  const annAt = (ef) => {
    for (let q = 0; q < 10; q++) index.search(qv(q), K, ef); // warm
    const recalls = [];
    t = performance.now();
    const results = [];
    for (let q = 0; q < QUERIES; q++) results.push(index.search(qv(q), K, ef));
    const ms = (performance.now() - t) / QUERIES;
    for (let q = 0; q < QUERIES; q++) recalls.push(recallAt(results[q], q));
    return { ef, ms, recall: mean(recalls) };
  };
  const ladder = [];
  for (const ef of EF_LADDER) {
    ladder.push(annAt(ef));
    if (ladder.at(-1).recall >= 0.95) break;
  }
  const at64 = ladder[0];
  const ok = ladder.find((x) => x.recall >= 0.95) ?? null;

  // The claimSim shortlist: ANN top-C (ef = C), then the Eq. 3 bound of ledger.retrieve.
  const rand = mulberry32(n ^ d);
  const attrs = Array.from({ length: n }, () => {
    const rec = 0.5 ** ((rand() * 365) / 45);
    const val = rand() < 0.8 ? 0.5 : 0.55 + rand() * 0.4;
    const scope = [1, 0.8, 0.6, 0.4][Math.floor(rand() * 4)];
    return EQ3_WEIGHTS.b * rec + EQ3_WEIGHTS.g * val + EQ3_WEIGHTS.s * scope;
  });
  const x = (i, cos) => EQ3_WEIGHTS.a * Math.max(0, Math.min(1, cos)) + attrs[i];
  const budget = 8; // forge ledger query / MCP
  let shortMs = 0;
  let pathMs = 0;
  const shortRecall = [];
  const exactCalls = [];
  const overlap = [];
  const depth = [];
  for (let q = 0; q < QUERIES; q++) {
    t = performance.now();
    const short = index.search(qv(q), C, C);
    shortMs += performance.now() - t;
    const inShort = new Set(short.map((s) => s.id));
    shortRecall.push(truth[q].filter((e) => inShort.has(e.i)).length / K);
    const cos = Float64Array.from({ length: n }, (_, i) => dot(normPool, i * d, normQ, q * d, d));
    const byCos = Array.from({ length: n }, (_, i) => i).sort((a, b) => cos[b] - cos[a]);
    const rank = new Int32Array(n);
    byCos.forEach((i, r) => {
      rank[i] = r + 1;
    });
    const exactTop = Array.from({ length: n }, (_, i) => i)
      .sort((a, b) => x(b, cos[b]) - x(a, cos[a]) || a - b)
      .slice(0, budget);
    depth.push(Math.max(...exactTop.map((i) => rank[i])));
    // The bound (as ledger.retrieve applies it): shortlisted scored exactly; anyone else
    // only if its score AT the ceiling could still reach the budget-th exact score.
    const ceiling = short.at(-1).sim + 1e-6;
    const cut = short.map((s) => x(s.id, cos[s.id])).sort((a, b) => b - a)[budget - 1];
    const asked = [];
    const scored = [];
    for (let i = 0; i < n; i++) {
      if (inShort.has(i) || x(i, ceiling) >= cut) {
        asked.push(i);
        scored.push([i, x(i, cos[i])]);
      }
    }
    // What claimSim + retrieve then pay for similarity: the top-C search plus an embed.js
    // cosine() for every candidate asked (vs today: cosine() for all n).
    const a = qv(q);
    t = performance.now();
    index.search(a, C, C);
    for (const i of asked) sink += cosine(a, views[i]);
    pathMs += performance.now() - t;
    const calls = asked.length;
    const got = new Set(
      scored
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, budget)
        .map((s) => s[0]),
    );
    overlap.push(exactTop.filter((i) => got.has(i)).length);
    exactCalls.push(calls / n);
  }
  return {
    n,
    d,
    buildMs,
    loadMs,
    mb: json.length / 1e6,
    exactMs,
    todayMs,
    at64,
    ok,
    shortMs: shortMs / QUERIES,
    pathMs: pathMs / QUERIES,
    shortRecall: mean(shortRecall),
    depthP95: pct(depth, 0.95),
    depthMax: Math.max(...depth),
    callsMean: mean(exactCalls),
    callsP95: pct(exactCalls, 0.95),
    overlapMin: Math.min(...overlap),
    overlapMean: mean(overlap),
    sink,
  };
}

/** What claimSim pays per candidate BEFORE any cosine: parsing and decoding its cache line
 *  (the int8 {k, q, s} form src/embed.js writes; bench/embed_quant.mjs has the full story). */
function cacheLineCost(d) {
  const rand = mulberry32(d);
  const lines = Array.from({ length: 500 }, () =>
    JSON.stringify(
      cacheEntry(
        "f".repeat(64),
        Array.from({ length: d }, () => Math.fround(rand() * 0.2 - 0.1)),
      ),
    ),
  );
  const t = performance.now();
  for (const l of lines) cacheVector(JSON.parse(l));
  const parseUs = ((performance.now() - t) / lines.length) * 1000;
  return {
    parseUs,
    perCache: Math.floor(cacheMaxBytes() / (mean(lines.map((l) => l.length)) + 1)),
  };
}

const rows = [];
const shortRows = [];
const results = [];
for (const d of DS)
  for (const n of NS) {
    const r = run(n, d);
    results.push(r);
    const best = r.ok ?? r.at64;
    rows.push([
      n,
      d,
      fmtMs(r.buildMs),
      `${r.mb.toFixed(1)} MB / ${fmtMs(r.loadMs)}`,
      fmtMs(r.exactMs),
      fmtMs(r.todayMs),
      `${fmtMs(r.at64.ms)} / ${r.at64.recall.toFixed(3)}`,
      r.ok ? `${r.ok.ef}: ${fmtMs(r.ok.ms)} / ${r.ok.recall.toFixed(3)}` : "none ≤ 512",
      `${(r.exactMs / best.ms).toFixed(1)}×`,
      `${(r.exactMs / (best.ms + r.loadMs)).toFixed(2)}×`,
    ]);
    shortRows.push([
      n,
      d,
      fmtMs(r.shortMs),
      r.shortRecall.toFixed(3),
      `${r.depthP95} / ${r.depthMax}`,
      `${(100 * r.callsMean).toFixed(1)}% / ${(100 * r.callsP95).toFixed(1)}%`,
      `${r.overlapMean.toFixed(2)} (min ${r.overlapMin})`,
      `${fmtMs(r.pathMs)} (${(r.todayMs / r.pathMs).toFixed(1)}× vs today)`,
    ]);
    process.stderr.write(`done n=${n} d=${d}\n`);
  }

process.stdout.write(
  `forge bench hnsw — node ${process.version}, ${cpus()[0]?.model ?? "?"} ×${cpus().length}, ` +
    `M=16 efConstruction=200, ${QUERIES} queries\n\n`,
);
process.stdout.write(
  `${formatTable(
    [
      "n",
      "d",
      "build",
      "persisted: size / load",
      "exact/q (f32)",
      "exact/q (cosine())",
      "HNSW ef=64 /q / recall@10",
      "smallest ef ≥ 0.95",
      "speedup (resident)",
      "speedup (load + query)",
    ],
    rows,
    { markdown: true },
  )}\n\n`,
);
process.stdout.write(
  `claimSim shortlist C=${C} (ef=${C}) and the Eq. 3 bound (budget 8, synthetic rec/val/scope):\n\n`,
);
process.stdout.write(
  `${formatTable(
    [
      "n",
      "d",
      "top-C /q",
      "exact top-10 in top-C",
      "cosine rank of deepest Eq.3 top-8 (p95 / max)",
      "exact cosines asked (mean / p95)",
      "top-8 overlap with exhaustive",
      "similarity cost /q",
    ],
    shortRows,
    { markdown: true },
  )}\n\n`,
);
for (const d of DS) {
  const pays = results.find((r) => r.d === d && r.ok && r.exactMs / r.ok.ms >= 3);
  const paysCold = results.find((r) => r.d === d && r.ok && r.exactMs / (r.ok.ms + r.loadMs) >= 3);
  const paysPath = results.find((r) => r.d === d && r.todayMs / r.pathMs >= 3);
  const c = cacheLineCost(d);
  const cosUs = (results.find((r) => r.d === d).todayMs / results.find((r) => r.d === d).n) * 1000;
  process.stdout.write(
    `d=${d}: resident index ≥3× at recall ≥ 0.95 from n=${pays?.n ?? "none measured"}; ` +
      `with the load a fresh process pays: ${paysCold?.n ?? "none measured"}; ` +
      `claimSim's shortlist path ≥3× vs today's cosine() pass from n=${paysPath?.n ?? "none measured"}. ` +
      `claimSim per candidate: cache-line parse + decode ${c.parseUs.toFixed(1)} µs vs cosine() ` +
      `${cosUs.toFixed(2)} µs; the ${cacheMaxBytes() / 2 ** 20} MB int8 embed cache holds ≈${c.perCache} vectors.\n`,
  );
}
