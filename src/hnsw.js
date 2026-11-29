// HNSW — Hierarchical Navigable Small World graphs for approximate nearest neighbours
// (Malkov & Yashunin, "Efficient and robust approximate nearest neighbor search using
// Hierarchical Navigable Small World graphs", arXiv:1603.09320, 2016 / TPAMI 2018).
// Pure JS, node stdlib only. Algorithm numbers below are the paper's.
//
// Space: cosine. Every vector is normalized ONCE, at insert (and the query once per
// search), so distance is 1 − dot(a, b) and `sim` is the cosine itself.
// Determinism: node levels come from a seeded PRNG whose state is persisted, so the same
// seed and insertion order give an identical graph — and identical toJSON() — whether the
// index was built in one go or saved, reloaded and extended.
import { Buffer } from "node:buffer";

const FORMAT = 1;

/** mulberry32: one uint32 of state, uniform in [0, 1). */
function nextRandom(state) {
  const t = (state + 0x6d2b79f5) >>> 0;
  let x = Math.imul(t ^ (t >>> 15), t | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return { state: t, value: ((x ^ (x >>> 14)) >>> 0) / 4294967296 };
}

/** Binary min-heap of (key, val) pairs in parallel arrays. A max-heap stores −key. */
const newHeap = () => ({ k: /** @type {number[]} */ ([]), v: /** @type {number[]} */ ([]) });
function heapPush(h, key, val) {
  let i = h.k.length;
  h.k.push(key);
  h.v.push(val);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (h.k[p] <= key) break;
    h.k[i] = h.k[p];
    h.v[i] = h.v[p];
    i = p;
  }
  h.k[i] = key;
  h.v[i] = val;
}
/** Remove the minimum; returns its val (read h.k[0] first for its key). */
function heapPop(h) {
  const top = h.v[0];
  const key = h.k.pop();
  const val = h.v.pop();
  const n = h.k.length;
  if (n) {
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && h.k[c + 1] < h.k[c]) c++;
      if (h.k[c] >= key) break;
      h.k[i] = h.k[c];
      h.v[i] = h.v[c];
      i = c;
    }
    h.k[i] = key;
    h.v[i] = val;
  }
  return top;
}

/** dot(a[ao..ao+dim), b[bo..bo+dim)). Four accumulators: ~30% faster in V8 than one
 *  (independent adds pipeline), and this loop is nearly all of build and search time. */
function dot(a, ao, b, bo, dim) {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let i = 0;
  for (; i + 3 < dim; i += 4) {
    s0 += a[ao + i] * b[bo + i];
    s1 += a[ao + i + 1] * b[bo + i + 1];
    s2 += a[ao + i + 2] * b[bo + i + 2];
    s3 += a[ao + i + 3] * b[bo + i + 3];
  }
  for (; i < dim; i++) s0 += a[ao + i] * b[bo + i];
  return s0 + s1 + s2 + s3;
}

/** Copy `v` into `out` at `off`, scaled to unit length. Scaled by its largest |component|
 *  first, like embed.js cosine(): squares of huge/tiny components would over/underflow.
 *  A zero vector stays zero (cosine 0 to everything, never NaN). */
function writeNormalized(v, out, off) {
  let max = 0;
  for (let i = 0; i < v.length; i++) {
    const x = Math.abs(v[i]);
    if (!Number.isFinite(x)) throw new TypeError("hnsw: vector has a non-finite component");
    if (x > max) max = x;
  }
  if (!max) {
    out.fill(0, off, off + v.length);
    return;
  }
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += (v[i] / max) ** 2;
  norm = Math.sqrt(norm); // in [1, √dim]: dividing by it can neither overflow nor underflow
  for (let i = 0; i < v.length; i++) out[off + i] = v[i] / max / norm;
}

export class HNSW {
  /**
   * @param {{M?:number, efConstruction?:number, efSearch?:number, seed?:number}} [opts]
   *   M: links per node per layer (layer 0 keeps up to 2M); efConstruction: the dynamic
   *   candidate list at insert; efSearch: the one at query time (raised to k when smaller);
   *   seed: the level PRNG's seed.
   */
  constructor({ M = 16, efConstruction = 200, efSearch = 64, seed = 1 } = {}) {
    this.M = M;
    this.Mmax0 = 2 * M; // the paper's recommended Mmax0 for layer 0
    this.efConstruction = efConstruction;
    this.efSearch = efSearch;
    this.mL = 1 / Math.log(M); // normalization factor for level generation
    this.rng = seed >>> 0;
    this.dim = 0;
    /** @type {any[]} external ids, by internal index */
    this.ids = [];
    /** @type {Map<any, number>} */
    this.index = new Map();
    /** @type {number[][][]} links[node][layer] = neighbour internal indices */
    this.links = [];
    this.vectors = new Float32Array(0); // node i at [i*dim, (i+1)*dim), unit length
    this.entry = -1;
    this.maxLevel = -1;
    this.visited = new Uint32Array(0); // epoch marks: no per-search Set allocation
    this.epoch = 0;
  }

