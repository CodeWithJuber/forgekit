// Moore-machine equivalence, its independent relation checker, minimisation, the two learners
// and the mutation challenge. The acceptance numbers come from the kit's published results
// (results/evidence.json, Research.md "Why 31 experiments" and "What broke"); a mismatch here is
// a finding to report, never a constant to tune.
//
// Labels: a test marked [ESTABLISHED] reproduces a published number by exhaustive census; one
// marked [INFERENCE] checks a property argued in fsm.js but not published by the kit.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkFsmCertificate,
  checkRelation,
  equivalent,
  FSM_CHECKER,
  FSM_KIND,
  fsmCertificate,
  learn,
  learnByProbing,
  MAX_ALPHABET,
  MAX_CANDIDATES,
  MAX_PROBES,
  machine,
  minimize,
  mutations,
  probeDepth,
  run,
  words,
} from "../src/certify/fsm.js";
import { rng } from "./_prng.js";

/** "00000" → [0,0,0,0,0]: the paper writes binary words as digit strings. */
const w = (s) => [...s].map(Number);

/** The kit's run_study.binary_machines(n): every transition table, then every output vector. */
function* binaryMachines(n) {
  const flat = new Array(2 * n).fill(0);
  for (;;) {
    const transitions = [];
    for (let i = 0; i < n; i++) transitions.push([flat[2 * i], flat[2 * i + 1]]);
    for (let o = 0; o < 2 ** n; o++) {
      const outputs = [];
      for (let i = 0; i < n; i++) outputs.push((o >> (n - 1 - i)) & 1);
      yield machine({ outputs, transitions, start: 0 });
    }
    let j = flat.length - 1;
    while (j >= 0 && flat[j] === n - 1) flat[j--] = 0;
    if (j < 0) return;
    flat[j]++;
  }
}

const SHORT = 15; // words through depth three: 1 + 2 + 4 + 8

/** One census pass, shared by the tests below; mirrors run_study.census() step by step. */
const census = (() => {
  /** @type {any} */
  let memo = null;
  return () => {
    if (memo) return memo;
    const { SUITE } = fixtures();
    const reps = new Map();
    const shallow = new Map();
    const byStates = { 1: 0, 2: 0, 3: 0 };
    const canonical = new Set();
    const minimal = [];
    let identified = 0;
    let depthFour = null;
    for (const n of [1, 2, 3])
      for (const target of binaryMachines(n)) {
        const signature = SUITE.map((word) => run(target, word)).join("");
        if (!reps.has(signature)) reps.set(signature, target);
        const model = reps.get(signature);
        const same = equivalent(target, model);
        if (same.equal && checkRelation(target, model, same.relation)) identified++;
        const short = signature.slice(0, SHORT);
        if (!shallow.has(short)) shallow.set(short, model);
        const old = shallow.get(short);
        if (depthFour === null && old !== model) {
          const diff = equivalent(old, model);
          if (!diff.equal) depthFour = { left: old, right: model, word: diff.word };
        }
        const small = minimize(target);
        canonical.add(JSON.stringify(small));
        if (small.outputs.length === target.outputs.length) minimal.push(target);
        byStates[n]++;
      }
    memo = { reps, shallow, byStates, canonical, minimal, identified, depthFour };
    return memo;
  };
})();

const plain = (m) => ({ start: m.start, outputs: [...m.outputs], transitions: m.transitions });

// Built on first use, so a broken module fails each test rather than the whole file.
// LATE is the kit's six-state late trigger (run_study.late_trigger); ZERO is its constant-zero
// baseline; SUITE is the 31 probes through depth four.
/** @type {any} */
let built = null;
const fixtures = () =>
  (built ??= {
    SUITE: words(2, 4),
    LATE: machine({
      outputs: [0, 0, 0, 0, 0, 1],
      transitions: [
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
        [5, 0],
        [5, 0],
      ],
      start: 0,
    }),
    ZERO: machine({ outputs: [0], transitions: [[0, 0]], start: 0 }),
  });

// The kit's two three-state machines (evidence.json, length_four_necessary).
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

const exactTeacher = (target) => ({
  query: (word) => run(target, word),
  equivalence: (h) => {
    const r = equivalent(target, h);
    return r.equal ? null : r.word;
  },
});

