// Raw session recall: search the raw conversation history instead of a summary of it.
//
// Why: Bao, Zhang, Zhang, Lou, Wen & Luo, "Is Complex Agentic Memory Always Needed? Naive RAG Is
// Stronger Than We Thought", arXiv 2610.30755 v1, 22 Oct 2026 (https://arxiv.org/abs/2610.30755,
// read 2026-11-30). Their Raw-RAG baseline (dense retrieval + reranking over the raw history)
// ranks first in six of seven benchmark-model settings against agentic memory systems, and
// their evidence analysis finds raw retrieval covers more of the needed evidence than the
// transformed memory stores do.
//
// What is taken from the paper and what is not:
//   - Windows: the paper splits the serialized history (with message timestamps) into 256-token
//     windows with 32-token overlap (§3). Here the same numbers, counted in the repo's token
//     estimate (TOKEN_CHARS characters per token, src/retrieval.js), not a model tokenizer.
//   - Scoring: the paper is dense-only (cosine, top 128) and reranks with a cross-encoder to the
//     top 15. This repo ships no model, so: Okapi BM25 always, cosine only when the caller
//     passes an embedding function (FORGE_EMBED, via envEmbedder), the two rankings fused by
//     reciprocal rank fusion, then a diversity guard. No cross-encoder.
//
// Pure: no file is written, nothing is sent, nothing is printed. Text goes back to the caller
// only, and to an embedding function only when the caller passes one. Every turn is redacted
// (src/secrets.js) before it is chunked, so neither the index nor a provider sees a secret,
// and every returned snippet is redacted again. Claude Code transcripts are read only through
// src/transcripts.js; any other source comes in as JSONL or plain text (parseSessionLog).
import { join } from "node:path";
import {
  BM25_DEFAULTS,
  bm25Idf,
  bm25Tf,
  cosine,
  estimateTokens,
  RRF_K,
  rankIndices,
  rrf,
  TOKEN_CHARS,
} from "./retrieval.js";
import { redactSecrets } from "./secrets.js";
import { claudeProjectsDir, forEachTranscriptLine, projectSlug } from "./transcripts.js";
import { userStateDir } from "./util.js";

// ── hand-set constants ──────────────────────────────────────────────────────

/** Window size in estimated tokens. Hand-set to the paper's 256 (arXiv 2610.30755 §3), not
 *  calibrated here; the estimate is TOKEN_CHARS characters per token, so 921 characters. */
export const CHUNK_TOKENS = 256;
/** Overlap between consecutive windows in estimated tokens. Hand-set to the paper's 32 (§3). */
export const CHUNK_OVERLAP_TOKENS = 32;
/** Largest window a caller may ask for. Hand-set: bounds one chunk's text (and so the work
 *  per chunk) at about 14,700 characters. */
export const MAX_CHUNK_TOKENS = 4096;
/** The longest chunk text buildIndex accepts, the size of a MAX_CHUNK_TOKENS window. */
export const MAX_CHUNK_CHARS = Math.floor(MAX_CHUNK_TOKENS * TOKEN_CHARS);
/** Results returned when the caller names no k. Hand-set. */
export const DEFAULT_K = 10;
/** Most results one query returns. Hand-set. */
export const MAX_K = 100;
/** Windows of one session whose seq differs from a picked one by at most this are deferred.
 *  Hand-set: 1 is the neighbour that shares the overlap with a pick. */
export const DIVERSITY_WINDOW = 1;
/** Texts per call to the embedding function. Hand-set (sources.js batches the same way). */
export const EMBED_BATCH = 64;
/** Above this many chunks the embedding leg is skipped, to bound one query's provider spend.
 *  Hand-set. */
export const MAX_EMBED_CHUNKS = 20_000;
/** Input caps. Hand-set to bound memory and time; past them the functions throw. */
export const MAX_SESSIONS = 10_000;
export const MAX_TURNS = 200_000;
/** A longer turn is cut to this many characters and its chunks are marked `cut`. Hand-set. */
export const MAX_TURN_CHARS = 32_000;
export const MAX_TOTAL_CHARS = 64 * 2 ** 20;
/** buildIndex refuses more chunks, or more text, than these. Hand-set (about the windows that
 *  MAX_TOTAL_CHARS of turns make, with room for the overlap). */
