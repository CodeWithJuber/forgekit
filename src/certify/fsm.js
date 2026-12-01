// Finite-state workflows (Moore machines): exact comparison with a checkable certificate,
// minimisation, bounded learning from queries, and single-change mutants.
//
// A Moore machine has one output per state and one next state per (state, symbol). Its answer
// to a word is the output of the state reached after reading the word from the start state;
// the empty word gives the start state's output. Symbols are integers 0..width-1.
//
// Two halves that share no code:
//   - the PRODUCER (machine, run, equivalent, minimize, learn, learnByProbing, mutations,
//     fsmCertificate) searches and builds;
//   - the CHECKER (checkRelation, checkFsmCertificate) re-validates every input itself,
//     terminates on any input, never throws, and fails closed. A wrong producer can only
//     make it say "invalid", never accept a false claim. This is the split of the kit's
//     src/automata.py and src/check.py.
//
// Epistemic labels, per the program brief:
//   [ESTABLISHED] Theorem 4 (a relation that holds the start pair, preserves outputs and is
//     closed under every symbol proves equality on every finite word) — Lean-checked in the kit.
//   [ESTABLISHED] Theorem 3 (agreement through depth n + m − 2 implies agreement on every
//     finite word) — written proof in Research.md; reproduced here by census for n, m ≤ 3.
//   [INFERENCE] Every single-change mutant of a minimal machine is detectable: an equivalent
//     mutant would need an isomorphism that fixes every state reached before the changed edge,
//     which forces the identity and so the original edge. Exhaustively checked for the census.

/** @typedef {string | number} Label */
/** @typedef {number[]} Word */
/**
 * @typedef {{readonly outputs: readonly Label[], readonly transitions: readonly (readonly number[])[],
 *   readonly start: number}} Machine
 */
/** @typedef {{outputs: Label[], transitions: number[][], start: number}} PlainMachine */
/** @typedef {{equal: true, relation: [number, number][]} | {equal: false, word: Word}} Comparison */
/**
 * @typedef {{kind: "output" | "transition", state: number, symbol?: number, from: Label,
 *   to: Label, machine: Machine}} Mutation
 */

export const FSM_KIND = "fsm-equivalence";
export const FSM_CHECKER = Object.freeze({ name: "fsm-relation", version: 1 });

// ── Producer ────────────────────────────────────────────────────────────────

/** Machines built (and so already validated) here; anything else is validated on use. */
const BUILT = new WeakSet();

/** @param {unknown} x */
const isLabel = (x) => typeof x === "string" || Number.isSafeInteger(x);

/** @param {unknown} x @param {number} n */
const isState = (x, n) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x < n;

/** @param {unknown} x @param {string} what */
const count = (x, what) => {
  if (!Number.isInteger(x) || /** @type {number} */ (x) < 0)
    throw new RangeError(`${what} must be a non-negative integer`);
  return /** @type {number} */ (x);
};

/**
 * The most symbols an alphabet may have in words, learn and learnByProbing. Each builds rows
 * as wide as the alphabet, so the size is checked before anything is built or asked. Far above
 * the paper's alphabets (2 symbols in the census, 8 in the CI attention rule).
 */
export const MAX_ALPHABET = 65_536;

/** @param {unknown} x */
const alphabetSizeOf = (x) => {
  const k = count(x, "alphabetSize");
  if (k > MAX_ALPHABET)
    throw new RangeError(`alphabetSize ${k} is over MAX_ALPHABET (${MAX_ALPHABET})`);
  return k;
};

/**
 * Builds a validated, frozen Moore machine. Mirrors check.py `validated`: a non-empty state
 * set, one row per state, rows of equal width, integer targets in range, string or integer
 * outputs, an integer start in range (default 0, as automata.py). Throws on anything else.
 * @param {{outputs: readonly Label[], transitions: readonly (readonly number[])[], start?: number}} spec
 * @returns {Machine}
 */
