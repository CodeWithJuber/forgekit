// Raw recall against summarised memory (src/raw_recall.js). Not run by `npm test` as a bench;
// test/raw_recall.test.js runs it on the fixture to check it stays offline and deterministic.
// Run: `node bench/raw_recall_eval.mjs [--json] [--embed]`. Numbers are measured by the run that
// prints them; nothing is projected or tuned.
//
// The question it asks is the one arXiv 2610.30755 (Bao et al., v1 22 Oct 2026, read
// 2026-11-30) answers for agentic memory: does searching the raw history find the evidence a
// question needs more often than searching a transformed memory of it?
//
//   raw recall        chunkSessions → buildIndex → rawRecall (256-token windows with 32-token
//                     overlap, BM25, RRF, diversity guard; cosine too with --embed and
//                     FORGE_EMBED set, else lexical only).
//   summary baseline  ONE summary per session, made deterministically from its first and last
//                     turn (an extract, not a model's summary), ranked by the same BM25 through
//                     the same rawRecall. It stands for any memory that keeps the gist of a
//                     session and drops the middle.
//
// The fixture (test/fixtures/raw_recall/) is synthetic and written for this eval: six developer
// sessions of fourteen turns and thirty held-out questions, each with its answer turn(s) and a
// short answer phrase. An item answers a question when it is from the question's session,
// covers an answer turn and contains the answer phrase (case and spacing ignored). Which
// questions a first-and-last-turn summary CAN answer is computed from the answer turns. The
// summary cannot answer a middle-turn question by construction, so on those the comparison
// only measures whether raw recall finds the turn; the summary-answerable group is where the
// two compete on equal terms. Both groups are reported, with the characters each returns.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildIndex,
  CHUNK_OVERLAP_TOKENS,
  CHUNK_TOKENS,
  chunkSessions,
  envEmbedder,
  parseSessionLog,
  rawRecall,
} from "../src/raw_recall.js";
import { formatTable } from "./bench.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, "..", "test", "fixtures", "raw_recall");
/** The cutoffs recall is reported at, and the depth MRR is taken over. */
export const KS = [1, 3, 5];
export const MRR_DEPTH = 10;

/** The fixture's sessions (through parseSessionLog, as any JSONL source) and questions. */
export function loadFixture(dir = FIXTURE_DIR) {
  const { sessions, skipped } = parseSessionLog(readFileSync(join(dir, "sessions.jsonl"), "utf8"), {
    format: "jsonl",
  });
  if (skipped)
    throw new Error(`raw recall fixture: ${skipped} unreadable line(s) in sessions.jsonl`);
  const { questions } = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8"));
  return { sessions, questions };
}

/** The turns chunkSessions would keep, with the turn number it would give each. */
const keptTurns = (session) =>
  session.turns
    .filter((t) => t && typeof t === "object" && typeof t.text === "string")
    .map((t, i) => ({ ...t, turn: Number.isSafeInteger(t.turn) && t.turn >= 0 ? t.turn : i + 1 }));

const render = (t) => `${t.time ? `[${t.time}] ` : ""}${t.speaker ?? "unknown"}: ${t.text}`;

/** One summary per session: its first and last turn, serialized as chunkSessions serializes
 *  turns. Deterministic; no model. */
export function summaryChunks(sessions) {
  return sessions.flatMap((s) => {
    const kept = keptTurns(s);
    if (!kept.length) return [];
    const picks = kept.length === 1 ? [kept[0]] : [kept[0], kept[kept.length - 1]];
    return [
      {
        id: `${s.id}#summary`,
        session: s.id,
        source: s.source ?? null,
        seq: 0,
        text: picks.map(render).join("\n"),
        turns: { first: picks[0].turn, last: picks[picks.length - 1].turn },
        time: { start: picks[0].time ?? null, end: picks[picks.length - 1].time ?? null },
        speakers: [...new Set(picks.map((t) => t.speaker).filter(Boolean))],
        turnMeta: picks.map((t) => ({
          turn: t.turn,
          speaker: t.speaker ?? null,
          time: t.time ?? null,
        })),
      },
    ];
  });
}

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();

/** Does a retrieved item hold the evidence for question q? */
export const answers = (item, q) =>
  item.session === q.session &&
  item.turnMeta.some((t) => q.turns.includes(t.turn)) &&
  norm(item.text).includes(norm(q.answer));

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Run both methods on every question and score them.
 * @param {{sessions: any[], questions: any[], ks?: number[], mrrDepth?: number,
 *   embed?: ((texts: string[]) => any)|null, chunkTokens?: number, overlapTokens?: number}} opts
 */