export const MAX_CHUNKS = 200_000;
export const MAX_INDEX_CHARS = 2 * MAX_TOTAL_CHARS;
/** parseSessionLog skips a longer line. Hand-set. */
export const MAX_LINE_CHARS = 2 ** 20;
/** A query is cut to this many characters and its first MAX_QUERY_TERMS distinct terms. */
export const MAX_QUERY_CHARS = 2_000;
export const MAX_QUERY_TERMS = 64;
/** A longer letter-and-digit run is not a term (a hash or a blob, not a word). Hand-set. */
export const MAX_TERM_CHARS = 64;
/** Ids, speakers, sources and times are cut to this many characters. Hand-set. */
export const MAX_META_CHARS = 200;
/** English function words dropped from terms. Hand-set, a small list: question words would
 *  otherwise match every turn that asks something. */
export const STOP_WORDS = new Set(
  "a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our so that the their them then there these they this to was we were what when where which who why will with would you your".split(
    " ",
  ),
);

const CONTROL = /\p{Cc}/gu;
const TERM = /[\p{L}\p{N}]+/gu;
const MAX_EPOCH_MS = 8.64e15; // the largest time a Date holds

// ── small helpers ───────────────────────────────────────────────────────────

/** A metadata string with control characters removed, trimmed and cut; null when empty or
 *  not a string (a finite number becomes its decimal text). @param {unknown} v */
function cleanMeta(v) {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : v;
  if (typeof s !== "string") return null;
  const out = s
    .slice(0, MAX_META_CHARS * 4)
    .replace(CONTROL, "")
    .trim()
    .slice(0, MAX_META_CHARS);
  return out || null;
}

/** A turn's time: an epoch-milliseconds number as ISO text, a string as cleaned text, else
 *  null. @param {unknown} v @returns {string|null} */
function timeOf(v) {
  if (typeof v === "number")
    return Number.isFinite(v) && Math.abs(v) <= MAX_EPOCH_MS ? new Date(v).toISOString() : null;
  const s = cleanMeta(v);
  return s === null ? null : redactSecrets(s);
}

/** k as an integer in 1..MAX_K; anything not finite is DEFAULT_K. @param {unknown} k */
function clampK(k) {
  const n = Number(k);
  if (!Number.isFinite(n)) return DEFAULT_K;
  return Math.min(MAX_K, Math.max(1, Math.floor(n)));
}

/** Own property only, so a parsed `__proto__` key or an inherited name is never read.
 *  @param {object} o @param {string} key */
const own = (o, key) => (Object.hasOwn(o, key) ? /** @type {any} */ (o)[key] : undefined);

/** The text of a message: a string, or the `text` of its `{type: "text"}` blocks joined by
 *  newlines; null when there is none. @param {unknown} content */
function contentText(content) {
  if (typeof content === "string") return content.trim() ? content : null;
  if (!Array.isArray(content)) return null;
  const parts = [];
  for (const b of content)
    if (b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text)
      parts.push(b.text);
  const text = parts.join("\n");
  return text.trim() ? text : null;
}

/**
 * Terms for BM25: lower-cased runs of Unicode letters and digits, without STOP_WORDS and
 * without runs longer than MAX_TERM_CHARS. No stemming.
 * @param {string} text
 * @returns {string[]}
 */
export function terms(text) {
  const out = [];
  for (const m of String(text).toLowerCase().matchAll(TERM)) {
    const t = m[0];
    if (t.length <= MAX_TERM_CHARS && !STOP_WORDS.has(t)) out.push(t);
  }
  return out;
}

// ── chunking ────────────────────────────────────────────────────────────────

