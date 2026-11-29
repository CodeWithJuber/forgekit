// forge bench — the int8 embed cache (src/embed.js): what quantization costs in cosine
// error and ranking, what it buys in capacity, and what a full cache costs to read.
// Not run by `npm test`. Run: `node bench/embed_quant.mjs [--d=384,1024] [--n=2000]
// [--queries=200]`. Same discipline as bench/bench.mjs: seeded fixtures, measured on the
// machine that runs it, no projections.
//
// Error is measured through the real cache round trip (cacheEntry → JSON line → parse →
// cacheVector), against float64 cosine() on the original vectors. Both sides of every pair
// are quantized, as in claimSim, where the query and the candidates all come from the cache.
// Three fixtures, unit-normalized like most sentence embeddings:
//   clustered  bench/hnsw.mjs's mixture: a shared component (unrelated texts at cosine ≈ 0.5),
//              n/100 cluster centres, a rank-32 latent basis, isotropic noise;
//   isotropic  plain Gaussian directions (unrelated texts at cosine ≈ 0);
//   outliers   clustered, with 4 dimensions 8× larger — the shape that hurts absmax scaling
//              most, since the scale is set by the outliers and every other component gets
//              fewer levels.
// Capacity counts real line bytes; the float baseline is the old {k, v} line with float32
// components (what a provider's JSON round-trips to). Read cost is embed() itself on a full
// cache, every text a hit, so no provider runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  CACHE_DEFAULT_MB,
  cacheEntry,
  cacheVector,
  cosine,
  embed,
  embedCachePath,
} from "../src/embed.js";
import { contentHash } from "../src/util.js";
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
const DS = arg("d", [384, 1024]);
const [N] = arg("n", [2000]);
const [QUERIES] = arg("queries", [200]);
const K = 10;
const MB = 2 ** 20;

function fixture(kind, n, d, seed) {
  const rand = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const R = 32;
  const common = Float64Array.from({ length: d }, () => gauss() * Math.sqrt(0.5));
  const centres = Array.from({ length: Math.ceil(n / 100) }, () =>
    Float64Array.from({ length: d }, () => gauss() * Math.sqrt(0.25)),
  );
  const basis = Array.from({ length: R }, () => Float64Array.from({ length: d }, gauss));
  const z = new Float64Array(R);
  return Array.from({ length: n }, () => {
    const v = new Array(d);
    if (kind === "isotropic") for (let j = 0; j < d; j++) v[j] = gauss();
    else {
      const c = centres[Math.floor(rand() * centres.length)];
      for (let r = 0; r < R; r++) z[r] = gauss() * Math.sqrt(0.2 / R);
      for (let j = 0; j < d; j++) {
        let x = common[j] + c[j] + gauss() * Math.sqrt(0.05);
        for (let r = 0; r < R; r++) x += z[r] * basis[r][j];
        v[j] = kind === "outliers" && j < 4 ? 8 * x : x;
      }
    }
    let s = 0;
    for (const x of v) s += x * x;
    const k = 1 / Math.sqrt(s);
    return v.map((x) => Math.fround(x * k)); // float32, as a provider's JSON delivers it
  });
}