export function runRawRecallEval({
  sessions,
  questions,
  ks = KS,
  mrrDepth = MRR_DEPTH,
  embed = null,
  chunkTokens = CHUNK_TOKENS,
  overlapTokens = CHUNK_OVERLAP_TOKENS,
}) {
  const chunks = chunkSessions(sessions, { chunkTokens, overlapTokens });
  const summaries = summaryChunks(sessions);
  const rawIndex = buildIndex(chunks);
  const summaryIndex = buildIndex(summaries);
  const depth = Math.max(mrrDepth, ...ks);
  const charsAt = Math.max(...ks);
  const ends = new Map(
    sessions.map((s) => {
      const kept = keptTurns(s);
      return [s.id, new Set([kept[0]?.turn, kept[kept.length - 1]?.turn])];
    }),
  );
  let hybrid = false;
  const perQuestion = questions.map((q) => {
    const score = (index) => {
      const r = rawRecall(index, q.question, { k: depth, embed: embed ?? undefined });
      if (r.mode === "hybrid") hybrid = true;
      const hit = r.results.findIndex((item) => answers(item, q));
      const found = r.results.findIndex((item) => item.session === q.session);
      return {
        rank: hit < 0 ? null : hit + 1,
        sessionRank: found < 0 ? null : found + 1,
        chars: r.results.slice(0, charsAt).reduce((n, item) => n + item.text.length, 0),
      };
    };
    return {
      id: q.id,
      kind: q.turns.some((t) => ends.get(q.session)?.has(t)) ? "summary-answerable" : "middle-turn",
      raw: score(rawIndex),
      summary: score(summaryIndex),
    };
  });

  const metrics = (rows, method) => ({
    questions: rows.length,
    recall: Object.fromEntries(
      ks.map((k) => [
        `@${k}`,
        mean(rows.map((r) => (r[method].rank !== null && r[method].rank <= k ? 1 : 0))),
      ]),
    ),
    mrr: mean(
      rows.map((r) =>
        r[method].rank !== null && r[method].rank <= mrrDepth ? 1 / r[method].rank : 0,
      ),
    ),
    sessionRecall: Object.fromEntries(
      ks.map((k) => [
        `@${k}`,
        mean(
          rows.map((r) => (r[method].sessionRank !== null && r[method].sessionRank <= k ? 1 : 0)),
        ),
      ]),
    ),
    meanChars: mean(rows.map((r) => r[method].chars)),
  });
  const groups = {
    all: perQuestion,
    summaryAnswerable: perQuestion.filter((r) => r.kind === "summary-answerable"),
    middleTurn: perQuestion.filter((r) => r.kind === "middle-turn"),
  };
  const methods = Object.fromEntries(
    ["raw", "summary"].map((m) => [
      m,
      Object.fromEntries(Object.entries(groups).map(([g, rows]) => [g, metrics(rows, m)])),
    ]),
  );
  return {
    fixture: {
      sessions: sessions.length,
      turns: sessions.reduce((n, s) => n + keptTurns(s).length, 0),
      chunks: chunks.length,
      questions: questions.length,
      summaryAnswerable: groups.summaryAnswerable.length,
      middleTurn: groups.middleTurn.length,
    },
    config: {
      chunkTokens,
      overlapTokens,
      ks,
      mrrDepth,
      mode: hybrid ? "hybrid" : "lexical",
      summary: "first and last turn of each session (deterministic extract, no model)",
    },
    methods,
    perQuestion,
  };
}

const fmt = (x) => (x === null || x === undefined ? "-" : x.toFixed(3));

/** The report as plain text tables. */
export function formatReport(report) {
  const { fixture: f, config: c } = report;
  const label = { all: "all", summaryAnswerable: "summary-answerable", middleTurn: "middle-turn" };
  const rows = [];
  for (const method of ["raw", "summary"])
    for (const [g, name] of Object.entries(label)) {
      const m = report.methods[method][g];
      rows.push([
        method === "raw" ? "raw recall" : "summary",
        name,
        String(m.questions),
        ...c.ks.map((k) => fmt(m.recall[`@${k}`])),
        fmt(m.mrr),
        ...c.ks.map((k) => fmt(m.sessionRecall[`@${k}`])),
        m.meanChars === null ? "-" : String(Math.round(m.meanChars)),
      ]);
    }
  const kmax = Math.max(...c.ks);
  return [
    `Raw recall vs summarised memory: ${f.sessions} sessions, ${f.turns} turns, ${f.chunks} windows, ${f.questions} questions (${f.summaryAnswerable} summary-answerable, ${f.middleTurn} middle-turn).`,
    `Raw recall: ${c.chunkTokens}-token windows, ${c.overlapTokens}-token overlap, BM25${c.mode === "hybrid" ? " + cosine" : ""}, RRF k=60, diversity guard. Mode: ${c.mode}.`,
    `Summary baseline: ${c.summary}, ranked by the same BM25.`,
    "A hit is an item from the question's session that covers an answer turn and contains the answer phrase.",
    "",
    formatTable(
      [
        "method",
        "questions",
        "n",
        ...c.ks.map((k) => `R@${k}`),
        `MRR@${c.mrrDepth}`,
        ...c.ks.map((k) => `session@${k}`),
        `chars@${kmax}`,
      ],
      rows,
    ),
  ].join("\n");
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const args = process.argv.slice(2);
  let embed = null;
  if (args.includes("--embed")) {
    embed = await envEmbedder();
    if (!embed) process.stderr.write("--embed: FORGE_EMBED is not set; running lexical only\n");
  }
  const report = runRawRecallEval({ ...loadFixture(), embed });
  process.stdout.write(
    `${args.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report)}\n`,
  );
}