export function machine(spec) {
  if (spec === null || typeof spec !== "object")
    throw new TypeError("a machine is an object {outputs, transitions, start}");
  const { outputs, transitions, start = 0 } = spec;
  if (!Array.isArray(outputs) || outputs.length === 0)
    throw new TypeError("outputs must be a non-empty array, one label per state");
  const n = outputs.length;
  for (let i = 0; i < n; i++)
    if (!isLabel(outputs[i])) throw new TypeError(`output ${i} must be a string or an integer`);
  if (!Array.isArray(transitions) || transitions.length !== n)
    throw new RangeError("transitions must hold one row per state");
  if (!isState(start, n)) throw new RangeError(`start must be an integer state below ${n}`);
  const width = Array.isArray(transitions[0]) ? transitions[0].length : -1;
  const rows = [];
  for (let s = 0; s < n; s++) {
    const row = transitions[s];
    if (!Array.isArray(row) || row.length !== width)
      throw new RangeError(`row ${s} must be an array of the same width as row 0`);
    for (let a = 0; a < width; a++)
      if (!isState(row[a], n))
        throw new RangeError(`transition (${s}, ${a}) must be an integer state below ${n}`);
    rows.push(Object.freeze([...row]));
  }
  const m = Object.freeze({
    outputs: Object.freeze([...outputs]),
    transitions: Object.freeze(rows),
    start,
  });
  BUILT.add(m);
  return m;
}

/** @param {Machine | PlainMachine} m @returns {Machine} */
const asMachine = (m) => (BUILT.has(m) ? /** @type {Machine} */ (m) : machine(m));

/** @param {Machine} m */
const widthOf = (m) => m.transitions[0].length;

/** @param {Machine} m @param {unknown} word @returns {Word} */
const checkedWord = (m, word) => {
  if (!Array.isArray(word)) throw new TypeError("a word is an array of symbol indices");
  const k = widthOf(m);
  for (let i = 0; i < word.length; i++)
    if (!isState(word[i], k)) throw new RangeError(`symbol ${i} must be an integer below ${k}`);
  return word;
};

/**
 * The machine's output after reading `word` from the start state.
 * @param {Machine | PlainMachine} m
 * @param {Word} word
 * @returns {Label}
 */
export function run(m, word) {
  const M = asMachine(m);
  let state = M.start;
  for (const symbol of checkedWord(M, word)) state = M.transitions[state][symbol];
  return M.outputs[state];
}

/**
 * Every word of length 0..depth over symbols 0..alphabetSize-1, by length and then
 * lexicographically (the order of the kit's automata.words). There are Σ k^i of them.
 * @param {number} alphabetSize
 * @param {number} depth
 * @returns {Word[]}
 */
export function words(alphabetSize, depth) {
  const k = alphabetSizeOf(alphabetSize);
  const d = count(depth, "depth");
  /** @type {Word[]} */
  const all = [[]];
  /** @type {Word[]} */
  let layer = [[]];
  for (let len = 1; len <= d; len++) {
    /** @type {Word[]} */
    const next = [];
    for (const word of layer) for (let a = 0; a < k; a++) next.push([...word, a]);
    for (const word of next) all.push(word);
    layer = next;
  }
  return all;
}

/**
 * Theorem 3: machines with at most n and m states that agree on every word of length at most
 * n + m − 2 agree on every finite word.
 * @param {number} n
 * @param {number} m
 */
export function probeDepth(n, m) {
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(m) || m < 1)
    throw new RangeError("state bounds must be positive integers");
  return n + m - 2;
}

/**
 * Product walk from (startA, startB) in breadth-first order. Returns the reachable pair set
 * (sorted) when every reachable pair agrees, else a shortest distinguishing word; among the
 * shortest, the lexicographically first, because symbols are expanded in order.
 * @param {Machine | PlainMachine} a
 * @param {Machine | PlainMachine} b
 * @returns {Comparison}
 */
export function equivalent(a, b) {
  const A = asMachine(a);
  const B = asMachine(b);
  const k = widthOf(A);
  if (k !== widthOf(B)) throw new RangeError("machines must use the same alphabet size");
  const m = B.outputs.length;
  const first = A.start * m + B.start;
  /** @type {Map<number, [number, number] | null>} pair key → [parent key, symbol] */
  const parent = new Map([[first, null]]);
  const queue = [first];
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i];
    const p = Math.floor(key / m);
    const q = key % m;
    if (A.outputs[p] !== B.outputs[q]) {
      /** @type {Word} */
      const word = [];
      for (let link = parent.get(key); link; link = parent.get(link[0])) word.push(link[1]);
      return { equal: false, word: word.reverse() };
    }
    for (let s = 0; s < k; s++) {
      const next = A.transitions[p][s] * m + B.transitions[q][s];
      if (!parent.has(next)) {
        parent.set(next, [key, s]);
        queue.push(next);
      }
    }
  }
  const relation = [...parent.keys()]
    .sort((x, y) => x - y)
    .map((key) => /** @type {[number, number]} */ ([Math.floor(key / m), key % m]));
  return { equal: true, relation };
}