test("machine and run: the empty word gives the start state's output", () => {
  const { LATE } = fixtures();
  const m = machine({ outputs: ["x", 7, "y"], transitions: [[1], [2], [0]], start: 2 });
  assert.equal(run(m, []), "y");
  assert.equal(run(m, [0]), "x");
  assert.equal(run(m, [0, 0, 0, 0]), "x");
  assert.equal(machine({ outputs: [0], transitions: [[0]] }).start, 0, "start defaults to 0");
  assert.equal(run(LATE, w("00000")), 1);
});

test("machine: strict validation throws on every malformed table", () => {
  const good = {
    outputs: [0, 1],
    transitions: [
      [0, 1],
      [1, 0],
    ],
    start: 0,
  };
  const bad = [
    null,
    "machine",
    { ...good, outputs: [] },
    { ...good, outputs: "01" },
    { ...good, outputs: [0, true] },
    { ...good, outputs: [0, 1.5] },
    { ...good, outputs: [0, null] },
    { ...good, outputs: [0, { label: 1 }] },
    { ...good, transitions: [[0, 1]] },
    { ...good, transitions: [[0, 1], [1]] },
    { ...good, transitions: [[0, 1], "10"] },
    {
      ...good,
      transitions: [
        [0, 1],
        [1, 2],
      ],
    },
    {
      ...good,
      transitions: [
        [0, 1],
        [1, -1],
      ],
    },
    {
      ...good,
      transitions: [
        [0, 1],
        [1, 0.5],
      ],
    },
    {
      ...good,
      transitions: [
        [0, 1],
        [1, "0"],
      ],
    },
    {
      ...good,
      transitions: [
        [0, 1],
        [1, true],
      ],
    },
    { ...good, transitions: null },
    { ...good, start: 2 },
    { ...good, start: -1 },
    { ...good, start: true },
    { ...good, start: null },
    { ...good, start: 0.5 },
  ];
  for (const [i, spec] of bad.entries()) assert.throws(() => machine(spec), `case ${i}`);
  const m = machine(good);
  for (const word of [[2], [-1], [0.5], ["0"], "01", null])
    assert.throws(() => run(m, /** @type {any} */ (word)), `word ${JSON.stringify(word)}`);
});

test("machine: the result is a frozen copy, so later edits to the input cannot reach it", () => {
  const spec = {
    outputs: [0, 1],
    transitions: [
      [0, 1],
      [1, 0],
    ],
    start: 0,
  };
  const m = machine(spec);
  spec.transitions[0][1] = 0;
  spec.outputs[1] = 0;
  assert.equal(run(m, [1]), 1);
  assert.ok(Object.isFrozen(m) && Object.isFrozen(m.transitions[0]));
});

test("words and probeDepth: 31 probes through depth four, 15 through three [ESTABLISHED]", () => {
  const { SUITE } = fixtures();
  assert.equal(SUITE.length, 31);
  assert.equal(words(2, 3).length, 15);
  assert.deepEqual(words(2, 2), [[], [0], [1], [0, 0], [0, 1], [1, 0], [1, 1]]);
  assert.deepEqual(words(0, 3), [[]]);
  assert.equal(words(8, 4).length, 4681, "the kit's direct_words over the eight CI events");
  assert.equal(probeDepth(3, 3), 4);
  assert.equal(probeDepth(1, 1), 0);
  assert.equal(probeDepth(6, 1), 5);
  for (const [n, m] of [
    [0, 3],
    [3, 0],
    [1.5, 2],
    ["3", 3],
  ])
    assert.throws(() => probeDepth(/** @type {any} */ (n), /** @type {any} */ (m)));
  assert.throws(() => words(-1, 2));
  assert.throws(() => words(2, 1.5));
});

