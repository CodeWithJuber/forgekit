// src/certify/core.js is the contract every certify unit builds on: the certificate envelope,
// the checker registry, Theorem 1's fair search, Theorem 2's ranked-decomposition obligations,
// the shared claim labels and the completion report. Every test here is EXECUTED when this
// file runs; none is a design sketch.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CERTIFICATE_VERSION,
  CLAIM_LABEL_MEANINGS,
  CLAIM_LABELS,
  COMPLETION_VERDICTS,
  canonicalJson,
  certificateCodec,
  checkCertificate,
  checkDecomposition,
  checkerKinds,
  completionReport,
  DECOMPOSITION_LIMITS,
  fairSearch,
  isCertificate,
  labelClaim,
  MAX_CERTIFICATE_BYTES,
  makeCertificate,
  registerChecker,
  snapshotJson,
  TEST_STATUS,
  TEST_STATUS_MEANINGS,
  VERDICT_MEANINGS,
  VERDICTS,
} from "../src/certify/core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (p) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const FIELDS = {
  kind: "test-reach",
  question: { graph: "g1", from: "s", to: "t" },
  answer: "YES",
  witness: { path: ["s", "v", "t"] },
  assumptions: ["the graph listing is complete"],
  checker: { name: "test-reach-checker", version: 1 },
};
const sample = () => makeCertificate(structuredClone(FIELDS));
const omit = (object, key) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
const isOneLine = (text) => typeof text === "string" && text.length > 10 && !text.includes("\n");

// ---------------------------------------------------------------- the certificate envelope

test("VERDICTS names the six honest verdicts, each with a one-line meaning", () => {
  assert.deepEqual(Object.keys(VERDICTS), ["YES", "NO", "ASK", "DEFER", "WAIT", "UNKNOWN"]);
  assert.deepEqual(Object.keys(VERDICT_MEANINGS), Object.keys(VERDICTS));
  for (const [key, value] of Object.entries(VERDICTS)) {
    assert.equal(value, key);
    assert.ok(isOneLine(VERDICT_MEANINGS[key]), key);
  }
  assert.ok(Object.isFrozen(VERDICTS) && Object.isFrozen(VERDICT_MEANINGS));
});

test("makeCertificate builds the version-1 envelope and isCertificate accepts it", () => {
  const cert = sample();
  assert.equal(CERTIFICATE_VERSION, 1);
  assert.deepEqual(Object.keys(cert).sort(), [
    "answer",
    "assumptions",
    "checker",
    "kind",
    "question",
    "version",
    "witness",
  ]);
  assert.equal(cert.version, 1);
  assert.equal(isCertificate(cert), true);
  // UNKNOWN carries no witness, so null is a valid witness; an empty assumption list is fine.
  assert.equal(isCertificate({ ...cert, answer: VERDICTS.UNKNOWN, witness: null }), true);
  assert.equal(isCertificate({ ...cert, assumptions: [] }), true);
  assert.equal(isCertificate({ ...cert, checker: { name: "c", version: "2.1.0" } }), true);
  // makeCertificate copies the assumption list, so a later push cannot change the certificate.
  const assumptions = ["bound b = 3"];
  const copy = makeCertificate({ ...structuredClone(FIELDS), assumptions });
  assumptions.push("added later");
  assert.deepEqual(copy.assumptions, ["bound b = 3"]);
});

test("makeCertificate refuses a missing field instead of guessing a default", () => {
  for (const field of Object.keys(FIELDS)) {
    assert.throws(() => makeCertificate(omit(structuredClone(FIELDS), field)), TypeError, field);
  }
  assert.throws(
    () => makeCertificate({ ...structuredClone(FIELDS), kind: "Not A Kind" }),
    TypeError,
  );
  assert.throws(() => makeCertificate(), TypeError);
});

test("isCertificate is strict about the envelope's shape", () => {
  const good = sample();
  const cyclic = { ...good, witness: {} };
  cyclic.witness.self = cyclic.witness;
  let deep = [0];
  for (let i = 0; i < 300; i++) deep = [deep];
  const sparse = new Array(2);
  sparse[0] = 1;
  const arrayWithExtra = [1, 2];
  arrayWithExtra.note = "extra";
  const bad = {
    null: null,
    array: [good],
    string: certificateCodec.encode(good),
    "missing kind": omit(good, "kind"),
    "extra key": { ...good, extra: 1 },
    "version 2": { ...good, version: 2 },
    "version as a string": { ...good, version: "1" },
    "empty kind": { ...good, kind: "" },
    "kind with a space": { ...good, kind: "my kind" },
    "upper-case kind": { ...good, kind: "Reach" },
    "assumptions not an array": { ...good, assumptions: "none" },
    "a non-string assumption": { ...good, assumptions: [1] },
    "an empty assumption": { ...good, assumptions: [""] },
    "checker without a name": { ...good, checker: { version: 1 } },
    "checker with an extra key": { ...good, checker: { name: "c", version: 1, extra: true } },
    "negative checker version": { ...good, checker: { name: "c", version: -1 } },
    "checker as a string": { ...good, checker: "c@1" },
    "undefined witness": { ...good, witness: undefined },
    "undefined question": { ...good, question: undefined },
    "a function in the witness": { ...good, witness: { f: () => 1 } },
    "NaN in the witness": { ...good, witness: { n: Number.NaN } },
    "Infinity as the answer": { ...good, answer: Number.POSITIVE_INFINITY },
    "a bigint": { ...good, witness: 1n },
    "a cycle": cyclic,
    "a Date": { ...good, witness: new Date(0) },
    "a Map": { ...good, witness: new Map() },
    "an inherited prototype": Object.assign(Object.create({ inherited: 1 }), good),
    "a symbol key": { ...good, witness: { [Symbol("s")]: 1 } },
    "a sparse array": { ...good, witness: sparse },
    "an array with extra properties": { ...good, witness: arrayWithExtra },
    "nesting deeper than the cap": { ...good, witness: deep },
    "a proxy": new Proxy(good, {}),
  };
  for (const [name, value] of Object.entries(bad)) assert.equal(isCertificate(value), false, name);
});

