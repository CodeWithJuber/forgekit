// src/retrieval.js — the shared retrieval math: the ONE BM25 (and proof that sources and
// crawl score exactly as before), RRF, MMR, chunkText's spans, and the bench's metrics.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32 } from "../bench/bench.mjs";
import {
  buildCorpus,
  CONCEPTS,
  conceptEmbed,
  evaluate,
  KINDS,
  ndcgAt,
  recallAt,
} from "../bench/retrieval.mjs";
import { bm25Priority } from "../src/crawl.js";
import { cosine as embedCosine } from "../src/embed.js";
import {
  BM25_DEFAULTS,
  bm25,
  bm25Idf,
  bm25Score,
  bm25Stats,
  bm25Tf,
  chunkText,
  cosine,
  diversify,
  estimateTokens,
  hybridFuse,
  mmr,
  RRF_K,
  rankIndices,
  rrf,
} from "../src/retrieval.js";

// --- BM25 ----------------------------------------------------------------------------------

test("bm25: hand-computed scores on a three-document corpus", () => {
  const docs = [["a", "b"], ["a"], ["c"]];
  const [d0, d1, d2] = bm25(["a"], docs);
  const idf = Math.log(1 + (3 - 2 + 0.5) / (2 + 0.5)); // N=3, df(a)=2
  const avgdl = 4 / 3;
  assert.ok(Math.abs(d0 - idf * (2.2 / (1 + 1.2 * (0.25 + (0.75 * 2) / avgdl)))) < 1e-12);
  assert.ok(Math.abs(d1 - idf * (2.2 / (1 + 1.2 * (0.25 + (0.75 * 1) / avgdl)))) < 1e-12);
  assert.equal(d2, 0);
  assert.ok(d1 > d0, "the shorter document with the same tf scores higher");
  // A repeated query term counts once; an empty query or document scores 0.
  assert.deepEqual(bm25(["a", "a"], docs), bm25(["a"], docs));
  assert.deepEqual(bm25([], docs), [0, 0, 0]);
  assert.equal(bm25Score(["a"], [], bm25Stats(docs)), 0);
  assert.deepEqual(bm25Stats(docs, ["a"]).df, new Map([["a", 2]]));
  assert.equal(bm25Idf(10, 10) > 0, true, "idf never goes negative");
});

test("BM25 unification: sources' lexical weights are bit-for-bit the old inline formula", () => {
  const rand = mulberry32(7);
  for (let i = 0; i < 50_000; i++) {
    const docs = 1 + Math.floor(rand() * 5000);
    const freq = 1 + Math.floor(rand() * docs);
    const tf = 1 + Math.floor(rand() * 40);
    const len = 1 + Math.floor(rand() * 900);
    const avg = 0.5 + rand() * 400;
    // The pre-retrieval.js lines of sources.js searchSources, verbatim.
    const oldIdf = Math.log(1 + (docs - freq + 0.5) / (freq + 0.5));
    const oldWeight = (tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * len) / avg));
    const weight = bm25Tf(tf, len, avg, BM25_DEFAULTS.k1, BM25_DEFAULTS.b);
    assert.equal(bm25Idf(docs, freq), oldIdf);
    assert.equal(weight, oldWeight);
    assert.equal(bm25Idf(docs, freq) * weight, oldIdf * oldWeight);
  }
});

