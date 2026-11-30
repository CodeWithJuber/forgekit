# Plan: Raw session recall

## Files that change

- `src/raw_recall.js` — new: `chunkSessions`, `buildIndex`, `rawRecall`, `envEmbedder`, `parseSessionLog`, `readClaudeSessions`, `terms`, and the hand-set constants.
- `test/raw_recall.test.js` — new: chunking boundaries, provenance, caps, BM25 known answer, fusion, the diversity guard, redaction, lexical-only operation, the readers, and the eval on the fixture.
- `bench/raw_recall_eval.mjs` — new: the eval (raw recall against a first-and-last-turn summary baseline, recall@k and MRR), importable by the test and runnable on its own.
- `test/fixtures/raw_recall/sessions.jsonl` — new: six synthetic developer sessions.
- `test/fixtures/raw_recall/questions.json` — new: thirty held-out questions with their answer turns and phrases.

## Order of the work

1. Write the fixture and the tests first and see them fail with the module absent (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/raw_recall.test.js`
2. Chunk sessions into overlapping windows with provenance, redaction and the input caps (FR-001, FR-002, FR-003, FR-009) — `src/raw_recall.js`
3. Build the BM25 index and score queries through `src/retrieval.js` (FR-003, FR-004) — `src/raw_recall.js`
4. Add the optional embedding leg, RRF fusion, the diversity guard and the result shape (FR-005, FR-006, FR-007, FR-008) — `src/raw_recall.js`
5. Add the JSONL, plain-text and Claude Code transcript readers (FR-010) — `src/raw_recall.js`
6. Write the eval and run it on the fixture; record the numbers as they come (FR-011) — `bench/raw_recall_eval.mjs`
7. Run the unit's checks, lint and typecheck (FR-001, FR-009) — `test/raw_recall.test.js`

## Tests that prove it

- Windows stay within the size, overlap by whole words within the overlap, cover every word, advance, never cross sessions, cut an over-long word; bad options and bad sessions throw (FR-001) — `test/raw_recall.test.js`
- Provenance: turn ranges, times (epoch numbers to ISO), speakers, explicit turn numbers, cleaned metadata, skipped malformed turns, a `__proto__` session id (FR-002) — `test/raw_recall.test.js`
- Caps: too many sessions, turns or characters throw; an over-long turn is cut and marked; too many chunks throw; a 1,000,000-character query finishes in under 2 s; k is clamped (FR-003) — `test/raw_recall.test.js`
- BM25 known answer on a two-chunk corpus, computed by hand from the formula; no lexical rank without a query term (FR-004) — `test/raw_recall.test.js`
- Lexical only: no embedding function, `envEmbedder` null without `FORGE_EMBED`, a throwing or empty embedder falls back with a warning; with an injected embedder the mode is hybrid and vectors are reused (FR-005) — `test/raw_recall.test.js`
- Fusion: fused score equals the RRF sum of both ranks; a chunk with no shared word is found by cosine (FR-006) — `test/raw_recall.test.js`
- The diversity guard: adjacent windows take one slot; deferred windows fill when nothing else matches (FR-007) — `test/raw_recall.test.js`
- Result shape, empty query, determinism (FR-008) — `test/raw_recall.test.js`
- Redaction in chunks, results, index terms and search; a hand-built chunk is masked on return; the source has no write, network or console call (FR-009) — `test/raw_recall.test.js`
- Readers: JSONL with malformed lines, block content and prototype keys; plain text with and without speakers and times; Claude Code transcripts in a temporary folder with tool blocks, meta and compact summaries (FR-010) — `test/raw_recall.test.js`
- The eval on the fixture: report shape, determinism, fixture integrity, the summary baseline never answers a middle-turn question (FR-011) — `test/raw_recall.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses Node built-ins and repo modules only, `package.json` does not change, and the embedding tier stays the opt-in `FORGE_EMBED` provider of ADR-0005, loaded by dynamic import only when set.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; lexical recall is pure JS and works with no provider.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/raw_recall.test.js` imports `src/raw_recall.js` and `bench/raw_recall_eval.mjs`, which do not exist before this change; the run with the module moved aside is recorded in tasks.md.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool is added here (`FORGE_EMBED` already exists); the `forge recall raw` command and its docs come with the coordinator's wiring.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no brand text; the eval prints none either.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module reads only session logs, redacts secret-shaped strings before indexing and on return, and stores nothing; the embedding key is handled by `src/embed.js` as before.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the window size and overlap (from the paper, counted in the repo's token estimate), the diversity window, the batch size, the stop words and every cap are labelled hand-set in the code and listed in the spec; k1, b and the RRF k are the cited published defaults.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned and no existing retrieval path changes; the eval measures the new mode against a summary baseline on held-out questions and reports the result as measured.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module, its test, one eval and its fixture.