/**
 * @typedef {{speaker?: unknown, text: string, time?: unknown, turn?: unknown}} Turn
 * @typedef {{id: unknown, source?: unknown, turns: any[]}} Session turns may hold anything;
 *   a turn that is not an object with a string `text` is skipped
 * @typedef {{turn: number, speaker: string|null, time: string|null}} TurnMeta
 * @typedef {{id: string, session: string, source: string|null, seq: number, text: string,
 *   turns: {first: number, last: number}, time: {start: string|null, end: string|null},
 *   speakers: string[], turnMeta: TurnMeta[], tokens: number, cut: boolean}} Chunk
 */

/** Whitespace-separated words of s, each longer than max cut into max-sized pieces. */
function splitWords(s, max) {
  const out = [];
  for (const m of s.matchAll(/\S+/g)) {
    const w = m[0];
    if (w.length <= max) out.push(w);
    else for (let i = 0; i < w.length; i += max) out.push(w.slice(i, i + max));
  }
  return out;
}

/**
 * Cut raw session logs into fixed-size overlapping windows, one session at a time, keeping
 * who spoke and when. Each kept turn is serialized as `[<time>] <speaker>:` and its text
 * (redacted first); a window holds at most floor(chunkTokens × TOKEN_CHARS) characters of whole
 * words, and the next window starts at the earliest word that keeps the shared tail within
 * floor(overlapTokens × TOKEN_CHARS) characters and still lets the next word in. A turn's first
 * word is joined by a newline, every other word by one space.
 * @param {Session[]} sessions
 * @param {{chunkTokens?: number, overlapTokens?: number}} [opts]
 * @returns {Chunk[]}
 */
export function chunkSessions(
  sessions,
  { chunkTokens = CHUNK_TOKENS, overlapTokens = CHUNK_OVERLAP_TOKENS } = {},
) {
  if (!Array.isArray(sessions)) throw new TypeError("chunkSessions: sessions must be an array");
  if (!Number.isSafeInteger(chunkTokens) || chunkTokens < 1 || chunkTokens > MAX_CHUNK_TOKENS)
    throw new RangeError(
      `chunkSessions: chunkTokens must be an integer from 1 to ${MAX_CHUNK_TOKENS}`,
    );
  if (!Number.isSafeInteger(overlapTokens) || overlapTokens < 0 || overlapTokens >= chunkTokens)
    throw new RangeError(
      "chunkSessions: overlapTokens must be an integer from 0 to chunkTokens − 1",
    );
  if (sessions.length > MAX_SESSIONS)
    throw new RangeError(`chunkSessions: more than MAX_SESSIONS (${MAX_SESSIONS}) sessions`);

  // Validate and count everything before any real work, so a cap fails fast.
  const ids = new Set();
  let turnCount = 0;
  let chars = 0;
  const prepared = sessions.map((s, i) => {
    if (!s || typeof s !== "object")
      throw new TypeError(`chunkSessions: sessions[${i}] is not an object`);
    const id = cleanMeta(s.id);
    if (!id) throw new TypeError(`chunkSessions: sessions[${i}].id must be a nonempty string`);
    if (ids.has(id))
      throw new TypeError(`chunkSessions: duplicate session id ${JSON.stringify(id)}`);
    ids.add(id);
    if (!Array.isArray(s.turns))
      throw new TypeError(`chunkSessions: sessions[${i}].turns must be an array`);
    turnCount += s.turns.length;
    if (turnCount > MAX_TURNS)
      throw new RangeError(`chunkSessions: more than MAX_TURNS (${MAX_TURNS}) turns`);
    for (const t of s.turns)
      if (t && typeof t === "object" && typeof t.text === "string")
        chars += Math.min(t.text.length, MAX_TURN_CHARS);
    if (chars > MAX_TOTAL_CHARS)
      throw new RangeError(
        `chunkSessions: more than MAX_TOTAL_CHARS (${MAX_TOTAL_CHARS}) characters`,
      );
    return { id, source: cleanMeta(s.source), turns: s.turns };
  });

  const maxChars = Math.floor(chunkTokens * TOKEN_CHARS);
  const overlapChars = Math.floor(overlapTokens * TOKEN_CHARS);
  /** @type {Chunk[]} */
  const chunks = [];
  for (const s of prepared)
    for (const c of sessionWindows(s, maxChars, overlapChars)) chunks.push(c);
  return chunks;
}

