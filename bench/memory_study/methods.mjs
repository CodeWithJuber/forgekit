// Retrieval code receives source sessions and query text only. All annotation handling
// and the common output tokenizer/packer belong to the evaluator.
import {
  buildIndex,
  chunkSessions,
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  rawRecall,
  terms,
} from "../../src/raw_recall.js";
import { BM25_DEFAULTS, bm25Idf, bm25Tf, RRF_K } from "../../src/retrieval.js";
import { redactSecrets } from "../../src/secrets.js";
import { latentIndex } from "./semantic.mjs";

const DEPTH = 100; // Production rawRecall's maximum; same ceiling for every arm.
const SUMMARY_SLOTS = 8;

function item(parts) {
  return {
    text: parts.map((part) => part.text).join("\n"),
    refs: parts.map(({ session, turn }) => ({ session, turn })),
    parts,
  };
}

function turnItem(session, turn, body = turn.text) {
  const header = `${(turn.time ? `[${turn.time}] ` : "") + (turn.speaker ?? "unknown")}: `;
  return item([
    {
      session,
      turn: turn.turn,
      text: redactSecrets(header + body)
        .replace(/\s+/g, " ")
        .trim(),
    },
  ]);
}

function nativeItem(hit) {
  // ForgeKit joins words within turns with spaces and begins each new turn on a new line.
  // A first or last line can contain only the part of a turn that fits the native window.
  const lines = hit.text.split("\n");
  if (lines.length !== hit.turnMeta.length) throw new Error("Unknown native chunk serialization");
  return item(lines.map((text, i) => ({ session: hit.session, turn: hit.turnMeta[i].turn, text })));
}

function rank(scores, positiveOnly = true) {
  return scores
    .map((score, id) => ({ score, id }))
    .filter((row) => Number.isFinite(row.score) && (!positiveOnly || row.score > 0))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, DEPTH)
    .map((row) => row.id);
}

function bm25(documents) {
  // Use ForgeKit's tokenization, parameters and scoring functions, without the
  // production chunking and adjacent-window diversity rule. Ties retain input order.
  const postings = new Map();
  const lengths = documents.map(({ text }) => {
    const words = terms(text);
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { counts, length: words.length };
  });
  lengths.forEach(({ counts }, id) => {
    for (const [word, tf] of counts) {
      if (!postings.has(word)) postings.set(word, []);
      postings.get(word).push([id, tf]);
    }
  });
  const avg = lengths.reduce((n, row) => n + row.length, 0) / (documents.length || 1);
  return function score(query, maxTerms = Infinity) {
    const scores = Array(documents.length).fill(0);
    const queryTerms = [...new Set(terms(query))].slice(0, maxTerms);
    for (const word of queryTerms) {
      const list = postings.get(word);
      if (!list) continue;
      const idf = bm25Idf(documents.length, list.length);
      for (const [id, tf] of list) {
        scores[id] += idf * bm25Tf(tf, lengths[id].length, avg, BM25_DEFAULTS.k1, BM25_DEFAULTS.b);
      }
    }
    return scores;
  };
}

function overlap(a, b) {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / Math.max(1, a.size + b.size - shared);
}

function sentences(session) {
  return session.turns.flatMap((turn, position) => {
    // Preserve punctuation and literal excerpts for verifiable sentence-level provenance.
    const body = turn.text.trim();
    return body
      .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])|\n+/u)
      .filter(Boolean)
      .map((sentence) => ({
        position,
        sentence,
        words: new Set(terms(sentence)),
        candidate: turnItem(session.id, turn, sentence),
      }));
  });
}

const DECISION =
  /\b(agreed|approved|chosen|confirmed|corrected|decided|decision|final|instead|replaced|resolved|reverted|supersedes)\b/i;
const ACTION =
  /\b(action|assigned|blocked|deadline|due|follow.up|must|next|owner|required|risk|scheduled|todo|will)\b/i;