test("census: 5,898 machines, 1,054 behaviours, 31 probes separate them, 15 give 690 [ESTABLISHED]", () => {
  const c = census();
  assert.deepEqual(c.byStates, { 1: 2, 2: 64, 3: 5832 });
  assert.equal(c.byStates[1] + c.byStates[2] + c.byStates[3], 5898);
  assert.equal(c.identified, 5898, "every machine has a checked relation to its class model");
  assert.equal(c.reps.size, 1054, "distinct 31-probe signatures");
  assert.equal(c.canonical.size, 1054, "distinct behaviours by canonical minimisation");
  assert.equal(c.shallow.size, 690, "distinct 15-probe signatures");
  // [INFERENCE] An n-state minimal behaviour has exactly (n − 1)! labelled minimal machines
  // with start 0 (the other states permute), which ties the minimal count to the classes.
  const sizes = { 1: 0, 2: 0, 3: 0 };
  for (const key of c.canonical) sizes[JSON.parse(key).outputs.length]++;
  assert.equal(c.minimal.length, sizes[1] + sizes[2] + 2 * sizes[3]);
});

test("census: the first depth-three collision is the kit's pair, first differing on 1111 [ESTABLISHED]", () => {
  const { depthFour } = census();
  assert.deepEqual(plain(depthFour.left), LEFT);
  assert.deepEqual(plain(depthFour.right), RIGHT);
  assert.deepEqual(depthFour.word, w("1111"));
  const diff = equivalent(LEFT, RIGHT);
  assert.equal(diff.equal, false);
  assert.deepEqual(diff.word, w("1111"));
  for (const word of words(2, 3)) assert.equal(run(machine(LEFT), word), run(machine(RIGHT), word));
  assert.notEqual(run(machine(LEFT), w("1111")), run(machine(RIGHT), w("1111")));
});

test("missing bound: the six-state machine passes all 31 probes and outputs 1 on 00000 [ESTABLISHED]", () => {
  const { SUITE, LATE, ZERO } = fixtures();
  for (const word of SUITE) assert.equal(run(LATE, word), run(ZERO, word));
  assert.equal(run(LATE, w("00000")), 1);
  const diff = equivalent(ZERO, LATE);
  assert.equal(diff.equal, false);
  assert.deepEqual(diff.word, w("00000"));
  // [NEGATIVE RESULT] Probing under a false bound of three returns the constant-zero model.
  const probed = learnByProbing({ query: (word) => run(LATE, word), alphabetSize: 2, bound: 3 });
  assert.equal(probed.queries, 31);
  assert.ok(probed.assumptions.includes("target has at most 3 states"));
  assert.equal(equivalent(probed.machine, ZERO).equal, true);
  assert.deepEqual(equivalent(probed.machine, LATE).word, w("00000"));
});

test("equivalent: the shortest, then lexicographically first, distinguishing word (Theorem 3) [INFERENCE]", () => {
  const { SUITE } = fixtures();
  const reps = [...census().reps.values()];
  const next = rng(62);
  for (let i = 0; i < 20000; i++) {
    const a = reps[Math.floor(next() * reps.length)];
    const b = reps[Math.floor(next() * reps.length)];
    const first = SUITE.findIndex((word) => run(a, word) !== run(b, word));
    const r = equivalent(a, b);
    if (first < 0) {
      // n + m − 2 = 4 for two three-state machines, so 31 agreeing probes force equality.
      assert.equal(r.equal, true);
      assert.ok(checkRelation(a, b, r.relation));
    } else {
      assert.equal(r.equal, false);
      assert.deepEqual(r.word, SUITE[first]);
    }
  }
});

test("equivalent: the relation is the sorted reachable pair set and passes checkRelation", () => {
  const big = machine({
    outputs: ["a", "b", "a", "b"],
    transitions: [
      [1, 2],
      [0, 3],
      [3, 0],
      [2, 1],
    ],
    start: 0,
  });
  const small = machine({
    outputs: ["a", "b"],
    transitions: [
      [1, 0],
      [0, 1],
    ],
    start: 0,
  });
  const r = equivalent(big, small);
  assert.equal(r.equal, true);
  assert.deepEqual(r.relation, [
    [0, 0],
    [1, 1],
    [2, 0],
    [3, 1],
  ]);
  assert.ok(checkRelation(big, small, r.relation));
  assert.ok(checkRelation(plain(big), plain(small), JSON.parse(JSON.stringify(r.relation))));
  assert.throws(() => equivalent(big, machine({ outputs: ["a"], transitions: [[0]] })), /alphabet/);
});

