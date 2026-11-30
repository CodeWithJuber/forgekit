// Raw session recall (src/raw_recall.js) and its eval (bench/raw_recall_eval.mjs). Offline: no
// embedding provider is called; the hybrid path runs on injected embedding functions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadFixture, runRawRecallEval, summaryChunks } from "../bench/raw_recall_eval.mjs";
import {
  buildIndex,
  CHUNK_OVERLAP_TOKENS,
  CHUNK_TOKENS,
  chunkSessions,
  DEFAULT_K,
  DIVERSITY_WINDOW,
  envEmbedder,
  MAX_CHUNKS,
  MAX_EMBED_CHUNKS,
  MAX_K,
  MAX_LINE_CHARS,
  MAX_META_CHARS,
  MAX_SESSIONS,
  MAX_TOTAL_CHARS,
  MAX_TURN_CHARS,
  MAX_TURNS,
  parseSessionLog,
  rawRecall,
  readClaudeSessions,
  terms,
} from "../src/raw_recall.js";
import { TOKEN_CHARS } from "../src/retrieval.js";
import { fakeGithubPat } from "./_fixtures.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The longest k with prev's last k words equal to cur's first k words. */
const sharedWords = (prev, cur) => {
  const a = prev.split(/\s+/);
  const b = cur.split(/\s+/);
  for (let k = Math.min(a.length, b.length); k > 0; k--)
    if (a.slice(-k).join(" ") === b.slice(0, k).join(" ")) return b.slice(0, k);
  return [];
};

// ── FR-001 chunking ─────────────────────────────────────────────────────────

test("chunkSessions: windows fit, overlap by whole words, cover every word, advance, stay in one session", () => {
  const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
  const sessions = [
    {
      id: "a",
      turns: [
        { speaker: "user", text: words.slice(0, 150).join(" "), time: "2026-01-01T00:00:00Z" },
        { speaker: "assistant", text: words.slice(150).join(" ") },
      ],
    },
    { id: "b", turns: [{ speaker: "user", text: "only one short turn" }] },
  ];
  const chunks = chunkSessions(sessions, { chunkTokens: 40, overlapTokens: 8 });
  const max = Math.floor(40 * TOKEN_CHARS);
  const overlap = Math.floor(8 * TOKEN_CHARS);
  for (const c of chunks) assert.ok(c.text.length <= max, `${c.id} is ${c.text.length} chars`);
  const a = chunks.filter((c) => c.session === "a");
  assert.ok(a.length > 5);
  const seen = new Set(a.flatMap((c) => c.text.split(/\s+/)));
  for (const w of words) assert.ok(seen.has(w), `${w} is in no window`);
  for (let i = 1; i < a.length; i++) {
    assert.equal(a[i].seq, i);
    assert.equal(a[i].id, `a#${i}`);
    const shared = sharedWords(a[i - 1].text, a[i].text);
    assert.ok(shared.length > 0, `windows ${i - 1} and ${i} share no word`);
    assert.ok(
      shared.join(" ").length <= overlap,
      `overlap ${shared.join(" ").length} > ${overlap}`,
    );
    // Each window starts later: it holds a word the previous one does not.
    assert.ok(a[i].text.split(/\s+/).length > shared.length);
  }
  // The second turn starts on a new line with its own header.
  assert.ok(chunks.some((c) => /(?:^|\n)assistant: w150 /.test(c.text)));
  assert.ok(chunks.some((c) => c.text.includes("\nassistant: ")));
  assert.match(a[0].text, /^\[2026-01-01T00:00:00Z\] user: w0 w1/);
  const b = chunks.filter((c) => c.session === "b");
  assert.equal(b.length, 1);
  assert.equal(b[0].text, "user: only one short turn");
  assert.equal(b[0].seq, 0);
});

test("chunkSessions: a word longer than a window is cut into window-sized pieces", () => {
  const blob = "x".repeat(5000);
  const chunks = chunkSessions(
    [{ id: "s", turns: [{ speaker: "user", text: `start ${blob} end` }] }],
    {
      chunkTokens: 40,
      overlapTokens: 8,
    },
  );
  const max = Math.floor(40 * TOKEN_CHARS);
  for (const c of chunks) assert.ok(c.text.length <= max);
  const xs = chunks.reduce((n, c) => n + (c.text.match(/x/g) ?? []).length, 0);
  assert.ok(xs >= 5000, "every piece of the long word is in a window");
  assert.match(chunks[0].text, /^user: start/);
  assert.match(chunks.at(-1).text, /end$/);
});

test("chunkSessions: defaults are the paper's window and overlap in the repo's token estimate", () => {
  assert.equal(CHUNK_TOKENS, 256);
  assert.equal(CHUNK_OVERLAP_TOKENS, 32);
  const text = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(" ");
  const chunks = chunkSessions([{ id: "s", turns: [{ speaker: "user", text }] }]);
  for (const c of chunks) assert.ok(c.text.length <= Math.floor(256 * TOKEN_CHARS));
  assert.ok(chunks.length > 10);
});