/** A map key that keeps 0 and "0" apart. @param {Label} label */
const labelKey = (label) => `${typeof label}:${label}`;

/**
 * Moore partition refinement on the reachable states, then canonical numbering: states in
 * breadth-first order from the start, symbols in order. Equivalent machines therefore minimise
 * to the identical table. Each round splits at least one block or stops, so at most N − 2
 * rounds refine (the argument of Theorem 3).
 * @param {Machine | PlainMachine} m
 * @returns {Machine}
 */
export function minimize(m) {
  const M = asMachine(m);
  const k = widthOf(M);
  const reachable = [M.start];
  const seen = new Set(reachable);
  for (let i = 0; i < reachable.length; i++)
    for (const t of M.transitions[reachable[i]])
      if (!seen.has(t)) {
        seen.add(t);
        reachable.push(t);
      }
  /** @type {Map<number, number>} state → block */
  let block = new Map();
  const byOutput = new Map();
  for (const s of reachable) {
    const key = labelKey(M.outputs[s]);
    if (!byOutput.has(key)) byOutput.set(key, byOutput.size);
    block.set(s, byOutput.get(key));
  }
  let blocks = byOutput.size;
  for (;;) {
    const signatures = new Map();
    /** @type {Map<number, number>} */
    const next = new Map();
    for (const s of reachable) {
      const signature = [block.get(s), ...M.transitions[s].map((t) => block.get(t))].join(",");
      if (!signatures.has(signature)) signatures.set(signature, signatures.size);
      next.set(s, signatures.get(signature));
    }
    block = next;
    if (signatures.size === blocks) break;
    blocks = signatures.size;
  }
  /** @type {Map<number, number>} block → canonical id */
  const id = new Map([[/** @type {number} */ (block.get(M.start)), 0]]);
  const representative = [M.start];
  for (let i = 0; i < representative.length; i++)
    for (let a = 0; a < k; a++) {
      const target = /** @type {number} */ (block.get(M.transitions[representative[i]][a]));
      if (!id.has(target)) {
        id.set(target, id.size);
        representative.push(M.transitions[representative[i]][a]);
      }
    }
  return machine({
    outputs: representative.map((s) => M.outputs[s]),
    transitions: representative.map((s) =>
      M.transitions[s].map((t) => /** @type {number} */ (id.get(block.get(t)))),
    ),
    start: 0,
  });
}

/** @param {unknown} f @param {string} what */
const callable = (f, what) => {
  if (typeof f !== "function") throw new TypeError(`${what} must be a function`);
  return /** @type {Function} */ (f);
};

/** @param {unknown} bound */
const stateBound = (bound) => {
  if (!Number.isInteger(bound) || /** @type {number} */ (bound) < 1)
    throw new RangeError("bound must be a positive integer number of states");
  return /** @type {number} */ (bound);
};

/**
 * Bounded exact learner: an observation table in the style of Angluin, a line-for-line port of
 * the kit's automata.learn, so the same teacher gets the same queries in the same order.
 * `query(word)` answers exactly; `equivalence(hypothesis)` returns null when the hypothesis is
 * right, else a word on which it is wrong. `outputs`, when given, is the declared output
 * alphabet and every answer must be in it.
 *
 * The bound guards termination against a target larger than declared or an inconsistent
 * teacher: more than `bound` distinct rows, or more than `bound` equivalence queries (each
 * counterexample adds at least one state), throws instead of looping.
 * @param {{query: (word: Word) => Label, alphabetSize: number, outputs?: readonly Label[],
 *   bound: number, equivalence: (hypothesis: Machine) => Word | null}} options
 * @returns {{machine: Machine, queries: number, equivalenceQueries: number,
 *   counterexamples: Word[], assumptions: string[]}}
 */