function rollingSummary(rows) {
  // A bounded note-taker reads in chronological order and discards the lowest-value
  // note after each insertion. Older entries can survive indefinitely if still salient.
  const memory = [];
  const affinity = (a, b) => overlap(a.words, b.words);
  for (const row of rows) {
    if (!row.words.size) continue;
    const near = memory.findIndex((note) => affinity(row, note) >= 0.7);
    if (near !== -1) memory.splice(near, 1);
    memory.push(row);
    if (memory.length <= SUMMARY_SLOTS) continue;
    const utility = memory.map((note) => {
      const redundancy = Math.max(
        0,
        ...memory.filter((other) => other !== note).map((other) => affinity(note, other)),
      );
      const signals =
        Number(DECISION.test(note.sentence)) * 2 +
        Number(ACTION.test(note.sentence)) +
        0.4 * Number(/\d/.test(note.sentence));
      return signals + note.position / Math.max(1, row.position) - redundancy;
    });
    memory.splice(utility.indexOf(Math.min(...utility)), 1);
  }
  return memory.map((row) => row.candidate);
}

function centroidSummary(rows) {
  // Query-independent, generic digest. Rank by similarity to the session's sentence
  // centroid, penalizing redundancy with sentences already retained (MMR).
  const frequency = new Map();
  for (const row of rows) {
    for (const word of row.words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  const centroidNorm = Math.sqrt([...frequency.values()].reduce((sum, n) => sum + n * n, 0)) || 1;
  const remaining = rows
    .filter((row) => row.words.size)
    .map((row) => ({
      row,
      relevance:
        [...row.words].reduce((sum, word) => sum + frequency.get(word), 0) /
        (Math.sqrt(row.words.size) * centroidNorm),
      redundancy: 0,
    }));
  const selected = [];
  while (remaining.length && selected.length < SUMMARY_SLOTS) {
    let best = 0;
    const score = (entry) => 0.7 * entry.relevance - 0.3 * entry.redundancy;
    for (let i = 1; i < remaining.length; i++)
      if (score(remaining[i]) > score(remaining[best])) best = i;
    const [{ row }] = remaining.splice(best, 1);
    selected.push(row.candidate);
    for (const entry of remaining)
      entry.redundancy = Math.max(entry.redundancy, overlap(row.words, entry.row.words));
  }
  return selected;
}

function summaryMethod(name, notes) {
  const score = bm25(notes);
  return { name, retrieve: (query) => rank(score(query)).map((id) => notes[id]) };
}

export function embeddingInputs(sessions) {
  const chunkTexts = chunkSessions(sessions).map((chunk) => redactSecrets(chunk.text));
  const turnTexts = sessions.flatMap((s) => s.turns.map((t) => turnItem(s.id, t).text));
  return [...new Set([...chunkTexts, ...turnTexts])];
}

export function embeddingQueryInputs(query) {
  return [...new Set([redactSecrets(query), redactSecrets(query.slice(0, MAX_QUERY_CHARS))])];
}

function reciprocalRankFusion(size, rankings) {
  const scores = Array(size).fill(0);
  for (const ranking of rankings) {
    ranking.forEach((id, i) => {
      scores[id] += 1 / (RRF_K + i + 1);
    });
  }
  return scores;
}

function publishedMethods(sessions, turns, lexical) {
  const summaryScores = bm25(sessions.map((s) => ({ text: redactSecrets(s.summary) })));
  // Use only the matching sessions to generate turn-level candidates. Global turn
  // BM25 statistics stay constant across methods; filtering happens *before* top-k.
  const router = {
    name: "published-summary-route",
    retrieve(query) {
      const selected = new Set(
        rank(summaryScores(query))
          .slice(0, 3)
          .map((i) => sessions[i].id),
      );
      const scores = lexical(query).map((score, i) =>
        selected.has(turns[i].refs[0].session) ? score : 0,
      );
      return rank(scores).map((i) => turns[i]);
    },
  };
  const fragments = sessions.flatMap((s) =>
    redactSecrets(s.summary)
      .trim()
      .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])|\n+/u)
      .filter(Boolean)
      .map((text) => ({ text, session: s.id, refs: [], parts: [] })),
  );
  const surface = summaryMethod("published-summary-text", fragments);
  surface.surfaceOnly = true; // Summaries have no gold turn alignments; never invent them.
  return [router, surface];
}

