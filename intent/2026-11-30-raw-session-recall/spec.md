# Spec: Raw session recall

## Requirements

- **FR-001**: `chunkSessions(sessions, { chunkTokens, overlapTokens })` takes an array of `{ id, source?, turns: [{ speaker?, text, time?, turn? }] }` and returns chunks. Each session is chunked on its own, so no chunk holds words of two sessions. A session's turns are serialized in order, each as a header `[<time>] <speaker>:` (the `[<time>] ` part only when the turn has a time; `unknown` when it has no speaker) followed by its text, and the serialized words are cut into windows of at most `floor(chunkTokens × 3.6)` characters (the repo's token estimate, `TOKEN_CHARS` in `src/retrieval.js`) with consecutive windows sharing at most `floor(overlapTokens × 3.6)` characters of whole words. The defaults are `CHUNK_TOKENS = 256` and `CHUNK_OVERLAP_TOKENS = 32`. Every word is in at least one window, each window starts later than the one before, and a whitespace-free run longer than the window is cut into window-sized pieces. Words keep their order; a turn's first word is joined by a newline and every other word by one space. `chunkTokens` must be an integer from 1 to `MAX_CHUNK_TOKENS` (4096) and `overlapTokens` an integer from 0 to `chunkTokens − 1`, else a `RangeError`. A session that is not an object, a session id that is not a nonempty string (or a finite number) after cleaning, a duplicate session id, `turns` that is not an array, or `sessions` that is not an array is a `TypeError` naming the index.
- **FR-002**: Each chunk carries its provenance: `id` (`<session>#<seq>`), `session`, `source` (or null), `seq` (0-based within the session), `text`, `turns: { first, last }`, `time: { start, end }` (the times of its first and last turn, null when missing), `speakers` (distinct, in order), `turnMeta: [{ turn, speaker, time }]` for every turn it touches, `tokens` (the repo's estimate of `text`) and `cut` (true when a turn in it was cut by FR-003). A turn's number is its `turn` field when that is a safe integer ≥ 0, else its 1-based position among the session's kept turns. A time that is a finite number is read as epoch milliseconds and written as an ISO string; a string time is kept; anything else is null. Ids, speakers, sources and times are cleaned: control characters removed, trimmed, cut to `MAX_META_CHARS` (200). A turn that is not an object or whose `text` is not a string is skipped.
- **FR-003**: Input sizes are capped by hand-set constants. More than `MAX_SESSIONS` (10,000) sessions, more than `MAX_TURNS` (200,000) turns in all, or more than `MAX_TOTAL_CHARS` (64 × 2^20) characters of turn text in all is a `RangeError` naming the cap; a turn longer than `MAX_TURN_CHARS` (32,000) is cut to that length and its chunks are marked `cut`. `buildIndex` refuses, with a `RangeError`, more than `MAX_CHUNKS` (200,000) chunks, a chunk longer than `MAX_CHUNK_CHARS` (the length of a `MAX_CHUNK_TOKENS` window, 14,745 characters), or more than `MAX_INDEX_CHARS` (2 × `MAX_TOTAL_CHARS`) characters in all, and a chunk without a string `text` with a `TypeError`. A query is cut to `MAX_QUERY_CHARS` (2,000) characters and its first `MAX_QUERY_TERMS` (64) distinct terms; `k` defaults to `DEFAULT_K` (10), is clamped to 1..`MAX_K` (100), and is `DEFAULT_K` when not a finite number. A term longer than `MAX_TERM_CHARS` (64) characters is not indexed. In a test, a 1,000,000-character query returns in under 2 s on the fixture's index.
- **FR-004**: `buildIndex(chunks)` tokenizes each chunk's text (lower-cased runs of Unicode letters and digits, a fixed English stop-word list removed) and builds postings. `rawRecall` scores each chunk by Okapi BM25, Σ over distinct query terms q of IDF(q) · f(q,D)·(k1+1) / (f(q,D) + k1·(1 − b + b·|D|/avgdl)), with IDF(q) = ln((N − n(q) + 0.5)/(n(q) + 0.5) + 1), k1 = 1.2 and b = 0.75, through `bm25Idf` and `bm25Tf` in `src/retrieval.js` (the repo's one BM25). In a test, a two-chunk corpus gives the score computed by hand from that formula to within 1e-12, and a chunk with no query term gets no lexical rank.
- **FR-005**: The embedding score is optional. `rawRecall` uses it only when `opts.embed` is a function `(texts: string[]) => (number[] | null)[] | null`; it embeds the query once and the chunks in batches of `EMBED_BATCH` (64), keeps a chunk's vector only when it is a nonempty array of finite numbers, and scores by cosine (`src/retrieval.js`). Vectors are reused for later queries on the same index and function. A function that throws or returns no query vector, or an index with more than `MAX_EMBED_CHUNKS` (20,000) chunks, gives the lexical result and a warning. `envEmbedder({ cacheRoot })` returns such a function built from `src/embed.js` (loaded with a dynamic import) only when `FORGE_EMBED` is set, else null; without it nothing from `src/embed.js` runs. With no function passed the result's `mode` is `lexical`; with one that served the query it is `hybrid`.
- **FR-006**: The two rankings are fused by reciprocal rank fusion, score(d) = Σ_r 1/(k + r(d)) with k = 60 (`rrf` in `src/retrieval.js`). The lexical ranking holds chunks with a BM25 score above 0; the semantic ranking holds every chunk with a vector. In lexical mode the fused score is 1/(60 + lexical rank). In a test with an injected embedding function, a chunk's fused score equals 1/(60 + its lexical rank) + 1/(60 + its semantic rank), and a chunk that shares no word with the query is still returned when its cosine ranks it first.
- **FR-007**: The top k are picked in fused order with a diversity guard: a candidate from the same session as an already-picked chunk whose `seq` differs from it by at most `DIVERSITY_WINDOW` (1) is deferred. When the candidates run out before k are picked, deferred candidates fill the remaining slots in fused order. In a test, three adjacent windows of one passage that outrank everything else take one of two slots, and the other goes to the next best passage; with only that passage matching, both slots are filled.
- **FR-008**: `rawRecall(index, query, { k, embed })` returns `{ mode, k, terms, results, warnings }`. Each result is `{ rank, id, session, source, seq, turns, time, speakers, turnMeta, text, cut, scores: { bm25, cosine, fused }, ranks: { lexical, semantic } }`, with `cosine` and `semantic` null when there is no vector, `rank` 1-based. A query with no searchable term and no embedding function returns no results and a warning. The same index, query and options give a deep-equal result on every call.
- **FR-009**: The module writes no file, opens no network connection and prints nothing; its source contains no file-write, network or console call (checked by a test that reads the source). Every turn's text and speaker are redacted with `redactSecrets` (`src/secrets.js`) before chunking, so neither the index nor an embedding provider sees a secret; every returned `text` is redacted again, so a chunk built by a caller without `chunkSessions` is masked too. In a test, a GitHub-token-shaped string in a turn appears in no chunk, no result and no index term, and a search for it finds nothing.
- **FR-010**: Inputs are read by two readers that never throw on a malformed record. `parseSessionLog(text, { format, id })` reads JSONL (one object per line: `session`/`sessionId`/`session_id`, `speaker`/`role`/`author`, `text`/`content` (a string or an array of `{ type: "text", text }` blocks), `time`/`timestamp`/`ts`, `turn`) or plain text (a line `[<time>] <speaker>: <text>` or `<speaker>: <text>`, with a speaker of 1 to 32 letters, digits, spaces, `_`, `.` or `-` starting with a letter, opens a turn; any other nonblank line continues the current turn). `format` `auto` (the default) picks JSONL when the first nonblank character is `{`. It returns `{ sessions, skipped }`, where `skipped` counts lines that do not parse, are not objects, have no text, or are longer than `MAX_LINE_CHARS` (1,048,576); input longer than `MAX_TOTAL_CHARS` is a `RangeError`. Sessions are grouped by id in a `Map`, so a `__proto__` id is an ordinary session. `readClaudeSessions({ dir, project })` reads Claude Code transcripts only through `forEachTranscriptLine` (`src/transcripts.js`), keeps `user` and `assistant` entries that are not `isMeta` and not `isCompactSummary`, takes their text blocks (dropping tool calls, tool results and thinking), groups them by `sessionId` (else the file), and stops collecting at `MAX_TURNS` turns or `MAX_TOTAL_CHARS` characters, counting what it skipped.
- **FR-011**: `bench/raw_recall_eval.mjs` runs offline on `test/fixtures/raw_recall/sessions.jsonl` (six synthetic multi-turn sessions) and `questions.json` (held-out questions, each with the session, the turn or turns that answer it, and a short answer phrase found in that turn). It compares raw recall (`chunkSessions` → `buildIndex` → `rawRecall`, lexical unless `--embed` is passed and `FORGE_EMBED` is set) with a summarised-memory baseline: one summary per session made deterministically from its first and last turn, ranked by the same BM25. A retrieved item answers a question when it is from the question's session, covers one of its answer turns, and contains its answer phrase (case and spacing ignored). It reports recall@1, @3 and @5 and MRR@10, overall and split into questions a first-and-last-turn summary can answer and questions it cannot, plus the mean characters returned at k = 5, and prints the numbers as measured. A test runs it on the fixture and checks the report's shape, that it is deterministic, that each answer phrase appears in its answer turns and in no other turn of its session, and that the summary baseline answers no question whose answer is in a middle turn.