export function learn({ query, alphabetSize, outputs, bound, equivalence }) {
  const ask = callable(query, "query");
  const oracle = callable(equivalence, "equivalence");
  const k = alphabetSizeOf(alphabetSize);
  const limit = stateBound(bound);
  if (outputs !== undefined && !Array.isArray(outputs))
    throw new TypeError("outputs must be an array of labels");
  const allowed = outputs === undefined ? null : new Set(outputs.map(labelKey));

  /** @type {Word[]} */
  const prefixes = [[]];
  const prefixKeys = new Set([""]);
  /** @type {Word[]} */
  const suffixes = [[]];
  /** @type {Map<string, Label>} */
  const memory = new Map();
  /** @type {Word[]} */
  const counterexamples = [];
  let equivalenceQueries = 0;

  /** @param {Word} word @returns {Label} */
  const value = (word) => {
    const key = word.join(",");
    if (!memory.has(key)) {
      const answer = ask([...word]);
      if (!isLabel(answer))
        throw new TypeError(`query answered ${String(answer)}: outputs are strings or integers`);
      if (allowed && !allowed.has(labelKey(answer)))
        throw new RangeError(`query answered ${answer}, outside the declared output alphabet`);
      memory.set(key, answer);
    }
    return /** @type {Label} */ (memory.get(key));
  };
  /** @param {Word} prefix */
  const row = (prefix) => JSON.stringify(suffixes.map((ending) => value([...prefix, ...ending])));

  /** Two prefixes with equal rows that one more symbol tells apart, as that new suffix. */
  const distinguishingSuffix = () => {
    const representatives = new Map();
    for (const prefix of prefixes) {
      const signature = row(prefix);
      if (!representatives.has(signature)) {
        representatives.set(signature, prefix);
        continue;
      }
      const other = representatives.get(signature);
      for (let a = 0; a < k; a++)
        for (const ending of suffixes) {
          const suffix = [a, ...ending];
          if (value([...prefix, ...suffix]) !== value([...other, ...suffix])) return suffix;
        }
    }
    return null;
  };

  /** The first one-symbol extension whose row no prefix has yet. @param {Map<string, Word>} rep */
  const missingRow = (rep) => {
    for (const prefix of prefixes)
      for (let a = 0; a < k; a++) if (!rep.has(row([...prefix, a]))) return [...prefix, a];
    return null;
  };

  for (;;) {
    const extra = distinguishingSuffix();
    if (extra) {
      suffixes.push(extra);
      continue;
    }
    /** @type {Map<string, Word>} */
    const representative = new Map();
    for (const prefix of prefixes) {
      const signature = row(prefix);
      if (!representative.has(signature)) representative.set(signature, prefix);
    }
    if (representative.size > limit)
      throw new RangeError(
        `the table already separates ${representative.size} states, more than the bound of ` +
          `${limit}: the bound is false or the teacher is inconsistent`,
      );
    const missing = missingRow(representative);
    if (missing) {
      prefixes.push(missing);
      prefixKeys.add(missing.join(","));
      continue;
    }
    const ids = new Map([...representative.keys()].map((signature, i) => [signature, i]));
    const reps = [...representative.values()];
    const hypothesis = machine({
      outputs: reps.map((prefix) => value(prefix)),
      transitions: reps.map((prefix) => {
        const targets = [];
        for (let a = 0; a < k; a++) targets.push(ids.get(row([...prefix, a])));
        return targets;
      }),
      start: /** @type {number} */ (ids.get(row([]))),
    });
    if (equivalenceQueries >= limit)
      throw new RangeError(
        `${limit} equivalence queries did not settle a target of at most ${limit} states: ` +
          "the bound is false or the teacher is inconsistent",
      );
    equivalenceQueries++;
    const witness = oracle(hypothesis);
    if (witness === null)
      return {
        machine: hypothesis,
        queries: memory.size,
        equivalenceQueries,
        counterexamples,
        assumptions: ["each query answer is exact", "the equivalence oracle is exact"],
      };
    const word = [...checkedWord(hypothesis, witness)];
    if (run(hypothesis, word) === value(word))
      throw new RangeError("the teacher supplied a word that does not distinguish the machines");
    counterexamples.push(word);
    const additions = [];
    for (let i = 0; i <= word.length; i++)
      if (!prefixKeys.has(word.slice(0, i).join(","))) additions.push(word.slice(0, i));
    if (!additions.length) throw new Error("an inconsistent teacher or table blocked learning");
    for (const prefix of additions) {
      prefixes.push(prefix);
      prefixKeys.add(prefix.join(","));
    }
  }
}