export async function prepareMethods(sessions, { vectorFor } = {}) {
  const chunks = chunkSessions(sessions);
  const index = buildIndex(chunks);
  const chunkLexical = bm25(chunks);
  const turns = sessions.flatMap((s) => s.turns.map((t) => turnItem(s.id, t)));
  const rolling = [];
  const centroid = [];
  for (const session of sessions) {
    const rows = sentences(session);
    rolling.push(...rollingSummary(rows));
    centroid.push(...centroidSummary(rows));
  }
  const lexical = bm25(turns);
  const semantic = latentIndex(turns, terms);
  const recent = turns.slice().reverse().slice(0, DEPTH);
  function ranked(name, score, positiveOnly = true) {
    return { name, retrieve: (query) => rank(score(query), positiveOnly).map((id) => turns[id]) };
  }
  const methods = [
    {
      name: "forgekit",
      retrieve: (query) => rawRecall(index, query, { k: DEPTH }).results.map(nativeItem),
    },
    {
      name: "forgekit-default-k",
      retrieve: (query) => rawRecall(index, query).results.map(nativeItem),
    },
    {
      name: "chunk-bm25",
      retrieve: (query) =>
        rank(chunkLexical(query.slice(0, MAX_QUERY_CHARS), MAX_QUERY_TERMS)).map((id) =>
          nativeItem({ ...chunks[id], text: redactSecrets(chunks[id].text) }),
        ),
    },
    summaryMethod("rolling-summary", rolling),
    summaryMethod("centroid-summary", centroid),
    { name: "sliding-window", packing: "contiguous", retrieve: () => recent },
    ranked("bm25", lexical),
    ranked("lsa", semantic),
    ranked("hybrid-rrf", (query) =>
      reciprocalRankFusion(turns.length, [rank(lexical(query)), rank(semantic(query))]),
    ),
  ];
  if (sessions.length && sessions.every((s) => typeof s.summary === "string" && s.summary.trim())) {
    methods.push(...publishedMethods(sessions, turns, lexical));
  }
  if (vectorFor) {
    const checked = new Map();
    let dimension = null;
    function embedding(text) {
      if (!checked.has(text)) {
        const vector = vectorFor(text);
        if (!(Array.isArray(vector) || vector instanceof Float32Array) || !vector.length) {
          throw new Error("Missing dense vector");
        }
        if (dimension !== null && dimension !== vector.length)
          throw new Error("Inconsistent dense dimensions");
        dimension = vector.length;
        let normSquared = 0;
        for (const value of vector) normSquared += value * value;
        if (!Number.isFinite(normSquared) || Math.abs(normSquared - 1) > 0.002) {
          throw new Error("Expected a finite, unit-normalized dense vector");
        }
        checked.set(text, vector);
      }
      return checked.get(text);
    }
    const vectors = turns.map((t) => embedding(t.text));
    function denseScores(query) {
      const q = embedding(redactSecrets(query));
      return vectors.map((vector) => {
        let sum = 0;
        for (let i = 0; i < q.length; i++) sum += q[i] * vector[i];
        return sum;
      });
    }
    // Production accepts ordinary arrays and catches embedder errors. Pre-check every
    // input and verify every returned chunk has a cosine score, so a failed cache or
    // an upstream fallback can never produce a mislabeled dense result.
    const embed = (texts) => texts.map((text) => Array.from(embedding(text)));
    for (const chunk of chunks) embedding(redactSecrets(chunk.text));
    methods.push(
      ranked("minilm", denseScores, false),
      ranked("minilm-rrf", (query) =>
        reciprocalRankFusion(turns.length, [rank(lexical(query)), rank(denseScores(query), false)]),
      ),
      {
        name: "forgekit-minilm",
        retrieve(query) {
          if (!chunks.length) return [];
          embedding(redactSecrets(query.slice(0, MAX_QUERY_CHARS)));
          const response = rawRecall(index, query, { k: DEPTH, embed });
          if (
            response.mode !== "hybrid" ||
            response.results.some((hit) => !Number.isFinite(hit.scores.cosine))
          ) {
            throw new Error("Native dense retrieval failed to load all required embeddings");
          }
          return response.results.map(nativeItem);
        },
      },
    );
  }
  return methods;
}