test("chunkSessions: bad options and bad sessions are refused by name", () => {
  const ok = [{ id: "s", turns: [{ text: "hi" }] }];
  for (const chunkTokens of [0, -1, 1.5, 4097, Number.NaN])
    assert.throws(() => chunkSessions(ok, { chunkTokens }), RangeError);
  for (const overlapTokens of [-1, 40, 41, 0.5])
    assert.throws(() => chunkSessions(ok, { chunkTokens: 40, overlapTokens }), RangeError);
  assert.throws(() => chunkSessions(/** @type {any} */ ("nope")), TypeError);
  assert.throws(() => chunkSessions([null]), /sessions\[0\]/);
  assert.throws(() => chunkSessions([{ id: "  \u0007 ", turns: [] }]), /sessions\[0\]\.id/);
  assert.throws(() => chunkSessions([{ id: "s", turns: "x" }]), /sessions\[0\]\.turns/);
  assert.throws(
    () =>
      chunkSessions([
        { id: "s", turns: [] },
        { id: "s", turns: [] },
      ]),
    /duplicate session id/,
  );
  assert.deepEqual(chunkSessions([]), []);
  assert.deepEqual(chunkSessions([{ id: "empty", turns: [] }]), []);
});

// ── FR-002 provenance ───────────────────────────────────────────────────────

test("chunkSessions: provenance keeps sessions, turns, times and speakers", () => {
  const [c] = chunkSessions([
    {
      id: "s1",
      source: "fixture",
      turns: [
        { speaker: "user", text: "alpha", time: Date.UTC(2026, 0, 2, 3, 4, 5) },
        "not an object",
        { speaker: "assistant", text: 42 },
        { speaker: "assist\u0007ant", text: "beta", time: "2026-01-02T03:05:00Z" },
        { text: "gamma", time: { not: "a time" } },
      ],
    },
  ]);
  assert.equal(c.id, "s1#0");
  assert.equal(c.session, "s1");
  assert.equal(c.source, "fixture");
  assert.equal(c.seq, 0);
  assert.deepEqual(c.turns, { first: 1, last: 3 });
  assert.deepEqual(c.time, { start: "2026-01-02T03:04:05.000Z", end: null });
  assert.deepEqual(c.speakers, ["user", "assistant"]);
  assert.deepEqual(c.turnMeta, [
    { turn: 1, speaker: "user", time: "2026-01-02T03:04:05.000Z" },
    { turn: 2, speaker: "assistant", time: "2026-01-02T03:05:00Z" },
    { turn: 3, speaker: null, time: null },
  ]);
  assert.equal(
    c.text,
    "[2026-01-02T03:04:05.000Z] user: alpha\n[2026-01-02T03:05:00Z] assistant: beta\nunknown: gamma",
  );
  assert.equal(c.cut, false);
  assert.equal(typeof c.tokens, "number");
  assert.ok(c.tokens > 0);
});

test("chunkSessions: explicit turn numbers, cleaned metadata and a __proto__ session id", () => {
  const [c] = chunkSessions([
    {
      id: "x".repeat(500),
      turns: [
        { speaker: "user", text: "one", turn: 10 },
        { speaker: "user", text: "two", turn: 11 },
      ],
    },
  ]);
  assert.equal(c.session.length, MAX_META_CHARS);
  assert.deepEqual(c.turns, { first: 10, last: 11 });
  const [p] = chunkSessions([{ id: "__proto__", turns: [{ speaker: "__proto__", text: "x" }] }]);
  assert.equal(p.session, "__proto__");
  assert.deepEqual(p.speakers, ["__proto__"]);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  const [n] = chunkSessions([{ id: 7, turns: [{ text: "x", time: 1e20 }] }]);
  assert.equal(n.session, "7");
  assert.equal(n.time.start, null, "an out-of-range epoch is not a time");
});

// ── FR-003 caps ─────────────────────────────────────────────────────────────

test("caps: too many sessions, turns or characters throw; an over-long turn is cut and marked", () => {
  const many = Array.from({ length: MAX_SESSIONS + 1 }, (_, i) => ({ id: `s${i}`, turns: [] }));
  assert.throws(() => chunkSessions(many), /MAX_SESSIONS/);
  const turn = { text: "x" };
  assert.throws(
    () => chunkSessions([{ id: "s", turns: new Array(MAX_TURNS + 1).fill(turn) }]),
    /MAX_TURNS/,
  );
  const big = { text: "ab ".repeat(MAX_TURN_CHARS / 3 + 1) };
  const needed = Math.ceil(MAX_TOTAL_CHARS / MAX_TURN_CHARS) + 1;
  assert.throws(
    () => chunkSessions([{ id: "s", turns: new Array(needed).fill(big) }]),
    /MAX_TOTAL_CHARS/,
  );
  const long = "word ".repeat(10_000); // 50,000 characters
  const chunks = chunkSessions([{ id: "s", turns: [{ speaker: "user", text: long }] }]);
  assert.ok(chunks.every((c) => c.cut));
  const total = chunks.reduce((n, c) => n + c.text.length, 0);
  assert.ok(total < MAX_TURN_CHARS * 1.3, "only the first MAX_TURN_CHARS characters are chunked");
});