/**
 * The most probes learnByProbing builds and asks: the words of length 0..2b − 2 over k
 * symbols, Σ k^i. Hand-set so the probe list stays small in memory; the paper's census
 * (2 symbols, bound 3) needs 31. Above it learnByProbing throws a RangeError before asking
 * anything. MAX_CANDIDATES caps the search, so 2 symbols allow bounds up to 4.
 */
export const MAX_PROBES = 65_536;

/**
 * The most transition tables learnByProbing may search: Σ n^(n·k) for n = 1..b. Hand-set so
 * the worst case stays in seconds; it allows bound 4 over 2 symbols (66,282 tables) and bound
 * 3 over 4 symbols (531,698). Above it learnByProbing throws a RangeError before asking
 * anything.
 */
export const MAX_CANDIDATES = 1_048_576;

/** Σ n^(n·k) for n = 1..b, or Infinity once it passes Number.MAX_SAFE_INTEGER. */
function candidateCount(k, b) {
  let total = 0;
  for (let n = 1; n <= b; n++) {
    total += n ** (n * k);
    if (total > Number.MAX_SAFE_INTEGER) return Number.POSITIVE_INFINITY;
  }
  return total;
}

/** Σ k^i for i = 0..depth, or Infinity once it passes Number.MAX_SAFE_INTEGER. */
function probeCount(k, depth) {
  if (k <= 1) return k === 0 ? 1 : depth + 1;
  let total = 0;
  let layer = 1;
  for (let i = 0; i <= depth; i++) {
    total += layer;
    if (total > Number.MAX_SAFE_INTEGER) return Number.POSITIVE_INFINITY;
    layer *= k;
  }
  return total;
}

/**
 * Learning from probes alone, under a state bound b: query every word through depth 2b − 2,
 * then return the first machine with at most b states (fewest states first) that matches all
 * of them. By Theorem 3 it equals the target on every finite word — IF the target really has
 * at most b states. That is an assumption the probes cannot establish (the kit's six-state
 * machine passes all 31 probes for b = 3), so the result lists it. Throws when no candidate
 * matches, which refutes the bound.
 *
 * Cost is exponential in b and the depth: b^(b·k) transition tables and k^(2b−1) probes.
 * Outputs come from the probe answers: each reachable state of a target with at most b states
 * is reached by a word shorter than b, so every output it can give is among them.
 * @param {{query: (word: Word) => Label, alphabetSize: number, bound: number}} options
 * @returns {{machine: Machine, queries: number, depth: number, assumptions: string[]}}
 */
export function learnByProbing({ query, alphabetSize, bound }) {
  const ask = callable(query, "query");
  const k = alphabetSizeOf(alphabetSize);
  const b = stateBound(bound);
  const depth = probeDepth(b, b);
  const needed = probeCount(k, depth);
  if (needed > MAX_PROBES) {
    const shown = Number.isFinite(needed) ? String(needed) : "more than 2^53";
    throw new RangeError(
      `learnByProbing: ${shown} probes (alphabet ${k}, bound ${b}, depth ${depth}) is over MAX_PROBES (${MAX_PROBES})`,
    );
  }
  const tables = candidateCount(k, b);
  if (tables > MAX_CANDIDATES) {
    const shown = Number.isFinite(tables) ? String(tables) : "more than 2^53";
    throw new RangeError(
      `learnByProbing: ${shown} candidate transition tables (alphabet ${k}, bound ${b}) is over MAX_CANDIDATES (${MAX_CANDIDATES})`,
    );
  }
  const probes = words(k, depth);
  const answers = probes.map((word) => {
    const answer = ask([...word]);
    if (!isLabel(answer))
      throw new TypeError(`query answered ${String(answer)}: outputs are strings or integers`);
    return answer;
  });
  const assumptions = [`target has at most ${b} states`, "each query answer is exact"];
  for (let n = 1; n <= b; n++) {
    const flat = new Array(n * k).fill(0);
    for (;;) {
      // A transition table fixes the state each probe reaches; the probes then fix the output
      // of every state they reach, and a clash rules the table out.
      /** @type {(Label | undefined)[]} */
      const out = new Array(n).fill(undefined);
      let fits = true;
      for (let i = 0; i < probes.length && fits; i++) {
        let s = 0;
        for (const symbol of probes[i]) s = flat[s * k + symbol];
        if (out[s] === undefined) out[s] = answers[i];
        else if (out[s] !== answers[i]) fits = false;
      }
      if (fits) {
        const transitions = [];
        for (let s = 0; s < n; s++) transitions.push(flat.slice(s * k, s * k + k));
        const outputs = out.map((label) => (label === undefined ? answers[0] : label));
        return {
          machine: machine({ outputs, transitions, start: 0 }),
          queries: probes.length,
          depth,
          assumptions,
        };
      }
      let j = flat.length - 1;
      while (j >= 0 && flat[j] === n - 1) flat[j--] = 0;
      if (j < 0) break;
      flat[j]++;
    }
  }
  throw new RangeError(
    `no machine with at most ${b} states matches the ${probes.length} probes through depth ` +
      `${depth}: the target has more than ${b} states`,
  );
}

