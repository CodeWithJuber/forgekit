// src/certify/clarify.js is mizan-mind's clarification rule as pure functions: when wording has
// several plausible meanings, compare the complete answers; give the common answer when they
// agree, and when the choice changes the result ask the shortest question that separates the
// alternatives. Never a guess.
//
// The acceptance numbers are Frontier Research v2 §6, preregistered: a mismatch is a FINDING,
// never tuned away. Every test here is EXECUTED when this file runs.
//   [ESTABLISHED] the 32-pattern census, the brute-force exactness census, and the retrospective
//                 22 of 30 (transcribed from the kit's data/forgekit_ci.json).
//   [INFERENCE]   the 16 prospective runs: the raw v2 cohort file is not in the kit, so the cohort
//                 is rebuilt from the paper's stated structure.
import assert from "node:assert/strict";
import test from "node:test";
import {
  CI_MEANINGS,
  CI_QUESTIONS,
  CI_STATUSES,
  CLARIFY_CHECKER,
  CLARIFY_KIND,
  CLARIFY_VERSION,
  certifyCi,
  checkClarifyCertificate,
  ciStatusSet,
  clarificationTree,
  consensus,
  decideOrAsk,
  MAX_MEANINGS,
} from "../src/certify/clarify.js";
import { wilsonInterval } from "../src/mathcore/stats.js";
import { rng } from "./_prng.js";

// ---------------------------------------------------------------- data

// Transcribed from the kit's data/forgekit_ci.json (sha256 5092300507a7…ab998a, fetched
// 2026-11-30T18:11:57Z): [run id, complete, total_count, conclusion counts]. Job names are left
// out because every meaning reads only the set of statuses present.
const RETROSPECTIVE = [
  [46456653491, true, 7, { success: 7 }],
  [46456439783, true, 7, { success: 7 }],
  [46455244027, true, 7, { success: 7 }],
  [46440758802, true, 7, { failure: 1, success: 6 }],
  [46440298748, true, 7, { skipped: 1, success: 6 }],
  [46440171815, true, 7, { skipped: 1, success: 6 }],
  [46439188970, true, 7, { success: 7 }],
  [46439022220, false, 7, { success: 7 }],
  [46438235204, true, 7, { failure: 1, success: 6 }],
  [46436546268, true, 7, { failure: 2, success: 5 }],
  [46435876674, true, 7, { failure: 1, success: 6 }],
  [46419388745, true, 7, { success: 7 }],
  [46418944513, true, 7, { skipped: 1, success: 6 }],
  [46418843164, true, 7, { skipped: 1, success: 6 }],
  [46417306032, true, 7, { success: 7 }],
  [46416736062, true, 7, { skipped: 1, success: 6 }],
  [46415369580, true, 7, { success: 7 }],
  [46413553987, true, 7, { failure: 1, success: 6 }],
  [46412474590, true, 7, { success: 7 }],
  [46411909337, true, 7, { skipped: 1, success: 6 }],
  [46410891509, true, 7, { success: 7 }],
  [46410836107, true, 7, { success: 7 }],
  [46409577545, true, 7, { success: 7 }],
  [46407895276, true, 7, { failure: 1, success: 6 }],
  [46399955847, true, 7, { success: 7 }],
  [46399573768, true, 7, { skipped: 1, success: 6 }],
  [46399453222, true, 7, { skipped: 1, success: 6 }],
  [46398761450, true, 7, { success: 7 }],
  [46398474912, true, 7, { success: 7 }],
  [46396414766, true, 7, { success: 7 }],
  [46392512174, true, 7, { success: 7 }],
  [46392153487, false, 7, { skipped: 1, success: 6 }],
];

// Transcribed from the kit's data/forgekit_failed.json (sha256 68de873d784e…88684b): the v1
// failure-enriched cohort. This is NOT the v2 supplement (6 of whose 12 runs are new); the kit
// does not carry that file.
const FAILED_V1 = [
  [46361429826, true, 7, { failure: 1, success: 6 }],
  [46352216623, true, 7, { failure: 1, success: 6 }],
  [46351729594, true, 7, { failure: 3, success: 4 }],
  [46345228437, false, 0, {}],
  [46340429912, true, 7, { failure: 1, success: 6 }],
  [46340146997, true, 7, { failure: 1, success: 6 }],
  [46340046690, true, 7, { failure: 1, success: 6 }],
  [46294640780, true, 7, { failure: 1, success: 6 }],
  [46291230816, true, 7, { failure: 1, success: 6 }],
  [46290199892, true, 7, { failure: 1, success: 6 }],
  [46290128607, true, 7, { failure: 1, success: 6 }],
  [46289473117, true, 7, { failure: 1, success: 6 }],
];

