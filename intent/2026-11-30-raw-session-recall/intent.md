---
title: Raw session recall
source: idea
status: draft
date: 2026-11-30
---

# Raw session recall

## Problem
Every memory store in this repo keeps a transformed copy of what happened in a session: a fact
someone chose to write down (`src/recall.js`), a ledger claim (`src/ledger.js`), a project note
(`src/project_memory.js`). The raw conversation is thrown away, or left in Claude Code's
transcript folder where nothing searches it. So a detail nobody wrote down at the time (a port,
a batch size, the name of a feature flag, why an option was rejected) cannot be found again,
although it is still on disk.

A recent paper tests exactly this choice:

- Bao, Zhang, Zhang, Lou, Wen and Luo, "Is Complex Agentic Memory Always Needed? Naive RAG Is
  Stronger Than We Thought", arXiv 2610.30755, v1 submitted 22 Oct 2026
  (https://arxiv.org/abs/2610.30755, abstract and HTML read 2026-11-30). Their baseline,
  Raw-RAG, does dense retrieval plus reranking over the raw conversation history. It ranks
  first in six of seven benchmark-model settings (LoCoMo, LongMemEval, MEME and
  MemoryAgentBench) against agentic memory systems; the exception is MEME with
  DeepSeek-V4-Flash, where MemMachine leads by 1.52 points. Their evidence analysis says raw
  retrieval covers more of the evidence a question needs, and that even full access to the
  transformed memory stores falls short of the raw evidence.
- Their pipeline (Section 3): the history is serialized with message timestamps, split into
  256-token windows with 32-token overlap, the 128 closest windows by cosine are taken, and a
  cross-encoder reranks them to the top 15.

The decision recorded for this wave: apply it as a raw-recall mode.

## Proposed outcome
A new pure module, `src/raw_recall.js`:

- `chunkSessions(sessions, opts)` cuts raw session logs into fixed-size overlapping windows,
  per session, keeping who spoke and when.
- `buildIndex(chunks)` builds a BM25 index over the windows.
- `rawRecall(index, query, {k, embed})` scores each window by BM25 and, only when an embedding
  function is passed, by cosine; fuses the two rankings by reciprocal rank fusion; takes the
  top k with a guard that stops adjacent windows of one passage from filling every slot; and
  returns each hit with its scores and provenance (session, turns, time).
- Readers for the inputs: Claude Code transcripts through `src/transcripts.js`, and any other
  source given as JSONL or plain text.
- An eval, `bench/raw_recall_eval.mjs`, on a synthetic fixture written for it, comparing raw
  recall with a summarised-memory baseline (per-session summaries made deterministically from
  the first and last turn), by recall@k and MRR.

Measured by `test/raw_recall.test.js` and by the eval's printed numbers, which are reported as
they come out.

## Affected users and systems
People who want to find something said in an earlier session, and the later CLI command
(`forge recall raw`, wired by the coordinator) that will call this module. Code:
`src/raw_recall.js`, `test/raw_recall.test.js`, `bench/raw_recall_eval.mjs` and the fixture in
`test/fixtures/raw_recall/` (all new). `src/transcripts.js`, `src/retrieval.js`,
`src/secrets.js` and `src/embed.js` are used through their exports and do not change.

## Constraints
- Zero runtime dependencies; Node built-ins only.
- The module writes nothing, uploads nothing and logs nothing. It returns text to its caller
  and nowhere else. The one exception is the embedding provider the user configured with
  `FORGE_EMBED`: chunk text is sent there only when the caller passes an embedding function,
  and that text is already redacted.
- Transcripts can hold secrets: every turn is redacted with `redactSecrets` (`src/secrets.js`)
  before it is chunked, indexed or embedded, and every returned snippet is redacted again.
- Embeddings are optional and never required. Without `FORGE_EMBED` the module is lexical only.
- Input sizes are capped by named, hand-set constants; past a cap the module throws or the
  reader stops and says how much it skipped.
- No new empty `catch {}`, no new `readJson`, no new directory walker, no token estimate by
  division (`test/ratchet.test.js`); no upward import (`test/layering.test.js`).
- Only the files this unit owns change. No CLI wiring, docs or changelog here.

## Open questions
none