test("checkRelation: rejects every malformed relation and never throws", () => {
  const a = machine(LEFT);
  const b = minimize(a);
  const { relation } = /** @type {{relation:[number,number][]}} */ (equivalent(a, b));
  assert.ok(checkRelation(a, b, relation));
  assert.ok(checkRelation(a, b, [...relation, relation[0]]), "a repeated pair is harmless");
  const hostile = new Proxy([], {
    get() {
      throw new Error("hostile");
    },
  });
  const malformed = {
    "missing start pair": relation.filter(([p, q]) => !(p === a.start && q === b.start)),
    "output mismatch": [...relation, [2, 0]],
    "missing successor": relation.slice(0, -1),
    "out-of-range state": [...relation, [3, 0]],
    "negative state": [...relation, [-1, 0]],
    "boolean state": [[true, 0], ...relation],
    "string state": [["0", 0], ...relation],
    "fractional state": [[0.5, 0], ...relation],
    "pair of one": [[0], ...relation],
    "pair of three": [[0, 0, 0], ...relation],
    "pair is an object": [{ 0: 0, 1: 0 }, ...relation],
    "relation is a string": "0,0",
    "relation is null": null,
    "relation is an object": { pairs: relation },
    "relation is empty": [],
    "hostile relation": hostile,
    // The kit's five (run_study.ci_study `broken`), translated to this pair of machines.
    "kit: empty": [],
    "kit: first pair dropped": relation.slice(1),
    "kit: state past the end": [[a.outputs.length, 0]],
    "kit: True as a state": [[true, 0]],
    "kit: 1-tuple": [[0]],
  };
  for (const [name, r] of Object.entries(malformed))
    assert.equal(checkRelation(a, b, /** @type {any} */ (r)), false, name);
  const width3 = machine({ outputs: [0], transitions: [[0, 0, 0]] });
  const bad = [
    [null, b],
    [a, undefined],
    [{ ...plain(a), start: undefined }, b],
    [{ ...plain(a), outputs: [0, 0, 1.5] }, b],
    [
      {
        ...plain(a),
        transitions: [
          [0, 1],
          [0, 2],
          [0, 3],
        ],
      },
      b,
    ],
    [hostile, b],
    [a, width3],
  ];
  for (const [i, [x, y, r = relation]] of bad.entries())
    assert.equal(
      checkRelation(/** @type {any} */ (x), /** @type {any} */ (y), r),
      false,
      `pair ${i}`,
    );
  assert.equal(checkRelation(width3, width3, [[0, 0]]), true);
});

test("minimize: canonical minimal machine, equivalent to the input", () => {
  const { LATE, ZERO } = fixtures();
  const padded = machine({
    outputs: [0, 0, 1, 1, 0],
    // State 1 duplicates state 0; state 4 is unreachable.
    transitions: [
      [1, 2],
      [0, 2],
      [3, 0],
      [2, 1],
      [4, 4],
    ],
    start: 0,
  });
  const small = minimize(padded);
  assert.equal(small.outputs.length, 2);
  assert.equal(small.start, 0);
  assert.equal(equivalent(padded, small).equal, true);
  assert.deepEqual(minimize(small), small, "idempotent");
  assert.equal(minimize(LATE).outputs.length, 6, "the late trigger is already minimal");
  assert.equal(minimize(ZERO).outputs.length, 1);
  // Equivalent machines minimise to the identical table, whatever their numbering.
  const relabelled = machine({
    outputs: [1, 0, 0],
    transitions: [
      [0, 1],
      [2, 0],
      [1, 0],
    ],
    start: 1,
  });
  assert.equal(equivalent(padded, relabelled).equal, true);
  assert.deepEqual(minimize(relabelled), small);
});

test("learn: the observation-table learner recovers every census behaviour exactly", () => {
  const { LATE } = fixtures();
  let worstEq = 0;
  for (const target of census().reps.values()) {
    const size = minimize(target).outputs.length;
    const r = learn({ ...exactTeacher(target), alphabetSize: 2, outputs: [0, 1], bound: 3 });
    assert.equal(equivalent(r.machine, target).equal, true);
    assert.equal(r.machine.outputs.length, size, "the learned machine is minimal");
    assert.ok(r.equivalenceQueries >= 1 && r.equivalenceQueries <= size);
    assert.ok(r.queries > 0);
    worstEq = Math.max(worstEq, r.equivalenceQueries);
  }
  assert.ok(worstEq <= 3);
  const late = learn({ ...exactTeacher(LATE), alphabetSize: 2, bound: 6 });
  assert.equal(late.machine.outputs.length, 6);
  assert.equal(equivalent(late.machine, LATE).equal, true);
  assert.deepEqual(late.counterexamples.length, late.equivalenceQueries - 1);
});

