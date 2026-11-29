### Added

- **`forge sources search` is hybrid when an embedding provider is configured (`FORGE_EMBED`).** BM25 and the embedding cosine rank the same chunks, reciprocal rank fusion (Cormack et al. 2009, k = 60) fuses the two rankings, and maximal marginal relevance (Carbonell & Goldstein 1998, λ = 0.9) orders the top 64 so near-duplicate passages do not fill the budget. The result is packed into the existing token budget, at most 12 hits.
  - **Chunks:** every snapshot passage is re-split by `chunkText` (headings first, then paragraphs, then sentences; at most 300 estimated tokens, 40 of overlap).
  - **Citations:** each hybrid line reads `["source", "path:start-end", cachedAt] "text"`, and the span is the lines of exactly the text shown. For local text and code, the passage is replayed against the current file (only files that pass the same version and ignore checks as lexical hits), so trimmed blank lines and a file's final newline never shift a line number. Remote records count lines within the record, and PDF pages cite `path#page=N:start-end`.
  - **`--json`** adds `mode: "hybrid"`, `fusion` (`method`, `k`, `mmrLambda`, `chunks`, `embedded`) and, per hit, `lexicalRank`, `semanticRank` (1-based; null when that ranking lacks the chunk), `fusedScore` and `cite` / `lineStart` / `lineEnd`.
  - **Privacy:** chunk vectors are cached beside the private source state, outside the working tree.
  - **Unchanged without a provider:** with no provider, or with the new `--lexical` flag, the output is byte-identical to the previous release. `test/sources_hybrid.test.js` checks this against output recorded from the old implementation. When a provider is set but cannot embed the query, the same lexical result comes back with one warning line.
- **`forge ledger query --hybrid`** is a separate ranking mode, `rrf(eq3 lexical, eq3 embed)`. It fuses two complete Eq. 3 rankings by RRF: one uses MinHash/coverage as relevance, the other the embedding cosine. Recency, validity and scope therefore count in both. Eq. 3 is untouched, and so is the default query.
  - **Why a separate mode:** fusing relevance-only rankings would drop validity, so a contradicted claim could outrank a verified one. Writing an RRF value into `rel` would make a claim's score depend on the rest of the pool.
  - **`--json`** adds `rank` and, per result, `lexicalRank`, `semanticRank`, `lexicalScore` and `semanticScore`.
  - **Without an embedding for every claim,** it ranks exactly like the default query and says so.
- **`src/retrieval.js`: the shared, pure retrieval math.** It holds `bm25`, `rrf`, `mmr`, `chunkText` and `cosine` (which `embed.js` re-exports).
  - **One BM25:** sources' private index and crawl's frontier now both score through it. Sources' weights are bit-for-bit the old ones, checked on 50,000 seeded cases.
  - **Crawl:** its sum is now computed as idf·(tf-part) rather than (idf·tf·(k1+1))/denominator. That can move the unrounded priority by one floating-point step, but never its printed 4-decimal value or the frontier's order. This was checked on 400 seeded corpora, and the crawl tests are unchanged.
- **`node bench/retrieval.mjs`** measures recall@5 / nDCG@10 on a seeded, labelled synthetic corpus: 48 documents and 72 queries, split evenly into paraphrases BM25 cannot see, bare identifiers that a stand-in embedding conflates within their family, and both mixed. Results (seed 20261129):

  | system | paraphrase | identifier | mixed | all 72 |
  | --- | --- | --- | --- | --- |
  | BM25 alone | 0.000 / 0.000 | 1.000 / 1.000 | 1.000 / 0.962 | 0.667 / 0.654 |
  | embeddings alone | 1.000 / 0.987 | 0.604 / 0.443 | 1.000 / 1.000 | 0.868 / 0.810 |
  | RRF | 1.000 / 0.880 | 0.896 / 0.863 | 1.000 / 0.997 | 0.965 / 0.913 |
  | RRF + MMR (λ = 0.9) | 0.979 / 0.851 | 0.938 / 0.874 | 1.000 / 0.993 | 0.972 / 0.906 |
  | `sources search` end to end, hybrid | 0.979 / 0.851 | 0.958 / 0.876 | 1.000 / 0.990 | 0.979 / 0.906 |

  - **The hybrid beats both single rankings on the full set,** and did so on seeds 1–3 as well.
  - **λ was chosen by measurement.** At λ = 0.7, MMR cost recall: 0.896 against 0.965 for plain RRF, because a third of the facts have a second relevant document that restates the first. A sweep over λ ∈ {0.7, 0.8, 0.85, 0.9, 0.95, 1.0} on seeds 20261129, 1 and 2 put λ = 0.9 best overall. End to end it reached recall@5 0.97–0.99 and nDCG@10 0.91–0.93, against 0.90–0.94 and 0.88–0.90 at 0.7. It stays within about 0.01 nDCG of no diversity at all (λ = 1) and still demotes a passage that repeats one already chosen.
  - **The embedding is a deterministic stand-in, not a model,** so these numbers measure fusion on a constructed split, not a real model's quality.
