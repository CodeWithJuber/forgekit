// forge embed — the OPTIONAL embeddings tier (ROADMAP "Next", ADR-0005). MinHash is
// weak on very short specs (a few words hash to too few shingles — the documented
// honest limit); a configured embedding provider replaces the lexical `rel` term in
// Eq. 3 retrieval and the reuse cache's near-match with semantic cosine similarity.
//
// ADR-0005 compliance, condition by condition:
//  1. Core stays stdlib — this file is node stdlib only (spawnSync + the provider's
//     own process); ledger.js never imports it. MinHash remains the reference path.
//  2. Graceful absence — no FORGE_EMBED, a crashed provider, a timeout, or garbage
//     output all yield `null`, and every caller keeps the MinHash path unchanged.
//  3. Named tiers — `dependencies` stays empty; the provider is an opt-in env config
//     (`FORGE_EMBED`), not a package at all.
//  4. Vetting — no third-party code runs unless the USER points FORGE_EMBED at it.
//
// Providers (FORGE_EMBED):
//   cmd:<shell-command>  spawn it, write {"texts":[..]} to stdin, read
//                        {"vectors":[[..]]} from stdout. The universal escape hatch:
//                        any local model, any script, any language.
//   http:<url>           OpenAI-compatible POST {input, model: $FORGE_EMBED_MODEL}
//                        with Authorization: Bearer $FORGE_EMBED_KEY. The fetch runs
//                        in a spawned node child (global fetch, node ≥20 stdlib) so
//                        this module stays synchronous like every other forge stage.
//                        The key travels only via the child's environment — it is
//                        never logged, never put in argv.
//
// The disk cache (.forge/embed-cache.jsonl) stores each vector int8-quantized: one line
// {k, q, s} per vector, q the base64 of an Int8Array and s one float32 scale (absmax/127),
// so v[i] ≈ q[i]·s. Lines in the old {k, v} float form are still read. Every vector a
// caller gets, fresh from the provider or from disk, is the dequantized one, so a score
// never depends on whether the cache was warm. bench/embed_quant.mjs measured the cost
// against float64 cosines on seeded unit vectors (d=384/1024, 2,000 × 200 pairs): mean
// |error| 2.4e-4–4.2e-4 and max 2.7e-3, or mean 7.3e-4–1.0e-3 and max 7.7e-3 when four
// dimensions are 8× the rest; top-10 agreement 0.980–0.996, never below 9 of 10.
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { HNSW } from "./hnsw.js";
import { contentHash } from "./util.js";

/** Hard ceilings — a misbehaving provider must never hang or flood a forge command. */
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TEXT_CHARS = 4000; // specs/claim texts are short; embed a stable prefix
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/**
 * The cache cap, in MB: FORGE_EMBED_CACHE_MB, else CACHE_DEFAULT_MB. See appendCache for the
 * truncate-oldest policy: past the cap the file is cut to its newest half, so it holds
 * between cap/2 and cap of vectors. Measured by bench/embed_quant.mjs: a quantized line is
 * 618 B at d=384 and 1,474 B at d=1024 (the old float lines: 8.1 KB / 21.8 KB). So 4 MB now
 * keeps 3.4k–6.8k vectors at d=384 and 1.4k–2.8k at d=1024 (it kept 258–516 / 96–192), and
 * the 16 MB default keeps 13.6k–27.2k / 5.7k–11.4k — a pool past ANN_MIN_CANDIDATES fits at
 * both. The trade-off: every embed() reads and parses the whole file, so a bigger cap costs
 * time on every query for fewer provider round-trips — a full 16 MB file costs 47 ms
 * (d=384) / 54 ms (d=1024) for a 5k-text call, against 21 ms / 19 ms for a full 4 MB float
 * file. Values above CACHE_LIMIT_MB are clamped: one string read of a larger file would
 * fail, and an unreadable cache would never be truncated again.
 */
export const CACHE_DEFAULT_MB = 16;
export const CACHE_LIMIT_MB = 256;