test("learn: fails loudly on a broken bound, teacher or answer", () => {
  const { LATE } = fixtures();
  assert.throws(() => learn({ ...exactTeacher(LATE), alphabetSize: 2, bound: 3 }), /bound|states/);
  const target = machine(LEFT);
  const { query } = exactTeacher(target);
  const liar = { query, equivalence: () => [0], alphabetSize: 2, bound: 3 };
  assert.throws(() => learn(liar), /distinguish/);
  for (const answer of [undefined, [9], [0.5], "01", { word: [1] }])
    assert.throws(
      () => learn({ query, equivalence: () => answer, alphabetSize: 2, bound: 3 }),
      `equivalence answer ${JSON.stringify(answer)}`,
    );
  const teacher = exactTeacher(target);
  assert.throws(() => learn({ ...teacher, alphabetSize: 2, outputs: [0], bound: 3 }), /output/);
  for (const out of [1.5, true, null])
    assert.throws(() => learn({ ...teacher, query: () => out, alphabetSize: 2, bound: 3 }));
  for (const opts of [{ bound: 0 }, { bound: 1.5 }, { alphabetSize: -1 }, { query: null }])
    assert.throws(() =>
      learn(/** @type {any} */ ({ ...teacher, alphabetSize: 2, bound: 3, ...opts })),
    );
});

test("learnByProbing: under a true bound of three it identifies every census behaviour [ESTABLISHED]", () => {
  let refuted = 0;
  let wrong = 0;
  for (const target of census().reps.values()) {
    const query = (word) => run(target, word);
    const r = learnByProbing({ query, alphabetSize: 2, bound: 3 });
    assert.equal(r.queries, 31);
    assert.equal(r.depth, 4);
    assert.deepEqual(r.assumptions.slice(0, 1), ["target has at most 3 states"]);
    assert.equal(equivalent(r.machine, target).equal, true);
    assert.equal(r.machine.outputs.length, minimize(target).outputs.length);
    if (minimize(target).outputs.length === 3) {
      // [NEGATIVE RESULT] A false bound of two never yields a correct answer: either no
      // candidate fits the 7 probes (the assumption is refuted) or a wrong one does.
      try {
        const under = learnByProbing({ query, alphabetSize: 2, bound: 2 });
        assert.equal(equivalent(under.machine, target).equal, false);
        wrong++;
      } catch (err) {
        assert.ok(err instanceof RangeError, String(err));
        refuted++;
      }
    }
  }
  assert.ok(refuted > 0 && wrong > 0, `refuted ${refuted}, silently wrong ${wrong}`);
});

test("mutations: every single transition and output change, counted exactly", () => {
  const { ZERO } = fixtures();
  const m = machine({
    outputs: ["a", "b", "a"],
    transitions: [
      [1, 2],
      [0, 2],
      [2, 0],
    ],
    start: 1,
  });
  const all = mutations(m);
  const n = 3;
  const k = 2;
  const distinct = 2;
  assert.equal(all.length, n * k * (n - 1) + n * (distinct - 1));
  assert.equal(all.filter((x) => x.kind === "transition").length, 12);
  assert.equal(all.filter((x) => x.kind === "output").length, 3);
  assert.ok(
    all.every((x) => x.machine.start === 1),
    "the start state is kept",
  );
  const seen = new Set(all.map((x) => JSON.stringify(plain(x.machine))));
  assert.equal(seen.size, all.length, "no mutation repeats");
  assert.ok(!seen.has(JSON.stringify(plain(m))), "no mutation is the original");
  const four = machine({
    outputs: [0, 1, 2, 0],
    transitions: [
      [1, 2, 3],
      [0, 0, 0],
      [3, 3, 1],
      [2, 1, 0],
    ],
  });
  assert.equal(mutations(four).length, 4 * 3 * 3 + 4 * (3 - 1));
  assert.equal(mutations(ZERO).length, 0, "one state, one output: nothing to change");
});