/** The windows of one prepared session. */
function sessionWindows(session, maxChars, overlapChars) {
  /** @type {string[]} */
  const words = [];
  /** @type {number[]} */
  const turnOf = []; // index into meta for each word
  /** @type {boolean[]} */
  const opens = []; // the word is the first of its turn
  /** @type {(TurnMeta & {cut: boolean})[]} */
  const meta = [];
  let pos = 0;
  for (const t of session.turns) {
    if (!t || typeof t !== "object" || typeof t.text !== "string") continue;
    pos++;
    const cut = t.text.length > MAX_TURN_CHARS;
    const text = redactSecrets(cut ? t.text.slice(0, MAX_TURN_CHARS) : t.text);
    const who = cleanMeta(t.speaker);
    const speaker = who === null ? null : redactSecrets(who);
    const time = timeOf(t.time);
    const turn = Number.isSafeInteger(t.turn) && t.turn >= 0 ? t.turn : pos;
    const m = meta.length;
    meta.push({ turn, speaker, time, cut });
    const header = `${time ? `[${time}] ` : ""}${speaker ?? "unknown"}:`;
    let first = true;
    for (const w of splitWords(`${header} ${text}`, maxChars)) {
      words.push(w);
      turnOf.push(m);
      opens.push(first);
      first = false;
    }
  }
  const n = words.length;
  if (!n) return [];
  // pre[i] = characters of words[0..i) each followed by one separator, so the joined length
  // of words[a..b) is pre[b] − pre[a] − 1.
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + words[i].length + 1;
  const span = (a, b) => pre[b] - pre[a] - 1;

  /** @type {Chunk[]} */
  const out = [];
  let s = 0;
  let e = 0;
  while (s < n) {
    e = Math.max(e, s + 1);
    while (e < n && span(s, e + 1) <= maxChars) e++;
    out.push(makeChunk(session, out.length, words, turnOf, opens, meta, s, e));
    if (e >= n) break;
    // The earliest later word whose tail to e fits the overlap and still lets word e in;
    // at worst e itself (no overlap). Both pointers only move forward: linear in n.
    let next = s + 1;
    while (next < e && (span(next, e) > overlapChars || span(next, e + 1) > maxChars)) next++;
    s = next;
  }
  return out;
}

function makeChunk(session, seq, words, turnOf, opens, meta, s, e) {
  const parts = [];
  /** @type {number[]} */
  const touched = [];
  for (let i = s; i < e; i++) {
    parts.push(i === s ? words[i] : `${opens[i] ? "\n" : " "}${words[i]}`);
    if (touched.at(-1) !== turnOf[i]) touched.push(turnOf[i]);
  }
  const text = parts.join("");
  const turnMeta = touched.map((m) => ({
    turn: meta[m].turn,
    speaker: meta[m].speaker,
    time: meta[m].time,
  }));
  const speakers = [];
  for (const t of turnMeta)
    if (t.speaker !== null && !speakers.includes(t.speaker)) speakers.push(t.speaker);
  const first = turnMeta[0];
  const last = turnMeta[turnMeta.length - 1];
  return {
    id: `${session.id}#${seq}`,
    session: session.id,
    source: session.source,
    seq,
    text,
    turns: { first: first.turn, last: last.turn },
    time: { start: first.time, end: last.time },
    speakers,
    turnMeta,
    tokens: estimateTokens(text),
    cut: touched.some((m) => meta[m].cut),
  };
}

// ── index and query ─────────────────────────────────────────────────────────

/**
 * @typedef {{chunks: readonly any[], N: number, avgdl: number, lengths: Uint32Array,
 *   postings: Map<string, number[]>}} RawIndex
 */