/** A compact row back into the snapshot shape the CI adapter reads. */
const toRun = ([id, complete, total, counts]) => {
  const jobs = [];
  for (const [conclusion, k] of Object.entries(counts))
    for (let i = 0; i < k; i++) jobs.push({ id: `${id}-${jobs.length}`, conclusion });
  return { id, complete, total_count: total, jobs };
};

// [INFERENCE] v2 §6: 16 runs, all run-conclusion success, all with complete snapshots. 8 agree on
// the empty answer (every job successful). 8 disagree, each with six successful jobs and exactly
// one skipped job: Dependency review ×5, Test (Windows / Git Bash) ×3.
const JOB_NAMES = [
  "Smart test selection",
  "Dependency review",
  "Research (Python prototypes + recomputation)",
  "Quality gate / Full quality gate",
  "Test (Windows / Git Bash)",
  "Test (Node 22)",
  "Test (Node 24)",
];
const PROSPECTIVE = Array.from({ length: 16 }, (_, i) => {
  const skipped = i < 8 ? null : i < 13 ? "Dependency review" : "Test (Windows / Git Bash)";
  return {
    id: `prospective-${i}`,
    conclusion: "success",
    complete: true,
    total_count: JOB_NAMES.length,
    jobs: JOB_NAMES.map((name, j) => ({
      id: `prospective-${i}-${j}`,
      name,
      conclusion: name === skipped ? "skipped" : "success",
    })),
  };
});

// ---------------------------------------------------------------- helpers

/** Walk a decideOrAsk result as a user with one intended meaning who answers truthfully. */
const follow = (decision, meaningId, questions) => {
  const byId = new Map(questions.map((q) => [q.id, q]));
  let d = decision;
  let asked = 0;
  while (d.verdict === "ASK") {
    asked++;
    d = byId.get(d.question.id).splits(meaningId) ? d.next.yes : d.next.no;
  }
  return { final: d, asked };
};

/** Every leaf of a clarification tree. */
const leavesOf = (node) =>
  "question" in node ? [...leavesOf(node.yes), ...leavesOf(node.no)] : [node];

/** Score a cohort of snapshots the way v2 §6 does: agreement, then intent-instances. */
function scoreCohort(runs) {
  const s = {
    complete: 0,
    outcomes: { YES: 0, NO: 0, ASK: 0, DEFER: 0 },
    agree: 0,
    nonSuccess: 0,
    nonSuccessAgree: 0,
    optional: 0, // a non-failure, non-success job present
    optionalAgree: 0,
    intents: 0,
    correct: 0,
    questions: 0,
  };
  for (const run of runs) {
    const evidence = ciStatusSet(run);
    if (!evidence.ok) {
      s.outcomes.DEFER++;
      continue;
    }
    const statuses = evidence.statuses;
    s.complete++;
    const c = consensus(CI_MEANINGS, statuses);
    if (c.agree) {
      s.agree++;
      s.outcomes[c.answer ? "YES" : "NO"]++;
    } else s.outcomes.ASK++;
    if ([...statuses].some((x) => x !== "success")) {
      s.nonSuccess++;
      if (c.agree) s.nonSuccessAgree++;
    }
    if ([...statuses].some((x) => x !== "success" && x !== "failure")) {
      s.optional++;
      if (c.agree) s.optionalAgree++;
    }
    const decision = decideOrAsk(CI_MEANINGS, statuses, { questions: CI_QUESTIONS });
    for (const m of CI_MEANINGS) {
      const { final, asked } = follow(decision, m.id, CI_QUESTIONS);
      s.intents++;
      s.questions += asked;
      if (final.verdict === "ANSWER" && final.answer === m.answer(statuses)) s.correct++;
    }
  }
  return s;
}

/** The Wilson score interval from src/mathcore/stats.js, rounded to two places as v2 prints it. */
const wilson = (k, n) => {
  const { lower, upper } = wilsonInterval(k, n);
  return [lower, upper].map((x) => Math.round(x * 100) / 100);
};

const constant = (id, value) => ({ id, answer: () => value });

// ---------------------------------------------------------------- consensus

test("consensus gives the common answer when every meaning agrees", () => {
  const r = consensus([constant("a", 3), constant("b", 3)], null);
  assert.deepEqual(r, { agree: true, answer: 3, byMeaning: { a: 3, b: 3 }, groups: [["a", "b"]] });
});