test("BM25 unification: crawl's printed priority and best-first order are unchanged", () => {
  // The pre-retrieval.js bm25Priority of src/crawl.js, verbatim. Its sum was
  // (idf·f·(k1+1))/denom; the shared scorer computes idf·(f·(k1+1)/denom), the form sources
  // always used. The two can differ in the last bit, never in what crawl shows: its result
  // prints round(priority, 4), and the frontier pops by priority.
  const legacy = (query, doc, stats, depth = 0, { k1 = 1.2, b = 0.75, decay = 0.8 } = {}) => {
    const discount = decay ** depth;
    if (!query.length) return discount;
    if (!doc.length) return 0;
    const tf = new Map();
    for (const t of doc) tf.set(t, (tf.get(t) ?? 0) + 1);
    const avgdl = stats.avgdl || doc.length;
    let score = 0;
    for (const q of new Set(query)) {
      const f = tf.get(q);
      if (!f) continue;
      const df = stats.df.get(q) ?? 0;
      const idf = Math.log(1 + (stats.N - df + 0.5) / (df + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.length) / avgdl));
    }
    return score * discount;
  };
  const round = (x) => Math.round(x * 10 ** 4) / 10 ** 4;
  const rand = mulberry32(11);
  const vocab = Array.from({ length: 30 }, (_, i) => `t${i}`);
  const draw = (n) => Array.from({ length: n }, () => vocab[Math.floor(rand() * vocab.length)]);
  for (let trial = 0; trial < 400; trial++) {
    const docs = Array.from({ length: 2 + Math.floor(rand() * 40) }, () =>
      draw(Math.floor(rand() * 25)),
    );
    const N = docs.length;
    const df = new Map();
    let total = 0;
    for (const d of docs) {
      total += d.length;
      for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
    }
    const stats = { N, avgdl: total / N, df };
    const query = draw(1 + Math.floor(rand() * 4));
    const depths = docs.map(() => Math.floor(rand() * 4));
    const before = docs.map((d, i) => legacy(query, d, stats, depths[i]));
    const after = docs.map((d, i) => bm25Priority(query, d, stats, depths[i]));
    assert.deepEqual(after.map(round), before.map(round));
    for (let i = 0; i < N; i++) {
      assert.ok(Math.abs(after[i] - before[i]) <= 4 * Number.EPSILON * Math.abs(before[i]));
      // The frontier's choice (max, first wins ties) is the same.
      for (let j = 0; j < N; j++)
        if (Math.abs(before[i] - before[j]) > 1e-12)
          assert.equal(Math.sign(after[i] - after[j]), Math.sign(before[i] - before[j]));
    }
  }
});

test("embed.js re-exports the one cosine", () => {
  assert.equal(embedCosine, cosine);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.ok(Math.abs(cosine([1, 2], [2, 4]) - 1) < 1e-12);
  assert.equal(cosine([], [1]), 0);
  assert.equal(cosine([Number.NaN, 1], [1, 1]), 0);
});

test("rankIndices: best first, index order on ties, non-finite (and with positive, ≤ 0) left out", () => {
  assert.deepEqual(rankIndices([0.2, 0.9, 0.2, null, Number.NaN, -1]), [1, 0, 2, 5]);
  assert.deepEqual(rankIndices([0, 3, 0, 1], { positive: true }), [1, 3]);
});

// --- RRF -----------------------------------------------------------------------------------

test("rrf: Σ 1/(k + rank); a document missing from a list gets nothing from it", () => {
  const fused = rrf([
    ["a", "b", "c"],
    ["b", "c", "d"],
  ]);
  assert.equal(RRF_K, 60);
  assert.deepEqual(
    fused.map((r) => r.id),
    ["b", "c", "a", "d"],
  );
  const by = Object.fromEntries(fused.map((r) => [r.id, r]));
  assert.equal(by.b.score, 1 / 62 + 1 / 61);
  assert.equal(by.c.score, 1 / 63 + 1 / 62);
  assert.equal(by.a.score, 1 / 61);
  assert.deepEqual(by.a.ranks, [1, null]);
  assert.deepEqual(by.d.ranks, [null, 3]);
  // k scales how much the head dominates.
  const k0 = rrf([["x"], ["y", "x"]], { k: 0 });
  assert.equal(k0[0].id, "x");
  assert.equal(k0[0].score, 1 + 1 / 2);
  assert.deepEqual(rrf([]), []);
  assert.throws(() => rrf([["a"]], { k: -1 }), /k must be/);
});

