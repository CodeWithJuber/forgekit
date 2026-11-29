### Added

- **`src/hnsw.js`: a pure-JS HNSW index (Malkov & Yashunin), measured and not yet wired into retrieval.**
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
- **Why it is not wired into `ledger query` or `reuse query`:**
  - **No real pool is big enough.** The gain starts near 5,000 embedded candidates, but the 4 MB embed cache holds about 520 vectors at d=384 (196 at d=1024).
  - **Building the index is slow.** The first query past the threshold would take 12–31 s at 5k candidates, and 270–636 s at 50k.
  - **One-shot queries get slower.** A CLI query that must load the index file pays more than the cosines it saves at every measured size: 29 ms against 10.5 ms at 5k/384.

  Wiring it in becomes worthwhile once a long-running process, such as the MCP server, holds a pool that large.