test("consensus groups meanings by answer when they disagree, and gives no answer", () => {
  const meanings = [
    { id: "a", answer: (e) => e.x > 1 },
    { id: "b", answer: (e) => e.x > 5 },
    { id: "c", answer: (e) => e.x > 1 },
  ];
  const r = consensus(meanings, { x: 3 });
  assert.deepEqual(r, {
    agree: false,
    byMeaning: { a: true, b: false, c: true },
    groups: [["a", "c"], ["b"]],
  });
  assert.equal("answer" in r, false);
});

test("consensus compares complete answers by value, not by identity or key order", () => {
  const r = consensus(
    [constant("a", { p: 1, q: [1, 2] }), constant("b", { q: [1, 2], p: 1 })],
    null,
  );
  assert.equal(r.agree, true);
  assert.equal(consensus([constant("a", [1, 2]), constant("b", [2, 1])], null).agree, false);
  assert.equal(consensus([constant("a", 0), constant("b", false)], null).agree, false);
  assert.equal(consensus([constant("a", null), constant("b", "null")], null).agree, false);
});

test("consensus refuses malformed meanings instead of guessing", () => {
  assert.throws(() => consensus([], null), TypeError);
  assert.throws(() => consensus("ab", null), TypeError);
  assert.throws(() => consensus([constant("a", 1), constant("a", 1)], null), TypeError);
  assert.throws(() => consensus([{ id: "a" }], null), TypeError);
  assert.throws(() => consensus([{ id: "", answer: () => 1 }], null), TypeError);
  // An answer that is not a complete JSON value cannot be compared honestly.
  assert.throws(() => consensus([constant("a", undefined)], null), TypeError);
  assert.throws(() => consensus([constant("a", Number.NaN)], null), TypeError);
  assert.throws(() => consensus([constant("a", () => 1)], null), TypeError);
  assert.throws(() => consensus([constant("a", new Map())], null), TypeError);
});

// ---------------------------------------------------------------- clarificationTree

test("clarificationTree is a single leaf with zero questions when the meanings agree", () => {
  const t = clarificationTree([constant("a", 1), constant("b", 1)], null, { questions: [] });
  assert.deepEqual(t, {
    tree: { answer: 1, meanings: ["a", "b"] },
    expectedQuestions: 0,
    worstCase: 0,
    resolvable: true,
  });
});

// Four meanings with four different answers. qAD is the perfectly balanced first split, which a
// greedy "halve the mass" rule would take; it is optimal under a uniform prior but NOT under the
// skewed prior, where the exact optimum is the Huffman-shaped tree (1.9 < 2.0).
const FOUR = ["A", "B", "C", "D"].map((id) => constant(id, id));
const SPLIT = (members) => (id) => members.includes(id);
const FOUR_QUESTIONS = [
  { id: "qAD", text: "A or D?", splits: SPLIT(["A", "D"]) },
  { id: "qA", text: "A?", splits: SPLIT(["A"]) },
  { id: "qB", text: "B?", splits: SPLIT(["B"]) },
  { id: "qC", text: "C?", splits: SPLIT(["C"]) },
];

test("clarificationTree minimises expected questions exactly, not greedily", () => {
  const uniform = clarificationTree(FOUR, null, { questions: FOUR_QUESTIONS });
  assert.equal(uniform.tree.question.id, "qAD");
  assert.equal(uniform.expectedQuestions, 2);
  assert.equal(uniform.worstCase, 2);
  const prior = { A: 4, B: 3, C: 2, D: 1 };
  const skewed = clarificationTree(FOUR, null, { questions: FOUR_QUESTIONS, prior });
  assert.equal(skewed.tree.question.id, "qA");
  assert.ok(Math.abs(skewed.expectedQuestions - 1.9) < 1e-12, String(skewed.expectedQuestions));
  assert.equal(skewed.worstCase, 3);
  assert.equal(skewed.resolvable, true);
  // The tree is JSON: no functions leak out of the question objects.
  assert.deepEqual(JSON.parse(JSON.stringify(skewed.tree)), skewed.tree);
  assert.deepEqual(skewed.tree.question, { id: "qA", text: "A?" });
});