  get size() {
    return this.ids.length;
  }

  /** Whether `id` has been added. */
  has(id) {
    return this.index.has(id);
  }

  /** Cosine distance between node i and the vector q at offset qo. */
  dist(q, qo, i) {
    return 1 - dot(q, qo, this.vectors, i * this.dim, this.dim);
  }

  /** Algorithm 1, INSERT. Re-adding a known id is a no-op (returns false): ids are the
   *  caller's content keys, so the same id always means the same vector. */
  add(id, vector) {
    if (this.index.has(id)) return false;
    const dim = this.dim || vector.length; // the first vector fixes the dimension
    if (!vector.length || vector.length !== dim)
      throw new TypeError(`hnsw: expected a ${dim}-dimensional vector`);
    const q = this.size;
    if ((q + 1) * dim > this.vectors.length) {
      const grown = new Float32Array(Math.max(16, 2 * q) * dim);
      grown.set(this.vectors);
      this.vectors = grown;
    }
    writeNormalized(vector, this.vectors, q * dim); // throws before any state changes
    this.dim = dim;
    const r = nextRandom(this.rng);
    this.rng = r.state;
    const l = Math.floor(-Math.log(1 - r.value) * this.mL); // level ← ⌊−ln(unif(0..1))·mL⌋
    this.ids.push(id);
    this.index.set(id, q);
    this.links.push(Array.from({ length: l + 1 }, () => []));
    if (this.entry < 0) {
      this.entry = q;
      this.maxLevel = l;
      return true;
    }
    const qv = this.vectors;
    const qo = q * this.dim;
    let ep = [this.entry];
    for (let lc = this.maxLevel; lc > l; lc--) ep = [this.searchLayer(qv, qo, ep, 1, lc)[0].i];
    for (let lc = Math.min(this.maxLevel, l); lc >= 0; lc--) {
      const W = this.searchLayer(qv, qo, ep, this.efConstruction, lc);
      const neighbours = this.selectNeighbours(W, this.M);
      this.links[q][lc] = neighbours;
      const Mmax = lc === 0 ? this.Mmax0 : this.M;
      for (const e of neighbours) {
        const eConn = this.links[e][lc];
        eConn.push(q); // add bidirectional connections from neighbours to q
        if (eConn.length > Mmax) {
          // shrink connections of e: re-select among its current links (Algorithm 4)
          const eo = e * this.dim;
          const C = eConn.map((i) => ({ i, d: this.dist(qv, eo, i) }));
          C.sort((a, b) => a.d - b.d || a.i - b.i);
          this.links[e][lc] = this.selectNeighbours(C, Mmax);
        }
      }
      ep = W.map((w) => w.i);
    }
    if (l > this.maxLevel) {
      this.entry = q;
      this.maxLevel = l;
    }
    return true;
  }

  /** Algorithm 2, SEARCH-LAYER: the ef nearest to q found on layer lc, greedily expanding
   *  from the entry points. Returns [{i, d}] nearest first. */
  searchLayer(q, qo, entryPoints, ef, lc) {
    if (this.visited.length < this.size || this.epoch === 0xffffffff) {
      this.visited = new Uint32Array(2 * this.size);
      this.epoch = 0;
    }
    const epoch = ++this.epoch;
    const C = newHeap(); // candidates, nearest on top
    const W = newHeap(); // dynamic list of found nearest neighbours, furthest on top (−d)
    for (const ep of entryPoints) {
      this.visited[ep] = epoch;
      const d = this.dist(q, qo, ep);
      heapPush(C, d, ep);
      heapPush(W, -d, ep);
    }
    while (C.k.length) {
      const cd = C.k[0];
      const c = heapPop(C);
      if (cd > -W.k[0]) break; // all elements in W are evaluated
      for (const e of this.links[c][lc]) {
        if (this.visited[e] === epoch) continue;
        this.visited[e] = epoch;
        const d = this.dist(q, qo, e);
        if (W.k.length < ef || d < -W.k[0]) {
          heapPush(C, d, e);
          heapPush(W, -d, e);
          if (W.k.length > ef) heapPop(W);
        }
      }
    }
    const out = W.v.map((i, j) => ({ i, d: -W.k[j] }));
    return out.sort((a, b) => a.d - b.d || a.i - b.i);
  }

