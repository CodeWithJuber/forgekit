// Pure retrieval math shared by `sources search`, `crawl`, the ledger's fused query mode and
// bench/retrieval.mjs. Node stdlib only, no I/O, no provider: the embeddings tier (embed.js)
// hands vectors in, and this module never imports it, so ledger.js may import this module and
// still never load a provider (ADR-0005).
//
//   bm25       Okapi BM25 (Robertson & Zaragoza 2009), the ONE implementation: sources' private
//              index and crawl's best-first frontier both score through bm25Idf/bm25Tf here.
//   cosine     the embeddings tier's similarity (moved here from embed.js, which re-exports it).
//   rrf        reciprocal rank fusion (Cormack, Clarke & Büttcher 2009): fuses rankings, not
//              scores, so BM25 and cosine never need a common scale.
//   mmr        maximal marginal relevance (Carbonell & Goldstein 1998): trades a little
//              relevance for less redundancy among the picked results.
//   chunkText  heading → paragraph → sentence chunking that keeps 1-based line spans, so every
//              chunk can be cited as path:start-end.

/** BM25's usual parameters. k1 saturates term frequency, b normalizes document length. */
export const BM25_DEFAULTS = Object.freeze({ k1: 1.2, b: 0.75 });
/** Cormack et al.'s k: large enough that a rank-1 hit in one list does not swamp the rest. */
export const RRF_K = 60;
/** MMR's relevance weight: 1 is plain relevance order, 0 is pure novelty. 0.9 measured best on
 *  bench/retrieval.mjs (seeds 20261129, 1, 2): 0.7 cost 5–7 points of recall@5 end to end, while
 *  0.9 kept recall within a point of plain RRF and still demotes a near-duplicate passage. */
export const MMR_LAMBDA = 0.9;
/** The repo's token estimate (sources' budget uses the same): one token per 3.6 characters. */
export const TOKEN_CHARS = 3.6;

/** Estimated tokens of a string, as sources' budget counts them. @param {string} s */
export const estimateTokens = (s) => Math.ceil(String(s).length / TOKEN_CHARS);

/** BM25's idf, ln(1 + (N − df + 0.5)/(df + 0.5)): never negative, unlike Robertson's original.
 *  @param {number} N documents @param {number} df documents containing the term */
export function bm25Idf(N, df) {
  return Math.log(1 + (N - df + 0.5) / (df + 0.5));
}

/** BM25's saturated term frequency, f·(k1+1)/(f + k1·(1 − b + b·|d|/avgdl)).
 *  @param {number} tf @param {number} len document length @param {number} avgdl
 *  @param {number} [k1] @param {number} [b] */
export function bm25Tf(tf, len, avgdl, k1 = BM25_DEFAULTS.k1, b = BM25_DEFAULTS.b) {
  return (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / avgdl));
}

/** Corpus statistics for BM25: N, average length and document frequencies (of `terms`
 *  only, when given — a query never needs the rest).
 *  @param {string[][]} docs @param {Iterable<string>} [terms]
 *  @returns {{N:number, avgdl:number, df:Map<string, number>}} */