test("clarificationTree needs only the answer, not the meaning: same-answer meanings share a leaf", () => {
  const meanings = [constant("a", 1), constant("b", 1), constant("c", 2)];
  const questions = [
    { id: "q-ab", text: "a?", splits: SPLIT(["a"]) },
    { id: "q-c", text: "c?", splits: SPLIT(["c"]) },
  ];
  const t = clarificationTree(meanings, null, { questions });
  assert.deepEqual(t.tree, {
    question: { id: "q-c", text: "c?" },
    meanings: ["a", "b", "c"],
    yes: { answer: 2, meanings: ["c"] },
    no: { answer: 1, meanings: ["a", "b"] },
  });
  assert.equal(t.expectedQuestions, 1);
});

/** Independent oracle: enumerate every explicit tree and score it by simulation. */
function bruteForce(ids, answerOf, questions, weight) {
  const all = (members) => {
    if (new Set(members.map((id) => JSON.stringify(answerOf[id]))).size === 1) return [{ members }];
    const out = [];
    for (const q of questions) {
      const yes = members.filter((id) => q.splits(id));
      const no = members.filter((id) => !q.splits(id));
      if (yes.length === 0 || no.length === 0) continue;
      for (const a of all(yes)) for (const b of all(no)) out.push({ q, yes: a, no: b });
    }
    return out.length ? out : [{ members, unresolved: true }];
  };
  let best = null;
  for (const tree of all(ids)) {
    let cost = 0;
    let worst = 0;
    let unresolved = false;
    for (const id of ids) {
      let node = tree;
      let depth = 0;
      while (node.q) {
        node = node.q.splits(id) ? node.yes : node.no;
        depth++;
      }
      if (node.unresolved) unresolved = true;
      cost += weight[id] * depth;
      worst = Math.max(worst, depth);
    }
    if (!best || cost < best.cost || (cost === best.cost && worst < best.worst))
      best = { cost, worst, unresolved };
  }
  return best;
}

test("clarificationTree matches an exhaustive tree enumeration on 400 seeded instances", () => {
  const random = rng(65);
  const pick = (k) => Math.floor(random() * k);
  let resolvable = 0;
  for (let trial = 0; trial < 400; trial++) {
    const n = 2 + pick(4);
    const ids = Array.from({ length: n }, (_, i) => `m${i}`);
    const answerOf = Object.fromEntries(ids.map((id) => [id, pick(3)]));
    const meanings = ids.map((id) => constant(id, answerOf[id]));
    const questions = Array.from({ length: 1 + pick(4) }, (_, j) => {
      const yes = new Set(ids.filter(() => random() < 0.5));
      return { id: `q${j}`, text: `q${j}?`, splits: (id) => yes.has(id) };
    });
    const weight = Object.fromEntries(ids.map((id) => [id, trial % 2 ? 1 + pick(5) : 1]));
    const opts = trial % 2 ? { questions, prior: weight } : { questions };
    const got = clarificationTree(meanings, null, opts);
    const want = bruteForce(ids, answerOf, questions, weight);
    const total = ids.reduce((sum, id) => sum + weight[id], 0);
    assert.ok(Math.abs(got.expectedQuestions - want.cost / total) < 1e-12, `trial ${trial}`);
    assert.equal(got.worstCase, want.worst, `trial ${trial}`);
    assert.equal(got.resolvable, !want.unresolved, `trial ${trial}`);
    if (got.resolvable) resolvable++;
    // Soundness: every meaning that answers truthfully lands in a leaf that holds it, and a
    // resolved leaf carries exactly that meaning's answer.
    for (const id of ids) {
      let node = got.tree;
      while ("question" in node)
        node = questions.find((q) => q.id === node.question.id).splits(id) ? node.yes : node.no;
      assert.ok(node.meanings.includes(id));
      if ("answer" in node) assert.equal(node.answer, answerOf[id]);
    }
  }
  assert.ok(resolvable > 100 && resolvable < 400, `mix of cases: ${resolvable}`);
});

test("an inseparable pair of meanings is reported, never guessed: DEFER with the candidates", () => {
  const meanings = [constant("a", 1), constant("b", 2), constant("c", 2)];
  const questions = [{ id: "q-c", text: "c?", splits: SPLIT(["c"]) }];
  const t = clarificationTree(meanings, null, { questions });
  assert.equal(t.resolvable, false);
  assert.deepEqual(t.tree.no, {
    unresolved: [
      { answer: 1, meanings: ["a"] },
      { answer: 2, meanings: ["b"] },
    ],
    meanings: ["a", "b"],
  });
  const d = decideOrAsk(meanings, null, { questions });
  assert.equal(d.verdict, "ASK");
  assert.deepEqual(d.next.yes, { verdict: "ANSWER", answer: 2 });
  assert.equal(d.next.no.verdict, "DEFER");
  assert.deepEqual(d.next.no.candidates, t.tree.no.unresolved);
  // With no questions at all, disagreement defers at once.
  const none = decideOrAsk(meanings, null, {});
  assert.equal(none.verdict, "DEFER");
  assert.equal(typeof none.reason, "string");
  assert.equal("answer" in none, false);
});