test("caps: too many chunks throw; a huge query is cut and bounded in time; k is clamped", () => {
  assert.throws(() => buildIndex(new Array(MAX_CHUNKS + 1).fill({ text: "a" })), /MAX_CHUNKS/);
  assert.throws(() => buildIndex([{ text: "x".repeat(20_000) }]), /MAX_CHUNK_CHARS/);
  assert.throws(() => buildIndex([{ text: 5 }]), /chunks\[0\]\.text/);
  const { sessions } = loadFixture();
  const index = buildIndex(chunkSessions(sessions));
  const t0 = performance.now();
  const r = rawRecall(index, "replica port ".repeat(80_000), { k: 5 }); // ~1,040,000 characters
  assert.ok(performance.now() - t0 < 2000);
  assert.ok(r.results.length > 0);
  assert.ok(r.terms.length <= 64);
  assert.equal(rawRecall(index, "replica", { k: 0 }).k, 1);
  assert.equal(rawRecall(index, "replica", { k: 1e9 }).k, MAX_K);
  assert.equal(rawRecall(index, "replica", { k: Number.NaN }).k, DEFAULT_K);
  assert.equal(rawRecall(index, "replica").k, DEFAULT_K);
});

// ── FR-004 BM25 ─────────────────────────────────────────────────────────────

test("BM25: known answers on a two-chunk corpus, computed by hand from the formula", () => {
  const index = buildIndex([{ text: "alpha beta" }, { text: "alpha alpha gamma delta" }]);
  assert.equal(index.N, 2);
  assert.equal(index.avgdl, 3);
  // idf = ln((N − n + 0.5)/(n + 0.5) + 1); tf part = f·(k1+1)/(f + k1·(1 − b + b·|D|/avgdl))
  const k1 = 1.2;
  const b = 0.75;
  const idf = (n) => Math.log((2 - n + 0.5) / (n + 0.5) + 1);
  const sat = (f, len) => (f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / 3));
  const g = rawRecall(index, "gamma");
  assert.equal(g.results.length, 1, "a chunk with no query term gets no lexical rank");
  assert.equal(g.results[0].ranks.lexical, 1);
  assert.ok(Math.abs(g.results[0].scores.bm25 - idf(1) * sat(1, 4)) < 1e-12);
  const a = rawRecall(index, "alpha");
  const byText = new Map(a.results.map((r) => [r.text, r.scores.bm25]));
  assert.ok(Math.abs(byText.get("alpha beta") - idf(2) * sat(1, 2)) < 1e-12);
  assert.ok(Math.abs(byText.get("alpha alpha gamma delta") - idf(2) * sat(2, 4)) < 1e-12);
  assert.equal(rawRecall(index, "zeta").results.length, 0);
});

test("terms: lower-cased letter and digit runs, stop words and over-long runs dropped", () => {
  // "not" stays a term on purpose: negation carries meaning ("fail closed", "not installed").
  assert.deepEqual(terms("The Replica listens on PORT 5433, not the default!"), [
    "replica",
    "listens",
    "port",
    "5433",
    "not",
    "default",
  ]);
  assert.deepEqual(terms(`${"z".repeat(65)} ok`), ["ok"]);
  assert.deepEqual(terms("Größe naïve 東京"), ["größe", "naïve", "東京"]);
});

// ── FR-005 embeddings are optional ──────────────────────────────────────────

test("lexical only: no embedding function, envEmbedder is null without FORGE_EMBED", async () => {
  delete process.env.FORGE_EMBED;
  assert.equal(await envEmbedder(), null);
  const index = buildIndex([{ text: "redis counters" }, { text: "nginx config" }]);
  const r = rawRecall(index, "redis");
  assert.equal(r.mode, "lexical");
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].scores.cosine, null);
  assert.equal(r.results[0].ranks.semantic, null);
  assert.ok(Math.abs(r.results[0].scores.fused - 1 / 61) < 1e-15);
  process.env.FORGE_EMBED = "cmd:false";
  try {
    assert.equal(typeof (await envEmbedder({ cacheRoot: tmpdir() })), "function");
  } finally {
    delete process.env.FORGE_EMBED;
  }
});

test("lexical fallback: a throwing, empty or over-large embedder leaves the lexical result", () => {
  const index = buildIndex([{ text: "redis counters" }, { text: "nginx config" }]);
  const throwing = () => {
    throw new Error("provider down");
  };
  for (const embed of [throwing, () => null, () => [], () => [[Number.NaN]]]) {
    const r = rawRecall(index, "redis", { embed });
    assert.equal(r.mode, "lexical");
    assert.equal(r.results.length, 1);
    assert.ok(
      r.warnings.some((w) => /embedding/.test(w)),
      r.warnings.join("; "),
    );
  }
  let calls = 0;
  const big = buildIndex(new Array(MAX_EMBED_CHUNKS + 1).fill({ text: "alpha" }));
  const r = rawRecall(big, "alpha", {
    k: 3,
    embed: (texts) => {
      calls++;
      return texts.map(() => [1]);
    },
  });
  assert.equal(calls, 0, "no provider call past MAX_EMBED_CHUNKS");
  assert.equal(r.mode, "lexical");
  assert.ok(r.warnings.some((w) => /MAX_EMBED_CHUNKS/.test(w)));
});