test("mutations: every mutation of a minimal census machine has a distinguishing word [INFERENCE]", () => {
  const { minimal } = census();
  let checked = 0;
  for (const m of minimal) {
    const identity = /** @type {{relation:[number,number][]}} */ (equivalent(m, m)).relation;
    for (const mutant of mutations(m)) {
      const r = equivalent(m, mutant.machine);
      assert.equal(r.equal, false);
      assert.notEqual(run(m, r.word), run(mutant.machine, r.word));
      assert.equal(checkRelation(m, mutant.machine, identity), false);
      checked++;
    }
  }
  assert.ok(minimal.length > 0 && checked > 0);
});

test("certificate: YES and NO survive a JSON round trip and re-check independently", () => {
  const yes = fsmCertificate(machine(LEFT), minimize(machine(LEFT)));
  assert.equal(yes.kind, FSM_KIND);
  assert.equal(yes.kind, "fsm-equivalence");
  assert.equal(yes.version, 1);
  assert.equal(yes.answer, "YES");
  assert.deepEqual(yes.checker, FSM_CHECKER);
  assert.deepEqual(yes.assumptions, []);
  assert.ok(Array.isArray(yes.witness.relation));
  assert.equal(checkFsmCertificate(yes), true);
  assert.equal(checkFsmCertificate(JSON.parse(JSON.stringify(yes))), true);

  const no = fsmCertificate(LEFT, RIGHT, { assumptions: ["target has at most 3 states"] });
  assert.equal(no.answer, "NO");
  assert.deepEqual(no.witness.word, w("1111"));
  assert.deepEqual(no.assumptions, ["target has at most 3 states"]);
  assert.equal(checkFsmCertificate(JSON.parse(JSON.stringify(no))), true);
  assert.deepEqual(Object.keys(no).sort(), [
    "answer",
    "assumptions",
    "checker",
    "kind",
    "question",
    "version",
    "witness",
  ]);
});

test("certificate: every tampered or malformed certificate is rejected without throwing", () => {
  const yes = fsmCertificate(LEFT, minimize(machine(LEFT)));
  const no = fsmCertificate(LEFT, RIGHT);
  const edit = (cert, change) => {
    const copy = JSON.parse(JSON.stringify(cert));
    change(copy);
    return copy;
  };
  const tampered = {
    "YES flipped to NO": edit(yes, (c) => (c.answer = "NO")),
    "NO flipped to YES": edit(no, (c) => (c.answer = "YES")),
    "relation pair dropped": edit(yes, (c) => c.witness.relation.pop()),
    "relation removed": edit(yes, (c) => delete c.witness.relation),
    "word does not distinguish": edit(no, (c) => (c.witness.word = w("111"))),
    "word has a bad symbol": edit(no, (c) => (c.witness.word = [1, 1, 1, 2])),
    "word is a string": edit(no, (c) => (c.witness.word = "1111")),
    "question machine changed": edit(yes, (c) => (c.question.a.outputs[0] = 1)),
    "question machine malformed": edit(no, (c) => (c.question.b.transitions[0] = [0])),
    "wrong kind": edit(yes, (c) => (c.kind = "reach")),
    "wrong version": edit(yes, (c) => (c.version = 2)),
    "unknown answer": edit(yes, (c) => (c.answer = "MAYBE")),
    "wrong checker": edit(yes, (c) => (c.checker = { name: "other", version: 1 })),
    "assumptions missing": edit(yes, (c) => delete c.assumptions),
    "assumption not a string": edit(yes, (c) => (c.assumptions = [3])),
    "witness missing": edit(yes, (c) => delete c.witness),
    "question missing": edit(no, (c) => delete c.question),
  };
  for (const [name, cert] of Object.entries(tampered))
    assert.equal(checkFsmCertificate(cert), false, name);
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error("hostile");
      },
    },
  );
  for (const junk of [null, undefined, 0, "cert", [], hostile])
    assert.equal(checkFsmCertificate(/** @type {any} */ (junk)), false);
  assert.throws(() => fsmCertificate(LEFT, RIGHT, { assumptions: [/** @type {any} */ (3)] }));
});

