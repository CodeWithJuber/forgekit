import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, chunkSessions, MAX_K, rawRecall, terms } from "../../src/raw_recall.js";
import { embeddingInputs, embeddingQueryInputs, prepareMethods } from "./methods.mjs";
import { latentIndex } from "./semantic.mjs";

const session = (id, bodies, summary) => ({
  id,
  summary,
  turns: bodies.map((text, i) => ({ turn: i + 1, speaker: "user", text })),
});

test("native windows keep exactly production ranking, text and visible per-turn fragments", async () => {
  const sessions = [
    session("A", ["Important migration decision. ".repeat(50), "The new release colour is green."]),
    session("B", ["A previous release used blue.", "The service is called north."]),
  ];
  const query = "release decision";
  const index = buildIndex(chunkSessions(sessions));
  assert.ok(
    index.chunks.some(
      (row) => row.text.length < sessions[0].turns[0].text.length && row.turnMeta[0].turn === 1,
    ),
  );
  const vectors = new Map(
    [...embeddingInputs(sessions), ...embeddingQueryInputs(query)].map((text, i) => [
      text,
      Float32Array.of(Math.cos(i), Math.sin(i)),
    ]),
  );
  const vectorFor = (text) => vectors.get(text);
  const methods = await prepareMethods(sessions, { vectorFor });
  for (const [name, embed] of [
    ["forgekit", undefined],
    ["forgekit-minilm", (texts) => texts.map((text) => Array.from(vectorFor(text)))],
  ]) {
    const hits = rawRecall(index, query, { k: MAX_K, embed }).results;
    const result = await methods.find((m) => m.name === name).retrieve(query);
    assert.deepEqual(
      result.map((r) => r.text),
      hits.map((h) => h.text),
    );
    result.forEach((candidate, i) => {
      const hit = hits[i];
      const refs = hit.turnMeta.map(({ turn }) => ({ session: hit.session, turn }));
      assert.deepEqual(candidate.refs, refs);
      assert.deepEqual(
        candidate.parts.map(({ session, turn }) => ({ session, turn })),
        refs,
      );
      assert.equal(candidate.parts.map((p) => p.text).join("\n"), hit.text);
    });
  }
});

test("summary methods ignore annotations and published text never invents turn alignments", async () => {
  const history = [
    session(
      "A",
      ["First greeting.", "We decided on an emerald train.", "Goodbye."],
      "The team chose the emerald train.",
    ),
  ];
  const poison = structuredClone(history);
  poison[0].gold = [{ turn: 3, quote: "Goodbye." }];
  poison[0].turns[2].answer = "emerald";
  const left = await prepareMethods(history);
  const right = await prepareMethods(poison);
  for (const name of [
    "rolling-summary",
    "centroid-summary",
    "published-summary-route",
    "published-summary-text",
  ]) {
    const a = await left.find((method) => method.name === name).retrieve("emerald");
    const b = await right.find((method) => method.name === name).retrieve("emerald");
    assert.deepEqual(a, b);
    assert.ok(a.length > 0);
    if (name === "published-summary-text") {
      assert.ok(a.every((item) => !item.refs.length && !item.parts.length));
    } else {
      assert.deepEqual(a[0].refs, [{ session: "A", turn: 2 }]);
    }
  }
});

test("dense cache input includes only redacted text and dense arms fail closed", async () => {
  const secret = `ghp_${"dummy".repeat(5)}`;
  const history = [session("A", [`Migration note ${secret}`], `Migration note ${secret}`)];
  const q = `Migration ${"x ".repeat(1200)}${secret}`;
  const inputs = [...embeddingInputs(history), ...embeddingQueryInputs(q)];
  assert.equal(embeddingQueryInputs(q).length, 2);
  assert.ok(inputs.every((text) => !text.includes(secret)));
  const methods = await prepareMethods(history);
  const summary = methods.find((m) => m.name === "published-summary-text").retrieve("migration");
  assert.ok(summary.length && summary.every((s) => !s.text.includes(secret)));
  await assert.rejects(
    () => prepareMethods(history, { vectorFor: () => undefined }),
    /Missing dense vector/,
  );
  await assert.rejects(
    () => prepareMethods(history, { vectorFor: () => [0, 3] }),
    /unit-normalized/,
  );
  const allowed = new Set(embeddingInputs(history));
  const dense = await prepareMethods(history, {
    vectorFor: (text) => (allowed.has(text) ? [1, 0] : null),
  });
  for (const name of ["minilm", "minilm-rrf", "forgekit-minilm"]) {
    assert.throws(
      () => dense.find((m) => m.name === name).retrieve("absent"),
      /Missing dense vector/,
    );
  }
});

test("sliding window proposes a single reverse-time suffix with the registered depth ceiling", async () => {
  const history = [
    session(
      "A",
      Array.from({ length: 105 }, (_, i) => `Entry ${i}`),
    ),
    session("B", ["Last message."]),
  ];
  const sliding = (await prepareMethods(history)).find((m) => m.name === "sliding-window");
  assert.equal(sliding.packing, "contiguous");
  const rows = await sliding.retrieve("unrelated words");
  assert.equal(rows.length, MAX_K);
  assert.deepEqual(rows[0].refs, [{ session: "B", turn: 1 }]);
  assert.deepEqual(rows.at(-1).refs, [{ session: "A", turn: 7 }]);
  assert.deepEqual(rows, await sliding.retrieve("entry"));
});

test("latent semantics is deterministic, handles sparse histories, and can rank without a shared word", () => {
  const docs = [
    "car wheel road",
    "auto wheel road",
    "car auto vehicle",
    "auto vehicle highway",
    "space star sun",
    "moon space star",
    "universe space moon",
    "moon planet sun",
  ].map((text) => ({ text }));
  const scores = latentIndex(docs, terms)("car");
  assert.deepEqual(scores, latentIndex(docs, terms)("car"));
  assert.ok(scores[1] > scores[4]);
  assert.ok(!terms(docs[1].text).includes("car"));
  assert.deepEqual(latentIndex([], terms)("nothing"), []);
  const duplicate = latentIndex([{ text: "train" }, { text: "train" }, { text: "a" }], terms);
  assert.ok(duplicate("train").every(Number.isFinite));
  assert.deepEqual(duplicate("no-match"), [0, 0, 0]);
});

test("native depth and diversity ablations preserve their matched evidence units", async () => {
  const history = [
    session(
      "A",
      Array.from({ length: 40 }, (_, i) => `${"review ".repeat(60)} sequence ${i}`),
    ),
  ];
  const chunks = chunkSessions(history);
  const index = buildIndex(chunks);
  const methods = await prepareMethods(history);
  const defaultHits = rawRecall(index, "review").results;
  const nativeDefault = methods.find((m) => m.name === "forgekit-default-k").retrieve("review");
  assert.deepEqual(
    nativeDefault.map((r) => r.text),
    defaultHits.map((h) => h.text),
  );
  assert.equal(nativeDefault.length, 10);
  const noDiversity = methods.find((m) => m.name === "chunk-bm25").retrieve("review");
  const scores = rawRecall(index, "review", { k: MAX_K }).results;
  const order = scores.toSorted((a, b) => b.scores.bm25 - a.scores.bm25 || a.seq - b.seq);
  assert.deepEqual(
    noDiversity.map((c) => c.text),
    order.map((h) => h.text),
  );
  assert.ok(noDiversity.length > 10);
});