test("hybrid: an injected embedder serves the query, and chunk vectors are reused", () => {
  const index = buildIndex([
    { text: "apple banana" },
    { text: "apple" },
    { text: "cherry orchard" },
  ]);
  const table = new Map([
    ["apple", [1, 0]],
    ["apple banana", [0, 1]],
    ["cherry orchard", [1, 0]],
  ]);
  const seen = [];
  const embed = (texts) => {
    seen.push(texts.length);
    return texts.map((t) =>
      t === "apple" && texts.length > 1 ? [0.6, 0.8] : (table.get(t) ?? null),
    );
  };
  const r1 = rawRecall(index, "apple", { embed });
  const r2 = rawRecall(index, "apple", { embed });
  assert.equal(r1.mode, "hybrid");
  assert.deepEqual(r1, r2);
  // Query, all three chunks in one batch, then the query alone again.
  assert.deepEqual(seen, [1, 3, 1]);
});

// ── FR-006 fusion ───────────────────────────────────────────────────────────

test("fusion: RRF (k = 60) sums the lexical and semantic ranks; cosine finds a chunk with no shared word", () => {
  const index = buildIndex([
    { text: "apple banana" },
    { text: "apple" },
    { text: "cherry orchard" },
  ]);
  const vectors = new Map([
    ["apple banana", [0, 1]],
    ["apple", [0.6, 0.8]],
    ["cherry orchard", [1, 0]],
  ]);
  const embed = (texts) =>
    texts.length === 1 && texts[0] === "apple"
      ? [[1, 0]]
      : texts.map((t) => vectors.get(t) ?? null);
  const r = rawRecall(index, "apple", { embed, k: 3 });
  assert.equal(r.mode, "hybrid");
  const by = new Map(r.results.map((x) => [x.text, x]));
  // lexical: "apple" (shorter) 1, "apple banana" 2; semantic: cherry 1, apple 2, apple banana 3
  assert.deepEqual(by.get("apple").ranks, { lexical: 1, semantic: 2 });
  assert.deepEqual(by.get("apple banana").ranks, { lexical: 2, semantic: 3 });
  assert.deepEqual(by.get("cherry orchard").ranks, { lexical: null, semantic: 1 });
  assert.ok(Math.abs(by.get("apple").scores.fused - (1 / 61 + 1 / 62)) < 1e-15);
  assert.ok(Math.abs(by.get("apple banana").scores.fused - (1 / 62 + 1 / 63)) < 1e-15);
  assert.ok(Math.abs(by.get("cherry orchard").scores.fused - 1 / 61) < 1e-15);
  assert.equal(by.get("cherry orchard").scores.bm25, 0);
  assert.ok(Math.abs(by.get("cherry orchard").scores.cosine - 1) < 1e-12);
  assert.deepEqual(
    r.results.map((x) => x.text),
    ["apple", "apple banana", "cherry orchard"],
  );
});

// ── FR-007 diversity guard ──────────────────────────────────────────────────

test("diversity guard: overlapping windows of one passage take one slot; deferred ones fill", () => {
  assert.equal(DIVERSITY_WINDOW, 1);
  const kiwi = Array.from({ length: 20 }, () => "kiwi").join(" ");
  const sessions = [
    { id: "a", turns: [{ speaker: "user", text: kiwi }] },
    { id: "b", turns: [{ speaker: "user", text: "kiwi lemon mango papaya quince raspberry" }] },
  ];
  const opts = { chunkTokens: 20, overlapTokens: 4 };
  const chunks = chunkSessions(sessions, opts);
  assert.equal(chunks.filter((c) => c.session === "a").length, 2, "passage a spans two windows");
  const index = buildIndex(chunks);
  // Both windows of a outrank b, so without the guard k = 2 would be a, a.
  const lexicalOrder = rawRecall(index, "kiwi", { k: 3 }).results;
  assert.ok(lexicalOrder.every((r) => r.session !== "b" || r.ranks.lexical === 3));
  assert.deepEqual(
    rawRecall(index, "kiwi", { k: 2 }).results.map((r) => r.session),
    ["a", "b"],
  );
  // k = 3: the deferred window fills the last slot.
  assert.deepEqual(
    lexicalOrder.map((r) => r.session),
    ["a", "b", "a"],
  );
  const onlyA = buildIndex(chunkSessions([sessions[0]], opts));
  assert.deepEqual(
    rawRecall(onlyA, "kiwi", { k: 2 })
      .results.map((r) => r.id)
      .sort(),
    ["a#0", "a#1"],
  );
});

test("diversity guard: windows two apart share no text and are not deferred", () => {
  const index = buildIndex([
    { text: "kiwi kiwi kiwi", session: "a", seq: 0 },
    { text: "pear", session: "a", seq: 1 },
    { text: "kiwi kiwi kiwi", session: "a", seq: 2 },
    { text: "kiwi plum plum plum plum", session: "b", seq: 0 },
  ]);
  assert.deepEqual(
    rawRecall(index, "kiwi", { k: 2 }).results.map((r) => `${r.session}#${r.seq}`),
    ["a#0", "a#2"],
  );
});

