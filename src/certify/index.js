// The certify entry point: importing this module registers every kind's independent checker
// with the core registry, so checkCertificate (re-exported here) can re-check any certificate.
//
//   reach            reach.js checkReachCertificate, against the graph given as context.graph;
//                    a missing graph fails closed.
//   fsm-equivalence  fsm.js checkFsmCertificate (Theorem 4's relation checker).
//   clarify          clarify.js checkClarifyCertificate.
//   ci-attention     ci_attention.js checkAttentionCertificate. A YES, NO or ASK built from a
//                    receipt checks only with the operator's context {publicKey, expectedScope,
//                    now}, never with values from the certificate; without them it fails closed.
//                    A snapshot certificate, or a DEFER, checks without context.
//   fsm-learned      defined here: a Moore machine learned from queries (fsm.js learn or
//                    learnByProbing) against a black box, certified only under a stated bound.
//
// The fsm-learned claim. Witness {machine, queries: [[word, output], …], bound}. If the target
// has at most `bound` states and every recorded answer is exact, then the machine gives the
// target's output after every finite word: by Theorem 3, two machines with at most n and m
// states that agree on every word through depth n + m − 2 agree on every word [ESTABLISHED in
// Research.md; reproduced by census in test/certify_fsm.test.js]. The bound is a modelling
// commitment that finite answers can never establish (the kit's six-state machine agrees with
// the constant-zero machine on all 31 probes), so it is an assumption of every certificate,
// and nothing is claimed beyond it.
//
// Layer: core. It imports only modules in src/certify/.

import { ATTENTION_KIND, checkAttentionCertificate } from "./ci_attention.js";
import { CLARIFY_KIND, checkClarifyCertificate } from "./clarify.js";
import { checkCertificate, checkerKinds, registerChecker } from "./core.js";
import { checkFsmCertificate, FSM_KIND, machine, probeDepth, run, words } from "./fsm.js";
import { checkReachCertificate, REACH_KIND } from "./reach.js";

export { checkCertificate, checkerKinds };

export const LEARNED_KIND = "fsm-learned";
export const LEARNED_CHECKER = Object.freeze({
  name: "fsm-learned.checkLearnedCertificate",
  version: 1,
});

/**
 * The most recorded words a learned certificate is built with. [INFERENCE] 65,536 words of a
 * two-symbol alphabet through depth 15 encode to about 2.4 MB, under the codec's 4 MiB cap.
 */
export const MAX_LEARNED_WORDS = 65_536;

/** @typedef {import("./fsm.js").Label} Label */
/** @typedef {import("./fsm.js").Word} Word */
/** @typedef {import("./core.js").Certificate} Certificate */

// ------------------------------------------------------------------------------ reach

/**
 * The reach checker as the registry calls it: the graph comes from the context, because a
 * path or a closed set is only meaningful in the graph it was found in.
 * @param {unknown} cert
 * @param {unknown} context  `{graph}`, any graph shape reach.js accepts
 * @returns {{ok: boolean, reason: string}}
 */
export function checkReachInContext(cert, context) {
  let graph;
  try {
    graph =
      context !== null && typeof context === "object"
        ? /** @type {{graph?: unknown}} */ (context).graph
        : undefined;
  } catch {
    graph = undefined;
  }
  if (graph === undefined || graph === null)
    return {
      ok: false,
      reason:
        "no graph was given: a reach certificate is re-checked against the graph its path or closed set lives in",
    };
  if (!checkReachCertificate(graph, cert))
    return {
      ok: false,
      reason:
        "the path or closed set does not hold in the given graph (or its endpoints are not vertices of it)",
    };
  const c = /** @type {{answer: string, witness: unknown[]}} */ (cert);
  return {
    ok: true,
    reason:
      c.answer === "YES"
        ? `a path of ${c.witness.length - 1} edges runs from s to t in the given graph`
        : `a closed set of ${c.witness.length} vertices contains s, excludes t and has no edge leaving it`,
  };
}

// ------------------------------------------------------------------------------ fsm-learned

/** "1 0 1", or "ε" for the empty word. @param {readonly number[]} word */
export const showWord = (word) => (word.length ? word.join(" ") : "ε");