test("isCertificate never runs a getter or a proxy trap on its input", () => {
  let calls = 0;
  const withGetter = { ...sample() };
  Object.defineProperty(withGetter, "witness", {
    enumerable: true,
    get() {
      calls++;
      return null;
    },
  });
  const count =
    (fn) =>
    (...args) => {
      calls++;
      return fn(...args);
    };
  const trapped = new Proxy(sample(), {
    get: count(Reflect.get),
    ownKeys: count(Reflect.ownKeys),
    getPrototypeOf: count(Reflect.getPrototypeOf),
    getOwnPropertyDescriptor: count(Reflect.getOwnPropertyDescriptor),
  });
  assert.equal(isCertificate(withGetter), false);
  assert.equal(isCertificate(trapped), false);
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------- the codec

test("canonicalJson sorts keys by UTF-16 code unit at every depth and keeps array order", () => {
  const value = { b: 1, a: [3, 1, { z: true, y: null }], B: "x", é: -0, 10: 1, 9: 2 };
  assert.equal(
    canonicalJson(value),
    '{"10":1,"9":2,"B":"x","a":[3,1,{"y":null,"z":true}],"b":1,"é":0}',
  );
  assert.equal(canonicalJson("line\nbreak"), '"line\\nbreak"');
  assert.throws(() => canonicalJson({ f: () => 1 }), TypeError);
  assert.throws(() => canonicalJson(undefined), TypeError);
});

test("certificateCodec.encode is canonical: key order never changes the bytes", () => {
  const a = sample();
  const b = {
    checker: { version: 1, name: "test-reach-checker" },
    witness: { path: ["s", "v", "t"] },
    assumptions: ["the graph listing is complete"],
    answer: "YES",
    question: { to: "t", from: "s", graph: "g1" },
    version: 1,
    kind: "test-reach",
  };
  const text = certificateCodec.encode(a);
  assert.equal(certificateCodec.encode(b), text);
  assert.equal(
    text,
    '{"answer":"YES","assumptions":["the graph listing is complete"],' +
      '"checker":{"name":"test-reach-checker","version":1},"kind":"test-reach",' +
      '"question":{"from":"s","graph":"g1","to":"t"},"version":1,"witness":{"path":["s","v","t"]}}',
  );
  assert.deepEqual(certificateCodec.decode(text), a);
  assert.equal(certificateCodec.encode(certificateCodec.decode(text)), text);
});

test("certificateCodec fails closed on oversize, invalid JSON and non-certificates", () => {
  const text = certificateCodec.encode(sample());
  assert.equal(certificateCodec.maxBytes, MAX_CERTIFICATE_BYTES);
  assert.throws(() => certificateCodec.decode(text, { maxBytes: 10 }), RangeError);
  assert.throws(() => certificateCodec.encode(sample(), { maxBytes: 10 }), RangeError);
  // The cap counts UTF-8 bytes, not characters.
  const wide = certificateCodec.encode(
    makeCertificate({ ...structuredClone(FIELDS), witness: "é".repeat(60) }),
  );
  assert.ok(Buffer.byteLength(wide, "utf8") > wide.length);
  assert.throws(() => certificateCodec.decode(wide, { maxBytes: wide.length }), RangeError);
  assert.equal(
    certificateCodec.decode(wide, { maxBytes: Buffer.byteLength(wide, "utf8") }).witness.length,
    60,
  );
  assert.throws(() => certificateCodec.decode("{"), SyntaxError);
  assert.throws(() => certificateCodec.decode("[]"), TypeError);
  assert.throws(
    () => certificateCodec.decode(JSON.stringify({ ...JSON.parse(text), version: 2 })),
    TypeError,
  );
  assert.throws(() => certificateCodec.decode(42), TypeError);
  assert.throws(() => certificateCodec.encode({ ...sample(), version: 2 }), TypeError);
  assert.throws(() => certificateCodec.decode(text, { maxBytes: -1 }), RangeError);
  // A byte-order mark and CRLF line ends from a Windows editor are tolerated.
  assert.deepEqual(certificateCodec.decode(`﻿${text}\r\n`), sample());
});

test("decoding a __proto__ key keeps it as data and pollutes nothing", () => {
  const text = certificateCodec
    .encode(sample())
    .replace('"witness":{', '"witness":{"__proto__":{"polluted":true},');
  const cert = certificateCodec.decode(text);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(cert.witness), Object.prototype);
  assert.ok(Object.hasOwn(cert.witness, "__proto__"));
  assert.equal(certificateCodec.encode(cert), text);
});

// ---------------------------------------------------------------- the checker registry

test("registerChecker validates its arguments and never silently replaces a kind's checker", () => {
  const check = () => true;
  registerChecker("test-registry", check);
  registerChecker("test-registry", check); // the same function again is a no-op
  assert.throws(() => registerChecker("test-registry", () => true), /already/);
  assert.throws(() => registerChecker("Bad Kind", check), TypeError);
  assert.throws(() => registerChecker("ok-kind", "not a function"), TypeError);
  const kinds = checkerKinds();
  assert.ok(kinds.includes("test-registry"));
  assert.deepEqual(kinds, [...kinds].sort());
});

test("checkCertificate runs the kind's own independent checker with the caller's context", () => {
  registerChecker("test-reach", (cert, context) => {
    const edges = new Set(context.edges.map(([a, b]) => `${a}>${b}`));
    const path = cert.witness?.path;
    if (cert.answer !== "YES" || !Array.isArray(path) || path.length === 0) {
      return { ok: false, reason: "not a YES path certificate" };
    }
    if (path[0] !== cert.question.from || path.at(-1) !== cert.question.to) {
      return { ok: false, reason: "endpoints differ" };
    }
    for (let i = 1; i < path.length; i++) {
      if (!edges.has(`${path[i - 1]}>${path[i]}`)) {
        return { ok: false, reason: `missing edge ${path[i - 1]}>${path[i]}` };
      }
    }
    return { ok: true, reason: "path verified" };
  });
  const context = {
    edges: [
      ["s", "v"],
      ["v", "t"],
    ],
  };
  assert.deepEqual(checkCertificate(sample(), context), { ok: true, reason: "path verified" });
  const forged = { ...sample(), witness: { path: ["s", "t"] } };
  assert.deepEqual(checkCertificate(forged, context), { ok: false, reason: "missing edge s>t" });
});

test("checkCertificate fails closed on unknown kinds, malformed input and misbehaving checkers", () => {
  const unknown = checkCertificate({ ...sample(), kind: "test-never-registered" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /test-never-registered/);
  for (const bad of [
    null,
    undefined,
    "{}",
    42,
    [],
    { ...sample(), version: 2 },
    new Proxy(sample(), {}),
  ]) {
    const result = checkCertificate(bad);
    assert.equal(result.ok, false);
    assert.equal(typeof result.reason, "string");
  }
  const misbehaving = {
    "test-throws": () => {
      throw new Error("boom");
    },
    "test-false": () => false,
    "test-one": () => 1,
    "test-yes-string": () => "yes",
    "test-ok-truthy": () => ({ ok: 1 }),
    "test-promise": () => Promise.resolve(true),
    "test-promise-claiming-ok": () => Object.assign(new Promise(() => {}), { ok: true }),
    "test-undefined": () => undefined,
  };
  for (const [kind, check] of Object.entries(misbehaving)) {
    registerChecker(kind, check);
    const result = checkCertificate({ ...sample(), kind });
    assert.equal(result.ok, false, kind);
    assert.equal(typeof result.reason, "string", kind);
  }
  assert.match(checkCertificate({ ...sample(), kind: "test-throws" }).reason, /boom/);
  registerChecker("test-true", () => true);
  assert.equal(checkCertificate({ ...sample(), kind: "test-true" }).ok, true);
});

test("checkCertificate picks the checker by kind, never by the certificate's own checker field", () => {
  registerChecker("test-lenient", () => true);
  registerChecker("test-strict", () => ({ ok: false, reason: "strict says no" }));
  const forged = {
    ...sample(),
    kind: "test-strict",
    checker: { name: "test-lenient", version: 1 },
  };
  assert.deepEqual(checkCertificate(forged), { ok: false, reason: "strict says no" });
});

// ---------------------------------------------------------------- Theorem 1: fair search

// A checkable toy problem: find the natural square root of a target. The witness carries the
// square; the checker recomputes it, so a candidate is accepted only if it is right.
const SQUARE = 1764; // 42 * 42
const RIGHT = Object.freeze({ answer: 42, witness: Object.freeze({ square: SQUARE }) });
const naturals = function* () {
  for (let n = 0; ; n++) yield { answer: n, witness: { square: n * n } };
};
const isRoot = (target) => (answer, witness) =>
  Number.isSafeInteger(answer) &&
  answer >= 0 &&
  answer * answer === target &&
  witness?.square === target;
const LIES = [
  { answer: 41, witness: { square: SQUARE } },
  { answer: 42.5, witness: { square: SQUARE } },
  { answer: "42", witness: { square: SQUARE } },
  { answer: -42, witness: { square: SQUARE } },
  { answer: 42, witness: { square: 1765 } },
  { answer: 43 },
  null,
  "42",
  {
    get answer() {
      throw new Error("a trap in the proposal");
    },
  },
];
const liar = function* () {
  for (let i = 0; ; i++) yield LIES[i % LIES.length];
};

test("fairSearch alone walks the systematic candidates to the first accepted one", () => {
  const result = fairSearch({ enumerate: naturals, check: isRoot(SQUARE), budget: 1000 });
  assert.deepEqual(result, {
    ok: true,
    answer: 42,
    witness: { square: SQUARE },
    from: "systematic",
    steps: 43,
  });
});

test("an adversarial proposer never makes fairSearch return a wrong answer", () => {
  for (const N of [1, 2, 3]) {
    const sources = {
      iterator: liar(),
      poll: (() => {
        const it = liar();
        return () => it.next().value;
      })(),
      queue: Array.from({ length: 500 }, (_, i) => LIES[i % LIES.length]),
    };
    for (const [shape, proposals] of Object.entries(sources)) {
      const result = fairSearch({
        enumerate: naturals,
        check: isRoot(SQUARE),
        proposals,
        budget: 10_000,
        proposalChecksPerCandidate: N,
      });
      assert.equal(result.ok, true, shape);
      assert.equal(result.answer, 42, shape);
      assert.equal(result.from, "systematic", shape);
      assert.equal(result.steps, 42 * (N + 1) + 1, shape);
    }
  }
  // With a budget too small for the systematic search, the liar still cannot win: UNKNOWN.
  const short = fairSearch({
    enumerate: naturals,
    check: isRoot(SQUARE),
    proposals: liar(),
    budget: 40,
  });
  assert.equal(short.ok, false);
  assert.equal(short.verdict, VERDICTS.UNKNOWN);
});

test("fairness: with an always-ready liar, systematic candidate k is checked at step k*(N+1)+1", () => {
  for (const N of [0, 1, 2, 5]) {
    for (const k of [0, 1, 7, 30]) {
      let polls = 0;
      const lie = () => {
        polls++;
        return { answer: k + 1, witness: { square: k * k } };
      };
      const result = fairSearch({
        enumerate: naturals,
        check: isRoot(k * k),
        proposals: lie,
        budget: 10_000,
        proposalChecksPerCandidate: N,
      });
      assert.equal(result.answer, k, `N=${N} k=${k}`);
      assert.equal(result.from, "systematic");
      assert.equal(result.steps, k * (N + 1) + 1, `N=${N} k=${k}`);
      assert.equal(polls, k * N, `N=${N} k=${k}`);
    }
  }
});

test("a proposer that never yields does not block the search", () => {
  // An async source that never produces anything. fairSearch is synchronous and never awaits
  // it: drained through a buffer, it is simply never ready.
  const buffer = [];
  const silent = async function* () {
    await new Promise(() => {});
    yield RIGHT;
  };
  (async () => {
    for await (const proposal of silent()) buffer.push(proposal);
  })();
  let polls = 0;
  const sources = {
    "drain of a silent async source": () => buffer.shift(),
    "iterator whose next() never settles": { next: () => new Promise(() => {}) },
    "poll that returns a promise that never settles": () => new Promise(() => {}),
    "poll that is never ready": () => {
      polls++;
      return undefined;
    },
    "poll that throws": () => {
      throw new Error("proposer down");
    },
  };
  for (const [shape, proposals] of Object.entries(sources)) {
    const result = fairSearch({
      enumerate: naturals,
      check: isRoot(SQUARE),
      proposals,
      budget: 1000,
      proposalChecksPerCandidate: 3,
    });
    assert.equal(typeof result?.then, "undefined", shape);
    assert.deepEqual(
      result,
      { ok: true, answer: 42, witness: { square: SQUARE }, from: "systematic", steps: 43 },
      shape,
    );
  }
  // Nothing ready means one poll per round and no waiting: 42 rounds before the answer.
  assert.equal(polls, 42);
  // An async iterable passed directly is refused at once, rather than awaited.
  assert.throws(
    () =>
      fairSearch({ enumerate: naturals, check: isRoot(SQUARE), proposals: silent(), budget: 10 }),
    TypeError,
  );
});

test("a good proposer cuts the steps", () => {
  const alone = fairSearch({ enumerate: naturals, check: isRoot(SQUARE), budget: 1000 });
  const helped = fairSearch({
    enumerate: naturals,
    check: isRoot(SQUARE),
    proposals: [RIGHT],
    budget: 1000,
  });
  assert.equal(alone.steps, 43);
  assert.deepEqual(helped, {
    ok: true,
    answer: 42,
    witness: { square: SQUARE },
    from: "proposal",
    steps: 2,
  });
  // Behind two wrong proposals, one proposal per candidate: s0 w s1 w s2 RIGHT.
  const queued = fairSearch({
    enumerate: naturals,
    check: isRoot(SQUARE),
    proposals: [LIES[0], LIES[1], RIGHT],
    budget: 1000,
  });
  assert.equal(queued.from, "proposal");
  assert.equal(queued.steps, 6);
  // A proposal that arrives mid-search (the queue grows) is picked up without any waiting.
  const queue = [];
  let calls = 0;
  const check = (answer, witness) => {
    calls++;
    if (calls === 10) queue.push(RIGHT);
    return isRoot(SQUARE)(answer, witness);
  };
  const late = fairSearch({ enumerate: naturals, check, proposals: queue, budget: 1000 });
  assert.equal(late.from, "proposal");
  assert.equal(late.steps, 11);
});

test("a hard budget gives UNKNOWN with the steps used, never a guess", () => {
  let calls = 0;
  const check = (answer, witness) => {
    calls++;
    return isRoot(1763)(answer, witness); // 1763 = 41 * 43 has no natural square root
  };
  const spent = fairSearch({
    enumerate: naturals,
    check,
    proposals: () => ({ answer: 41, witness: { square: 1763 } }),
    budget: 100,
    proposalChecksPerCandidate: 2,
  });
  assert.equal(spent.ok, false);
  assert.equal(spent.verdict, VERDICTS.UNKNOWN);
  assert.equal(spent.steps, 100);
  assert.equal(spent.exhausted, false);
  assert.equal(typeof spent.reason, "string");
  assert.equal(calls, 100);
  assert.equal("answer" in spent, false);
  // The boundary: the answer sits at step 43, so 42 checks are not enough and 43 are.
  assert.equal(fairSearch({ enumerate: naturals, check: isRoot(SQUARE), budget: 42 }).ok, false);
  assert.equal(fairSearch({ enumerate: naturals, check: isRoot(SQUARE), budget: 43 }).answer, 42);
  // A zero budget checks nothing.
  calls = 0;
  const none = fairSearch({ enumerate: naturals, check, budget: 0 });
  assert.equal(none.steps, 0);
  assert.equal(calls, 0);
  // A finite candidate list that runs out is UNKNOWN too, marked exhausted.
  const finite = fairSearch({
    enumerate: () =>
      Array.from({ length: 10 }, (_, n) => ({ answer: n, witness: { square: n * n } })),
    check: isRoot(SQUARE),
    budget: 1000,
  });
  assert.equal(finite.verdict, VERDICTS.UNKNOWN);
  assert.equal(finite.exhausted, true);
  assert.equal(finite.steps, 10);
  // An enumerator that throws ends the systematic part honestly.
  const broken = fairSearch({
    enumerate: function* () {
      yield { answer: 0, witness: { square: 0 } };
      throw new Error("enumerator broke");
    },
    check: isRoot(SQUARE),
    budget: 1000,
  });
  assert.equal(broken.verdict, VERDICTS.UNKNOWN);
  assert.match(broken.reason, /enumerator broke/);
});

test("a check that throws counts as a rejection", () => {
  const flaky = (answer, witness) => {
    if (answer < 10) throw new Error("checker crashed");
    return isRoot(SQUARE)(answer, witness);
  };
  assert.deepEqual(fairSearch({ enumerate: naturals, check: flaky, budget: 1000 }), {
    ok: true,
    answer: 42,
    witness: { square: SQUARE },
    from: "systematic",
    steps: 43,
  });
  const down = () => {
    throw new Error("down");
  };
  const result = fairSearch({ enumerate: naturals, check: down, proposals: [RIGHT], budget: 50 });
  assert.equal(result.verdict, VERDICTS.UNKNOWN);
  assert.equal(result.steps, 50);
  // Only `true` or `{ok: true}` accepts: truthy values and promises are rejections.
  const promiseClaimingOk = Object.assign(new Promise(() => {}), { ok: true });
  for (const reply of [1, "yes", { ok: 1 }, Promise.resolve(true), promiseClaimingOk]) {
    const r = fairSearch({ enumerate: naturals, check: () => reply, budget: 5 });
    assert.equal(r.verdict, VERDICTS.UNKNOWN);
  }
  const object = fairSearch({
    enumerate: naturals,
    check: (answer) => ({ ok: answer === 3 }),
    budget: 10,
  });
  assert.equal(object.answer, 3);
  assert.equal(object.steps, 4);
});

test("the checker never learns who proposed a candidate", () => {
  const arities = new Set();
  fairSearch({
    enumerate: naturals,
    check: (...args) => {
      arities.add(args.length);
      return false;
    },
    proposals: [RIGHT, LIES[0]],
    budget: 6,
  });
  assert.deepEqual([...arities], [2]);
});

test("fairSearch refuses inputs it cannot search fairly", () => {
  const base = { enumerate: naturals, check: isRoot(SQUARE), budget: 10 };
  for (const budget of [undefined, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN, "10"]) {
    assert.throws(() => fairSearch({ ...base, budget }), RangeError, String(budget));
  }
  for (const n of [-1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => fairSearch({ ...base, proposalChecksPerCandidate: n }), RangeError);
  }
  assert.throws(() => fairSearch({ ...base, check: undefined }), TypeError);
  assert.throws(() => fairSearch({ ...base, enumerate: 42 }), TypeError);
  assert.throws(() => fairSearch({ ...base, enumerate: async function* () {} }), TypeError);
  assert.throws(() => fairSearch({ ...base, proposals: "42" }), TypeError);
  assert.throws(() => fairSearch({ ...base, proposals: 42 }), TypeError);
  assert.throws(() => fairSearch(), TypeError);
});

// ---------------------------------------------------------------- Theorem 2: decomposition

const leaf = (id, rank) => ({ id, rank, children: [] });

test("checkDecomposition accepts a ranked plan tree", () => {
  const plan = {
    id: "ship",
    rank: 3,
    combine: "merge the parts",
    children: [
      {
        id: "design",
        rank: 2,
        combine: "pick one",
        children: [leaf("sketch-a", 0), leaf("sketch-b", 1)],
      },
      { id: "build", rank: 1, combine: "concatenate", children: [leaf("module", 0)] },
      { id: "note", rank: 0 }, // a leaf may leave out its children
    ],
  };
  assert.deepEqual(checkDecomposition(plan), { ok: true, problems: [] });
  assert.deepEqual(checkDecomposition(leaf("only", 0)), { ok: true, problems: [] });
  assert.deepEqual(checkDecomposition({ id: 7, rank: 1, combine: "c", children: [leaf(8, 0)] }), {
    ok: true,
    problems: [],
  });
});

test("checkDecomposition refuses the circular 'solve the hardest remaining part' plan", () => {
  // Equal rank: the subproblem is no smaller than the problem.
  const equal = {
    id: "solve",
    rank: 5,
    combine: "use its answer",
    children: [{ id: "hardest-remaining-part", rank: 5, children: [] }],
  };
  const sameRank = checkDecomposition(equal);
  assert.equal(sameRank.ok, false);
  assert.equal(sameRank.problems.length, 1);
  assert.equal(sameRank.problems[0].id, "hardest-remaining-part");
  assert.match(sameRank.problems[0].reason, /rank 5 is not less than its parent's rank 5/);
  // Self-reference: the plan is its own subproblem.
  const self = { id: "solve", rank: 5, combine: "use its answer", children: [] };
  self.children.push(self);
  const selfRef = checkDecomposition(self);
  assert.equal(selfRef.ok, false);
  assert.ok(selfRef.problems.some((p) => p.id === "solve" && /cycle/.test(p.reason)));
  // A longer loop: a -> b -> a.
  const a = { id: "a", rank: 2, combine: "c", children: [] };
  const b = { id: "b", rank: 1, combine: "c", children: [a] };
  a.children.push(b);
  const loop = checkDecomposition(a);
  assert.equal(loop.ok, false);
  assert.ok(loop.problems.some((p) => p.id === "a" && /cycle/.test(p.reason)));
});

test("checkDecomposition names each broken obligation", () => {
  const shared = leaf("shared", 0);
  const dag = {
    id: "root",
    rank: 2,
    combine: "c",
    children: [
      { id: "x", rank: 1, combine: "c", children: [shared] },
      { id: "y", rank: 1, combine: "c", children: [shared] },
    ],
  };
  assert.deepEqual(checkDecomposition(dag).problems, [
    { id: "shared", reason: "node object is reused in two places" },
  ]);

  const twins = { id: "root", rank: 1, combine: "c", children: [leaf("twin", 0), leaf("twin", 0)] };
  assert.match(checkDecomposition(twins).problems[0].reason, /duplicate id/);

  for (const combine of [undefined, "", "   ", 3]) {
    const noCombine = { id: "root", rank: 1, combine, children: [leaf("a", 0)] };
    const result = checkDecomposition(noCombine);
    assert.equal(result.ok, false);
    assert.equal(result.problems[0].id, "root");
    assert.match(result.problems[0].reason, /combine/);
  }

  for (const rank of [
    -1,
    1.5,
    "0",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 53,
    null,
    undefined,
  ]) {
    const badChild = { id: "root", rank: 3, combine: "c", children: [{ id: "child", rank }] };
    const result = checkDecomposition(badChild);
    assert.equal(result.ok, false, String(rank));
    assert.equal(result.problems[0].id, "child");
    assert.match(result.problems[0].reason, /natural number/);
    assert.equal(checkDecomposition({ id: "root", rank }).ok, false, String(rank));
  }

  const wide = { id: "root", rank: 1, combine: "c", children: [] };
  for (let i = 0; i <= DECOMPOSITION_LIMITS.maxChildren; i++)
    wide.children.push(leaf(`leaf-${i}`, 0));
  assert.equal(DECOMPOSITION_LIMITS.maxChildren, 64);
  assert.match(checkDecomposition(wide).problems[0].reason, /65 children/);
  assert.equal(checkDecomposition(wide, { maxChildren: 100 }).ok, true);

  let chain = leaf("n0", 0);
  for (let i = 1; i <= 50; i++) chain = { id: `n${i}`, rank: i, combine: "c", children: [chain] };
  assert.equal(checkDecomposition(chain).ok, true);
  const capped = checkDecomposition(chain, { maxNodes: 10 });
  assert.equal(capped.ok, false);
  assert.match(capped.problems.at(-1).reason, /more than 10 nodes/);

  assert.match(
    checkDecomposition({ id: "root", rank: 1, combine: "c", children: "a,b" }).problems[0].reason,
    /children/,
  );
  const nullChild = checkDecomposition({ id: "root", rank: 1, combine: "c", children: [null] });
  assert.deepEqual(nullChild.problems, [{ id: "root", reason: "child 0 is not a node object" }]);
  assert.match(checkDecomposition({ rank: 0 }).problems[0].reason, /id/);
  for (const bad of [null, [], "plan", 42]) {
    const result = checkDecomposition(bad);
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, [{ id: null, reason: "the plan is not a node object" }]);
  }
});

// ---------------------------------------------------------------- shared vocabulary

test("labelClaim gives the frontier-weaver tag for each epistemic label", () => {
  assert.deepEqual(Object.keys(CLAIM_LABELS), [
    "ESTABLISHED",
    "CONTESTED",
    "INFERENCE",
    "NOVEL_HYPOTHESIS",
    "NEGATIVE_RESULT",
    "UNVERIFIED",
  ]);
  assert.deepEqual(Object.keys(CLAIM_LABEL_MEANINGS), Object.keys(CLAIM_LABELS));
  for (const [key, value] of Object.entries(CLAIM_LABELS)) {
    assert.equal(value, key);
    assert.ok(isOneLine(CLAIM_LABEL_MEANINGS[key]), key);
  }
  assert.equal(labelClaim("ESTABLISHED"), "[ESTABLISHED]");
  assert.equal(labelClaim(CLAIM_LABELS.NOVEL_HYPOTHESIS), "[NOVEL HYPOTHESIS]");
  assert.equal(labelClaim("NEGATIVE_RESULT"), "[NEGATIVE RESULT]");
  for (const bad of [
    "established",
    "NEGATIVE RESULT",
    "PROVEN",
    undefined,
    "toString",
    "__proto__",
  ]) {
    assert.throws(() => labelClaim(bad), RangeError, String(bad));
  }
  assert.deepEqual(Object.keys(TEST_STATUS), ["DESIGNED", "EXECUTED", "BLOCKED"]);
  assert.deepEqual(Object.keys(TEST_STATUS_MEANINGS), Object.keys(TEST_STATUS));
  for (const [key, value] of Object.entries(TEST_STATUS)) {
    assert.equal(value, key);
    assert.ok(isOneLine(TEST_STATUS_MEANINGS[key]), key);
  }
  for (const constant of [CLAIM_LABELS, CLAIM_LABEL_MEANINGS, TEST_STATUS, TEST_STATUS_MEANINGS]) {
    assert.ok(Object.isFrozen(constant));
  }
});

// ---------------------------------------------------------------- completion report

const met = (id) => ({ id, evidence: `test/${id}.test.js passed`, passed: true });

test("completionReport claims 100% only with evidence for every criterion and a passing parent test", () => {
  const report = completionReport({
    criteria: [met("a"), met("b"), met("c")],
    parentTest: { ran: true, passed: true },
  });
  assert.deepEqual(report, {
    total: 3,
    withEvidence: 3,
    passed: 3,
    failed: 0,
    unchecked: 0,
    parentTestRan: true,
    parentTestPassed: true,
    verdict: COMPLETION_VERDICTS.ALL_CRITERIA_MET,
    statement: "100% of the agreed criteria passed",
  });
  assert.deepEqual(Object.keys(COMPLETION_VERDICTS), [
    "ALL_CRITERIA_MET",
    "PARTIAL",
    "REFUTED",
    "NO_CRITERIA",
  ]);
});

test("completionReport: a criterion marked passed without evidence does not count", () => {
  for (const evidence of [undefined, null, "", "   ", [], {}]) {
    const report = completionReport({
      criteria: [met("a"), { id: "b", evidence, passed: true }],
      parentTest: { ran: true, passed: true },
    });
    assert.equal(report.verdict, "PARTIAL", JSON.stringify(evidence));
    assert.equal(report.passed, 1);
    assert.equal(report.withEvidence, 1);
    assert.equal(report.unchecked, 1);
    assert.equal(
      report.statement,
      "1 of 2 criteria passed with evidence; 0 failed; 1 unchecked; parent test passed",
    );
  }
});

test("completionReport: a parent test that did not run or failed blocks ALL_CRITERIA_MET", () => {
  const criteria = [met("a"), met("b")];
  const cases = [
    [undefined, "parent test not run", false, false],
    [{ ran: false }, "parent test not run", false, false],
    [{ ran: false, passed: true }, "parent test not run", false, false],
    [{ ran: true }, "parent test result not recorded", true, false],
    [{ ran: true, passed: false }, "parent test failed", true, false],
    [{ ran: "yes", passed: true }, "parent test not run", false, false],
  ];
  for (const [parentTest, tail, ran, passed] of cases) {
    const report = completionReport({ criteria, parentTest });
    assert.equal(report.verdict, "PARTIAL", JSON.stringify(parentTest));
    assert.equal(report.passed, 2);
    assert.equal(report.parentTestRan, ran);
    assert.equal(report.parentTestPassed, passed);
    assert.equal(
      report.statement,
      `2 of 2 criteria passed with evidence; 0 failed; 0 unchecked; ${tail}`,
    );
  }
});

test("completionReport states exact counts and never a bare percentage", () => {
  const report = completionReport({
    criteria: [
      met("a"),
      met("b"),
      met("c"),
      met("d"),
      met("e"),
      { id: "f", evidence: "lint output", passed: false },
      { id: "g" },
    ],
  });
  assert.deepEqual(report, {
    total: 7,
    withEvidence: 6,
    passed: 5,
    failed: 1,
    unchecked: 1,
    parentTestRan: false,
    parentTestPassed: false,
    verdict: "PARTIAL",
    statement: "5 of 7 criteria passed with evidence; 1 failed; 1 unchecked; parent test not run",
  });
  assert.doesNotMatch(report.statement, /%/);
  // A failure needs no evidence to count against the claim; a malformed entry is unchecked.
  const loose = completionReport({ criteria: [{ id: "x", passed: false }, null, "y"] });
  assert.equal(loose.failed, 1);
  assert.equal(loose.unchecked, 2);
});

test("completionReport: empty criteria make no claim", () => {
  const report = completionReport({ criteria: [], parentTest: { ran: true, passed: true } });
  assert.equal(report.verdict, "NO_CRITERIA");
  assert.equal(report.total, 0);
  assert.doesNotMatch(report.statement, /%/);
  assert.match(report.statement, /no criteria/i);
  assert.throws(() => completionReport({ criteria: "none" }), TypeError);
  assert.throws(() => completionReport(), TypeError);
});

test("completionReport: a verified counterexample refutes the claim and is named", () => {
  const report = completionReport({
    criteria: [met("a"), met("b")],
    parentTest: { ran: true, passed: true },
    counterexample: { verified: true, witness: { word: "00000", expected: 0, got: 1 } },
  });
  assert.equal(report.verdict, "REFUTED");
  assert.equal(report.passed, 2);
  assert.match(report.statement, /counterexample/);
  assert.ok(report.statement.includes('{"expected":0,"got":1,"word":"00000"}'));
  // An unverified counterexample refutes nothing.
  const unverified = completionReport({
    criteria: [met("a")],
    parentTest: { ran: true, passed: true },
    counterexample: { verified: false, witness: { word: "1" } },
  });
  assert.equal(unverified.verdict, "ALL_CRITERIA_MET");
  // It refutes even with no criteria, and a huge witness is named in bounded length.
  const empty = completionReport({
    criteria: [],
    counterexample: { verified: true, witness: "1".repeat(5000) },
  });
  assert.equal(empty.verdict, "REFUTED");
  assert.ok(empty.statement.length < 400);
  assert.throws(
    () => completionReport({ criteria: [], counterexample: { verified: true } }),
    TypeError,
  );
});

// ---------------------------------------------------------------- layering

test("core.js imports only node built-ins, so src/certify/** sits in the core layer", () => {
  const source = readRepo("src/certify/core.js");
  const specifiers = [...source.matchAll(/^import\s[^"']*["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(specifiers.length > 0);
  for (const specifier of specifiers) assert.match(specifier, /^node:/);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  const layers = JSON.parse(readRepo("test/ratchets/layers.json"));
  assert.ok(layers.match.find((m) => m.layer === "core").globs.includes("src/certify/**"));
});

// ---------------------------------------------------------------- review fixes (eg-fix1)

/** `[x, x]` nested `depth` times: tiny in memory, 2^depth leaves when written out. */
const sharedDag = (depth) => {
  let x = [0];
  for (let i = 0; i < depth; i++) x = [x, x];
  return x;
};

test("the JSON checks cost O(size) on a shared in-memory DAG", () => {
  // Regression: validation tracked only the current path, so `[x, x]` nested 26 deep did not
  // finish in 60 s. Each node is now validated once.
  const start = performance.now();
  assert.equal(isCertificate({ ...sample(), witness: sharedDag(20) }), true);
  assert.ok(performance.now() - start < 1000, "a 20-deep shared DAG took over a second");
  const cert = { ...sample(), kind: "test-dag", witness: sharedDag(30) };
  assert.equal(isCertificate(cert), true);
  registerChecker("test-dag", () => true);
  assert.equal(checkCertificate(cert).ok, true);
  // Written out, the DAG has 2^30 leaves: the writers stop at their size cap instead.
  assert.throws(() => canonicalJson(sharedDag(30)), RangeError);
  assert.throws(() => certificateCodec.encode(cert), RangeError);
  const report = completionReport({
    criteria: [],
    counterexample: { verified: true, witness: sharedDag(30) },
  });
  assert.equal(report.verdict, "REFUTED");
  assert.ok(report.statement.length < 400);
  assert.ok(performance.now() - start < 1000, "the 30-deep shared DAG took over a second");
  // Cycles are still refused: memoising finished nodes does not hide a node on its own path.
  const loop = [];
  loop.push(loop, loop);
  assert.equal(isCertificate({ ...sample(), witness: loop }), false);
});

test("the depth cap still holds when one shared node is reached at two depths", () => {
  let deep = [0];
  for (let i = 0; i < 200; i++) deep = [deep];
  let wrapped = deep;
  for (let i = 0; i < 100; i++) wrapped = [wrapped];
  // First met near the top (fine there), then again 100 levels down (past the 256-level cap).
  assert.equal(isCertificate({ ...sample(), witness: [deep, wrapped] }), false);
  assert.equal(isCertificate({ ...sample(), witness: [deep, deep] }), true);
});

test("checkDecomposition enforces its caps before expanding any children", () => {
  // Regression: every child was pushed before the caps applied. Two million children took
  // 1.9 s and produced two million problems; a sparse `new Array(2 ** 32 - 1)` hung.
  const start = performance.now();
  const many = checkDecomposition({
    id: "root",
    rank: 1,
    combine: "c",
    children: new Array(2_000_000),
  });
  assert.equal(many.problems.length, 1, "the children were expanded past the branching cap");
  assert.deepEqual(many.problems, [
    { id: "root", reason: "2000000 children exceed the cap of 64" },
  ]);
  const huge = { id: "root", rank: 1, combine: "c", children: new Array(2 ** 32 - 1) };
  assert.deepEqual(checkDecomposition(huge).problems, [
    { id: "root", reason: "4294967295 children exceed the cap of 64" },
  ]);
  // Raising the branching cap does not lift the node cap, which also applies before expanding.
  assert.deepEqual(checkDecomposition(huge, { maxChildren: 2 ** 32 }).problems, [
    { id: "root", reason: "the plan has more than 10000 nodes" },
  ]);
  assert.ok(performance.now() - start < 1000, "the caps were not enforced before expanding");
  // A bushy tree inside the branching cap stops at maxNodes, before a level it cannot hold.
  const bushy = (depth) => ({
    id: `n${depth}-${Math.random()}`,
    rank: depth,
    combine: "c",
    children: depth === 0 ? [] : Array.from({ length: 10 }, () => bushy(depth - 1)),
  });
  const capped = checkDecomposition(bushy(3), { maxNodes: 100 });
  assert.equal(capped.ok, false);
  assert.match(capped.problems.at(-1).reason, /more than 100 nodes/);
});

test("checkDecomposition reads own data only: a getter never runs, and it fails closed", () => {
  // Regression: idOf and destructuring ran getters, so a throwing getter escaped.
  let calls = 0;
  const getter = (value) => ({
    enumerable: true,
    get() {
      calls++;
      throw new Error(`getter ran (${value})`);
    },
  });
  const trappedId = Object.defineProperty({ rank: 0 }, "id", getter("id"));
  const childIdTrap = checkDecomposition({
    id: "root",
    rank: 1,
    combine: "c",
    children: [trappedId],
  });
  assert.deepEqual(childIdTrap.problems, [{ id: null, reason: "id is an accessor, not data" }]);
  for (const key of ["rank", "children", "combine"]) {
    const fields = { id: "root", rank: 1, combine: "c", children: [{ id: "leaf", rank: 0 }] };
    delete fields[key];
    const plan = Object.defineProperty(fields, key, getter(key));
    const result = checkDecomposition(plan);
    assert.equal(result.ok, false, key);
    assert.deepEqual(
      result.problems,
      [{ id: "root", reason: `${key} is an accessor, not data` }],
      key,
    );
  }
  // An accessor in the children array itself, under the parent's id.
  const kids = [];
  Object.defineProperty(kids, 0, getter("child"));
  assert.deepEqual(
    checkDecomposition({ id: "root", rank: 1, combine: "c", children: kids }).problems,
    [{ id: "root", reason: "child 0 is an accessor, not data" }],
  );
  // A proxy for the children array is refused without touching its traps.
  const proxied = new Proxy([{ id: "leaf", rank: 0 }], {
    get() {
      calls++;
      return undefined;
    },
  });
  assert.deepEqual(
    checkDecomposition({ id: "root", rank: 1, combine: "c", children: proxied }).problems,
    [{ id: "root", reason: "children must be an array" }],
  );
  assert.equal(calls, 0);
});

test("snapshotJson copies plain data without running code, keeping shared nodes shared", () => {
  const source = { path: [0, 1], meta: { note: "x" } };
  const copy = snapshotJson(source);
  assert.deepEqual(copy, source);
  assert.notEqual(copy, source);
  assert.notEqual(copy.path, source.path);
  source.path.push(2);
  source.meta.note = "changed";
  assert.deepEqual(copy, { path: [0, 1], meta: { note: "x" } });
  // A "__proto__" key stays an own data key; a null-prototype object stays one.
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
  const parsedCopy = snapshotJson(parsed);
  assert.ok(Object.hasOwn(parsedCopy, "__proto__"));
  assert.equal(Object.getPrototypeOf(parsedCopy), Object.prototype);
  assert.equal({}.polluted, undefined);
  const bare = Object.assign(Object.create(null), { a: 1 });
  assert.equal(Object.getPrototypeOf(snapshotJson(bare)), null);
  // Shared nodes are copied once, so a deep shared DAG costs O(size).
  const dag = sharedDag(30);
  const dagCopy = snapshotJson(dag);
  assert.equal(dagCopy[0], dagCopy[1]);
  assert.notEqual(dagCopy[0], dag[0]);
  // What isCertificate refuses, snapshotJson refuses, without running a getter.
  let calls = 0;
  const trapped = Object.defineProperty({}, "x", {
    enumerable: true,
    get() {
      calls++;
      return 1;
    },
  });
  for (const bad of [
    trapped,
    new Proxy({}, {}),
    [() => 1],
    { n: Number.NaN },
    new Date(0),
    undefined,
  ]) {
    assert.throws(() => snapshotJson(bad), TypeError);
  }
  assert.equal(calls, 0);
  for (const primitive of [null, true, 3, "s"]) assert.equal(snapshotJson(primitive), primitive);
});