// ── FR-008 result shape ─────────────────────────────────────────────────────

test("result shape, empty query, determinism", () => {
  const { sessions } = loadFixture();
  const index = buildIndex(chunkSessions(sessions));
  const r = rawRecall(index, "Which port does the read replica listen on?", { k: 5 });
  assert.deepEqual(Object.keys(r).sort(), ["k", "mode", "results", "terms", "warnings"]);
  assert.equal(r.mode, "lexical");
  // Only windows that share a term with the query are ranked in lexical mode (3 here).
  assert.ok(r.results.length >= 1 && r.results.length <= 5);
  r.results.forEach((x, i) => {
    assert.equal(x.rank, i + 1);
    assert.deepEqual(Object.keys(x).sort(), [
      "cut",
      "id",
      "rank",
      "ranks",
      "scores",
      "seq",
      "session",
      "source",
      "speakers",
      "text",
      "time",
      "turnMeta",
      "turns",
    ]);
    assert.deepEqual(Object.keys(x.scores).sort(), ["bm25", "cosine", "fused"]);
    assert.deepEqual(Object.keys(x.ranks).sort(), ["lexical", "semantic"]);
  });
  assert.equal(r.results[0].session, "billing-migration");
  assert.ok(r.results[0].text.includes("port 5433"));
  assert.ok(r.results[0].turnMeta.some((t) => t.turn === 9));
  assert.deepEqual(rawRecall(index, "Which port does the read replica listen on?", { k: 5 }), r);
  // A returned result is a copy: changing it does not change the index.
  r.results[0].turnMeta[0].turn = -1;
  assert.notEqual(rawRecall(index, "replica port", { k: 1 }).results[0].turnMeta[0].turn, -1);
  for (const q of ["", "   ", "the and of"]) {
    const e = rawRecall(index, q);
    assert.deepEqual(e.results, []);
    assert.ok(e.warnings.some((w) => /no searchable terms/.test(w)));
  }
  assert.throws(() => rawRecall(/** @type {any} */ ({}), "x"), TypeError);
});

// ── FR-009 redaction and no writes ──────────────────────────────────────────

test("redaction: a token in a turn reaches no chunk, no index term, no result", () => {
  const pat = fakeGithubPat();
  const sessions = [
    {
      id: "s",
      turns: [
        { speaker: "user", text: `the deploy token is ${pat} keep it out of git` },
        { speaker: "assistant", text: "rotate the deploy token and store it in the vault" },
      ],
    },
  ];
  const chunks = chunkSessions(sessions);
  for (const c of chunks) assert.equal(c.text.includes(pat), false);
  assert.ok(chunks[0].text.includes("[REDACTED]"));
  const index = buildIndex(chunks);
  for (const t of index.postings.keys())
    assert.equal(pat.toLowerCase().includes(t) && t.length > 8, false, t);
  assert.deepEqual(rawRecall(index, pat.split("_")[1]).results, []);
  const r = rawRecall(index, "deploy token");
  assert.ok(r.results.length > 0);
  for (const x of r.results) assert.equal(x.text.includes(pat), false);
  // A chunk built by hand is masked on the way out.
  const raw = buildIndex([{ text: `deploy key ${pat} here` }]);
  const out = rawRecall(raw, "deploy");
  assert.equal(out.results[0].text.includes(pat), false);
  assert.match(out.results[0].text, /deploy key \[REDACTED\] here/);
  // And an embedder never sees it.
  const sent = [];
  rawRecall(raw, `deploy ${pat}`, {
    embed: (texts) => {
      sent.push(...texts);
      return texts.map(() => [1, 0]);
    },
  });
  assert.ok(sent.length > 0);
  for (const t of sent) assert.equal(t.includes(pat), false);
});