## Design

All code is in `src/raw_recall.js` (new, feature layer). It imports `src/retrieval.js` (engine:
BM25, cosine, RRF, the token estimate), `src/secrets.js` (core: `redactSecrets`),
`src/transcripts.js` (feature: `forEachTranscriptLine`, `projectSlug`) and `src/util.js` (core:
`userStateDir`), and loads `src/embed.js` only inside `envEmbedder`, with a dynamic import.

**Why the paper's numbers, and what differs.** The window size and overlap are the paper's
(Section 3: "256-token windows with 32-token overlap"), counted in the repo's estimate of 3.6
characters per token instead of a model tokenizer, so they are hand-set, not calibrated. The
paper's reranker is a cross-encoder (Cohere Rerank-v3.5 in its text-embedding-3-small LoCoMo
setting); a cross-encoder is a model, which this repo does not ship. Here "reranking" is the
fusion of a lexical and an optional dense ranking by RRF plus a structural diversity guard. The
paper uses no BM25; this module needs BM25 to work with no provider at all. So this is the
paper's idea (search the raw history, not a summary of it), not its pipeline.

**Chunking.** Per session, each kept turn becomes `[<time>] <speaker>:` and its words (split on
whitespace). A prefix sum of `word length + 1` gives any span's length in O(1). A window starts at
word s and takes words while the span stays within the window length (always at least one word).
The next window starts at the first word after s whose span to the end of the previous window is
within the overlap length; that is at least s + 1, so the windows advance. Two pointers make it
linear in the number of words.

