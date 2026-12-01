// src/certify/index.js: every kind's independent checker is registered with the core registry,
// and the one kind it adds itself, "fsm-learned": a machine learned from queries, certified
// only under its stated state bound.
//
// Labels: [ESTABLISHED] = checked here against the kit's machines; [NEGATIVE RESULT] = a test
// that shows what the certificate does NOT claim. Every test here is EXECUTED.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decideAttention } from "../src/certify/ci_attention.js";
import { certifyCi } from "../src/certify/clarify.js";
import { checkCertificate } from "../src/certify/core.js";
import { equivalent, fsmCertificate, learn, learnByProbing, run } from "../src/certify/fsm.js";
import {
  CERTIFY_KINDS,
  checkerKinds,
  checkLearnedCertificate,
  LEARNED_CHECKER,
  LEARNED_KIND,
  learnedAssumptions,
  learnedCertificate,
} from "../src/certify/index.js";
import { decideReach, fromEdges } from "../src/certify/reach.js";

const w = (s) => [...s].map(Number);
const clone = (x) => JSON.parse(JSON.stringify(x));

// The kit's machines (evidence.json, length_four_necessary; run_study.late_trigger).
const LEFT = {
  start: 0,
  outputs: [0, 0, 1],
  transitions: [
    [0, 1],
    [0, 2],
    [0, 0],
  ],
};
const RIGHT = {
  start: 0,
  outputs: [0, 0, 1],
  transitions: [
    [0, 1],
    [0, 2],
    [0, 1],
  ],
};
const LATE = {
  start: 0,
  outputs: [0, 0, 0, 0, 0, 1],
  transitions: [
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 0],
    [5, 0],
    [5, 0],
  ],
};
const query = (m) => (word) => run(m, word);
const teacher = (m) => (h) => {
  const r = equivalent(m, h);
  return r.equal ? null : r.word;
};

const GRAPH = fromEdges([
  ["plan", "build"],
  ["build", "test"],
  ["test", "deploy"],
  ["docs", "plan"],
]);

test("index registers an independent checker for every kind", () => {
  assert.deepEqual(CERTIFY_KINDS, [
    "ci-attention",
    "clarify",
    "fsm-equivalence",
    "fsm-learned",
    "reach",
  ]);
  for (const kind of CERTIFY_KINDS) assert.ok(checkerKinds().includes(kind), kind);
});

test("reach: checked against the graph in the context; a missing graph fails closed", () => {
  const yes = decideReach(GRAPH, "plan", "deploy").certificate;
  const no = decideReach(GRAPH, "deploy", "plan").certificate;
  assert.equal(checkCertificate(yes, { graph: GRAPH }).ok, true);
  assert.equal(checkCertificate(no, { graph: GRAPH }).ok, true);
  for (const context of [undefined, {}, { graph: null }]) {
    const r = checkCertificate(yes, context);
    assert.equal(r.ok, false);
    assert.match(r.reason, /no graph was given/);
  }
  const forged = clone(yes);
  forged.witness = ["plan", "deploy"];
  const r = checkCertificate(forged, { graph: GRAPH });
  assert.equal(r.ok, false);
  assert.match(r.reason, /does not hold/);
  // A NO certificate checked against a graph where the cut is no longer closed.
  const wider = fromEdges([...GRAPH.edges].flatMap(([a, bs]) => [...bs].map((b) => [a, b])));
  /** @type {Set<string>} */ (wider.edges.get("deploy")).add("plan");
  assert.equal(checkCertificate(no, { graph: wider }).ok, false);
});

test("fsm-equivalence and clarify go through the registry unchanged", () => {
  const yes = fsmCertificate(LEFT, { ...LEFT });
  const no = fsmCertificate(LEFT, RIGHT);
  assert.equal(checkCertificate(yes).ok, true);
  assert.equal(checkCertificate(no).ok, true);
  const forged = clone(no);
  forged.witness.word = w("111");
  assert.equal(checkCertificate(forged).ok, false);
  const ask = certifyCi(["success", "skipped"]);
  assert.equal(ask.answer, "ASK");
  assert.equal(checkCertificate(ask).ok, true);
  const flipped = clone(ask);
  flipped.answer = "NO";
  assert.equal(checkCertificate(flipped).ok, false);
});

test("an unknown kind fails closed", () => {
  const cert = { ...fsmCertificate(LEFT, RIGHT), kind: "mystery" };
  const r = checkCertificate(cert);
  assert.equal(r.ok, false);
  assert.match(r.reason, /no checker is registered for kind "mystery"/);
});