/**
 * A BM25 index over chunks: per term, flat [chunkIndex, termFrequency, …] pairs, plus each
 * chunk's length in terms and the average. Chunks need only a `text` string; the provenance
 * fields chunkSessions adds are carried through to results when present.
 * @param {readonly any[]} chunks
 * @returns {Readonly<RawIndex>}
 */
export function buildIndex(chunks) {
  if (!Array.isArray(chunks)) throw new TypeError("buildIndex: chunks must be an array");
  if (chunks.length > MAX_CHUNKS)
    throw new RangeError(`buildIndex: more than MAX_CHUNKS (${MAX_CHUNKS}) chunks`);
  const postings = new Map();
  const lengths = new Uint32Array(chunks.length);
  let total = 0;
  let chars = 0;
  chunks.forEach((c, i) => {
    if (!c || typeof c !== "object" || typeof c.text !== "string")
      throw new TypeError(`buildIndex: chunks[${i}].text must be a string`);
    if (c.text.length > MAX_CHUNK_CHARS)
      throw new RangeError(
        `buildIndex: chunks[${i}] is longer than MAX_CHUNK_CHARS (${MAX_CHUNK_CHARS})`,
      );
    chars += c.text.length;
    if (chars > MAX_INDEX_CHARS)
      throw new RangeError(`buildIndex: more than MAX_INDEX_CHARS (${MAX_INDEX_CHARS}) characters`);
    const ts = terms(c.text);
    const tf = new Map();
    for (const t of ts) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [t, f] of tf) {
      let list = postings.get(t);
      if (!list) postings.set(t, (list = []));
      list.push(i, f);
    }
    lengths[i] = ts.length;
    total += ts.length;
  });
  const N = chunks.length;
  return Object.freeze({
    chunks: Object.freeze(chunks.slice()),
    N,
    avgdl: N ? total / N : 0,
    lengths,
    postings,
  });
}

/** Chunk vectors per index and embedding function, so a long-lived caller embeds each chunk
 *  once. Held weakly: dropping the index drops its vectors. */
const vectorMemo = new WeakMap();

const isVector = (v) =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** Call the embedding function; a throw or a non-array is null. */
function callEmbed(embed, texts) {
  let out;
  try {
    out = embed(texts);
  } catch {
    out = null;
  }
  return Array.isArray(out) ? out : null;
}

/** Cosine of the query against every chunk, or null (with a warning) when the leg cannot
 *  run. Texts are redacted before they reach the function. */
function semanticScores(index, query, embed, warnings) {
  if (index.N > MAX_EMBED_CHUNKS) {
    warnings.push(
      `embedding skipped: ${index.N} chunks is more than MAX_EMBED_CHUNKS (${MAX_EMBED_CHUNKS}); lexical only`,
    );
    return null;
  }
  const qv = callEmbed(embed, [redactSecrets(query)])?.[0];
  if (!isVector(qv)) {
    warnings.push("embedding failed for the query; lexical only");
    return null;
  }
  let byFn = vectorMemo.get(index);
  if (!byFn) vectorMemo.set(index, (byFn = new Map()));
  let vectors = byFn.get(embed);
  if (!vectors) {
    vectors = new Array(index.N).fill(null);
    for (let i = 0; i < index.N; i += EMBED_BATCH) {
      const batch = index.chunks.slice(i, i + EMBED_BATCH).map((c) => redactSecrets(c.text));
      const got = callEmbed(embed, batch);
      if (!got) continue;
      for (let j = 0; j < batch.length && j < got.length; j++)
        if (isVector(got[j])) vectors[i + j] = got[j];
    }
    if (!vectors.some(Boolean)) {
      warnings.push("embedding failed for every chunk; lexical only");
      return null;
    }
    byFn.set(embed, vectors);
  }
  return vectors.map((v) => (v ? cosine(qv, v) : null));
}

/** Pick k rows in fused order, deferring a row within DIVERSITY_WINDOW windows of a pick from
 *  the same session; deferred rows fill what is left, in fused order. */