test("rrf ties: equal scores go to the better best rank, then to first appearance", () => {
  // Mirror images tie exactly (a + b === b + a); x is seen first.
  const mirror = rrf([
    ["x", "y"],
    ["y", "x"],
  ]);
  assert.equal(mirror[0].score, mirror[1].score);
  assert.deepEqual(
    mirror.map((r) => r.id),
    ["x", "y"],
  );
  // With k = 0: a = 1/1, c = 1/1, b = 1/2 + 1/2 — all equal; a and c hold a rank 1.
  const k0 = rrf(
    [
      ["a", "b"],
      ["c", "b"],
    ],
    { k: 0 },
  );
  assert.deepEqual(
    k0.map((r) => [r.id, r.score]),
    [
      ["a", 1],
      ["c", 1],
      ["b", 1],
    ],
  );
  // A repeated id keeps its first position and does not use up a rank.
  assert.deepEqual(
    rrf([["a", "a", "b"]]).map((r) => [r.id, r.ranks[0]]),
    [
      ["a", 1],
      ["b", 2],
    ],
  );
});

test("hybridFuse: positive BM25 scores and every finite cosine, by index", () => {
  const fused = hybridFuse([0, 2.5, 0, 1], [0.1, null, 0.9, 0.3]);
  const by = Object.fromEntries(fused.map((r) => [r.id, r.ranks]));
  assert.deepEqual(by, { 0: [null, 3], 1: [1, null], 2: [null, 1], 3: [2, 2] });
  assert.equal(fused[0].id, 3, "ranked by both beats first in only one");
});

// --- MMR -----------------------------------------------------------------------------------

test("mmr: a near-duplicate of the first pick yields to a less relevant but different one", () => {
  const vec = { a: [1, 0], dup: [0.99, 0.14], b: [0, 1] };
  const c = (id, score) => ({ id, score });
  const candidates = [c("a", 1), c("dup", 0.95), c("b", 0.6)];
  const sim = (x, y) => cosine(vec[x.id], vec[y.id]);
  const ids = (list) => list.map((x) => x.id);
  assert.deepEqual(ids(mmr(candidates, { lambda: 0.7, sim })), ["a", "b", "dup"]);
  // The shipped λ (0.9) leans on relevance: the duplicate yields only to a close rival.
  const close = [c("a", 1), c("dup", 0.95), c("b", 0.85)];
  assert.deepEqual(ids(mmr(close, { sim })), ["a", "b", "dup"]);
  assert.deepEqual(ids(mmr(candidates, { sim })), ["a", "dup", "b"], "a weak rival stays below");
  assert.deepEqual(ids(mmr(candidates, { lambda: 1, sim })), ["a", "dup", "b"], "λ=1 is relevance");
  assert.deepEqual(ids(mmr(candidates, { lambda: 0, sim, k: 2 })), ["a", "b"]);
  assert.deepEqual(mmr([], { sim }), []);
  assert.throws(() => mmr(candidates, { lambda: 2, sim }), /lambda/);
  assert.throws(() => mmr(candidates, /** @type {any} */ ({})), /sim/);
});

test("diversify: min-max normalizes fused scores before MMR", () => {
  const rows = [
    { id: 0, score: 0.0328 },
    { id: 1, score: 0.0325 },
    { id: 2, score: 0.0164 },
  ];
  const vec = [
    [1, 0],
    [1, 0.01],
    [0, 1],
  ];
  const order = diversify(rows, { sim: (a, b) => cosine(vec[a.id], vec[b.id]) });
  // Normalized: 1, 0.98, 0. Row 1 duplicates row 0 (cos ≈ 1): 0.7·0.98 − 0.3 = 0.386 > 0.
  assert.deepEqual(
    order.map((r) => r.id),
    [0, 1, 2],
  );
  const flat = diversify(
    rows.map((r) => ({ ...r, score: 1 })),
    { sim: (a, b) => cosine(vec[a.id], vec[b.id]) },
  );
  assert.deepEqual(
    flat.map((r) => r.id),
    [0, 2, 1],
    "equal scores: novelty decides after the first",
  );
});

// --- chunkText -----------------------------------------------------------------------------