/** Numbers before strings, each in natural order, as Python's sorted() on one kind. */
const byLabel = (/** @type {Label} */ x, /** @type {Label} */ y) =>
  typeof x !== typeof y ? (typeof x === "number" ? -1 : 1) : x < y ? -1 : x > y ? 1 : 0;

/**
 * Every machine that differs from `m` in exactly one output (to another label `m` already
 * uses) or exactly one transition (to another state), outputs first, as the kit's
 * run_study.mutate. The start state is kept. Count: n·(labels − 1) + n·k·(n − 1).
 * @param {Machine | PlainMachine} m
 * @returns {Mutation[]}
 */
export function mutations(m) {
  const M = asMachine(m);
  const n = M.outputs.length;
  const k = widthOf(M);
  const labels = [...new Map(M.outputs.map((l) => [labelKey(l), l])).values()].sort(byLabel);
  /** @type {Mutation[]} */
  const all = [];
  for (let s = 0; s < n; s++)
    for (const label of labels) {
      if (label === M.outputs[s]) continue;
      const outputs = [...M.outputs];
      outputs[s] = label;
      const mutant = machine({ outputs, transitions: M.transitions, start: M.start });
      all.push({ kind: "output", state: s, from: M.outputs[s], to: label, machine: mutant });
    }
  for (let s = 0; s < n; s++)
    for (let a = 0; a < k; a++)
      for (let t = 0; t < n; t++) {
        const from = M.transitions[s][a];
        if (t === from) continue;
        const transitions = M.transitions.map((row) => [...row]);
        transitions[s][a] = t;
        const mutant = machine({ outputs: M.outputs, transitions, start: M.start });
        all.push({ kind: "transition", state: s, symbol: a, from, to: t, machine: mutant });
      }
  return all;
}

/** @param {Machine} m @returns {PlainMachine} */
const plain = (m) => ({
  start: m.start,
  outputs: [...m.outputs],
  transitions: m.transitions.map((row) => [...row]),
});

/**
 * The certificate for "do a and b give the same output after every finite word?", in the
 * shared envelope. YES carries the relation (Theorem 4); NO carries a shortest word on which
 * they differ. `assumptions` records what the question rests on, e.g. a learner's state bound.
 * @param {Machine | PlainMachine} a
 * @param {Machine | PlainMachine} b
 * @param {{assumptions?: string[]}} [options]
 */
export function fsmCertificate(a, b, { assumptions = [] } = {}) {
  if (!Array.isArray(assumptions) || assumptions.some((x) => typeof x !== "string"))
    throw new TypeError("assumptions must be an array of strings");
  const A = asMachine(a);
  const B = asMachine(b);
  const result = equivalent(A, B);
  return {
    kind: FSM_KIND,
    version: 1,
    question: { a: plain(A), b: plain(B) },
    answer: result.equal ? "YES" : "NO",
    witness: "word" in result ? { word: result.word } : { relation: result.relation },
    assumptions: [...assumptions],
    checker: { name: FSM_CHECKER.name, version: FSM_CHECKER.version },
  };
}

// ── Checker: independent of everything above ────────────────────────────────
// It shares no helper with the producer, reads each input field once into its own copy (so a
// getter or proxy cannot change the answer between check and use), and turns every failure,
// thrown or not, into `false`.

/**
 * @param {any} m
 * @returns {{n: number, width: number, outputs: Label[], rows: number[][], start: number} | null}
 */
