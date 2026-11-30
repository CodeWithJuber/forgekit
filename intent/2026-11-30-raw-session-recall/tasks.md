# Tasks: Raw session recall

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the fixture and the tests first and see them fail with the module absent (FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/raw_recall.test.js`
- [x] T002 Chunk sessions into overlapping windows with provenance, redaction and the input caps (FR-001, FR-002, FR-003, FR-009) — `src/raw_recall.js`
- [x] T003 Build the BM25 index and score queries through `src/retrieval.js` (FR-003, FR-004) — `src/raw_recall.js`
- [x] T004 Add the optional embedding leg, RRF fusion, the diversity guard and the result shape (FR-005, FR-006, FR-007, FR-008) — `src/raw_recall.js`
- [x] T005 Add the JSONL, plain-text and Claude Code transcript readers (FR-010) — `src/raw_recall.js`
- [x] T006 [P] Write the eval and run it on the fixture; record the numbers as they come (FR-011) — `bench/raw_recall_eval.mjs`
- [x] T007 Run the unit's checks, lint and typecheck (FR-001, FR-009) — `test/raw_recall.test.js`
- [x] T008 Test: Windows stay within the size, overlap by whole words within the overlap, cover every word, advance, never cross sessions, cut an over-long word; bad options and bad sessions throw (FR-001) — `test/raw_recall.test.js`
- [x] T009 Test: Provenance: turn ranges, times (epoch numbers to ISO), speakers, explicit turn numbers, cleaned metadata, skipped malformed turns, a `__proto__` session id (FR-002) — `test/raw_recall.test.js`
- [x] T010 Test: Caps: too many sessions, turns or characters throw; an over-long turn is cut and marked; too many chunks throw; a 1,000,000-character query finishes in under 2 s; k is clamped (FR-003) — `test/raw_recall.test.js`
- [x] T011 Test: BM25 known answer on a two-chunk corpus, computed by hand from the formula; no lexical rank without a query term (FR-004) — `test/raw_recall.test.js`
- [x] T012 Test: Lexical only: no embedding function, `envEmbedder` null without `FORGE_EMBED`, a throwing or empty embedder falls back with a warning; with an injected embedder the mode is hybrid and vectors are reused (FR-005) — `test/raw_recall.test.js`
- [x] T013 Test: Fusion: fused score equals the RRF sum of both ranks; a chunk with no shared word is found by cosine (FR-006) — `test/raw_recall.test.js`
- [x] T014 Test: The diversity guard: adjacent windows take one slot; deferred windows fill when nothing else matches (FR-007) — `test/raw_recall.test.js`
- [x] T015 Test: Result shape, empty query, determinism (FR-008) — `test/raw_recall.test.js`
- [x] T016 Test: Redaction in chunks, results, index terms and search; a hand-built chunk is masked on return; the source has no write, network or console call (FR-009) — `test/raw_recall.test.js`
- [x] T017 Test: Readers: JSONL with malformed lines, block content and prototype keys; plain text with and without speakers and times; Claude Code transcripts in a temporary folder with tool blocks, meta and compact summaries (FR-010) — `test/raw_recall.test.js`
- [x] T018 Test: The eval on the fixture: report shape, determinism, fixture integrity, the summary baseline never answers a middle-turn question (FR-011) — `test/raw_recall.test.js`

## Evidence

- 2026-11-30, T001 and again after T007: with `src/raw_recall.js` absent (moved aside),
  `node --test --import ./test/_setup.js test/raw_recall.test.js` fails: `ERR_MODULE_NOT_FOUND`
  for `src/raw_recall.js`, 0 of 1 file-level test passing. With it back: 25 of 25 pass.
- 2026-11-30, T006: `node bench/raw_recall_eval.mjs`, the first run, numbers in spec.md
  ("Areas of concern"). The fixture and questions were not edited after it.