function pickDiverse(rows, chunks, k) {
  const picked = [];
  const deferred = [];
  /** @type {Map<string, number[]>} */
  const taken = new Map();
  for (const row of rows) {
    if (picked.length === k) break;
    const c = chunks[row.id];
    const placed = typeof c.session === "string" && Number.isSafeInteger(c.seq);
    const seqs = placed ? taken.get(c.session) : undefined;
    if (seqs?.some((q) => Math.abs(q - c.seq) <= DIVERSITY_WINDOW)) {
      deferred.push(row);
      continue;
    }
    picked.push(row);
    if (placed) {
      if (seqs) seqs.push(c.seq);
      else taken.set(c.session, [c.seq]);
    }
  }
  for (const row of deferred) {
    if (picked.length === k) break;
    picked.push(row);
  }
  return picked;
}

/** A plain copy of a chunk's provenance (results never share objects with the index). */
function provenance(c) {
  const meta = Array.isArray(c.turnMeta)
    ? c.turnMeta.map((t) => ({
        turn: t?.turn ?? null,
        speaker: t?.speaker ?? null,
        time: t?.time ?? null,
      }))
    : [];
  return {
    id: typeof c.id === "string" ? c.id : null,
    session: typeof c.session === "string" ? c.session : null,
    source: typeof c.source === "string" ? c.source : null,
    seq: Number.isSafeInteger(c.seq) ? c.seq : null,
    turns: c.turns ? { first: c.turns.first ?? null, last: c.turns.last ?? null } : null,
    time: c.time ? { start: c.time.start ?? null, end: c.time.end ?? null } : null,
    speakers: Array.isArray(c.speakers) ? c.speakers.filter((s) => typeof s === "string") : [],
    turnMeta: meta,
  };
}

/**
 * Search an index. BM25 over the query's terms (Okapi BM25 through src/retrieval.js bm25Idf and
 * bm25Tf, k1 = 1.2, b = 0.75); cosine too when `embed` is a function `(texts) => vectors`;
 * the rankings fused by reciprocal rank fusion (k = 60); the top k picked with the diversity
 * guard. Each result carries its scores, its ranks and its provenance.
 * @param {Readonly<RawIndex>} index from buildIndex
 * @param {string} query
 * @param {{k?: number, embed?: ((texts: string[]) => (number[]|null)[]|null)|null}} [opts]
 */
export function rawRecall(index, query, { k = DEFAULT_K, embed } = {}) {
  if (!index || !(index.postings instanceof Map) || !Array.isArray(index.chunks))
    throw new TypeError("rawRecall: index must come from buildIndex");
  const want = clampK(k);
  const q = String(query ?? "").slice(0, MAX_QUERY_CHARS);
  const qterms = [...new Set(terms(q))].slice(0, MAX_QUERY_TERMS);
  /** @type {string[]} */
  const warnings = [];
  const lexical = new Array(index.N).fill(0);
  for (const t of qterms) {
    const list = index.postings.get(t);
    if (!list) continue;
    const idf = bm25Idf(index.N, list.length >> 1);
    for (let j = 0; j < list.length; j += 2) {
      const i = list[j];
      lexical[i] +=
        idf * bm25Tf(list[j + 1], index.lengths[i], index.avgdl, BM25_DEFAULTS.k1, BM25_DEFAULTS.b);
    }
  }
  const semantic =
    typeof embed === "function" && index.N ? semanticScores(index, q, embed, warnings) : null;
  if (!qterms.length && !semantic) {
    warnings.push("the query has no searchable terms");
    return { mode: "lexical", k: want, terms: qterms, results: [], warnings };
  }
  const lexRank = rankIndices(lexical, { positive: true });
  const semRank = semantic ? rankIndices(semantic) : null;
  const fused = rrf(semRank ? [lexRank, semRank] : [lexRank], { k: RRF_K });
  const results = pickDiverse(fused, index.chunks, want).map((row, i) => {
    const c = index.chunks[row.id];
    return {
      rank: i + 1,
      ...provenance(c),
      text: redactSecrets(c.text),
      cut: c.cut === true,
      scores: {
        bm25: lexical[row.id],
        cosine: semantic ? semantic[row.id] : null,
        fused: row.score,
      },
      ranks: { lexical: row.ranks[0], semantic: semRank ? row.ranks[1] : null },
    };
  });
  return { mode: semantic ? "hybrid" : "lexical", k: want, terms: qterms, results, warnings };
}