test("the module writes, sends and prints nothing (source check)", () => {
  const src = readFileSync(join(ROOT, "src", "raw_recall.js"), "utf8");
  for (const re of [
    /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|writeSync|mkdirSync|rmSync|renameSync|unlinkSync)\s*\(/,
    /\bconsole\s*\./,
    /\bprocess\.(?:stdout|stderr)\b/,
    /\bfetch\s*\(/,
    /from\s+["']node:(?:fs|http|https|net|tls|dgram|child_process)["']/,
  ])
    assert.equal(re.test(src), false, `src/raw_recall.js matches ${re}`);
});

// ── FR-010 readers ──────────────────────────────────────────────────────────

test("parseSessionLog: JSONL with malformed lines, block content and prototype keys", () => {
  const lines = [
    JSON.stringify({ session: "s1", speaker: "user", text: "hello", time: "2026-11-01T00:00:00Z" }),
    "not json",
    "42",
    "[]",
    JSON.stringify({ session: "s1", role: "assistant", content: "" }),
    JSON.stringify({
      sessionId: "s2",
      role: "assistant",
      content: [
        { type: "text", text: "first block" },
        { type: "tool_use", name: "Bash" },
        { type: "text", text: "second block" },
      ],
      timestamp: "2026-11-02T00:00:00Z",
      turn: 4,
    }),
    '{"__proto__": {"polluted": true}, "session_id": "__proto__", "author": "x", "text": "proto line"}',
    JSON.stringify({ text: "x".repeat(MAX_LINE_CHARS) }),
    JSON.stringify({ session: "s1", speaker: "user", text: "again", ts: 1_767_225_600_000 }),
    "",
  ];
  const { sessions, skipped } = parseSessionLog(lines.join("\n"), { format: "auto" });
  assert.equal(skipped, 5);
  assert.deepEqual(
    sessions.map((s) => s.id),
    ["s1", "s2", "__proto__"],
  );
  assert.deepEqual(
    sessions[0].turns.map((t) => [t.speaker, t.text]),
    [
      ["user", "hello"],
      ["user", "again"],
    ],
  );
  assert.equal(sessions[1].turns[0].text, "first block\nsecond block");
  assert.equal(sessions[1].turns[0].turn, 4);
  assert.equal(sessions[1].turns[0].time, "2026-11-02T00:00:00Z");
  assert.equal(sessions[2].turns[0].speaker, "x");
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  const chunks = chunkSessions(sessions);
  assert.ok(chunks.some((c) => c.session === "__proto__"));
  assert.equal(chunks.find((c) => c.session === "s1").time.end, "2026-01-01T00:00:00.000Z");
});

test("parseSessionLog: plain text with and without speakers and times", () => {
  const text = [
    "a line before anyone speaks",
    "[2026-11-01T10:00:00Z] alice: hello there",
    "a continued line",
    "",
    "bob: hi",
    "https://example.test/not-a-speaker",
    "Bob Smith-Jr.: a speaker with spaces and dots",
  ].join("\r\n");
  const { sessions, skipped } = parseSessionLog(text, { id: "chat" });
  assert.equal(skipped, 0);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, "chat");
  assert.deepEqual(
    sessions[0].turns.map((t) => [t.speaker, t.time, t.text]),
    [
      [null, null, "a line before anyone speaks"],
      ["alice", "2026-11-01T10:00:00Z", "hello there\na continued line"],
      ["bob", null, "hi\nhttps://example.test/not-a-speaker"],
      ["Bob Smith-Jr.", null, "a speaker with spaces and dots"],
    ],
  );
  // A line separator inside a speaker line does not turn it into a continuation.
  assert.equal(
    parseSessionLog("alice: one two", { format: "text" }).sessions[0].turns[0].speaker,
    "alice",
  );
  // Hostile lines stay linear: a 1,000,031-character near-speaker and 500,000 brackets.
  const t0 = performance.now();
  parseSessionLog(`${"a".repeat(31)}${"b".repeat(1_000_000)}\n${"[".repeat(500_000)}`);
  assert.ok(performance.now() - t0 < 2000);
  assert.deepEqual(parseSessionLog("").sessions, []);
  assert.throws(() => parseSessionLog("x", { format: /** @type {any} */ ("xml") }), TypeError);
  assert.throws(() => parseSessionLog("a".repeat(MAX_TOTAL_CHARS + 1)), /MAX_TOTAL_CHARS/);
});

test("readClaudeSessions: reads transcripts through transcripts.js, text blocks only", () => {
  const dir = mkdtempSync(join(tmpdir(), "raw-recall-"));
  try {
    const project = "-work-demo";
    mkdirSync(join(dir, project));
    mkdirSync(join(dir, "-work-other"));
    const lines = [
      {
        type: "user",
        sessionId: "S1",
        timestamp: "2026-11-01T00:00:00Z",
        message: { role: "user", content: "how do I fix the build?" },
      },
      {
        type: "assistant",
        sessionId: "S1",
        timestamp: "2026-11-01T00:00:05Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "private reasoning" },
            { type: "text", text: "Run npm ci first." },
            { type: "tool_use", name: "Bash", input: { command: "npm ci" } },
          ],
        },
      },
      {
        type: "user",
        sessionId: "S1",
        message: { role: "user", content: [{ type: "tool_result", content: "lots of output" }] },
      },
      {
        type: "user",
        isMeta: true,
        sessionId: "S1",
        message: { content: "<command-name>/clear</command-name>" },
      },
      {
        type: "user",
        isCompactSummary: true,
        sessionId: "S1",
        message: { content: "This session is being continued" },
      },
      { type: "summary", summary: "Fix build" },
    ];
    writeFileSync(
      join(dir, project, "s1.jsonl"),
      `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`,
    );
    writeFileSync(
      join(dir, "-work-other", "o.jsonl"),
      `${JSON.stringify({ type: "user", sessionId: "O1", message: { content: "other project" } })}\n`,
    );
    const r = readClaudeSessions({ dir, project });
    assert.equal(r.found, true);
    assert.equal(r.skipped, 0);
    assert.deepEqual(r.sessions, [
      {
        id: "S1",
        source: `claude-code:${project}/s1.jsonl`,
        turns: [
          { speaker: "user", text: "how do I fix the build?", time: "2026-11-01T00:00:00Z" },
          { speaker: "assistant", text: "Run npm ci first.", time: "2026-11-01T00:00:05Z" },
        ],
      },
    ]);
    assert.equal(readClaudeSessions({ dir, allProjects: true }).sessions.length, 2);
    assert.equal(readClaudeSessions({ dir, root: "/work/demo" }).sessions[0].id, "S1");
    const none = readClaudeSessions({ dir: join(dir, "missing") });
    assert.deepEqual(none, { sessions: [], skipped: 0, found: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── FR-011 the eval ─────────────────────────────────────────────────────────

test("eval fixture: each answer is in its answer turns, in no other turn, and survives chunking", () => {
  const { sessions, questions } = loadFixture();
  assert.equal(sessions.length, 6);
  assert.equal(questions.length, 30);
  const norm = (s) => s.toLowerCase().replace(/\s+/g, " ");
  const chunks = chunkSessions(sessions);
  for (const q of questions) {
    const s = sessions.find((x) => x.id === q.session);
    assert.ok(s, `${q.id}: unknown session ${q.session}`);
    for (const t of s.turns) {
      const has = norm(t.text).includes(norm(q.answer));
      assert.equal(has, q.turns.includes(t.turn), `${q.id}: turn ${t.turn} of ${q.session}`);
    }
    assert.ok(
      chunks.some(
        (c) =>
          c.session === q.session &&
          c.turnMeta.some((t) => q.turns.includes(t.turn)) &&
          norm(c.text).includes(norm(q.answer)),
      ),
      `${q.id}: the answer is in no window`,
    );
  }
  const summaries = summaryChunks(sessions);
  assert.equal(summaries.length, 6);
  for (const s of summaries) assert.deepEqual([s.turns.first, s.turns.last], [1, 14]);
});

test("eval: runs offline on the fixture, is deterministic, and the summary never answers a middle turn", () => {
  const { sessions, questions } = loadFixture();
  const a = runRawRecallEval({ sessions, questions });
  assert.deepEqual(runRawRecallEval({ sessions, questions }), a);
  assert.equal(a.config.mode, "lexical");
  assert.equal(a.fixture.questions, 30);
  assert.equal(a.fixture.summaryAnswerable + a.fixture.middleTurn, 30);
  assert.ok(a.fixture.summaryAnswerable > 0 && a.fixture.middleTurn > 0);
  for (const method of ["raw", "summary"])
    for (const group of ["all", "summaryAnswerable", "middleTurn"]) {
      const m = a.methods[method][group];
      for (const k of ["@1", "@3", "@5"]) assert.ok(m.recall[k] >= 0 && m.recall[k] <= 1);
      assert.ok(m.recall["@1"] <= m.recall["@3"] && m.recall["@3"] <= m.recall["@5"]);
      assert.ok(m.mrr >= 0 && m.mrr <= 1);
      assert.ok(m.meanChars >= 0);
    }
  assert.equal(a.perQuestion.length, 30);
  for (const q of a.perQuestion.filter((x) => x.kind === "middle-turn"))
    assert.equal(q.summary.rank, null, `${q.id}: a first-and-last-turn summary cannot hold it`);
  assert.equal(a.methods.summary.middleTurn.recall["@5"], 0);
});

test("eval: the script runs on its own and prints the same numbers as JSON", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "bench", "raw_recall_eval.mjs"), "--json"], {
    encoding: "utf8",
    env: { ...process.env, FORGE_EMBED: "" },
  });
  assert.equal(r.status, 0, r.stderr);
  const printed = JSON.parse(r.stdout);
  const { sessions, questions } = loadFixture();
  assert.deepEqual(printed, runRawRecallEval({ sessions, questions }));
  const table = spawnSync(process.execPath, [join(ROOT, "bench", "raw_recall_eval.mjs")], {
    encoding: "utf8",
    env: { ...process.env, FORGE_EMBED: "" },
  });
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /first and last turn/);
  assert.match(table.stdout, /MRR@10/);
});