**Index.** `buildIndex` returns a frozen `{ chunks, N, avgdl, lengths, postings }`, `postings`
being a `Map` from term to `[chunkIndex, termFrequency]` pairs. A query touches only the postings
of its own terms.

**Scoring and fusion.** BM25 per FR-004; cosine per FR-005; RRF per FR-006 (Cormack, Clarke and
Büttcher, "Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods",
SIGIR 2009, http://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf, read 2026-11-30: "k = 60 was
fixed during a pilot investigation"). BM25 per Robertson and Zaragoza, "The Probabilistic
Relevance Framework: BM25 and Beyond" (2009), as given at https://en.wikipedia.org/wiki/Okapi_BM25
(read 2026-11-30), which states k1 in [1.2, 2.0] and b = 0.75 as the usual values.

**The diversity guard.** Consecutive windows overlap by up to 32 tokens and usually cover one
passage, so a strong passage can fill every slot with near-copies. The guard defers a candidate
within `DIVERSITY_WINDOW` windows of a pick from the same session; deferred candidates come back
only if the slots are not filled otherwise. It is a rule, not MMR: no similarity is needed, and
it works the same in lexical and hybrid mode.

**The embedder.** `envEmbedder` returns `(texts) => embed(texts, { root: cacheRoot })` from
`src/embed.js`, with `cacheRoot` defaulting to `<user state dir>/raw-recall`, so the provider's
vector cache (`.forge/embed-cache.jsonl` under that root, keyed by content hashes, holding
vectors and no text) is outside any repository.

**The eval.** The summary baseline answers from the first and last turn of each session, an
extract, not a model's summary; it stands for any memory that keeps the gist and drops the
middle. The fixture is synthetic and written for this eval: six developer sessions of fourteen
turns, thirty questions, worded as a person would ask them, not copied from the turns. Which
questions the summary can answer is computed from the answer turns, not labelled by hand.

## Areas of concern

- **The summary baseline is weak by construction.** A first-and-last-turn extract cannot
  answer a question about a middle turn, so on those questions the comparison measures only
  whether raw recall finds the turn. The split in the report keeps that visible: the
  summary-answerable questions are where the two methods compete on equal terms.
- **Lexical recall needs shared words.** With no provider, a question worded differently
  from the turn is missed. The fixture's questions were written once, before the first run,
  and were not edited to raise the numbers.
- **Evidence volume.** Raw recall returns about five windows of up to 921 characters each; a
  summary is two turns. The report prints the characters returned so the gain is not free.
- **Secrets.** Redaction is pattern and entropy based (`src/secrets.js`); a secret it does not
  recognize stays in the text. The module never persists text, so a miss only reaches the
  caller (and the embedding provider the user configured).
- **Cost of embeddings.** Each new chunk costs a provider call on first use; the cap of 20,000
  chunks bounds one query's spend, and `src/embed.js` caches vectors on disk.
- **Cost of reading transcripts.** `src/transcripts.js` reads each file whole; the reader caps
  what it keeps, not what it reads.
- **Measured, 2026-11-30, lexical mode, the first and only run on the fixture** (`node
  bench/raw_recall_eval.mjs`; 6 sessions, 84 turns, 23 windows, 30 questions: 9
  summary-answerable, 21 middle-turn):

  | method | questions | R@1 | R@3 | R@5 | MRR@10 | chars@5 |
  | --- | --- | --- | --- | --- | --- | --- |
  | raw recall | all | 0.900 | 0.933 | 0.967 | 0.925 | 3879 |
  | raw recall | summary-answerable | 0.889 | 1.000 | 1.000 | 0.944 | 3967 |
  | raw recall | middle-turn | 0.905 | 0.905 | 0.952 | 0.917 | 3841 |
  | summary | all | 0.300 | 0.300 | 0.300 | 0.300 | 676 |
  | summary | summary-answerable | 1.000 | 1.000 | 1.000 | 1.000 | 631 |
  | summary | middle-turn | 0.000 | 0.000 | 0.000 | 0.000 | 695 |

  On its own ground the summary is better at k = 1 (q17: raw recall ranked the answering
  window second). Raw recall missed q25 entirely ("test with" vs "tested": no shared word, no
  stemming) and found q23 only at rank 4. It returned about 5.7 times the characters. On a
  fixture this small and this hand-written, these numbers show the mechanism works and where
  it fails; they are not evidence about real transcripts.

## Clarifications

- 2026-11-30: Q the brief asked for BM25 "written here"; the repo already has one in `src/retrieval.js`, which calls itself "the ONE implementation". → A use `bm25Idf` and `bm25Tf` from there; this module computes the corpus statistics and postings itself and cites the formula. A second BM25 would be a second thing to keep in step.
- 2026-11-30: Q redact at chunking or only on return? → A both. At chunking, so no secret reaches the index or a provider; on return, for chunks a caller built by hand.
- 2026-11-30: Q what happens past a cap? → A `chunkSessions` and `parseSessionLog` throw a `RangeError` naming the cap (a silent drop would make a search miss without saying why); `readClaudeSessions` stops collecting and reports the count it skipped, because a user's whole history may exceed a cap and a partial search is still useful.
- 2026-11-30: Q what counts as a hit in the eval? → A the item must come from the question's session, cover an answer turn and contain the answer phrase, so a window that touches the turn's header but not its words does not count.
