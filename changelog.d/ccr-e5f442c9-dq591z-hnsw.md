### Added

- **`src/hnsw.js`: a pure-JS HNSW index (Malkov & Yashunin), measured before it was wired into retrieval** (see the int8 embed cache entry for the wiring).
  - **Parameters:** M=16, efConstruction=200, efSearch=max(64, k), the Algorithm 4 neighbour heuristic with keepPrunedConnections, and levels drawn from a seeded PRNG.
  - **Deterministic:** the same seed builds the same index, and `toJSON()`/`fromJSON()` round-trip byte-identically. Incremental `add` gives the same graph as a bulk build.
  - **Tested** in `test/hnsw.test.js`: exact answers on tiny sets, recall@10 ≥ 0.95 on a seeded 5k clustered set, determinism and persistence.
- **`node bench/hnsw.mjs`** measures build time, query time and recall against an exhaustive cosine pass. On synthetic clustered vectors (200 queries, 4-core 2.1 GHz Xeon), a top-10 query on an index kept in memory was:

  | candidates | speedup at d=384 | speedup at d=1024 |
  | --- | --- | --- |
  | 1k | 1.1× | 1.7× |
  | 5k | 6.0× | 5.5× |
  | 20k | 23× | 21× |
  | 50k | 23× | 41× |

  Recall@10 was 1.000 throughout, except 0.995 at 50k with d=1024.
- **What these measurements set for the wiring:**
  - **The gain starts near 5,000 embedded candidates,** which the old 4 MB float cache could not hold (about 520 vectors at d=384, 196 at d=1024). The int8 cache fixes that.
  - **Building the index is slow:** 12–31 s at 5k candidates, and 270–636 s at 50k. So only a long-lived process, or one run with `FORGE_EMBED_ANN=1`, builds it, in bounded slices.
  - **One-shot queries do not get faster.** A CLI query that must load the index file pays more than the cosines it saves at every measured size: 29 ms against 10.5 ms at 5k/384.