// ── the CLI: forge recall raw ───────────────────────────────────────────────

const FIXTURE = join(ROOT, "test", "fixtures", "raw_recall", "sessions.jsonl");
/** Run `recall raw …` with no embedding provider unless `env` names one. */
const recallRaw = (args, { cwd = ROOT, env = {} } = {}) =>
  spawnSync(process.execPath, [join(ROOT, "src", "cli.js"), "recall", "raw", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FORGE_EMBED: "", ...env },
  });

test("recall raw --from: the fixture through the CLI, printed and as JSON, equal to the library", () => {
  const query = "ENUM columns and zero dates";
  const r = recallRaw([query, "--from", FIXTURE, "--k", "3"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  assert.equal(lines[0], "mode: lexical — BM25");
  assert.match(lines[1], /^searched 6 session\(s\), 23 window\(s\): .*sessions\.jsonl$/);
  const hits = lines.filter((l) => /^\d+\. /.test(l));
  assert.equal(hits.length, 3);
  assert.match(
    hits[0],
    /^1\. billing-migration {2}turns \d+-\d+ {2}2026-10-05T\S+ → 2026-10-05T\S+ {2}\S.* {2}fused 0\.\d{4}$/,
  );
  assert.ok(r.stdout.includes("CHECK constraint"), "the window text is printed");

  const json = JSON.parse(recallRaw([query, "--from", FIXTURE, "--k", "3", "--json"]).stdout);
  const { sessions } = parseSessionLog(readFileSync(FIXTURE, "utf8"));
  const lib = rawRecall(buildIndex(chunkSessions(sessions)), query, { k: 3 });
  assert.equal(json.mode, "lexical");
  assert.equal(json.query, query);
  assert.equal(json.sessions, 6);
  assert.equal(json.skipped, 0);
  assert.deepEqual(
    json.results.map((x) => [x.session, x.seq, x.text]),
    lib.results.map((x) => [x.session, x.seq, x.text]),
  );
  assert.ok(json.results.every((x) => x.source === "sessions.jsonl"));
});

test("recall raw --from: plain text, redaction, terminal escapes, skipped lines, no hits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "raw-recall-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const notes = join(dir, "standup.txt");
  writeFileSync(
    notes,
    [
      "[09:00] Dana: the retry budget is three attempts with jittered backoff",
      `[09:01] Sam: the deploy token is ${fakeGithubPat()} \u001b[31mred\u001b[0m`,
      "and the budget resets every hour",
    ].join("\n"),
  );
  const r = recallRaw(["retry budget", "--from", notes]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^1\. standup\.txt {2}turns 1-2 {2}09:00 → 09:01 {2}Dana, Sam/m);
  assert.match(r.stdout, /resets every hour/);
  assert.ok(!r.stdout.includes(fakeGithubPat()), "the token is redacted");
  assert.ok(!r.stdout.includes("\u001b"), "no escape character reaches the terminal");

  const log = join(dir, "log.jsonl");
  writeFileSync(log, ['{"speaker":"a","text":"alpha beta"}', "not json", "{}"].join("\n"));
  const skipped = recallRaw(["gamma", "--from", log]);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /^no hits$/m);
  assert.match(skipped.stdout, /skipped 2 line\(s\) that did not parse or held no text/);
});