/**
 * The embedding function for rawRecall from src/embed.js, or null when FORGE_EMBED is not set
 * (then nothing from embed.js is even loaded). Vectors are cached by embed.js under
 * `<cacheRoot>/.forge/embed-cache.jsonl`, keyed by content hashes; the default root is in the
 * user state folder, outside any repository.
 * @param {{cacheRoot?: string}} [opts]
 * @returns {Promise<((texts: string[]) => (number[]|null)[]|null)|null>}
 */
export async function envEmbedder({ cacheRoot = join(userStateDir(), "raw-recall") } = {}) {
  if (!process.env.FORGE_EMBED) return null;
  const { embed, getProvider } = await import("./embed.js");
  if (!getProvider()) return null;
  return (texts) => embed(texts, { root: cacheRoot });
}

// ── readers ─────────────────────────────────────────────────────────────────

// `[<time>] <speaker>: <text>` or `<speaker>: <text>`. The prefix quantifiers are bounded and
// the text is one final run, so a match is linear in the line. `[\s\S]` rather than `.`, which
// would stop at U+2028 and turn a speaker line holding one into a continuation.
const TEXT_TURN = /^(?:\[([^\]]{1,64})\]\s{0,8})?([A-Za-z][\w .-]{0,31}):(?:\s([\s\S]*))?$/;

/**
 * Sessions from a log given as text. JSONL: one object per line, with the session in
 * `session`/`sessionId`/`session_id`, the speaker in `speaker`/`role`/`author`, the text in
 * `text`/`content` (a string or `{type: "text", text}` blocks), the time in
 * `time`/`timestamp`/`ts` and an optional `turn`. Plain text: a line `[<time>] <speaker>: …` or
 * `<speaker>: …` opens a turn, any other nonblank line continues the current one, all in one
 * session named `id`. `format` "auto" picks JSONL when the first nonblank character is `{`.
 * @param {string} text
 * @param {{format?: "auto"|"jsonl"|"text", id?: string}} [opts]
 * @returns {{sessions: {id: string, turns: Turn[]}[], skipped: number}}
 */