/**
 * The assumptions of an fsm-learned certificate under `bound`, exactly as the checker expects
 * them: the first two are the ones fsm.js learnByProbing states.
 * @param {number} bound
 * @returns {string[]}
 */
export function learnedAssumptions(bound) {
  return [
    `target has at most ${bound} states`,
    "each query answer is exact",
    `no claim beyond the bound: a target with more than ${bound} states can agree with the machine on every recorded word and still differ on a longer one`,
  ];
}

/**
 * How many words of length 0..depth there are over k symbols: Σ k^i. A count that is not a
 * safe integer comes back as Infinity.
 * @param {number} k @param {number} depth
 */
function wordTotal(k, depth) {
  if (k === 0) return 1;
  if (k === 1) return depth + 1;
  const total = (k ** (depth + 1) - 1) / (k - 1);
  return Number.isSafeInteger(total) ? total : Number.POSITIVE_INFINITY;
}

/** Length first, then symbol by symbol. @param {Word} a @param {Word} b */
const byLengthThenSymbols = (a, b) => {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/**
 * Builds an fsm-learned certificate for `machine`, learned from `query`. It asks the target
 * every word through depth probeDepth(bound, states) plus every word in `asked` (the words a
 * learner already asked, or a recorded table's words), records the answers, and checks its own
 * claim before returning it: a machine that disagrees with a recorded answer is refused.
 * @param {{machine: import("./fsm.js").Machine | import("./fsm.js").PlainMachine,
 *   query: (word: Word) => Label, bound: number, target: string, asked?: Word[],
 *   maxWords?: number}} options
 * @returns {Certificate}
 * @throws {TypeError | RangeError} on a bad input, a coverage set over `maxWords`, or a
 *   machine that disagrees with a recorded answer
 */
export function learnedCertificate({
  machine: spec,
  query,
  bound,
  target,
  asked = [],
  maxWords = MAX_LEARNED_WORDS,
}) {
  const M = machine(spec);
  if (typeof query !== "function") throw new TypeError("query must be a function");
  if (!Number.isSafeInteger(bound) || bound < 1)
    throw new RangeError("bound must be a positive integer number of states");
  if (typeof target !== "string" || !target.trim())
    throw new TypeError("target must name the black box (a non-empty string)");
  if (!Array.isArray(asked)) throw new TypeError("asked must be an array of words");
  const k = M.transitions[0].length;
  const states = M.outputs.length;
  const depth = probeDepth(bound, states);
  const needed = wordTotal(k, depth);
  if (needed > maxWords)
    throw new RangeError(
      `certifying under a bound of ${bound} states needs every word through depth ${depth}: ` +
        `${Number.isFinite(needed) ? needed : "too many"} words, over the cap of ${maxWords}`,
    );
  /** @type {Map<string, Word>} */
  const all = new Map();
  for (const word of words(k, depth)) all.set(word.join(","), word);
  for (const word of asked) {
    if (!Array.isArray(word) || word.some((s) => !Number.isInteger(s) || s < 0 || s >= k))
      throw new RangeError(`an asked word is not a word over symbols 0..${k - 1}`);
    all.set(word.join(","), [...word]);
  }
  if (all.size > maxWords)
    throw new RangeError(`${all.size} recorded words are over the cap of ${maxWords}`);
  const list = [...all.values()].sort(byLengthThenSymbols);
  /** @type {[Word, Label][]} */
  const queries = list.map((word) => {
    const answer = query([...word]);
    if (typeof answer !== "string" && !Number.isSafeInteger(answer))
      throw new TypeError(`the target answered ${String(answer)}: outputs are strings or integers`);
    const mine = run(M, word);
    if (mine !== answer)
      throw new RangeError(
        `the machine disagrees with the recorded answer on the word ${showWord(word)}: it gives ` +
          `${JSON.stringify(mine)}, the target gave ${JSON.stringify(answer)}; the bound of ` +
          `${bound} states is false or an answer is wrong`,
      );
    return [word, answer];
  });
  return {
    kind: LEARNED_KIND,
    version: 1,
    question: { target, alphabetSize: k },
    answer: "YES",
    witness: {
      machine: {
        start: M.start,
        outputs: [...M.outputs],
        transitions: M.transitions.map((row) => [...row]),
      },
      queries,
      bound,
    },
    assumptions: learnedAssumptions(bound),
    checker: { ...LEARNED_CHECKER },
  };
}

// The checker below shares no helper with the producer above or with fsm.js: it validates its
// own copy of every field, terminates on any input (its work is bounded by the recorded answers
// it is given) and turns every failure into {ok: false, reason}.

/** @param {unknown} x */
const isPlain = (x) => {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
};

/** @param {unknown} x */
const isLabel = (x) => typeof x === "string" || Number.isSafeInteger(x);

/** @param {object} x @param {string[]} keys */
const hasExactly = (x, keys) => {
  const own = Object.keys(x).sort();
  const want = [...keys].sort();
  return own.length === want.length && own.every((key, i) => key === want[i]);
};

/** @param {string} reason */
const fail = (reason) => {
  throw new Error(reason);
};

/**
 * @param {any} m
 * @returns {{n: number, width: number, outputs: Label[], rows: number[][], start: number}}
 */
function machineCopy(m) {
  if (!isPlain(m) || !hasExactly(m, ["outputs", "start", "transitions"]))
    fail("the machine must be exactly {outputs, transitions, start}");
  const { outputs, transitions, start } = m;
  if (!Array.isArray(outputs) || outputs.length === 0 || !Array.isArray(transitions))
    fail("the machine needs a non-empty outputs list and a transition table");
  const n = outputs.length;
  if (transitions.length !== n) fail("the transition table needs one row per state");
  if (!Number.isSafeInteger(start) || start < 0 || start >= n)
    fail("the start state is out of range");
  /** @type {Label[]} */
  const labels = [];
  for (let i = 0; i < n; i++) {
    if (!isLabel(outputs[i])) fail(`output ${i} is not a string or an integer`);
    labels.push(outputs[i]);
  }
  const width = Array.isArray(transitions[0]) ? transitions[0].length : -1;
  /** @type {number[][]} */
  const rows = [];
  for (let s = 0; s < n; s++) {
    const source = transitions[s];
    if (!Array.isArray(source) || source.length !== width)
      fail(`row ${s} of the transition table has the wrong width`);
    const row = [];
    for (let a = 0; a < width; a++) {
      const t = source[a];
      if (!Number.isSafeInteger(t) || t < 0 || t >= n)
        fail(`transition (${s}, ${a}) is out of range`);
      row.push(t);
    }
    rows.push(row);
  }
  return { n, width, outputs: labels, rows, start };
}

/**
 * The independent checker of an fsm-learned certificate. It accepts only when the envelope is
 * exactly this kind's, the assumptions state the bound exactly, the machine is a valid Moore
 * machine over the question's alphabet, it reproduces every recorded answer, and the recorded
 * words cover every word through depth bound + states − 2. It never claims the target has at
 * most `bound` states; that stays an assumption. Never throws.
 * @param {unknown} cert
 * @returns {{ok: boolean, reason: string}}
 */
export function checkLearnedCertificate(cert) {
  try {
    if (!isPlain(cert)) fail("the certificate is not an object");
    const c = /** @type {Record<string, any>} */ (cert);
    if (
      !hasExactly(c, ["answer", "assumptions", "checker", "kind", "question", "version", "witness"])
    )
      fail("the envelope fields are wrong");
    if (c.kind !== LEARNED_KIND || c.version !== 1)
      fail(`not a version-1 ${LEARNED_KIND} certificate`);
    const checker = c.checker;
    if (
      !isPlain(checker) ||
      !hasExactly(checker, ["name", "version"]) ||
      checker.name !== LEARNED_CHECKER.name ||
      checker.version !== LEARNED_CHECKER.version
    )
      fail("the checker does not match");
    if (c.answer !== "YES") fail("a learned machine is certified with the answer YES only");
    const q = c.question;
    if (!isPlain(q) || !hasExactly(q, ["alphabetSize", "target"]))
      fail("the question must be exactly {target, alphabetSize}");
    if (typeof q.target !== "string" || !q.target.trim())
      fail("the question does not name a target");
    const k = q.alphabetSize;
    if (!Number.isSafeInteger(k) || k < 0) fail("the alphabet size is not a natural number");
    const w = c.witness;
    if (!isPlain(w) || !hasExactly(w, ["bound", "machine", "queries"]))
      fail("the witness must be exactly {machine, queries, bound}");
    const bound = w.bound;
    if (!Number.isSafeInteger(bound) || bound < 1) fail("the bound is not a positive integer");
    const wanted = learnedAssumptions(bound);
    const stated = c.assumptions;
    if (
      !Array.isArray(stated) ||
      stated.length !== wanted.length ||
      stated.some((a, i) => a !== wanted[i])
    )
      fail(`the assumptions must state the bound of ${bound} states and its limits exactly`);
    const M = machineCopy(w.machine);
    if (M.width !== k) fail(`the machine reads ${M.width} symbols, the question ${k}`);
    const queries = w.queries;
    if (!Array.isArray(queries)) fail("the recorded queries are not a list");
    /** @type {Map<string, Label>} */
    const recorded = new Map();
    for (let i = 0; i < queries.length; i++) {
      const item = queries[i];
      if (!Array.isArray(item) || item.length !== 2)
        fail(`query ${i} is not a [word, output] pair`);
      const word = item[0];
      const answer = item[1];
      if (!Array.isArray(word)) fail(`query ${i} has no word`);
      if (!isLabel(answer)) fail(`query ${i} records an output that is not a string or an integer`);
      let state = M.start;
      for (let j = 0; j < word.length; j++) {
        const symbol = word[j];
        if (!Number.isSafeInteger(symbol) || symbol < 0 || symbol >= k)
          fail(`query ${i} has a symbol outside 0..${k - 1}`);
        state = M.rows[state][symbol];
      }
      const key = word.join(",");
      if (recorded.has(key) && recorded.get(key) !== answer)
        fail(`two different answers are recorded for the word ${showWord(word)}`);
      recorded.set(key, answer);
      if (M.outputs[state] !== answer)
        fail(
          `the machine gives ${JSON.stringify(M.outputs[state])} on the word ${showWord(word)}, ` +
            `but the recorded answer is ${JSON.stringify(answer)}`,
        );
    }
    // Theorem 3's depth for a target of at most `bound` states and this machine. The count
    // stops as soon as it passes the number of recorded words, so a huge bound costs nothing.
    const depth = bound + M.n - 2;
    let total = 0;
    let layer = 1;
    for (let len = 0; len <= depth && total <= recorded.size && layer > 0; len++) {
      total += layer;
      layer *= k;
    }
    if (total > recorded.size)
      fail(
        `the recorded queries do not cover every word through depth ${depth} ` +
          `(bound ${bound} + ${M.n} states − 2), which Theorem 3 needs`,
      );
    /** @type {string[]} */
    let keys = [""];
    for (let len = 0; len <= depth; len++) {
      for (const key of keys)
        if (!recorded.has(key))
          fail(`no answer is recorded for the word ${key.split(",").join(" ") || "ε"}`);
      if (len === depth || k === 0) break;
      /** @type {string[]} */
      const next = [];
      for (const key of keys)
        for (let a = 0; a < k; a++) next.push(key === "" ? `${a}` : `${key},${a}`);
      keys = next;
    }
    return {
      ok: true,
      reason:
        `the ${M.n}-state machine reproduces all ${recorded.size} recorded answers, which cover ` +
        `every word through depth ${depth}; it equals the target if the target has at most ` +
        `${bound} states`,
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

// ------------------------------------------------------------------------------ the registry

registerChecker(REACH_KIND, checkReachInContext);
registerChecker(FSM_KIND, checkFsmCertificate);
registerChecker(CLARIFY_KIND, checkClarifyCertificate);
registerChecker(LEARNED_KIND, checkLearnedCertificate);
registerChecker(ATTENTION_KIND, checkAttentionCertificate);

/** Every kind this module registers, sorted. */
export const CERTIFY_KINDS = Object.freeze(
  [REACH_KIND, FSM_KIND, CLARIFY_KIND, LEARNED_KIND, ATTENTION_KIND].sort(),
);
