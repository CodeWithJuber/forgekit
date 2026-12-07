# @codewithjuber/vector-search

Search building blocks in plain JavaScript: an HNSW index for approximate nearest neighbours by
cosine similarity, and the lexical and fusion maths a hybrid search needs (BM25, reciprocal rank
fusion, MMR) plus a Markdown-aware chunker. A library only. Node.js 22 or later, ES modules
only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is.

## What it does

- **HNSW** (`./hnsw`): Hierarchical Navigable Small World graphs (Malkov and Yashunin,
  arXiv:1603.09320). Vectors are normalized once at insert, so `sim` is the cosine itself.
  Levels come from a seeded generator whose state is saved with the index: the same seed and
  insertion order give the same graph, and an index that is saved, reloaded and extended equals
  one built in one go. `toJSON()` and `HNSW.fromJSON()` round-trip exactly; a malformed index is
  refused.
- **Retrieval maths** (`./retrieval`):
  - `bm25`, `bm25Stats`, `bm25Score`, `bm25Idf`, `bm25Tf`: Okapi BM25 (Robertson and Zaragoza
    2009), with the usual `k1 = 1.2`, `b = 0.75`;
  - `cosine`;
  - `rrf`: reciprocal rank fusion (Cormack, Clarke and Büttcher 2009), which fuses rankings, not
    scores, so BM25 and cosine never need a common scale;
  - `hybridFuse`: BM25 and cosine scores fused by RRF;
  - `mmr` and `diversify`: maximal marginal relevance (Carbonell and Goldstein 1998), to trade a
    little relevance for less redundancy;
  - `rankIndices`;
  - `chunkText`: heading, then paragraph, then sentence chunking with an overlap, where every
    chunk keeps its exact character range and its 1-based line span, so it can be cited as
    `path:start-end`.

## Install

```sh
npm install @codewithjuber/vector-search
```

## Usage

```js
import { HNSW } from "@codewithjuber/vector-search/hnsw";

const index = new HNSW({ M: 16, efConstruction: 200, efSearch: 64, seed: 1 });
index.add("doc-1", [0.1, 0.9, 0.2]);
index.add("doc-2", [0.8, 0.1, 0.3]);
index.search([0.1, 0.8, 0.3], 1); // [{ id: "doc-1", sim: 0.99… }]

const saved = JSON.stringify(index);
const again = HNSW.fromJSON(JSON.parse(saved)); // the same graph; keep adding to it
```

```js
import { bm25, chunkText, hybridFuse, rrf } from "@codewithjuber/vector-search/retrieval";

const docs = [["reset", "password"], ["delete", "account"], ["password", "rules"]];
bm25(["password"], docs); // one score per document

rrf([["a", "b", "c"], ["c", "a"]]); // [{ id: "a", score, ranks }, …] best first

chunkText("# Setup\n\nInstall it.\n\nRun it.", { maxTokens: 300, overlap: 40 });
// [{ text, start, end, lineStart, lineEnd, tokens }]
```

`add` returns `false` for an id already in the index and throws for a vector of the wrong
dimension or with a non-finite value, without changing the index.

## Network use

None. There is no I/O at all: you hand vectors and text in, and get results back. The library
does not compute embeddings; bring your own.

## Limits

- Approximate: on a seeded 5,000-vector clustered set of dimension 32 the tests require
  recall@10 of at least 0.95 with the defaults (`M = 16`, `efSearch = 64`). Your data can
  differ; raise `efSearch` (or pass `ef` to `search`) for more recall at more cost.
- Cosine similarity only. There is no deletion: build a new index to drop vectors.
- The whole index lives in memory, with float32 vectors, and saves as one JSON document.
- `chunkText` counts tokens with a fixed characters-per-token estimate (`estimateTokens`), not
  a model's tokenizer.

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json` is generated.
Please open issues and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/vector-search/blob/main/LICENSE).
