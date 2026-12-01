import assert from "node:assert/strict";
import test from "node:test";
import { pack, score, tokenCount } from "./scoring.mjs";
import { clusterInterval, pairedInference } from "./statistics.mjs";

const item = (text, turn = 1, session = "s") => ({ text, refs: [{ session, turn }] });
const anchor = (quote, turn = 1, session = "s") => ({ session, turn, quote });
const ask = (gold, hazards = []) => ({ gold, hazards });

test("GPT-2 ordinary-text vectors from openai/tiktoken and the OpenAI cookbook", () => {
  for (const [text, count] of [
    ["", 0],
    ["hello world", 2],
    ["antidisestablishmentarianism", 5],
    ["2 + 2 = 4", 5],
    ["お誕生日おめでとう", 14],
    ["0000000000000000", 1],
    ["00000000000000000", 3],
    ["<|endoftext|>", 7],
  ])
    assert.equal(tokenCount(text), count, JSON.stringify(text));
});

test("budget charges the exact serialized context, including Unicode and whitespace boundaries", () => {
  const samples = [
    "hi",
    "hello ",
    " \tA",
    "\nB",
    "C\n",
    "قال",
    "北",
    "🐈",
    "A\u0085",
    "\u00A0B",
    "'s",
  ];
  for (const a of samples) {
    for (const b of samples) {
      const candidates = [item(a), item(b), item("end")];
      for (const budget of [0, 1, 2, 4, 6, 8, 15, 64]) {
        const packed = pack(candidates, budget);
        const exact = packed.items.map((entry) => entry.text).join("\n\n");
        assert.equal(packed.tokens, tokenCount(exact), JSON.stringify(exact));
        assert.ok(packed.tokens <= budget);
      }
    }
  }
});

test("oversized hits are skipped and a sliding suffix stops at its first nonfitting turn", () => {
  const ranked = [item("antidisestablishmentarianism"), item("hi")];
  assert.deepEqual(
    pack(ranked, 1).items.map((i) => i.text),
    ["hi"],
  );
  assert.equal(pack(ranked, 1, { contiguous: true }).items.length, 0);
});

test("budget dropout is distinguishable from a no-candidate abstention", () => {
  const absent = ask([]);
  assert.deepEqual(score(pack([], 4), absent), {
    complete: null,
    hazard: 0,
    abstained: 1,
    emptyContext: 1,
  });
  assert.deepEqual(score(pack([item("hello world")], 1), absent), {
    complete: null,
    hazard: 0,
    abstained: 0,
    emptyContext: 1,
  });
  assert.equal(score(pack([item("hi")], 0), absent).abstained, 0);
});

test("stale and complete evidence can both be exposed; duplicate hits do not satisfy another anchor", () => {
  const query = ask(
    [[anchor("20"), anchor("latest", 2)], [anchor("fixed", 3)]],
    [anchor("stale", 4)],
  );
  const repeated = [item("20"), item("20"), item("latest", 1, "wrong"), item("stale", 4)];
  assert.equal(score(pack(repeated, 50), query).complete, 0);
  const both = score(pack([...repeated, item("latest", 2)], 50), query);
  assert.equal(both.complete, 1);
  assert.equal(both.hazard, 1);
  assert.equal(score(pack([item("fixed", 3)], 50), query).complete, 1);
});

test("multi-turn quote must occur in the correct rendered part, including for overlapping native chunks", () => {
  const mixed = {
    text: "release: stage\nreview: production",
    refs: [
      { session: "s", turn: 1 },
      { session: "s", turn: 2 },
    ],
    parts: [
      { session: "s", turn: 1, text: "release: stage" },
      { session: "s", turn: 2, text: "review: production" },
    ],
  };
  const question = ask([[anchor("production", 1)]]);
  assert.equal(score(pack([mixed, mixed], 100), question).complete, 0);
  assert.equal(score(pack([mixed], 100), ask([[anchor("release: stage approved")]])).complete, 0);
  const forged = { ...mixed, parts: [{ session: "s", turn: 1, text: "stage approved" }] };
  assert.throws(() => score(pack([forged], 100), question), /outside the delivered context/);
});

test("percentile intervals use clusters and return null bounds for insufficient replication", () => {
  assert.deepEqual(clusterInterval([], { draws: 100 }), {
    estimate: null,
    lower: null,
    upper: null,
    n: 0,
    draws: 0,
  });
  assert.equal(clusterInterval([0.2]).lower, null);
  const equal = clusterInterval([0.5, 0.5, 0.5], { draws: 100 });
  assert.deepEqual([equal.estimate, equal.lower, equal.upper], [0.5, 0.5, 0.5]);
  const pair = clusterInterval([0, 1], { seed: 12, draws: 1000 });
  assert.deepEqual([pair.estimate, pair.lower, pair.upper], [0.5, 0, 1]);
  assert.throws(() => clusterInterval([null]), /Invalid cluster means/);
});

test("exact two-sided paired sign flip includes ties and Monte Carlo inference is deterministic", () => {
  const exact = pairedInference([1, 1, 1, 1, 0], { draws: 100, seed: 9 });
  assert.deepEqual(
    [exact.estimate, exact.pValue, exact.permutations, exact.exact],
    [0.8, 0.125, 16, true],
  );
  assert.equal(pairedInference([1, -1]).pValue, 1);
  assert.equal(pairedInference([0, 0]).pValue, 1);
  const differences = Array.from({ length: 18 }, (_, i) => (i + 1) / 21);
  const settings = { draws: 250, seed: 421 };
  const mc = pairedInference(differences, settings);
  assert.deepEqual(mc, pairedInference(differences, settings));
  assert.equal(mc.exact, false);
  assert.equal(mc.permutations, 250);
  assert.ok(mc.pValue >= 1 / 251);
});