/** The effective cap in bytes. A missing, empty, non-numeric or non-positive
 *  FORGE_EMBED_CACHE_MB is the default. @param {Record<string, string|undefined>} [env] */
export function cacheMaxBytes(env = process.env) {
  const mb = Number(env.FORGE_EMBED_CACHE_MB);
  const use = Number.isFinite(mb) && mb > 0 ? Math.min(mb, CACHE_LIMIT_MB) : CACHE_DEFAULT_MB;
  return Math.floor(use * 2 ** 20);
}

export const embedCachePath = (root = process.cwd()) => join(root, ".forge", "embed-cache.jsonl");

/**
 * Int8 scalar quantization: s = float32(absmax / 127), q[i] = round(v[i] / s) in
 * [-127, 127]. Per component the error is at most s/2. A zero vector is {q: zeros, s: 0}.
 * Returns null when the scale is not a usable float32 (absmax beyond ≈4e40 or below ≈1e-43):
 * such a vector is cached in the float form instead. Cosine is scale-invariant, so the
 * scale's own float32 rounding never changes a score — only q's rounding does.
 * @param {ArrayLike<number>} v finite components
 * @returns {{q:string, s:number}|null}
 */
export function quantize(v) {
  let max = 0;
  for (let i = 0; i < v.length; i++) {
    const x = Math.abs(v[i]);
    if (x > max) max = x;
  }
  const s = Math.fround(max / 127);
  if (max && !(s > 0 && Number.isFinite(s))) return null;
  const q = new Int8Array(v.length);
  if (s)
    for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i] / s)));
  return { q: Buffer.from(q.buffer).toString("base64"), s };
}

/** q[i]·s as plain numbers (an int8 times a float32 is exact in a double, so the same line
 *  always decodes to the same vector). null for anything malformed.
 *  @param {unknown} q base64 Int8Array @param {unknown} s @returns {number[]|null} */
export function dequantize(q, s) {
  if (typeof q !== "string" || !q || typeof s !== "number" || !Number.isFinite(s) || s < 0)
    return null;
  const bytes = Buffer.from(q, "base64");
  if (!bytes.length) return null;
  const ints = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  const out = new Array(ints.length);
  for (let i = 0; i < ints.length; i++) out[i] = ints[i] * s;
  return out;
}

/**
 * claimSim's ANN path (src/hnsw.js) engages only ABOVE this many candidates. Measured with
 * bench/hnsw.mjs (synthetic clustered vectors, M=16, efConstruction=200, 200 queries; 4-core
 * 2.1 GHz Xeon, node 22). Per query, top-10 at recall@10 1.000, vs an exhaustive pass over
 * pre-normalized float32 vectors:
 *   n=1k: 1.1× (d=384) / 1.7× (d=1024)   n=5k: 6.0× / 5.5×   n=20k: 23× / 21×   n=50k: 23× / 41×
 * and claimSim's own cost — top-200 plus the exact cosines the callers still ask for — vs
 * today's cosine() over every candidate: 1.5× / 1.8× at 1k, 4.4× / 4.7× at 5k. So 5k is the
 * first measured size at ≥ 3×. Those are RESIDENT numbers: the index is memoized per process
 * (the MCP server keeps it). A one-shot CLI query also parses the persisted file — 29 ms at
 * 5k/d=384, ≈3× the 10.5 ms cosine pass it replaces — and building the index from nothing
 * takes 12 s at 5k/d=384 and 31 s at 5k/d=1024. So the build is gated (see annMode): only a
 * long-lived caller (the MCP server passes `buildIndex`) or FORGE_EMBED_ANN=1 builds, in
 * slices of ANN_BUILD_BUDGET_MS, and anyone else uses an index only when one on disk already
 * covers every candidate. Below the threshold nothing changes.
 */