export function parseSessionLog(text, { format = "auto", id = "session" } = {}) {
  const src = String(text ?? "");
  if (src.length > MAX_TOTAL_CHARS)
    throw new RangeError(
      `parseSessionLog: more than MAX_TOTAL_CHARS (${MAX_TOTAL_CHARS}) characters`,
    );
  const first = src.search(/\S/);
  const fmt = format === "auto" ? (first >= 0 && src[first] === "{" ? "jsonl" : "text") : format;
  if (fmt !== "jsonl" && fmt !== "text")
    throw new TypeError('parseSessionLog: format must be "auto", "jsonl" or "text"');
  const fallback = cleanMeta(id) ?? "session";
  /** @type {Map<string, {id: string, turns: Turn[]}>} */
  const groups = new Map();
  let skipped = 0;
  let turnCount = 0;
  const add = (sid, turn) => {
    if (++turnCount > MAX_TURNS)
      throw new RangeError(`parseSessionLog: more than MAX_TURNS (${MAX_TURNS}) turns`);
    let g = groups.get(sid);
    if (!g) {
      if (groups.size >= MAX_SESSIONS)
        throw new RangeError(`parseSessionLog: more than MAX_SESSIONS (${MAX_SESSIONS}) sessions`);
      g = { id: sid, turns: [] };
      groups.set(sid, g);
    }
    g.turns.push(turn);
  };

  if (fmt === "jsonl") {
    for (const line of src.split("\n")) {
      if (!line.trim()) continue;
      if (line.length > MAX_LINE_CHARS) {
        skipped++;
        continue;
      }
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        skipped++;
        continue;
      }
      const body = e && typeof e === "object" && !Array.isArray(e) ? e : null;
      const t = body ? contentText(own(body, "text") ?? own(body, "content")) : null;
      if (t === null) {
        skipped++;
        continue;
      }
      const sid =
        cleanMeta(own(body, "session") ?? own(body, "sessionId") ?? own(body, "session_id")) ??
        fallback;
      /** @type {Turn} */
      const turn = {
        speaker: cleanMeta(own(body, "speaker") ?? own(body, "role") ?? own(body, "author")),
        text: t,
        time: own(body, "time") ?? own(body, "timestamp") ?? own(body, "ts") ?? null,
      };
      const n = own(body, "turn");
      if (Number.isSafeInteger(n) && n >= 0) turn.turn = n;
      add(sid, turn);
    }
  } else {
    /** @type {Turn|null} */
    let cur = null;
    for (const raw of src.split("\n")) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (!line.trim()) continue;
      const m = line.length <= MAX_LINE_CHARS ? TEXT_TURN.exec(line) : null;
      if (m) {
        cur = { speaker: m[2].trim(), text: m[3] ?? "", time: m[1] ?? null };
        add(fallback, cur);
      } else if (cur) cur.text = cur.text ? `${cur.text}\n${line}` : line;
      else {
        cur = { speaker: null, text: line, time: null };
        add(fallback, cur);
      }
    }
  }
  return { sessions: [...groups.values()], skipped };
}

/**
 * Sessions from Claude Code's own transcripts, read only through src/transcripts.js. Keeps
 * `user` and `assistant` entries that are not meta and not compact summaries, takes their text
 * blocks (tool calls, tool results and thinking are dropped), and groups them by sessionId (else
 * the file). By default only the project of `root`; `allProjects` reads every project. Stops
 * collecting at MAX_TURNS turns, MAX_TOTAL_CHARS characters or MAX_SESSIONS sessions, and counts
 * the turns it skipped.
 * @param {{dir?: string, project?: string, root?: string, allProjects?: boolean}} [opts]
 * @returns {{sessions: {id: string, source: string, turns: Turn[]}[], skipped: number, found: boolean}}
 */
export function readClaudeSessions({
  dir = claudeProjectsDir(),
  project,
  root = process.cwd(),
  allProjects = false,
} = {}) {
  /** @type {Map<string, {id: string, source: string, turns: Turn[]}>} */
  const groups = new Map();
  let skipped = 0;
  let turnCount = 0;
  let chars = 0;
  const { found } = forEachTranscriptLine(
    (e, where) => {
      if (!e || typeof e !== "object") return;
      if (e.type !== "user" && e.type !== "assistant") return;
      if (e.isMeta === true || e.isCompactSummary === true) return;
      const text = contentText(e.message?.content);
      if (text === null) return;
      const size = Math.min(text.length, MAX_TURN_CHARS);
      const sid = cleanMeta(e.sessionId) ?? cleanMeta(where.file) ?? "session";
      let g = groups.get(sid);
      if (
        turnCount >= MAX_TURNS ||
        chars + size > MAX_TOTAL_CHARS ||
        (!g && groups.size >= MAX_SESSIONS)
      ) {
        skipped++;
        return;
      }
      if (!g) {
        g = { id: sid, source: `claude-code:${where.project}/${where.file}`, turns: [] };
        groups.set(sid, g);
      }
      g.turns.push({
        speaker: e.type,
        text,
        time: typeof e.timestamp === "string" ? e.timestamp : null,
      });
      turnCount++;
      chars += size;
    },
    { dir, project: allProjects ? undefined : (project ?? projectSlug(root)) },
  );
  return { sessions: [...groups.values()], skipped, found };
}