/** Every chunk is an exact slice whose line span holds it, within the token cap. */
function assertSpans(text, chunks, maxTokens) {
  const lines = text.split("\n");
  for (const c of chunks) {
    assert.equal(c.text, text.slice(c.start, c.end));
    assert.equal(c.text, c.text.trim(), "no whitespace at either end");
    assert.ok(c.tokens <= maxTokens, `${c.tokens} > ${maxTokens}`);
    assert.equal(c.tokens, estimateTokens(c.text));
    const before = text.slice(0, c.start).split("\n").length;
    const last = text.slice(0, c.end - 1).split("\n").length;
    assert.equal(c.lineStart, before);
    assert.equal(c.lineEnd, last);
    const span = lines.slice(c.lineStart - 1, c.lineEnd).join("\n");
    assert.ok(span.includes(c.text));
    assert.ok(lines[c.lineStart - 1].includes(c.text.split("\n")[0]));
    assert.ok(lines[c.lineEnd - 1].includes(c.text.split("\n").at(-1)));
  }
  // Nothing is lost: every non-whitespace character is inside some chunk.
  const covered = new Array(text.length).fill(false);
  for (const c of chunks) for (let i = c.start; i < c.end; i++) covered[i] = true;
  for (let i = 0; i < text.length; i++) if (/\S/.test(text[i])) assert.ok(covered[i], `char ${i}`);
}

test("chunkText: headings open chunks, paragraphs pack whole, spans are exact lines", () => {
  const text = [
    "# Title", // 1
    "", // 2
    "Intro paragraph one.", // 3
    "", // 4
    "Intro paragraph two, still short.", // 5
    "", // 6
    "## Section", // 7
    "Body right under the heading,", // 8
    "wrapped over two lines.", // 9
    "", // 10
    "", // 11
  ].join("\n");
  const chunks = chunkText(text);
  assert.deepEqual(
    chunks.map((c) => [c.lineStart, c.lineEnd]),
    [
      [1, 5],
      [7, 9],
    ],
  );
  assert.ok(chunks[1].text.startsWith("## Section\nBody"));
  assertSpans(text, chunks, 300);
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText(" \n\n\t\n"), []);
});

test("chunkText: a paragraph too long for one chunk splits at sentences, with overlap", () => {
  const sentences = Array.from(
    { length: 12 },
    (_, i) => `Sentence ${i + 1} explains one more detail of the retry policy in plain words.`,
  );
  const text = `Preamble line.\n\n${sentences.join(" ")}\n`;
  const maxTokens = 60;
  const chunks = chunkText(text, { maxTokens, overlap: 10 });
  assert.ok(chunks.length > 3);
  assertSpans(text, chunks, maxTokens);
  // Size cuts end on a sentence; each later chunk starts inside the previous one, at a word.
  for (let i = 1; i < chunks.length; i++) {
    const [prev, cur] = [chunks[i - 1], chunks[i]];
    assert.ok(/[.]$/.test(prev.text), `chunk ${i - 1} ends on a sentence`);
    if (cur.start < prev.end) {
      assert.ok(estimateTokens(text.slice(cur.start, prev.end)) <= 10, "overlap within 10 tokens");
      assert.match(text[cur.start - 1], /\s/, "overlap starts at a word boundary");
    }
    assert.ok(cur.start > prev.start, "every chunk starts later than the one before");
  }
  assert.ok(
    chunks.some((c, i) => i && c.start < chunks[i - 1].end),
    "at least one overlap",
  );
  const flat = chunkText(text, { maxTokens, overlap: 0 });
  for (let i = 1; i < flat.length; i++) assert.ok(flat[i].start >= flat[i - 1].end);
  assertSpans(text, flat, maxTokens);
});