export const ANN_MIN_CANDIDATES = 5000;
/** The most one claimSim call spends adding vectors to the index. A call that runs out
 *  persists what it built and answers exhaustively; the next call resumes (an index saved,
 *  reloaded and extended equals one built in one go — test/hnsw.test.js). bench/hnsw.mjs built
 *  5k vectors in 9.8 s at d=384 and 24 s at d=1024 (4-core 2.3 GHz Xeon), so a 5k pool is
 *  covered after ≈4 calls at d=384 and ≈9 at d=1024. */
export const ANN_BUILD_BUDGET_MS = 3000;
/** C, the ANN shortlist claimSim scores exactly: 200, ≥ 4× any retrieval budget (8–12).
 *  On the bench the exhaustive top-10 was inside the top-200 for all 1,600 queries (8 sizes
 *  × 200), and ledger.retrieve's Eq. 3 bound then asked for 4.4% of the pool's cosines at 5k
 *  (1.0–1.6% at 20k–50k) and returned the exhaustive top-8 every time. A pure top-C cutoff
 *  would not have: the deepest member of the Eq. 3 top-8 sat at cosine rank 4,082 of 5,000
 *  (p95), because recency and validity outweigh a narrow cosine spread. */
export const ANN_SHORTLIST = 200;

// Memoized per env value (not per process) so tests and long-lived callers that flip
// FORGE_EMBED re-resolve, while hot paths pay the parse once.
let memo = { env: /** @type {string|undefined} */ (undefined), provider: null };

/**
 * Resolve the provider from FORGE_EMBED. Unset/unknown scheme → null (callers keep
 * MinHash — the always-working default).
 * @returns {{kind:"cmd", cmd:string}|{kind:"http", url:string}|null}
 */
export function getProvider() {
  const env = process.env.FORGE_EMBED ?? "";
  if (memo.env === env) return memo.provider;
  /** @type {any} */
  let provider = null;
  if (env.startsWith("cmd:") && env.length > 4) provider = { kind: "cmd", cmd: env.slice(4) };
  else if (/^https?:\/\//.test(env)) provider = { kind: "http", url: env };
  else if (env.startsWith("http:") && env.length > 5)
    provider = { kind: "http", url: env.slice(5) };
  memo = { env, provider };
  return provider;
}

/** Cosine similarity in [-1,1]; zero-norm, empty or non-finite vectors → 0 (never NaN).
 *  Each vector is scaled by its largest |component| first — cosine is scale-invariant, and
 *  unscaled squares overflow to Infinity (components ≳ 1e154 gave Infinity/Infinity = NaN)
 *  or underflow to 0 (≲ 1e-162 read as a zero vector). */
export function cosine(a, b) {
  const n = Math.min(a?.length ?? 0, b?.length ?? 0);
  if (!n) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.abs(a[i]);
    const y = Math.abs(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0; // NaN / ±Infinity component
    if (x > ma) ma = x;
    if (y > mb) mb = y;
  }
  if (!ma || !mb) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] / ma;
    const y = b[i] / mb;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return Math.max(-1, Math.min(1, dot / Math.sqrt(na * nb))); // rounding can overshoot ±1
}

const isVec = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => Number.isFinite(x));

/** Cache keys include the provider identity + model — switching backends must never
 *  serve another model's vectors. */
const providerId = (p) =>
  `${p.kind}:${p.kind === "cmd" ? p.cmd : p.url}:${process.env.FORGE_EMBED_MODEL ?? ""}`;

/** The persisted HNSW index sits next to the cache, one file per provider identity — a
 *  provider or model change never mixes vector spaces (its ids are the cache keys, which are
 *  provider-keyed too). null when no provider is configured. */
export const embedIndexPath = (root = process.cwd()) => {
  const p = getProvider();
  return p
    ? join(root, ".forge", `embed-hnsw-${contentHash(providerId(p)).slice(0, 16)}.json`)
    : null;
};

/** The line a fresh vector is cached as: quantized, or the float form when quantize()
 *  refuses its scale. @param {string} k @param {number[]} v */