const key = (i) => contentHash(`bench\n${i}`);
/** Through the cache's own encode → JSON line → decode. */
const roundTrip = (v, i) => cacheVector(JSON.parse(JSON.stringify(cacheEntry(key(i), v))));
const topK = (sims, k) =>
  sims
    .map((s, i) => [s, i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .slice(0, k)
    .map((x) => x[1]);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (xs, p) => xs[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)];

function errorRow(kind, d) {
  const all = fixture(kind, N + QUERIES, d, 0x9e37 ^ d ^ kind.length);
  const pool = all.slice(0, N);
  const queries = all.slice(N);
  const qPool = pool.map(roundTrip);
  const qQueries = queries.map((v, i) => roundTrip(v, N + i));
  const errs = new Float64Array(QUERIES * N);
  const overlap = [];
  let top1 = 0;
  let e = 0;
  for (let q = 0; q < QUERIES; q++) {
    const exact = pool.map((v) => cosine(queries[q], v));
    const quant = qPool.map((v) => cosine(qQueries[q], v));
    for (let i = 0; i < N; i++) errs[e++] = Math.abs(exact[i] - quant[i]);
    const a = topK(exact, K);
    const b = new Set(topK(quant, K));
    overlap.push(a.filter((i) => b.has(i)).length);
    if (a[0] === topK(quant, 1)[0]) top1++;
  }
  const sorted = Float64Array.from(errs).sort();
  const sims = pool.slice(0, 200).map((v) => cosine(queries[0], v));
  return {
    row: [
      kind,
      d,
      `${mean(sims).toFixed(2)}`,
      errs.reduce((a, b) => a + b, 0) / errs.length,
      pct(sorted, 0.99),
      sorted[sorted.length - 1],
      `${(mean(overlap) / K).toFixed(3)} (min ${Math.min(...overlap)}/${K})`,
      `${((100 * top1) / QUERIES).toFixed(1)}%`,
    ],
    pool,
  };
}

/** Line bytes, both forms, and the vectors a cap holds (full, and right after truncation). */
function capacity(pool) {
  const qBytes = mean(pool.map((v, i) => JSON.stringify(cacheEntry(key(i), v)).length + 1));
  const fBytes = mean(pool.map((v, i) => JSON.stringify({ k: key(i), v }).length + 1));
  const fits = (cap, b) => `${Math.floor(cap / 2 / b)}–${Math.floor(cap / b)}`;
  return { qBytes, fBytes, fits };
}

/** embed() on a full cache of `cap` bytes, every requested text a hit (no provider runs). */
function readCost(pool, d, capMb, ask, form) {
  const root = mkdtempSync(join(tmpdir(), "forge-quant-bench-"));
  const prevEmbed = process.env.FORGE_EMBED;
  const prevModel = process.env.FORGE_EMBED_MODEL;
  process.env.FORGE_EMBED = "cmd:false"; // would fail if it ever ran: a miss shows as null
  delete process.env.FORGE_EMBED_MODEL;
  try {
    const pid = "cmd:false:"; // embed.js providerId for this provider
    const lines = [];
    let bytes = 0;
    for (let i = 0; bytes < capMb * MB; i++) {
      const k = contentHash(`${pid}\n text ${i}`);
      const v = pool[i % pool.length];
      const line = JSON.stringify(form === "q" ? cacheEntry(k, v) : { k, v });
      if (bytes + line.length + 1 > capMb * MB) break;
      lines.push(line);
      bytes += line.length + 1;
    }
    mkdirSync(join(root, ".forge"), { recursive: true });
    writeFileSync(embedCachePath(root), `${lines.join("\n")}\n`);
    const texts = Array.from({ length: Math.min(ask, lines.length) }, (_, i) => ` text ${i}`);
    const runs = [];
    for (let r = 0; r < 5; r++) {
      const t = performance.now();
      const out = embed(texts, { root });
      runs.push(performance.now() - t);
      if (!out?.every(Boolean)) throw new Error("bench: a cached text missed");
    }
    return { ms: Math.min(...runs), lines: lines.length, asked: texts.length, d };
  } finally {
    if (prevEmbed === undefined) delete process.env.FORGE_EMBED;
    else process.env.FORGE_EMBED = prevEmbed;
    if (prevModel !== undefined) process.env.FORGE_EMBED_MODEL = prevModel;
    rmSync(root, { recursive: true, force: true });
  }
}

const errRows = [];
const capRows = [];
const readRows = [];
for (const d of DS) {
  let clusteredPool = null;
  for (const kind of ["clustered", "isotropic", "outliers"]) {
    const { row, pool } = errorRow(kind, d);
    errRows.push(
      row.map((x) => (typeof x === "number" && !Number.isInteger(x) ? x.toExponential(2) : x)),
    );
    if (kind === "clustered") clusteredPool = pool;
    process.stderr.write(`done error ${kind} d=${d}\n`);
  }
  const c = capacity(clusteredPool);
  capRows.push([
    d,
    `${Math.round(c.qBytes)} B`,
    `${Math.round(c.fBytes)} B`,
    `${(c.fBytes / c.qBytes).toFixed(1)}×`,
    c.fits(4 * MB, c.fBytes),
    c.fits(4 * MB, c.qBytes),
    c.fits(CACHE_DEFAULT_MB * MB, c.qBytes),
  ]);
  for (const [capMb, form, ask] of [
    [4, "v", 5001],
    [4, "q", 5001],
    [CACHE_DEFAULT_MB, "q", 5001],
  ]) {
    const r = readCost(clusteredPool, d, capMb, ask, form);
    readRows.push([
      d,
      `${capMb} MB ${form === "q" ? "int8" : "float"}`,
      r.lines,
      r.asked,
      fmtMs(r.ms),
      `${((r.ms * 1000) / r.lines).toFixed(2)} µs`,
    ]);
  }
  process.stderr.write(`done capacity/read d=${d}\n`);
}

process.stdout.write(
  `forge bench embed_quant — node ${process.version}, ${cpus()[0]?.model ?? "?"} ×${cpus().length}, ` +
    `pool ${N}, ${QUERIES} queries, top-${K}\n\n`,
);
process.stdout.write(
  `Cosine error, int8 cache vs float64 cosine() on the original vectors (both sides quantized):\n\n${formatTable(
    [
      "fixture",
      "d",
      "typical cosine",
      "mean |err|",
      "p99 |err|",
      "max |err|",
      `top-${K} agreement`,
      "same top-1",
    ],
    errRows,
    { markdown: true },
  )}\n\n`,
);
process.stdout.write(
  `Capacity (clustered fixture; a cap holds between cap/2, right after a truncation, and cap):\n\n${formatTable(
    [
      "d",
      "int8 line",
      "float line",
      "smaller by",
      "4 MB, float",
      "4 MB, int8",
      `${CACHE_DEFAULT_MB} MB, int8`,
    ],
    capRows,
    { markdown: true },
  )}\n\n`,
);
process.stdout.write(
  `Read cost — embed() on a full cache, every asked text a hit (best of 5):\n\n${formatTable(
    ["d", "cache", "lines", "texts asked", "embed()", "per line"],
    readRows,
    { markdown: true },
  )}\n`,
);