test("clarificationTree validates priors, questions and size", () => {
  const two = [constant("a", 1), constant("b", 2)];
  const q = [{ id: "q", text: "a?", splits: SPLIT(["a"]) }];
  assert.throws(
    () => clarificationTree(two, null, { questions: q, prior: { a: -1, b: 1 } }),
    RangeError,
  );
  assert.throws(() => clarificationTree(two, null, { questions: q, prior: { a: 1 } }), RangeError);
  assert.throws(
    () => clarificationTree(two, null, { questions: q, prior: { a: 0, b: 0 } }),
    RangeError,
  );
  assert.throws(
    () => clarificationTree(two, null, { questions: q, prior: { a: 1, b: 1, z: 1 } }),
    RangeError,
  );
  assert.throws(
    () => clarificationTree(two, null, { questions: [{ id: "q", text: "?", splits: () => 1 }] }),
    TypeError,
  );
  assert.throws(() => clarificationTree(two, null, { questions: [q[0], q[0]] }), TypeError);
  assert.throws(
    () => clarificationTree(two, null, { questions: [{ id: "q", text: "?" }] }),
    TypeError,
  );
  const many = Array.from({ length: MAX_MEANINGS + 1 }, (_, i) => constant(`m${i}`, i));
  assert.throws(() => clarificationTree(many, null, { questions: [] }), RangeError);
  assert.equal(clarificationTree(many.slice(0, MAX_MEANINGS), null, {}).resolvable, false);
});

// ---------------------------------------------------------------- decideOrAsk

test("decideOrAsk answers when the meanings agree and asks the optimal first question when not", () => {
  assert.deepEqual(decideOrAsk([constant("a", 7), constant("b", 7)], null, {}), {
    verdict: "ANSWER",
    answer: 7,
  });
  const d = decideOrAsk(FOUR, null, {
    questions: FOUR_QUESTIONS,
    prior: { A: 4, B: 3, C: 2, D: 1 },
  });
  assert.equal(d.verdict, "ASK");
  assert.deepEqual(d.question, { id: "qA", text: "A?" });
  assert.deepEqual(d.next.yes, { verdict: "ANSWER", answer: "A" });
  assert.equal(d.next.no.verdict, "ASK");
  for (const m of FOUR) {
    const { final } = follow(d, m.id, FOUR_QUESTIONS);
    assert.deepEqual(final, { verdict: "ANSWER", answer: m.id });
  }
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
});

test("decideOrAsk evaluates each meaning's answer exactly once", () => {
  const calls = { a: 0, b: 0 };
  const meanings = ["a", "b"].map((id) => ({
    id,
    answer: () => {
      calls[id]++;
      return id;
    },
  }));
  decideOrAsk(meanings, null, { questions: [{ id: "q", text: "a?", splits: SPLIT(["a"]) }] });
  assert.deepEqual(calls, { a: 1, b: 1 });
});

// ---------------------------------------------------------------- the CI adapter

test("the CI table mirrors ci.py MEANINGS: four nested meanings, threshold questions in boundary order", () => {
  assert.deepEqual(
    [...CI_STATUSES],
    ["failure", "timed_out", "action_required", "cancelled", "skipped"],
  );
  assert.deepEqual(
    CI_MEANINGS.map((m) => m.id),
    ["strict", "plus-timeouts", "plus-cancelled", "plus-skipped"],
  );
  assert.deepEqual(
    CI_MEANINGS.map((m) => [...m.statuses]),
    [
      ["failure"],
      ["failure", "timed_out", "action_required"],
      ["failure", "timed_out", "action_required", "cancelled"],
      ["failure", "timed_out", "action_required", "cancelled", "skipped"],
    ],
  );
  assert.deepEqual(
    CI_QUESTIONS.map((q) => q.text),
    [
      "Should timed-out or action-required jobs count as needing attention?",
      "Should cancelled jobs count as needing attention?",
      "Should skipped jobs count as needing attention?",
    ],
  );
  // Boundary k is a threshold: meanings before it say no, meanings from it on say yes.
  CI_QUESTIONS.forEach((q, k) => {
    assert.deepEqual(
      CI_MEANINGS.map((m) => q.splits(m.id)),
      CI_MEANINGS.map((_, i) => i > k),
    );
  });
  assert.throws(() => CI_QUESTIONS[0].splits("lenient"), RangeError);
  assert.ok(Object.isFrozen(CI_MEANINGS) && Object.isFrozen(CI_QUESTIONS));
  assert.ok(CI_MEANINGS.every((m) => Object.isFrozen(m) && Object.isFrozen(m.statuses)));
  assert.equal(CI_MEANINGS[1].answer(new Set(["success", "timed_out"])), true);
  assert.equal(CI_MEANINGS[0].answer(["success", "timed_out"]), false);
});