test("fsm-learned: probing the kit's three-state machine certifies it under bound 3 [ESTABLISHED]", () => {
  const learned = learnByProbing({ query: query(RIGHT), alphabetSize: 2, bound: 3 });
  const cert = learnedCertificate({
    machine: learned.machine,
    query: query(RIGHT),
    bound: 3,
    target: "right.json",
  });
  assert.equal(cert.kind, LEARNED_KIND);
  assert.deepEqual(cert.checker, LEARNED_CHECKER);
  assert.equal(cert.answer, "YES");
  assert.deepEqual(cert.question, { target: "right.json", alphabetSize: 2 });
  assert.equal(cert.witness.bound, 3);
  // Theorem 3: bound 3 and a 3-state machine need every word through depth 3 + 3 - 2 = 4.
  assert.equal(cert.witness.queries.length, 31);
  assert.deepEqual(cert.witness.queries[0], [[], 0]);
  assert.deepEqual(cert.witness.queries.at(-1), [w("1111"), 1]);
  assert.ok(cert.assumptions.includes("target has at most 3 states"));
  assert.ok(cert.assumptions.includes("each query answer is exact"));
  assert.ok(cert.assumptions.some((a) => /no claim beyond the bound/.test(a)));
  assert.deepEqual(cert.assumptions, learnedAssumptions(3));
  assert.deepEqual(checkCertificate(cert), {
    ok: true,
    reason: checkLearnedCertificate(cert).reason,
  });
  assert.match(checkCertificate(cert).reason, /through depth 4/);
});

test("fsm-learned: the observation-table learner's queries are kept and coverage is added", () => {
  const asked = [];
  const recording = (word) => {
    asked.push([...word]);
    return run(RIGHT, word);
  };
  const learned = learn({
    query: recording,
    alphabetSize: 2,
    bound: 3,
    equivalence: teacher(RIGHT),
  });
  const cert = learnedCertificate({
    machine: learned.machine,
    query: query(RIGHT),
    bound: 3,
    target: "right.json",
    asked,
  });
  const keys = new Set(cert.witness.queries.map(([word]) => word.join(",")));
  for (const word of asked) assert.ok(keys.has(word.join(",")), `asked ${word} is recorded`);
  // Sorted by length, then lexicographically, without repeats.
  const lengths = cert.witness.queries.map(([word]) => word.length);
  assert.deepEqual(
    lengths,
    [...lengths].sort((a, b) => a - b),
  );
  assert.equal(keys.size, cert.witness.queries.length);
  assert.equal(checkCertificate(cert).ok, true);
});

test("fsm-learned: a false bound is an assumption, not a claim (six-state machine, bound 3) [NEGATIVE RESULT]", () => {
  const learned = learnByProbing({ query: query(LATE), alphabetSize: 2, bound: 3 });
  assert.equal(learned.machine.outputs.length, 1);
  const cert = learnedCertificate({
    machine: learned.machine,
    query: query(LATE),
    bound: 3,
    target: "late.json",
  });
  // Bound 3 and a 1-state machine: every word through depth 3 + 1 - 2 = 2, so 7 words.
  assert.equal(cert.witness.queries.length, 7);
  assert.equal(checkCertificate(cert).ok, true);
  // The certificate holds as stated; the target breaks the stated bound and differs on 00000.
  assert.ok(cert.assumptions.includes("target has at most 3 states"));
  assert.equal(run(LATE, w("00000")), 1);
  assert.equal(run(cert.witness.machine, w("00000")), 0);
});

test("fsm-learned: every tampered certificate is rejected with a reason", () => {
  const good = learnedCertificate({
    machine: LEFT,
    query: query(LEFT),
    bound: 3,
    target: "left.json",
  });
  assert.equal(checkLearnedCertificate(good).ok, true);
  const tamper = (edit) => {
    const c = clone(good);
    edit(c);
    return c;
  };
  const cases = {
    "a machine output changed": tamper((c) => (c.witness.machine.outputs[2] = 0)),
    "a transition changed": tamper((c) => (c.witness.machine.transitions[2][0] = 1)),
    "a recorded answer changed": tamper((c) => (c.witness.queries[30][1] ^= 1)),
    "a coverage word dropped": tamper((c) => c.witness.queries.pop()),
    "the bound raised without coverage": tamper((c) => {
      c.witness.bound = 4;
      c.assumptions = learnedAssumptions(4);
    }),
    "the bound assumption removed": tamper((c) => c.assumptions.shift()),
    "the bound assumption reworded": tamper(
      (c) => (c.assumptions[0] = "target has at most 9 states"),
    ),
    "the no-claim assumption removed": tamper((c) => c.assumptions.pop()),
    "an extra assumption": tamper((c) => c.assumptions.push("and something else")),
    "the alphabet size changed": tamper((c) => (c.question.alphabetSize = 3)),
    "the target label removed": tamper((c) => (c.question.target = "")),
    "the answer is not YES": tamper((c) => (c.answer = "NO")),
    "the checker renamed": tamper((c) => (c.checker.name = "anything")),
    "a symbol out of range": tamper((c) => (c.witness.queries[1][0] = [2])),
    "a symbol that is not an integer": tamper((c) => (c.witness.queries[1][0] = [0.5])),
    "two answers for one word": tamper((c) => c.witness.queries.push([[], 1])),
    "an extra witness key": tamper((c) => (c.witness.extra = true)),
    "an output that is not a label": tamper((c) => (c.witness.queries[0][1] = null)),
    "a start state out of range": tamper((c) => (c.witness.machine.start = 3)),
    "a bound of zero": tamper((c) => {
      c.witness.bound = 0;
      c.assumptions = learnedAssumptions(0);
    }),
  };
  for (const [name, cert] of Object.entries(cases)) {
    const direct = checkLearnedCertificate(cert);
    assert.equal(direct.ok, false, name);
    assert.equal(typeof direct.reason, "string", name);
    assert.equal(checkCertificate(cert).ok, false, `${name} (through the registry)`);
  }
  // A string label and the integer with the same digits are different outputs.
  const text = tamper((c) => (c.witness.queries[0][1] = "0"));
  assert.equal(checkLearnedCertificate(text).ok, false);
  for (const hostile of [null, 7, "cert", [], { kind: LEARNED_KIND }])
    assert.equal(checkLearnedCertificate(hostile).ok, false);
});