test("recall raw: Claude Code transcripts of --project, and nothing to search is an error", (t) => {
  const config = mkdtempSync(join(tmpdir(), "raw-recall-claude-"));
  t.after(() => rmSync(config, { recursive: true, force: true }));
  const work = join(config, "work", "demo");
  mkdirSync(work, { recursive: true });
  const slug = work.replace(/[^A-Za-z0-9]/g, "-");
  mkdirSync(join(config, "projects", slug), { recursive: true });
  const entry = (type, text, i) =>
    JSON.stringify({
      type,
      sessionId: "S1",
      timestamp: `2026-11-0${i}T00:00:00Z`,
      message: { role: type, content: text },
    });
  writeFileSync(
    join(config, "projects", slug, "S1.jsonl"),
    [
      entry("user", "why is the flaky login test skipped?", 1),
      entry("assistant", "it races the token refresh", 2),
    ].join("\n"),
  );
  const env = { CLAUDE_CONFIG_DIR: config };
  const r = recallRaw(["flaky login", "--project", work], { env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /searched 1 session\(s\), 1 window\(s\): Claude Code transcripts of /);
  assert.match(r.stdout, /^1\. S1 {2}turns 1-2 /m);

  const none = recallRaw(["flaky login"], { cwd: config, env });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no session to search in Claude Code transcripts of .*--all-projects/);
  assert.equal(recallRaw(["flaky login", "--all-projects"], { cwd: config, env }).status, 0);
});

test("recall raw: usage errors exit 1 with a reason; --k matches MAX_K", async () => {
  const { COMMANDS } = await import("../src/commands.js");
  const k = COMMANDS.recall.flags.find((f) => f.flag.startsWith("--k "));
  assert.deepEqual(k.int, { min: 1, max: MAX_K });
  for (const [args, message] of [
    [["--from", FIXTURE], /name what to look for/],
    [["x", "--k", "0"], /--k must be a whole number from 1 to 100/],
    [["x", "--k", "101"], /--k must be a whole number from 1 to 100/],
    [["x", "--from", FIXTURE, "--all-projects"], /use one of --from, --project and --all-projects/],
    [["x", "--project", ROOT, "--all-projects"], /use one of/],
    [["x", "--from", join(ROOT, "no-such-log.jsonl")], /cannot read .*no-such-log\.jsonl: ENOENT/],
    [["x", "--lexicl"], /unknown flag --lexicl \(did you mean --lexical\?\)/],
    [["x", "--bogus", "--from", FIXTURE], /recall: unknown flag --bogus/],
  ]) {
    const r = recallRaw(args);
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.stdout}`);
    assert.equal(r.stdout, "", "nothing on stdout for a usage error");
    assert.match(r.stderr, message, args.join(" "));
  }
  // recall is not strict as a whole: only raw checks flags, so add keeps a dash-led fact
  // (test/recall.test.js runs that through the CLI).
  assert.equal(COMMANDS.recall.strict, false);
});