test("exhaustive: all 32 presence patterns of the five non-success statuses resolve every intent", () => {
  let agree = 0;
  let disagree = 0;
  let intents = 0;
  let correct = 0;
  let questions = 0;
  for (let mask = 0; mask < 32; mask++) {
    const statuses = new Set(["success", ...CI_STATUSES.filter((_, i) => mask & (1 << i))]);
    const t = clarificationTree(CI_MEANINGS, statuses, { questions: CI_QUESTIONS });
    const c = consensus(CI_MEANINGS, statuses);
    // No pattern leaves two answers unseparated: every leaf is resolved and single-valued.
    assert.equal(t.resolvable, true, `pattern ${mask}`);
    for (const leaf of leavesOf(t.tree)) {
      assert.ok("answer" in leaf, `pattern ${mask}`);
      for (const id of leaf.meanings) assert.equal(c.byMeaning[id], leaf.answer);
    }
    const answers = CI_MEANINGS.map((m) => m.answer(statuses));
    const d = decideOrAsk(CI_MEANINGS, statuses, { questions: CI_QUESTIONS });
    if (c.agree) {
      agree++;
      assert.deepEqual(d, { verdict: "ANSWER", answer: c.answer });
      assert.equal(t.worstCase, 0);
    } else {
      disagree++;
      // Nested meanings flip once: two groups, one threshold question at the flip.
      const flip = answers.indexOf(true);
      assert.deepEqual(
        answers,
        CI_MEANINGS.map((_, i) => i >= flip),
      );
      assert.equal(c.groups.length, 2);
      assert.equal(d.question.id, CI_QUESTIONS[flip - 1].id);
      assert.equal(t.expectedQuestions, 1);
      assert.equal(t.worstCase, 1);
    }
    for (const m of CI_MEANINGS) {
      const { final, asked } = follow(d, m.id, CI_QUESTIONS);
      intents++;
      questions += asked;
      if (final.verdict === "ANSWER" && final.answer === m.answer(statuses)) correct++;
    }
  }
  assert.deepEqual(
    { agree, disagree, intents, correct, questions },
    { agree: 17, disagree: 15, intents: 128, correct: 128, questions: 60 },
  );
});

test("retrospective (v1): 22 of 30 complete snapshots agree; 120 of 120 intents resolve [ESTABLISHED]", () => {
  const s = scoreCohort(RETROSPECTIVE.map(toRun));
  assert.equal(s.complete, 30);
  // The kit's results/evidence.json: forgekit_ci 32 runs → NO 16, YES 6, ASK 8, DEFER 2.
  assert.deepEqual(s.outcomes, { YES: 6, NO: 16, ASK: 8, DEFER: 2 });
  assert.equal(s.agree, 22);
  // v2 Appendix A, v1 column: "6/14 informative" (runs with any non-success job).
  assert.deepEqual([s.nonSuccessAgree, s.nonSuccess], [6, 14]);
  assert.deepEqual([s.optionalAgree, s.optional], [0, 8]);
  // v2 Appendix A: "120/120 intent-instances (v1)".
  assert.deepEqual([s.correct, s.intents], [120, 120]);
  assert.equal(s.questions, 32);
  assert.deepEqual(wilson(22, 30), [0.56, 0.86]);
});

test("the v1 failure-enriched cohort agrees on every complete snapshot (11 of 11)", () => {
  const s = scoreCohort(FAILED_V1.map(toRun));
  assert.deepEqual(s.outcomes, { YES: 11, NO: 0, ASK: 0, DEFER: 1 });
  assert.deepEqual([s.agree, s.complete], [11, 11]);
  assert.deepEqual([s.correct, s.intents, s.questions], [44, 44, 0]);
});