test("chunkText: no sentence punctuation falls back to lines, words, then raw cuts", () => {
  const code = Array.from({ length: 40 }, (_, i) => `  const value${i} = compute(${i}) + offset;`);
  const text = code.join("\r\n");
  const chunks = chunkText(text, { maxTokens: 40, overlap: 0 });
  assertSpans(text, chunks, 40); // CRLF: \r is whitespace and lines still count by \n
  assert.ok(chunks.length > 4);
  const word = "x".repeat(1000);
  const cut = chunkText(word, { maxTokens: 50, overlap: 0 });
  assert.equal(cut.map((c) => c.text).join(""), word);
  assert.ok(cut.every((c) => c.text.length <= Math.floor(50 * 3.6)));
  const heading = chunkText("# H\n\nalpha beta gamma delta", { maxTokens: 3, overlap: 1 });
  assert.equal(heading[0].text, "# H", "an overlap never reaches back into a heading");
  assert.throws(() => chunkText("x", { maxTokens: 0 }), /maxTokens/);
  assert.throws(() => chunkText("x", { maxTokens: 10, overlap: 10 }), /overlap/);
});

// --- the bench's measurement -----------------------------------------------------------------

test("bench metrics: recall@k and nDCG@k on a tiny known case", () => {
  const ranked = ["d3", "d1", "d9", "d2"];
  const relevant = ["d1", "d2"];
  assert.equal(recallAt(ranked, relevant, 2), 0.5);
  assert.equal(recallAt(ranked, relevant, 5), 1);
  // DCG = 1/log2(3) + 1/log2(5); ideal = 1 + 1/log2(3).
  const want = (1 / Math.log2(3) + 1 / Math.log2(5)) / (1 + 1 / Math.log2(3));
  assert.ok(Math.abs(ndcgAt(ranked, relevant, 10) - want) < 1e-12);
  assert.equal(ndcgAt(["d1", "d2"], relevant, 10), 1);
  assert.equal(ndcgAt(["d1", "d1", "d1"], ["d1"], 10), 1, "a repeated id counts once");
  assert.equal(recallAt(["d1", "d1"], relevant, 5), 0.5);
  assert.equal(ndcgAt(ranked, [], 10), 0);
  assert.equal(recallAt([], relevant, 5), 0);
});

test("bench corpus: seeded, labelled, and built the way its header says", () => {
  const a = buildCorpus(5);
  assert.deepEqual(buildCorpus(5), a, "same seed, same corpus");
  assert.notDeepEqual(buildCorpus(6), a);
  assert.equal(a.docs.length, 48);
  assert.equal(a.queries.length, 72);
  for (const kind of KINDS) assert.equal(a.queries.filter((q) => q.kind === kind).length, 24);
  const docWords = new Set(a.docs.flatMap((d) => d.text.toLowerCase().split(/[^a-z]+/)));
  const para = new Set(CONCEPTS.flatMap((c) => c.para));
  for (const q of a.queries.filter((x) => x.kind === "paraphrase")) {
    const relevantWords = new Set(
      q.relevant.flatMap((id) =>
        a.docs
          .find((d) => d.id === id)
          .text.toLowerCase()
          .split(/[^a-z]+/),
      ),
    );
    for (const w of q.text.split(" ").filter((x) => para.has(x)))
      assert.ok(!relevantWords.has(w), `${w} is not a word of the relevant text`);
  }
  assert.ok(docWords.has("delete") || docWords.has("deletion"));
  // Family members collide in the stand-in embedding; concept synonyms meet.
  assert.ok(
    Math.abs(cosine(conceptEmbed("ERR_CFG_4471"), conceptEmbed("ERR_CFG_7310")) - 1) < 1e-12,
  );
  assert.ok(cosine(conceptEmbed("erase member"), conceptEmbed("delete user")) > 0.99);
  // A tiny evaluate: the metrics come back for every system and group.
  const rows = evaluate(a, { terms: (s) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [] });
  assert.deepEqual(
    rows.map((r) => r.system),
    ["BM25 alone", "embeddings alone", "hybrid: RRF", "hybrid: RRF + MMR"],
  );
  for (const r of rows)
    for (const g of [...KINDS, "all"])
      assert.ok(r[g].recall5 >= 0 && r[g].recall5 <= 1 && r[g].ndcg10 >= 0 && r[g].ndcg10 <= 1);
});