export const cacheEntry = (k, v) => {
  const z = quantize(v);
  return z ? { k, q: z.q, s: z.s } : { k, v };
};

/** The vector a parsed cache line holds — either form — or null when it is malformed.
 *  @param {any} e @returns {number[]|null} */
export function cacheVector(e) {
  if (!e || typeof e.k !== "string") return null;
  if (e.q !== undefined) return dequantize(e.q, e.s);
  return isVec(e.v) ? e.v : null;
}

/** Corrupt-line-tolerant cache reader (same discipline as metrics.js — a bad line is
 *  skipped, never fatal). Lines are parsed here but decoded only when asked for
 *  (cacheVector): a query needs a few thousand of the file's vectors at most, and decoding
 *  is most of a line's cost. A line that parses but does not decode is a miss — the text
 *  is embedded again.
 *  A long-lived process (the MCP server) queries many times, and reading a 16 MB cache costs
 *  ~50 ms each time — more than the HNSW shortlist saves. So the parsed map is kept per process
 *  and reused while the file's size and mtime are unchanged; this process's own appends update
 *  it in place (appendCache). Callers only read the map. @returns {Map<string, any>} */
function readCache(root) {
  const path = embedCachePath(root);
  let st;
  try {
    st = statSync(path);
  } catch {
    return new Map();
  }
  const memo = cacheMemo.get(path);
  if (memo && memo.size === st.size && memo.mtimeMs === st.mtimeMs) return memo.map;
  const out = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) addCacheLine(out, line);
  } catch {}
  cacheMemo.set(path, { size: st.size, mtimeMs: st.mtimeMs, map: out });
  return out;
}

/** path → {size, mtimeMs, map}: the parsed cache this process last saw. */
const cacheMemo = new Map();

/** Parse one cache line into `map` (a bad line is skipped). */
function addCacheLine(map, line) {
  if (!line.trim()) return;
  try {
    const e = JSON.parse(line);
    if (typeof e?.k === "string" && (typeof e.q === "string" || Array.isArray(e.v)))
      map.set(e.k, e);
  } catch {}
}

/** Append new vectors; when the file outgrows cacheMaxBytes(), rewrite it keeping the
 *  NEWEST lines that fit in half the cap (truncate-oldest — embeddings are
 *  re-derivable, so losing an old entry only costs one re-embed, never correctness).
 *  Best-effort: a cache write failure must never fail the query it was accelerating. */