test("prospective (v2 §6): 8 of 16 agree, 0 of 8 informative, 64 intents with 32 questions [INFERENCE]", () => {
  const s = scoreCohort(PROSPECTIVE);
  assert.equal(s.complete, 16);
  assert.deepEqual(s.outcomes, { YES: 0, NO: 8, ASK: 8, DEFER: 0 });
  assert.deepEqual([s.agree, s.complete], [8, 16]);
  assert.deepEqual([s.optionalAgree, s.optional], [0, 8]);
  assert.deepEqual([s.nonSuccessAgree, s.nonSuccess], [0, 8]);
  assert.deepEqual([s.correct, s.intents], [64, 64]);
  assert.equal(s.questions, 32);
  assert.equal(s.questions / s.intents, 0.5);
  assert.deepEqual(wilson(8, 16), [0.28, 0.72]);
  assert.deepEqual(wilson(0, 8), [0, 0.32]);
  // Each disagreeing run splits {strict, plus-timeouts, plus-cancelled} from {plus-skipped} and
  // is settled by the one skipped-threshold question.
  for (const run of PROSPECTIVE.slice(8)) {
    const { statuses } = ciStatusSet(run);
    const c = consensus(CI_MEANINGS, statuses);
    assert.deepEqual(c.groups, [["strict", "plus-timeouts", "plus-cancelled"], ["plus-skipped"]]);
    const d = decideOrAsk(CI_MEANINGS, statuses, { questions: CI_QUESTIONS });
    assert.deepEqual(d, {
      verdict: "ASK",
      question: { id: "count-skipped", text: "Should skipped jobs count as needing attention?" },
      next: { yes: { verdict: "ANSWER", answer: true }, no: { verdict: "ANSWER", answer: false } },
    });
  }
});

test("ciStatusSet defers on incomplete or malformed snapshots, as ci.py job_oracle does", () => {
  const good = {
    complete: true,
    total_count: 2,
    jobs: [
      { id: 1, conclusion: "success" },
      { id: 2, conclusion: "neutral" },
    ],
  };
  const r = ciStatusSet(good);
  assert.equal(r.ok, true);
  assert.deepEqual([...r.statuses], ["success"]);
  const bad = [
    null,
    "run",
    { ...good, complete: false },
    { ...good, total_count: 3 },
    { ...good, jobs: [], total_count: 0 },
    {
      ...good,
      jobs: [
        { id: 1, conclusion: "success" },
        { id: 1, conclusion: "failure" },
      ],
    },
    { ...good, jobs: [{ id: 1, conclusion: "success" }, { conclusion: "failure" }] },
    {
      ...good,
      jobs: [
        { id: 1, conclusion: "success" },
        { id: 2, conclusion: "stale" },
      ],
    },
    { ...good, jobs: [{ id: 1, conclusion: "success" }, { id: 2 }] },
  ];
  for (const run of bad) {
    const d = ciStatusSet(run);
    assert.equal(d.ok, false, JSON.stringify(run));
    assert.ok(typeof d.reason === "string" && d.reason.length > 0);
    assert.equal("statuses" in d, false);
  }
});

// ---------------------------------------------------------------- the certificate

const ENVELOPE_KEYS = [
  "answer",
  "assumptions",
  "checker",
  "kind",
  "question",
  "version",
  "witness",
];

test("certifyCi emits the shared envelope with kind clarify, and the checker accepts it", () => {
  assert.equal(CLARIFY_KIND, "clarify");
  assert.equal(CLARIFY_VERSION, 1);
  const ask = certifyCi(["success", "skipped"]);
  assert.deepEqual(Object.keys(ask).sort(), ENVELOPE_KEYS);
  assert.equal(ask.kind, "clarify");
  assert.equal(ask.version, 1);
  assert.deepEqual(ask.checker, CLARIFY_CHECKER);
  assert.deepEqual(ask.question, { table: "ci-attention", statuses: ["skipped", "success"] });
  assert.equal(ask.answer, "ASK");
  assert.deepEqual(ask.witness.groups, [
    ["strict", "plus-timeouts", "plus-cancelled"],
    ["plus-skipped"],
  ]);
  assert.equal(ask.witness.tree.question.id, "count-skipped");
  assert.equal(ask.witness.expectedQuestions, 1);
  assert.equal(ask.witness.worstCase, 1);
  assert.ok(ask.assumptions.length > 0 && ask.assumptions.every((a) => typeof a === "string"));
  assert.deepEqual(checkClarifyCertificate(ask), { ok: true });
  assert.deepEqual(checkClarifyCertificate(JSON.parse(JSON.stringify(ask))), { ok: true });

  const yes = certifyCi(new Set(["failure", "success", "skipped"]));
  assert.equal(yes.answer, "YES");
  assert.equal("tree" in yes.witness, false);
  assert.deepEqual(checkClarifyCertificate(yes), { ok: true });
  const no = certifyCi(["neutral", "success"]);
  assert.equal(no.answer, "NO");
  assert.deepEqual(no.question.statuses, ["success"]);
  assert.deepEqual(checkClarifyCertificate(no), { ok: true });
});