export function bm25Stats(docs, terms) {
  const want = terms ? new Set(terms) : null;
  const df = new Map();
  let total = 0;
  for (const doc of docs) {
    total += doc.length;
    for (const t of new Set(doc)) if (!want || want.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return { N: docs.length, avgdl: docs.length ? total / docs.length : 0, df };
}

/** BM25 of one document against corpus `stats`: Σ over distinct query terms of
 *  idf(q)·tf(q). An empty query or document scores 0; avgdl 0 falls back to |doc|.
 *  @param {string[]} query @param {string[]} doc
 *  @param {{N:number, avgdl:number, df:Map<string, number>}} stats
 *  @param {{k1?:number, b?:number}} [opts] */
export function bm25Score(query, doc, stats, { k1 = BM25_DEFAULTS.k1, b = BM25_DEFAULTS.b } = {}) {
  if (!query.length || !doc.length) return 0;
  const tf = new Map();
  for (const t of doc) tf.set(t, (tf.get(t) ?? 0) + 1);
  const avgdl = stats.avgdl || doc.length;
  let score = 0;
  for (const q of new Set(query)) {
    const f = tf.get(q);
    if (!f) continue;
    score += bm25Idf(stats.N, stats.df.get(q) ?? 0) * bm25Tf(f, doc.length, avgdl, k1, b);
  }
  return score;
}

/** BM25 scores of every doc for the query, with N, avgdl and df taken from `docs` itself.
 *  @param {string[]} query terms @param {string[][]} docs term lists
 *  @param {{k1?:number, b?:number}} [opts] @returns {number[]} aligned with docs */
export function bm25(query, docs, opts = {}) {
  const stats = bm25Stats(docs, query);
  return docs.map((doc) => bm25Score(query, doc, stats, opts));
}

/** Indices of `scores`, best first; ties keep index order. Non-finite scores are left out,
 *  and with `positive` so is every score ≤ 0 (a BM25 0 means "no query term", not rank n).
 *  @param {(number|null|undefined)[]} scores @param {{positive?:boolean}} [opts] */
export function rankIndices(scores, { positive = false } = {}) {
  const ids = [];
  for (let i = 0; i < scores.length; i++) {
    const s = scores[i];
    if (typeof s === "number" && Number.isFinite(s) && (!positive || s > 0)) ids.push(i);
  }
  return ids.sort(
    (a, b) => /** @type {number} */ (scores[b]) - /** @type {number} */ (scores[a]) || a - b,
  );
}

/** Cosine similarity in [-1,1]; zero-norm, empty or non-finite vectors → 0 (never NaN).
 *  Each vector is scaled by its largest |component| first — cosine is scale-invariant, and
 *  unscaled squares overflow to Infinity (components ≳ 1e154 gave Infinity/Infinity = NaN)
 *  or underflow to 0 (≲ 1e-162 read as a zero vector).
 *  @param {ArrayLike<number>|null|undefined} a @param {ArrayLike<number>|null|undefined} b */
export function cosine(a, b) {
  const n = Math.min(a?.length ?? 0, b?.length ?? 0);
  if (!n || !a || !b) return 0;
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

/**
 * Reciprocal rank fusion: score(d) = Σ_r 1/(k + rank_r(d)), rank 1-based. A document missing
 * from a ranking gets nothing from it (rank null), so it is never penalized below zero. A
 * repeated id inside one ranking keeps its first, best position. Order: score descending,
 * then the better best-rank, then first appearance (rankings read in order, each best first).
 * @template T
 * @param {T[][]} rankings each best first
 * @param {{k?:number}} [opts]
 * @returns {{id:T, score:number, ranks:(number|null)[]}[]}
 */
export function rrf(rankings, { k = RRF_K } = {}) {
  if (!Number.isFinite(k) || k < 0) throw new Error("rrf: k must be a finite number ≥ 0");
  /** @type {Map<T, {id:T, score:number, ranks:(number|null)[], best:number, seen:number}>} */
  const rows = new Map();
  rankings.forEach((ranking, r) => {
    let rank = 0;
    const seen = new Set();
    for (const id of ranking) {
      if (seen.has(id)) continue;
      seen.add(id);
      rank++;
      let row = rows.get(id);
      if (!row) {
        row = { id, score: 0, ranks: rankings.map(() => null), best: rank, seen: rows.size };
        rows.set(id, row);
      }
      row.ranks[r] = rank;
      row.score += 1 / (k + rank);
      if (rank < row.best) row.best = rank;
    }
  });
  return [...rows.values()]
    .sort((a, b) => b.score - a.score || a.best - b.best || a.seen - b.seen)
    .map(({ id, score, ranks }) => ({ id, score, ranks }));
}

/**
 * Maximal marginal relevance, greedily: each pick maximizes
 * λ·score(c) − (1−λ)·max_{s picked} sim(c, s). The first pick is the most relevant (nothing
 * is picked yet, so there is nothing to be redundant with). `score` must be on the scale of
 * `sim` (e.g. both in [0,1]) for λ to mean what it says. Ties go to the earlier candidate; a
 * non-finite sim counts as 0.
 * @template {{score:number}} C
 * @param {C[]} candidates
 * @param {{lambda?:number, sim:(a:C, b:C)=>number, k?:number}} opts
 * @returns {C[]} the picks, in pick order
 */
export function mmr(candidates, { lambda = MMR_LAMBDA, sim, k = candidates.length }) {
  if (!(lambda >= 0 && lambda <= 1)) throw new Error("mmr: lambda must be in [0, 1]");
  if (typeof sim !== "function") throw new Error("mmr: sim(a, b) is required");
  const n = Math.min(Math.max(0, Math.floor(k)), candidates.length);
  const redundancy = candidates.map(() => Number.NEGATIVE_INFINITY);
  const taken = candidates.map(() => false);
  /** @type {C[]} */
  const picks = [];
  while (picks.length < n) {
    let best = -1;
    let bestValue = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < candidates.length; i++) {
      if (taken[i]) continue;
      const penalty = picks.length ? redundancy[i] : 0;
      const value = lambda * candidates[i].score - (1 - lambda) * penalty;
      if (value > bestValue) {
        best = i;
        bestValue = value;
      }
    }
    taken[best] = true;
    const pick = candidates[best];
    picks.push(pick);
    for (let i = 0; i < candidates.length; i++) {
      if (taken[i]) continue;
      const s = sim(candidates[i], pick);
      const v = typeof s === "number" && Number.isFinite(s) ? s : 0;
      if (v > redundancy[i]) redundancy[i] = v;
    }
  }
  return picks;
}

/**
 * The hybrid ranking `sources search` ships and bench/retrieval.mjs measures: the lexical
 * ranking (positive scores only) and the semantic one (every finite cosine) fused by RRF.
 * Ids are the indices of the score arrays.
 * @param {number[]} lexical BM25 per chunk @param {(number|null)[]} semantic cosine per chunk
 * @param {{k?:number}} [opts]
 */
export function hybridFuse(lexical, semantic, { k = RRF_K } = {}) {
  return rrf([rankIndices(lexical, { positive: true }), rankIndices(semantic)], { k });
}

/**
 * MMR over fused rows, with each row's fused score min-max normalized to [0,1] across the
 * pool first — RRF scores sit in a band ≈0.003 wide, which a cosine penalty would swamp.
 * A pool of equal scores normalizes to all 1 (pure novelty order after the first pick).
 * @template {{score:number}} R
 * @param {R[]} rows best first
 * @param {{lambda?:number, sim:(a:R, b:R)=>number, k?:number}} opts
 * @returns {R[]}
 */
export function diversify(rows, { lambda = MMR_LAMBDA, sim, k = rows.length }) {
  if (!rows.length) return [];
  let hi = Number.NEGATIVE_INFINITY;
  let lo = Number.POSITIVE_INFINITY;
  for (const r of rows) {
    if (r.score > hi) hi = r.score;
    if (r.score < lo) lo = r.score;
  }
  const span = hi - lo;
  const scaled = rows.map((row) => ({ row, score: span > 0 ? (row.score - lo) / span : 1 }));
  return mmr(scaled, { lambda, k, sim: (a, b) => sim(a.row, b.row) }).map((s) => s.row);
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SENTENCE_END = /[.!?]+["')\]]*(?=\s)/g;

/**
 * Split text into chunks of at most `maxTokens` estimated tokens (3.6 characters each, the
 * repo's estimate). Boundaries are preferred in this order: a Markdown ATX heading always
 * starts a new chunk; blank-line paragraphs are packed whole while they fit; a paragraph that
 * does not fit alone is split into sentences, a sentence into lines, a line at word
 * boundaries, and only a single over-long word is cut mid-word. When a chunk ends because the
 * next piece does not fit (never at a heading), the next chunk starts up to `overlap` tokens
 * earlier, at a word boundary inside the previous chunk.
 *
 * Every chunk's `text` is the exact slice text.slice(start, end) — no whitespace at either
 * end — and lineStart/lineEnd are the 1-based lines of its first and last character, so
 * `path:lineStart-lineEnd` cites exactly the lines the chunk came from.
 * @param {string} text
 * @param {{maxTokens?:number, overlap?:number}} [opts]
 * @returns {{text:string, start:number, end:number, lineStart:number, lineEnd:number, tokens:number}[]}
 */
export function chunkText(text, { maxTokens = 300, overlap = 40 } = {}) {
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1)
    throw new Error("chunkText: maxTokens must be a positive integer");
  if (!Number.isSafeInteger(overlap) || overlap < 0 || overlap >= maxTokens)
    throw new Error("chunkText: overlap must be an integer from 0 to maxTokens − 1");
  const src = String(text ?? "");
  // A span of at most maxChars characters estimates to at most maxTokens tokens.
  const maxChars = Math.max(1, Math.floor(maxTokens * TOKEN_CHARS));
  const overlapChars = Math.floor(overlap * TOKEN_CHARS);
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const isSpace = (i) => /\s/.test(src[i]);
  // Trim [s, e) to its non-whitespace core; null when nothing is left.
  const core = (s, e) => {
    let a = s;
    let b = e;
    while (a < b && isSpace(a)) a++;
    while (b > a && isSpace(b - 1)) b--;
    return a < b ? [a, b] : null;
  };

  // 1. Blocks: headings alone, paragraphs = runs of non-blank lines.
  /** @type {{start:number, end:number, heading:boolean}[]} */
  const blocks = [];
  let para = null;
  for (let l = 0; l < lineStarts.length; l++) {
    const ls = lineStarts[l];
    const le = l + 1 < lineStarts.length ? lineStarts[l + 1] - 1 : src.length;
    const line = src.slice(ls, le);
    if (!/\S/.test(line)) {
      if (para) blocks.push(para);
      para = null;
    } else if (HEADING.test(line.replace(/\r$/, ""))) {
      if (para) blocks.push(para);
      para = null;
      const c = core(ls, le);
      if (c) blocks.push({ start: c[0], end: c[1], heading: true });
    } else if (para) para.end = le;
    else para = { start: ls, end: le, heading: false };
  }
  if (para) blocks.push(para);

  // 2. Units no longer than maxChars, cut at the coarsest boundary that suffices.
  /** @type {{start:number, end:number, heading:boolean}[]} */
  const units = [];
  const words = (s, e) => {
    const out = [];
    let i = s;
    while (i < e) {
      while (i < e && isSpace(i)) i++;
      if (i >= e) break;
      let j = i;
      while (j < e && !isSpace(j)) j++;
      out.push([i, j]);
      i = j;
    }
    return out;
  };
  const emit = (s, e, heading) => {
    const c = core(s, e);
    if (!c) return;
    const [a, b] = c;
    if (b - a <= maxChars) return units.push({ start: a, end: b, heading });
    // Too long: sentences, then lines, then word windows, then raw cuts.
    const sentences = [];
    let from = a;
    SENTENCE_END.lastIndex = a;
    for (let m = SENTENCE_END.exec(src); m && m.index < b; m = SENTENCE_END.exec(src)) {
      const to = m.index + m[0].length;
      if (to >= b) break;
      sentences.push([from, to]);
      from = to;
    }
    sentences.push([from, b]);
    for (const [ss, se] of sentences) {
      const sc = core(ss, se);
      if (!sc) continue;
      if (sc[1] - sc[0] <= maxChars) {
        units.push({ start: sc[0], end: sc[1], heading });
        continue;
      }
      let ls = sc[0];
      for (let i = sc[0]; i <= sc[1]; i++) {
        if (i < sc[1] && src[i] !== "\n") continue;
        const lc = core(ls, i);
        ls = i + 1;
        if (!lc) continue;
        if (lc[1] - lc[0] <= maxChars) {
          units.push({ start: lc[0], end: lc[1], heading });
          continue;
        }
        let win = null;
        for (const [ws, we] of words(lc[0], lc[1])) {
          if (we - ws > maxChars) {
            if (win) units.push({ start: win[0], end: win[1], heading });
            win = null;
            for (let c = ws; c < we; c += maxChars)
              units.push({ start: c, end: Math.min(we, c + maxChars), heading });
          } else if (win && we - win[0] <= maxChars) win[1] = we;
          else {
            if (win) units.push({ start: win[0], end: win[1], heading });
            win = [ws, we];
          }
        }
        if (win) units.push({ start: win[0], end: win[1], heading });
      }
    }
  };
  for (const b of blocks) emit(b.start, b.end, b.heading);

  // 3. Pack units greedily; a heading always opens a chunk, a size cut carries an overlap.
  // `floor`: an overlap may start no earlier — past a chunk's opening heading, and past its
  // first character, so each chunk starts later than the one before.
  /** @type {{start:number, end:number, floor:number}[]} */
  const spans = [];
  let cur = null;
  const open = (u) => ({ start: u.start, end: u.end, floor: u.heading ? u.end : u.start + 1 });
  for (const u of units) {
    if (!cur) cur = open(u);
    else if (u.heading) {
      spans.push(cur);
      cur = open(u);
    } else if (u.end - cur.start <= maxChars) cur.end = u.end;
    else {
      spans.push(cur);
      let start = u.start;
      if (overlapChars > 0) {
        // The earliest word start inside the previous chunk, no further back than
        // overlapChars from its end, from which the new unit still fits.
        for (const [ws] of words(Math.max(cur.floor, cur.end - overlapChars), cur.end)) {
          if (isSpace(ws - 1) && u.end - ws <= maxChars) {
            start = ws;
            break;
          }
        }
      }
      cur = { start, end: u.end, floor: start + 1 };
    }
  }
  if (cur) spans.push(cur);
  return spans.map(({ start, end }) => {
    const slice = src.slice(start, end);
    return {
      text: slice,
      start,
      end,
      lineStart: lineOf(start),
      lineEnd: lineOf(end - 1),
      tokens: estimateTokens(slice),
    };
  });
}