test("fsm-learned: the checker stays fast on a huge claimed bound and on a one-symbol alphabet", () => {
  const good = learnedCertificate({ machine: LEFT, query: query(LEFT), bound: 3, target: "x" });
  const huge = clone(good);
  huge.witness.bound = 2 ** 40;
  huge.assumptions = learnedAssumptions(2 ** 40);
  const started = Date.now();
  const r = checkLearnedCertificate(huge);
  assert.equal(r.ok, false);
  assert.match(r.reason, /do not cover every word through depth/);
  const unary = { start: 0, outputs: [0, 1], transitions: [[1], [1]] };
  const one = learnedCertificate({ machine: unary, query: query(unary), bound: 2, target: "u" });
  assert.equal(one.witness.queries.length, 3); // depth 2 + 2 - 2 = 2: ε, 0, 00
  assert.equal(checkLearnedCertificate(one).ok, true);
  const longUnary = clone(one);
  longUnary.witness.bound = 2 ** 40;
  longUnary.assumptions = learnedAssumptions(2 ** 40);
  assert.equal(checkLearnedCertificate(longUnary).ok, false);
  assert.ok(Date.now() - started < 1000, "the coverage count stops at the recorded size");
});

test("fsm-learned producer: refuses a coverage set over the cap, a disagreeing machine, a bad bound", () => {
  assert.throws(
    () =>
      learnedCertificate({
        machine: LEFT,
        query: query(LEFT),
        bound: 3,
        target: "left.json",
        maxWords: 30,
      }),
    /needs every word through depth 4: 31 words, over the cap of 30/,
  );
  assert.throws(
    () =>
      learnedCertificate({ machine: LEFT, query: query(RIGHT), bound: 3, target: "right.json" }),
    /disagrees with the recorded answer on the word 1 1 1 1/,
  );
  assert.throws(
    () => learnedCertificate({ machine: LEFT, query: query(LEFT), bound: 0, target: "x" }),
    RangeError,
  );
  assert.throws(
    () => learnedCertificate({ machine: LEFT, query: query(LEFT), bound: 3, target: "" }),
    TypeError,
  );
  assert.throws(
    () =>
      learnedCertificate({
        machine: LEFT,
        query: query(LEFT),
        bound: 3,
        target: "x",
        asked: [[0, 2]],
      }),
    RangeError,
  );
});

test("ci-attention: a snapshot certificate checks without a key; a receipt answer fails closed without one", () => {
  const snapshot = {
    id: 1,
    complete: true,
    total_count: 2,
    jobs: [
      { id: 1, conclusion: "success" },
      { id: 2, conclusion: "failure" },
    ],
  };
  const { certificate } = decideAttention({ snapshot });
  assert.equal(certificate.answer, "YES");
  assert.equal(checkCertificate(certificate).ok, true);
  const flipped = clone(certificate);
  flipped.answer = "NO";
  assert.equal(checkCertificate(flipped).ok, false);
  // The same definite answer claimed from a receipt: no pinned key, so it never passes.
  const claimed = clone(certificate);
  claimed.question.mode = "receipt";
  claimed.witness.receipt = null;
  delete claimed.witness.snapshot;
  const r = checkCertificate(claimed);
  assert.equal(r.ok, false);
  assert.match(r.reason, /needs the operator.s publicKey, expectedScope, now/);
});