test("certifyCi refuses evidence it cannot certify", () => {
  assert.throws(() => certifyCi(["success", "stale"]), TypeError);
  assert.throws(() => certifyCi([]), RangeError);
  assert.throws(() => certifyCi("success"), TypeError);
});

test("checkClarifyCertificate rejects a tampered, malformed or suboptimal certificate", () => {
  const ask = certifyCi(["success", "timed_out"]);
  const tamper = (edit) => {
    const c = structuredClone(ask);
    edit(c);
    return c;
  };
  const cases = {
    kind: tamper((c) => {
      c.kind = "reach";
    }),
    version: tamper((c) => {
      c.version = 2;
    }),
    checker: tamper((c) => {
      c.checker = { name: "other", version: 1 };
    }),
    answer: tamper((c) => {
      c.answer = "YES";
    }),
    byMeaning: tamper((c) => {
      c.witness.byMeaning.strict = true;
    }),
    groups: tamper((c) => {
      c.witness.groups = [["strict", "plus-timeouts", "plus-cancelled", "plus-skipped"]];
    }),
    leafAnswer: tamper((c) => {
      c.witness.tree.yes.answer = false;
    }),
    leafMeanings: tamper((c) => {
      c.witness.tree.no.meanings = [];
    }),
    questionText: tamper((c) => {
      c.witness.tree.question.text = "Should failed jobs count?";
    }),
    questionId: tamper((c) => {
      c.witness.tree.question.id = "count-everything";
    }),
    expected: tamper((c) => {
      c.witness.expectedQuestions = 0.5;
    }),
    assumptions: tamper((c) => {
      c.assumptions = [];
    }),
    extraKey: tamper((c) => {
      c.note = "trust me";
    }),
    // The status list must be canonical (sorted, unique), and must be the evidence the
    // witness was computed from.
    unsortedStatuses: tamper((c) => {
      c.question.statuses = ["timed_out", "success"];
    }),
    otherEvidence: tamper((c) => {
      c.question.statuses = ["cancelled", "success"];
    }),
    table: tamper((c) => {
      c.question.table = "other";
    }),
    // Sound but not optimal: ask the skipped boundary first, then the timeout boundary.
    suboptimal: tamper((c) => {
      const all = ["strict", "plus-timeouts", "plus-cancelled"];
      c.witness.tree = {
        question: { id: "count-skipped", text: "Should skipped jobs count as needing attention?" },
        meanings: [...all, "plus-skipped"],
        yes: { answer: true, meanings: ["plus-skipped"] },
        no: {
          question: CI_QUESTIONS.map(({ id, text }) => ({ id, text }))[0],
          meanings: all,
          yes: { answer: true, meanings: ["plus-timeouts", "plus-cancelled"] },
          no: { answer: false, meanings: ["strict"] },
        },
      };
      c.witness.expectedQuestions = 1.75;
      c.witness.worstCase = 2;
    }),
  };
  for (const [name, cert] of Object.entries(cases)) {
    const r = checkClarifyCertificate(cert);
    assert.equal(r.ok, false, name);
    assert.ok(typeof r.reason === "string" && r.reason.length > 0, name);
  }
  for (const junk of [null, "cert", 7, [], {}])
    assert.equal(checkClarifyCertificate(junk).ok, false);
  assert.deepEqual(checkClarifyCertificate(ask), { ok: true });
});

test("reserved meaning ids are refused, so byMeaning can never lose a meaning", () => {
  // Regression: an id "__proto__" was dropped from byMeaning and could replace its prototype.
  for (const id of ["__proto__", "constructor", "prototype"]) {
    const meanings = [constant(id, { polluted: true }), constant("b", 1)];
    assert.throws(() => consensus(meanings, null), TypeError, id);
    assert.throws(() => clarificationTree(meanings, null), TypeError, id);
    assert.throws(() => decideOrAsk(meanings, null), TypeError, id);
  }
  // Ordinary ids that merely contain those words are fine, and every meaning is kept.
  const r = consensus([constant("proto", 1), constant("__proto__x", 2)], null);
  assert.deepEqual(Object.keys(r.byMeaning), ["proto", "__proto__x"]);
  assert.equal({}.polluted, undefined);
});
