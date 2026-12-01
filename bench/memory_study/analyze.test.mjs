import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "./analyze.mjs";

function trial(overrides = {}) {
  return {
    corpus: "locomo",
    split: "test",
    budget: 512,
    method: "forgekit",
    workspace: "d0",
    cluster: "d0",
    question: "1",
    kind: "test",
    multi: false,
    annotatedHazard: false,
    answerable: true,
    surfaceOnly: false,
    complete: 0,
    hazard: 0,
    abstained: 0,
    emptyContext: 0,
    surface: null,
    gateAbstained: 0,
    tokens: 10,
    ...overrides,
  };
}

test("endpoints exclude ineligible rows and distinguish criteria for abstention", () => {
  const rows = [
    trial({
      tokens: 512,
      complete: 1,
      gateAbstained: 1,
      surface: 1,
      annotatedHazard: true,
      hazard: 1,
    }),
    trial({ question: "2", answerable: false, complete: 1, emptyContext: 1, gateAbstained: 1 }),
    trial({
      question: "3",
      answerable: false,
      complete: null,
      abstained: 1,
      emptyContext: 1,
      gateAbstained: null,
    }),
    trial({ question: "4", method: "abstract", complete: null, surfaceOnly: true, surface: 0 }),
  ];
  const { groups, slices, primary } = analyze(rows);
  const group = groups.find((g) => g.method === "forgekit");
  assert.equal(primary, null);
  assert.deepEqual(group.completeMicro, { hits: 1, n: 1, rate: 1 });
  assert.deepEqual(group.hazard, { hits: 1, n: 1, rate: 1 });
  assert.deepEqual(group.unanswerableAbstention, { hits: 1, n: 2, rate: 0.5 });
  assert.equal(group.unanswerableEmpty.rate, 1);
  assert.equal(group.gateUnanswerableAbstention.n, 1);
  assert.equal(group.gateRetainedComplete.rate, 0);
  assert.equal(group.answerSurface.n, 1);
  assert.equal(group.answerableTokens.mean, 512);
  assert.deepEqual(group.fullBudget, { hits: 1, n: 3, rate: 1 / 3 });
  const abstract = groups.find((g) => g.method === "abstract");
  assert.equal(abstract.complete.estimate, null);
  assert.equal(abstract.answerSurface.rate, 0);
  assert.ok(
    slices.some((s) => s.method === "forgekit" && s.dimension === "multi" && s.value === false),
  );
});

test("primary pairs the same questions and gives equal weight to unequal-size dialogues", () => {
  const rows = [];
  for (let cluster = 0; cluster < 10; cluster++) {
    for (let question = 0; question < (cluster === 0 ? 10 : 1); question++) {
      const id = { workspace: `ws${cluster}`, cluster: `d${cluster}`, question: String(question) };
      rows.push(
        trial({ ...id, complete: Number(cluster === 0) }),
        trial({ ...id, method: "bm25" }),
      );
    }
  }
  const { primary, groups } = analyze(rows);
  assert.equal(primary.inference.n, 10);
  assert.equal(primary.inference.estimate, 0.1);
  assert.equal(primary.decision, "inconclusive");
  assert.equal(primary.clusterDifferences[0].questions, 10);
  assert.equal(groups.find((g) => g.method === "forgekit").completeMicro.rate, 10 / 19);
  assert.deepEqual(analyze(rows.toReversed()).primary, primary);
  assert.equal(analyze(rows.slice(1)).primary, null);
  assert.equal(analyze(rows.filter((r) => r.cluster !== "d0")).primary, null);
  const reversal = analyze(
    rows.map((r) => ({ ...r, complete: Number(r.method === "bm25") })),
  ).primary;
  assert.equal(reversal.decision, "falsified");
  assert.equal(reversal.bm25Advantage, true);
});