test("learnByProbing refuses more than MAX_PROBES probes before asking any", () => {
  // Regression: words(k, 2b - 2) was built eagerly with no guard, so alphabetSize 8 with
  // bound 8 tried to allocate 8^14 words.
  assert.equal(MAX_PROBES, 65_536);
  let queries = 0;
  const query = () => {
    queries++;
    return 0;
  };
  // 2 symbols, bound 10: depth 18 needs 2^19 - 1 = 524,287 probes.
  assert.throws(() => learnByProbing({ query, alphabetSize: 2, bound: 10 }), {
    name: "RangeError",
    message: /524287 probes .* MAX_PROBES \(65536\)/,
  });
  assert.throws(() => learnByProbing({ query, alphabetSize: 8, bound: 8 }), RangeError);
  assert.equal(queries, 0, "the cap is checked before any probe is asked");
  // The census case (2 symbols, bound 3) needs 31 probes, far below the cap; the largest bound
  // under the cap for 2 symbols is 8 (32,767 probes), and the count is exact at the edge.
  assert.equal(learnByProbing({ query, alphabetSize: 2, bound: 3 }).queries, 31);
  assert.throws(() => learnByProbing({ query, alphabetSize: 2, bound: 9 }), /131071 probes/);
});

test("learnByProbing refuses a candidate search over MAX_CANDIDATES before asking any probe", () => {
  // The search tries Σ n^(n·k) transition tables for n = 1..b; the probe cap alone let
  // 2 symbols with bound 8 through (32,767 probes, about 2.8e14 tables).
  assert.equal(MAX_CANDIDATES, 1_048_576);
  let queries = 0;
  const query = () => {
    queries++;
    return 0;
  };
  // 2 symbols, bound 5: 1 + 2^4 + 3^6 + 4^8 + 5^10 = 9,831,907 tables.
  assert.throws(() => learnByProbing({ query, alphabetSize: 2, bound: 5 }), {
    name: "RangeError",
    message: /9831907 candidate .* MAX_CANDIDATES \(1048576\)/,
  });
  assert.throws(() => learnByProbing({ query, alphabetSize: 2, bound: 8 }), /MAX_CANDIDATES/);
  assert.throws(() => learnByProbing({ query, alphabetSize: 4, bound: 4 }), /MAX_CANDIDATES/);
  assert.equal(queries, 0, "the cap is checked before any probe is asked");
  // Bound 4 over 2 symbols (66,282 tables) and bound 3 over 4 symbols (531,698) stay allowed.
  assert.equal(learnByProbing({ query, alphabetSize: 2, bound: 4 }).queries, 127);
  assert.equal(learnByProbing({ query, alphabetSize: 4, bound: 3 }).queries, 341);
  // The probe cap is still checked first, with its own message.
  assert.throws(() => learnByProbing({ query, alphabetSize: 2, bound: 9 }), /131071 probes/);
});

test("an alphabet over MAX_ALPHABET symbols is refused before anything is built or asked", () => {
  // Bound 1 passed both learnByProbing caps (1 probe, 1 table) yet built a row as wide as the
  // alphabet, so alphabetSize 1e8 ran the process out of memory.
  assert.equal(MAX_ALPHABET, 65_536);
  let queries = 0;
  const query = () => {
    queries++;
    return 0;
  };
  const equivalence = () => null;
  const over = {
    name: "RangeError",
    message: /alphabetSize 100000000 is over MAX_ALPHABET \(65536\)/,
  };
  assert.throws(() => learnByProbing({ query, alphabetSize: 1e8, bound: 1 }), over);
  assert.throws(() => learn({ query, alphabetSize: 1e8, bound: 1, equivalence }), over);
  assert.throws(() => words(1e8, 1), over);
  assert.equal(queries, 0, "refused before any query");
  // The edge is allowed: one probe and one table of 65,536 cells.
  assert.equal(learnByProbing({ query, alphabetSize: MAX_ALPHABET, bound: 1 }).queries, 1);
  assert.throws(
    () => learnByProbing({ query, alphabetSize: MAX_ALPHABET + 1, bound: 1 }),
    RangeError,
  );
});
