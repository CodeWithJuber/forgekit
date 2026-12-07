// The callers of src/retrieval.js inside this repository: crawl's printed priority, embed.js's
// cosine and the retrieval bench's metrics and corpus. Kept apart from test/retrieval.test.js,
// which packages built from this repository copy and which needs nothing but src/retrieval.js.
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
import { cosine } from "../src/retrieval.js";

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