  /** Algorithm 4, SELECT-NEIGHBORS-HEURISTIC with keepPrunedConnections = true
   *  (extendCandidates = false, the paper's default). `C` is sorted nearest-first by d to
   *  the base element. A candidate is kept only if it is closer to the base than to every
   *  neighbour already kept — so links spread across directions instead of piling into one
   *  cluster; the discarded ones then top the list up to M, nearest first. */
  selectNeighbours(C, M) {
    if (C.length <= M) return C.map((c) => c.i);
    const R = [];
    const Wd = []; // discarded, still nearest-first
    for (const e of C) {
      if (R.length >= M) break;
      const eo = e.i * this.dim;
      let good = true;
      for (const r of R)
        if (this.dist(this.vectors, eo, r) < e.d) {
          good = false;
          break;
        }
      if (good) R.push(e.i);
      else Wd.push(e.i);
    }
    for (let j = 0; R.length < M && j < Wd.length; j++) R.push(Wd[j]);
    return R;
  }

  /**
   * Algorithm 5, K-NN-SEARCH: the k most cosine-similar stored vectors.
   * @param {ArrayLike<number>} vector
   * @param {number} k
   * @param {number} [ef] candidate list size (default efSearch), raised to k when smaller
   * @returns {{id:any, sim:number}[]} best first
   */
  search(vector, k, ef = this.efSearch) {
    if (!this.size || k <= 0) return [];
    if (vector.length !== this.dim)
      throw new TypeError(`hnsw: expected a ${this.dim}-dimensional vector`);
    const q = new Float32Array(this.dim);
    writeNormalized(vector, q, 0);
    let ep = [this.entry];
    for (let lc = this.maxLevel; lc > 0; lc--) ep = [this.searchLayer(q, 0, ep, 1, lc)[0].i];
    const W = this.searchLayer(q, 0, ep, Math.max(ef, k), 0);
    return W.slice(0, k).map((w) => ({ id: this.ids[w.i], sim: 1 - w.d }));
  }

  toJSON() {
    return {
      format: FORMAT,
      M: this.M,
      efConstruction: this.efConstruction,
      efSearch: this.efSearch,
      rng: this.rng,
      dim: this.dim,
      entry: this.entry,
      maxLevel: this.maxLevel,
      ids: this.ids,
      links: this.links,
      // float32 bytes, base64: exact round-trip and ~4× smaller than JSON numbers
      vectors: Buffer.from(
        this.vectors.buffer,
        this.vectors.byteOffset,
        this.size * this.dim * 4,
      ).toString("base64"),
    };
  }

  /** Rebuild from toJSON() output. Throws on anything malformed — callers that persist
   *  an index treat a throw as "missing" and rebuild. */
  static fromJSON(o) {
    const bad = (why) => {
      throw new Error(`hnsw: corrupt index (${why})`);
    };
    if (!o || o.format !== FORMAT) bad("format");
    for (const k of ["M", "efConstruction", "efSearch", "rng", "dim"])
      if (!Number.isInteger(o[k]) || o[k] < 0) bad(k);
    if (o.M < 2 || !Array.isArray(o.ids) || !Array.isArray(o.links)) bad("shape");
    const n = o.ids.length;
    if (o.links.length !== n || new Set(o.ids).size !== n) bad("ids");
    const bytes = Buffer.from(String(o.vectors ?? ""), "base64");
    if (bytes.length !== n * o.dim * 4 || (n && !o.dim)) bad("vectors");
    let top = -1;
    for (const levels of o.links) {
      if (!Array.isArray(levels) || !levels.length) bad("links");
      for (const layer of levels)
        if (!Array.isArray(layer) || !layer.every((e) => Number.isInteger(e) && e >= 0 && e < n))
          bad("links");
      top = Math.max(top, levels.length - 1);
    }
    if (n ? o.entry < 0 || o.entry >= n || o.links[o.entry].length - 1 !== top : o.entry !== -1)
      bad("entry");
    if (o.maxLevel !== top) bad("maxLevel");
    const h = new HNSW({ M: o.M, efConstruction: o.efConstruction, efSearch: o.efSearch });
    h.rng = o.rng;
    h.dim = o.dim;
    h.entry = o.entry;
    h.maxLevel = o.maxLevel;
    h.ids = o.ids.slice();
    h.index = new Map(h.ids.map((id, i) => [id, i]));
    h.links = o.links.map((levels) => levels.map((layer) => layer.slice()));
    // Copied, not viewed: a decoded Buffer may sit at an unaligned offset in node's pool.
    h.vectors = new Float32Array(Math.max(16, n) * o.dim);
    new Uint8Array(h.vectors.buffer, 0, bytes.length).set(bytes);
    return h;
  }
}