function snapshot(m) {
  if (m === null || typeof m !== "object") return null;
  const outputs = m.outputs;
  const transitions = m.transitions;
  const start = m.start;
  if (!Array.isArray(outputs) || !Array.isArray(transitions)) return null;
  const n = outputs.length;
  if (n === 0 || transitions.length !== n) return null;
  if (!Number.isInteger(start) || start < 0 || start >= n) return null;
  /** @type {Label[]} */
  const labels = [];
  for (let i = 0; i < n; i++) {
    const label = outputs[i];
    if (typeof label !== "string" && !Number.isSafeInteger(label)) return null;
    labels.push(label);
  }
  const first = transitions[0];
  if (!Array.isArray(first)) return null;
  const width = first.length;
  const rows = [];
  for (let s = 0; s < n; s++) {
    const source = transitions[s];
    if (!Array.isArray(source) || source.length !== width) return null;
    const row = [];
    for (let a = 0; a < width; a++) {
      const t = source[a];
      if (!Number.isInteger(t) || t < 0 || t >= n) return null;
      row.push(t);
    }
    rows.push(row);
  }
  return { n, width, outputs: labels, rows, start };
}

/**
 * Theorem 4's checker, as the kit's check.py `accepts`: true only when both machines are
 * well-formed with one alphabet, every pair is in range, the start pair is present, every pair
 * has equal outputs, and every symbol leads from a pair to a pair. A true answer proves the
 * machines agree on every finite word. Never throws.
 * @param {unknown} a
 * @param {unknown} b
 * @param {unknown} relation array of [stateOfA, stateOfB] pairs
 * @returns {boolean}
 */
export function checkRelation(a, b, relation) {
  try {
    const A = snapshot(a);
    const B = snapshot(b);
    if (!A || !B || A.width !== B.width || !Array.isArray(relation)) return false;
    const pairs = new Set();
    /** @type {[number, number][]} */
    const list = [];
    const size = relation.length;
    for (let i = 0; i < size; i++) {
      const item = relation[i];
      if (!Array.isArray(item) || item.length !== 2) return false;
      const p = item[0];
      const q = item[1];
      if (!Number.isInteger(p) || !Number.isInteger(q)) return false;
      if (p < 0 || p >= A.n || q < 0 || q >= B.n) return false;
      const key = p * B.n + q;
      if (!pairs.has(key)) {
        pairs.add(key);
        list.push([p, q]);
      }
    }
    if (!pairs.has(A.start * B.n + B.start)) return false;
    for (const [p, q] of list) {
      if (A.outputs[p] !== B.outputs[q]) return false;
      for (let s = 0; s < A.width; s++)
        if (!pairs.has(A.rows[p][s] * B.n + B.rows[q][s])) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `word` is a valid word for both machines and they give different outputs on it.
 * @param {unknown} a @param {unknown} b @param {unknown} word
 */
function distinguishes(a, b, word) {
  const A = snapshot(a);
  const B = snapshot(b);
  if (!A || !B || A.width !== B.width || !Array.isArray(word)) return false;
  let p = A.start;
  let q = B.start;
  const length = word.length;
  for (let i = 0; i < length; i++) {
    const symbol = word[i];
    if (!Number.isInteger(symbol) || symbol < 0 || symbol >= A.width) return false;
    p = A.rows[p][symbol];
    q = B.rows[q][symbol];
  }
  return A.outputs[p] !== B.outputs[q];
}

/**
 * Re-checks an fsm-equivalence certificate from its own contents: YES needs a relation that
 * passes checkRelation, NO needs a word the two machines answer differently. Never throws;
 * anything unexpected is invalid.
 * @param {unknown} cert
 * @returns {boolean}
 */
export function checkFsmCertificate(cert) {
  try {
    if (cert === null || typeof cert !== "object") return false;
    const c = /** @type {any} */ (cert);
    if (c.kind !== FSM_KIND || c.version !== 1) return false;
    const checker = c.checker;
    if (checker === null || typeof checker !== "object") return false;
    if (checker.name !== FSM_CHECKER.name || checker.version !== FSM_CHECKER.version) return false;
    const assumptions = c.assumptions;
    if (!Array.isArray(assumptions)) return false;
    for (let i = 0; i < assumptions.length; i++)
      if (typeof assumptions[i] !== "string") return false;
    const question = c.question;
    const witness = c.witness;
    if (question === null || typeof question !== "object") return false;
    if (witness === null || typeof witness !== "object") return false;
    const answer = c.answer;
    if (answer === "YES") return checkRelation(question.a, question.b, witness.relation);
    if (answer === "NO") return distinguishes(question.a, question.b, witness.word);
    return false;
  } catch {
    return false;
  }
}