function appendCache(root, entries) {
  if (!entries.length) return;
  const path = embedCachePath(root);
  const cap = cacheMaxBytes();
  try {
    mkdirSync(join(root, ".forge"), { recursive: true });
    const text = `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
    const memo = cacheMemo.get(path);
    let before = -1;
    try {
      before = statSync(path).size;
    } catch {}
    appendFileSync(path, text);
    const st = statSync(path);
    // Keep the memo only when it was current and nothing else wrote in between.
    if (memo && memo.size === before && st.size === before + Buffer.byteLength(text)) {
      for (const line of text.split("\n")) addCacheLine(memo.map, line);
      memo.size = st.size;
      memo.mtimeMs = st.mtimeMs;
    } else cacheMemo.delete(path);
    if (st.size > cap) {
      cacheMemo.delete(path);
      const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
      let from = lines.length;
      let bytes = 0;
      while (from > 0 && bytes + lines[from - 1].length + 1 <= cap / 2)
        bytes += lines[--from].length + 1;
      const keep = lines.slice(from); // a slice, not unshift: a full cap is ~27k lines
      writeFileSync(path, keep.length ? `${keep.join("\n")}\n` : "");
    }
  } catch {}
}

// Runs in a spawned node child: reads {url, model, texts} from stdin, POSTs the
// OpenAI-compatible payload, prints {vectors}. The Authorization header is built from
// the CHILD's env — the key never appears in argv, logs, or error output.
const HTTP_CHILD = `let raw="";process.stdin.on("data",(d)=>{raw+=d;});process.stdin.on("end",async()=>{try{const{url,model,texts}=JSON.parse(raw);const headers={"content-type":"application/json"};if(process.env.FORGE_EMBED_KEY)headers.authorization="Bearer "+process.env.FORGE_EMBED_KEY;const res=await fetch(url,{method:"POST",headers,body:JSON.stringify(model?{input:texts,model}:{input:texts})});if(!res.ok){console.error("embed: http "+res.status);process.exit(1);}const data=await res.json();process.stdout.write(JSON.stringify({vectors:(data.data??[]).map((d)=>d.embedding)}));}catch(e){console.error("embed: request failed");process.exit(1);}});`;

/** One provider round-trip. Any failure (spawn error, non-zero exit, timeout, bad
 *  JSON, wrong count, malformed vectors) → null. Never throws, never logs the key. */
function callProvider(provider, texts) {
  const timeout = Number(process.env.FORGE_EMBED_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const input =
    provider.kind === "cmd"
      ? JSON.stringify({ texts })
      : JSON.stringify({ url: provider.url, model: process.env.FORGE_EMBED_MODEL, texts });
  if (input.length > MAX_INPUT_BYTES) return null;
  try {
    const r =
      provider.kind === "cmd"
        ? spawnSync(provider.cmd, {
            shell: true,
            input,
            encoding: "utf8",
            timeout,
            maxBuffer: MAX_OUTPUT_BYTES,
          })
        : spawnSync(process.execPath, ["-e", HTTP_CHILD], {
            input,
            encoding: "utf8",
            timeout,
            maxBuffer: MAX_OUTPUT_BYTES,
          });
    if (r.error || r.status !== 0 || !r.stdout) return null;
    const vectors = JSON.parse(r.stdout).vectors;
    if (!Array.isArray(vectors) || vectors.length !== texts.length) return null;
    return vectors.map((v) => (isVec(v) ? v : null));
  } catch {
    return null;
  }
}

/**
 * Embed texts through the configured provider, via the content-hash-keyed disk cache
 * (`.forge/embed-cache.jsonl` under `root`) so repeated retrieval doesn't re-pay the
 * provider. Returns an array aligned with `texts` where an entry may be null (that
 * one text couldn't be embedded — per-candidate MinHash fallback), or null overall
 * when no provider is configured / nothing could be embedded. A vector comes back as the
 * cache holds it — dequantized — whether it was just fetched or read from disk.
 * @param {string[]} texts
 * @param {{root?: string}} [opts]
 * @returns {(number[]|null)[]|null}
 */
export function embed(texts, { root = process.cwd() } = {}) {
  return embedKeyed(texts, root)?.vectors ?? null;
}

/** embed() plus the cache key of every text (claimSim's ANN index is keyed by them). */
function embedKeyed(texts, root) {
  const provider = getProvider();
  if (!provider || !Array.isArray(texts) || !texts.length) return null;
  const pid = providerId(provider);
  const trimmed = texts.map((t) => String(t).slice(0, MAX_TEXT_CHARS));
  const keys = trimmed.map((t) => contentHash(`${pid}\n${t}`));
  const cache = readCache(root);
  const out = keys.map((k) => cacheVector(cache.get(k)));

  const missIdx = out.flatMap((v, i) => (v === null ? [i] : []));
  if (missIdx.length) {
    const missTexts = [...new Set(missIdx.map((i) => trimmed[i]))];
    const vecs = callProvider(provider, missTexts);
    if (vecs) {
      const byText = new Map(missTexts.map((t, i) => [t, vecs[i]]));
      const fresh = new Map();
      for (const i of missIdx) {
        const v = byText.get(trimmed[i]);
        if (v && !fresh.has(keys[i])) fresh.set(keys[i], cacheEntry(keys[i], v));
        out[i] = cacheVector(fresh.get(keys[i]));
      }
      appendCache(root, [...fresh.values()]);
    }
  }
  return out.some(Boolean) ? { keys, vectors: out } : null;
}

/**
 * Build the optional `sim` function callers inject into ledger.retrieve/score and
 * reuse.lookup (those cores stay embed-free). Query + every candidate text go through
 * ONE embed() call (cache-deduped); the returned sim maps a claim to
 * cosine(query, claim) or null when that claim's vector is missing (per-candidate
 * MinHash fallback). Returns null when no provider is configured, the candidate list
 * is empty, or the query itself couldn't be embedded — the caller's MinHash path is
 * then byte-for-byte unchanged. Above ANN_MIN_CANDIDATES (every candidate embedded) the sim
 * may also carry the HNSW shortlist hints `ceiling` and `shortlisted` — see shortlist() for
 * when, and annMode() for who may build the index.
 * @param {string} root repo root (hosts the disk cache)
 * @param {string} query
 * @param {any[]} claims
 * @param {(claim:any)=>string} textOf
 * @param {{buildIndex?:boolean, buildBudgetMs?:number}} [opts] buildIndex: this caller is a
 *   long-lived process (the MCP server) and may build or extend the persisted index, up to
 *   buildBudgetMs (default ANN_BUILD_BUDGET_MS) per call. Without it, only FORGE_EMBED_ANN=1
 *   lets a process build; any process uses an index that already covers every candidate.
 * @returns {(((query:any, claim:any)=>number|null) & {ceiling?:number, shortlisted?:(claim:any)=>boolean})|null}
 */
export function claimSim(
  root,
  query,
  claims,
  textOf,
  { buildIndex = false, buildBudgetMs = ANN_BUILD_BUDGET_MS } = {},
) {
  if (!getProvider() || !claims.length) return null;
  const texts = [String(query), ...claims.map((c) => String(textOf(c)))];
  const embedded = embedKeyed(texts, root);
  const vectors = embedded?.vectors;
  const qv = vectors?.[0];
  if (!qv) return null;
  const byText = new Map();
  for (let i = 1; i < texts.length; i++) if (vectors[i]) byText.set(texts[i], vectors[i]);
  const sim = (_query, claim) => {
    const v = byText.get(String(textOf(claim)));
    return v ? cosine(qv, v) : null;
  };
  if (claims.length <= ANN_MIN_CANDIDATES || !vectors.every(Boolean)) return sim;
  const mode = annMode();
  if (mode === "off") return sim;
  try {
    const build = buildIndex || mode === "build";
    return shortlist(root, sim, texts, embedded.keys, vectors, textOf, { build, buildBudgetMs });
  } catch {
    return sim; // a malformed vector or an unwritable .forge/ — the exhaustive path stands
  }
}

/** FORGE_EMBED_ANN: "0" turns the ANN path off everywhere (every query exhaustive, no index
 *  read or written); "1" lets any process build the index, a one-shot CLI query included;
 *  unset (or anything else) leaves building to callers that pass `buildIndex`.
 *  @returns {"off"|"build"|"auto"} */
export function annMode() {
  const v = String(process.env.FORGE_EMBED_ANN ?? "").trim();
  return v === "0" ? "off" : v === "1" ? "build" : "auto";
}

// Above ANN_MIN_CANDIDATES, with every candidate embedded. The returned sim is UNCHANGED —
// still the exact cosine of whatever claim it is asked about. The index only adds two hints:
// `sim.shortlisted(claim)` (one of the ANN top-C) and `sim.ceiling` (the C-th similarity: no
// unlisted candidate's cosine exceeds it). Callers that know their own decision rule use them
// to skip asking for cosines that cannot change their answer — ledger.retrieve via its Eq. 3
// score bound, reuse.lookup below ADAPT_COS — and so return what the exhaustive path returns.
// That holds only as far as the shortlist IS the true top-C, which HNSW does not prove: the
// bench measures it (the exact top-10 was inside the top-200 for every query) and
// test/hnsw.test.js pins shortlist recall and the retrieve ranking. Handing unasked
// candidates a guessed value instead (0, null, the ceiling) was rejected: retrieve reads null
// as "MinHash for everyone", and any number silently re-ranks the Eq. 3 blend.
//
// Building is gated, because it is slow (12 s at 5k/d=384, 31 s at 5k/d=1024 from nothing):
// - `build` false (a one-shot CLI query): the index is used only when the file on disk
//   already holds every candidate. Otherwise the call is exhaustive and writes nothing.
// - `build` true (the MCP server, or FORGE_EMBED_ANN=1): missing candidates are added, for at
//   most `buildBudgetMs`, and the index is persisted. A call that could not add them all
//   answers exhaustively; the next one resumes where it stopped.
// The index holds the vectors claimSim scores — the dequantized cache vectors — normalized
// to float32 by src/hnsw.js. So the graph, the ceiling and the exact cosines share one vector
// space, and `hit.sim` differs from cosine() only by float32 rounding (≈1e-7). Storing the
// int8 codes in the index instead would shrink its file, but needs a per-node norm and a
// different dot in a tested, benchmarked index, for a file a long-lived process loads once.
let indexMemo = { stamp: "", index: /** @type {HNSW|null} */ (null) };
const fileStamp = (path) => {
  const st = statSync(path);
  return `${path}:${st.mtimeMs}:${st.size}`;
};

/** The persisted index, memoized per file stamp; null when missing or corrupt. */
function loadIndex(path) {
  try {
    const stamp = fileStamp(path);
    if (indexMemo.stamp !== stamp)
      indexMemo = { stamp, index: HNSW.fromJSON(JSON.parse(readFileSync(path, "utf8"))) };
    return indexMemo.index;
  } catch {
    return null;
  }
}

function saveIndex(root, path, index) {
  mkdirSync(join(root, ".forge"), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`; // rename is atomic: no reader sees half a file
  writeFileSync(tmp, JSON.stringify(index));
  renameSync(tmp, path);
  indexMemo = { stamp: fileStamp(path), index };
}

function shortlist(root, sim, texts, keys, vectors, textOf, { build, buildBudgetMs }) {
  const path = embedIndexPath(root);
  const dim = vectors[0].length;
  let index = loadIndex(path);
  if (index?.size && index.dim !== dim) index = null; // another vector space: start over
  const missing = [];
  for (let i = 1; i < texts.length; i++) if (!index?.has(keys[i])) missing.push(i);
  if (missing.length) {
    if (!build) return sim;
    index ??= new HNSW();
    const t0 = performance.now();
    let done = 0;
    while (done < missing.length) {
      const i = missing[done++];
      index.add(keys[i], vectors[i]);
      if (performance.now() - t0 >= buildBudgetMs) break;
    }
    saveIndex(root, path, index);
    if (done < missing.length) return sim;
  }

  const keyOf = new Map(texts.map((t, i) => [t, keys[i]]));
  const candidates = new Set(keys.slice(1));
  // Entries for texts no longer among the candidates (another caller's, an archived claim's)
  // can crowd the top — over-fetch by their count so C candidates always come back.
  const want = Math.min(index.size, ANN_SHORTLIST + index.size - candidates.size);
  const short = new Set();
  let ceiling = 1;
  for (const hit of index.search(vectors[0], want)) {
    if (!candidates.has(hit.id)) continue;
    short.add(hit.id);
    ceiling = hit.sim + 1e-6; // float32 index vs float64 cosine(): ~1e-7 apart
    if (short.size === ANN_SHORTLIST) break;
  }
  return Object.assign(sim, {
    ceiling,
    shortlisted: (claim) => short.has(keyOf.get(String(textOf(claim)))),
  });
}

/** The explainability line every query prints: which similarity backend served it —
 *  `embed(<kind>)+hnsw` when the ANN shortlist decided which cosines were computed. */
export function simLabel(sim) {
  const p = getProvider();
  if (!sim || !p) return "minhash";
  return sim.ceiling === undefined ? `embed(${p.kind})` : `embed(${p.kind})+hnsw`;
}
