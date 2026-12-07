# Retrieval methods

Each method builds a new index for the history visible to one trial. The retriever receives conversation text, ordering, speakers and available dates. The evaluator keeps labels, answer strings and hazards private from the retriever. The two published-summary arms additionally receive the supplied session abstracts. All rankings use a maximum depth of 100. Methods return exact evidence text with its original turn identity. Every arm that emits transcript material uses the production redaction utility. A rank tie in a turn-level method goes to the earlier input index.

| Arm | Indexed representation | Selection |
| --- | --- | --- |
| `forgekit` | Native raw windows | Production `chunkSessions`, `buildIndex` and `rawRecall` on the default lexical path. Default chunk size is 256 estimated tokens with 32 overlap. Production diversity and redaction are active. |
| `forgekit-default-k` | Native raw windows | Secondary ablation. Calls production `rawRecall` without overriding its default depth of 10. |
| `chunk-bm25` | Same native raw windows | Secondary ablation. Ranks the same chunks directly by BM25 without the native adjacency filter. Uses production query limits, default parameters and depth 100. |
| `rolling-summary` | Up to eight extractive sentence notes per session | An online, query-independent summary retains decisions, actions, numeric details and recent information, penalizing duplicate material. BM25 retrieves notes. |
| `centroid-summary` | Up to eight extractive sentence notes per session | A query-independent generic digest selects sentences similar to the session centroid and different from previously selected sentences. BM25 retrieves notes. |
| `sliding-window` | Full visible history | Offers turns newest first and stops at the first overflow. This yields a contiguous suffix, irrespective of the query. |
| `bm25` | Full individual turns | Uses ForgeKit's lexical tokenizer, IDF, and BM25 TF with its default parameters, without the native chunk-diversity filter. |
| `lsa` | Corpus-fit latent vectors of individual turns | Cosine retrieval in a deterministic low-rank TF–IDF subspace, fitted only on the searchable history. |
| `hybrid-rrf` | Turn BM25 and LSA indexes | Combines the top 100 from each using reciprocal rank fusion with the production constant 60. |
| `minilm` | Frozen pretrained MiniLM vectors of individual turns | Exact cosine ranking over all visible turns, using unit-normalized vectors. |
| `minilm-rrf` | Turn BM25 and frozen MiniLM indexes | Reciprocal rank fusion over both top-100 lists, constant 60. |
| `forgekit-minilm` | Native windows and frozen MiniLM vectors | Production `rawRecall` with its embedding interface supplied from the same frozen model cache. A missing vector, invalid normalization or lexical-only fallback raises an error. |
| `published-summary-route` | Original session abstracts and raw turns | For datasets supplying an abstract per session, BM25 on whole abstracts selects up to three sessions. BM25 then ranks the raw turns in those sessions, retaining corpus-wide term statistics. |
| `published-summary-text` | Sentences in original session abstracts | For the same datasets, BM25 retrieves abstract sentences directly. No original turn alignments are available. Only the answer-surface endpoint applies. |

## Implementation details

Native windows can begin or end inside a turn. Native evidence parts contain exactly those visible fragments. Ranking a clipped window never restores the rest of the source turn. Any native timestamps and speaker prefixes also consume the output budget. A separate shared packer measures the final delivered text, including separators, with the study tokenizer. Word or character counts used internally by retrieval do not replace that final token count.

Both local summary builders run before receiving a query. The online builder keeps at most eight sentences. A new near-duplicate at Jaccard similarity 0.7 or higher replaces the old note. On overflow, the lowest utility note is discarded. Utility adds 2 for a decision term, 1 for an action term, 0.4 for a digit, and the note's turn position divided by the current turn position. It subtracts the greatest pairwise note similarity. The two keyword lists are fixed in the implementation. The generic digest uses bag-of-words presence vectors, their session centroid, and a greedy relevance–redundancy tradeoff of 0.7 cosine relevance minus 0.3 maximum Jaccard overlap. Retrieving individual notes lets the summaries spend their output allowance on relevant material. An eight-note capacity is a storage choice independent of the delivery cap. These extractors copy literal sentences and can omit paraphrased or low-salience decisions.

LSA uses log term frequency, smoothed IDF and unit-length rows. If there are $n$ turns and $v$ terms, the target rank is the smaller of 24, $\\lceil\\sqrt{n}\\rceil$ and $v$. Ten deterministic block power iterations on $X^T X$, reorthogonalized at every step, approximate its leading right singular subspace. Random initialization uses the fixed seed 1729. Rank-deficient columns are dropped. Documents and queries use the same IDF and projection. LSA returns only positive cosine scores. It has no external training data and cannot encode a query whose terms are all absent from the indexed history. Pretrained MiniLM separately measures transfer from an external text model. Each MiniLM arm ranks all valid document cosines, including negative values. The offline cache must cover every rendered document, native chunk and query.

The published summary router retains both abstracts and transcripts; its output token totals cover only the returned excerpts. A router win would support the value of the supplied abstracts for directing search, while its storage and generation costs would still need measurement. The direct published-summary baseline returns text rewritten before the benchmark. Chance surface matches, alternate valid answers and missing literal answers limit interpretations of that secondary measure.

## Method references

* Manning, Raghavan and Schütze, [Introduction to Information Retrieval](https://www-nlp.stanford.edu/IR-book/), describes term weighting, probabilistic retrieval, and latent semantic indexing.
* Goldstein and Carbonell, [Summarization with maximal marginal relevance](https://aclanthology.org/X98-1025/), motivates the redundancy penalty in the generic extractive summary.
* Cormack, Clarke and Büttcher, [Reciprocal rank fusion](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf), gives the rank fusion rule.
