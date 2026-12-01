// CI attention: one read-only question about a GitHub Actions attempt, "Does at least one job
// need attention?", answered with a certificate. A port of src/ci.py from the research kit
// "Exact guarantees for local agent workflows" 1.1.0 (MIT, (c) 2026 Juber Shaikh).
//
// Four declared meanings successively count failed jobs; timeouts and action-required jobs;
// cancellations; skipped jobs. The sets are nested, so a failure gives YES; without one, an
// optional attention status gives ASK (the meanings disagree); otherwise a complete, non-empty
// attempt gives NO. Events arrive one per job row; `seal` closes the stream (only after a
// verified receipt, see receipts.js), `invalid` defers it, and nothing may follow the seal.
//
// Three independent views of the same rule live here, and tests hold them equal:
//   - verdict(word): the batch semantics, read off the whole word;
//   - reference(): the hand-written 68-state table that retains which job types occurred;
//   - the 8-state machine the kit's learner distilled, shipped as data/ci_attention.json.
// [ESTABLISHED] reference = verdict = learned on all 4,681 words through length 4 (census in
// test/certify_ci_attention.test.js). [ESTABLISHED] learned = reference on every finite word:
// the kit's Lean proof, and here fsm.js checkRelation on the shipped 68-pair relation, which
// loadAttentionData runs before handing out the machine (Theorem 4).
//
// Layer: core. Imports node: built-ins, src/brand.js (for BRAND.root), fsm.js and receipts.js.
// No network: callers pass job rows and receipts as data.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../brand.js";
import { canonicalJson } from "./core.js";
import { checkRelation, equivalent, machine as fsmMachine } from "./fsm.js";
import { dataSnapshot, MAX_AGE_SECONDS, normalizeScope, verifyReceipt } from "./receipts.js";

/** The certificate kind this module issues and checks. */
export const ATTENTION_KIND = "ci-attention";
/** The checker that re-decides an attention certificate. */
export const ATTENTION_CHECKER = Object.freeze({ name: "ci-attention-batch", version: 1 });
/** The one question this module answers. */
export const ATTENTION_QUESTION = "Does at least one job need attention?";

/** The eight events, in ci.py's order: six job conclusions, then invalid and seal. */
export const ALPHABET = Object.freeze([
  "success",
  "failure",
  "timed_out",
  "action_required",
  "cancelled",
  "skipped",
  "invalid",
  "seal",
]);

/** The four nested meanings of "needs attention", strictest first. */
export const MEANINGS = Object.freeze([
  Object.freeze(["failure"]),
  Object.freeze(["failure", "timed_out", "action_required"]),
  Object.freeze(["failure", "timed_out", "action_required", "cancelled"]),
  Object.freeze(["failure", "timed_out", "action_required", "cancelled", "skipped"]),
]);

const INVALID = ALPHABET.indexOf("invalid");
const SEAL = ALPHABET.indexOf("seal");
const ANSWERS = new Set(["YES", "NO", "ASK", "DEFER", "WAIT"]);
const MODES = ["simulate", "snapshot", "receipt"];
const ENVELOPE_KEYS = [
  "answer",
  "assumptions",
  "checker",
  "kind",
  "question",
  "version",
  "witness",
];

/**
 * A Moore machine table, the shared certify format.
 * @typedef {{outputs: readonly (string | number)[], transitions: readonly (readonly number[])[],
 *   start: number}} Table
 */

/** A plain object (not an array, not null). */
const isRecord = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** @param {unknown} x @param {number} n @returns {x is number} */
const isIndex = (x, n) =>
  Number.isInteger(x) && /** @type {number} */ (x) >= 0 && /** @type {number} */ (x) < n;

/** True when `x` has exactly the sorted `keys` as own enumerable keys. */
const hasExactly = (x, keys) => {
  const own = Object.keys(x).sort();
  return own.length === keys.length && own.every((k, i) => k === keys[i]);
};

const sameJson = (a, b) => canonicalJson(a) === canonicalJson(b);

/** @param {unknown} word @returns {number[]} */
function symbols(word) {
  if (!Array.isArray(word)) throw new TypeError("a word is an array of symbol indices");
  word.forEach((a, i) => {
    if (!isIndex(a, ALPHABET.length))
      throw new RangeError(`symbol ${i} must be an integer below ${ALPHABET.length}`);
  });
  return word;
}

/**
 * The independent batch semantics for one snapshot prefix (ci.py `verdict`): WAIT before the
 * seal; DEFER on invalid, on a lone seal, or on anything after the seal; otherwise YES, NO or
 * ASK from the four meanings.
 * @param {number[]} word  symbol indices into ALPHABET
 * @returns {"WAIT" | "DEFER" | "YES" | "NO" | "ASK"}
 */
export function verdict(word) {
  const events = symbols(word).map((i) => ALPHABET[i]);
  if (events.includes("invalid")) return "DEFER";
  if (!events.includes("seal")) return "WAIT";
  const seals = events.filter((e) => e === "seal").length;
  if (events.at(-1) !== "seal" || seals !== 1 || events.length === 1) return "DEFER";
  const rows = events.slice(0, -1);
  const flags = MEANINGS.map((meaning) => rows.some((e) => meaning.includes(e)));
  if (flags.every(Boolean)) return "YES";
  return flags.some(Boolean) ? "ASK" : "NO";
}

/** @type {Table | null} */
let REFERENCE = null;

/**
 * The retained-subset reference (ci.py `reference`), compiled breadth-first into a table. An
 * open state remembers which of the six job types occurred; the seal maps it to NO, ASK or YES
 * (or DEFER when no row arrived); invalid, or any event after a terminal state, gives DEFER.
 * State numbers follow ci.py's discovery order, so the table equals the kit's.
 * @returns {Table}  frozen; the same object on every call
 */
export function reference() {
  if (REFERENCE) return REFERENCE;
  const optional = (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5);
  /** An open state carries `data` (the bit set of job types seen); a terminal one `label`. */
  /** @typedef {{open: boolean, data?: number, label?: string}} State */
  /** @param {State} s */
  const name = (s) => (s.open ? `open:${s.data}` : `terminal:${s.label}`);
  /** @param {State} s @param {number} symbol @returns {State} */
  const advance = (s, symbol) => {
    if (!s.open || symbol === INVALID) return { open: false, label: "DEFER" };
    if (symbol < INVALID) return { open: true, data: s.data | (1 << symbol) };
    if (s.data === 0) return { open: false, label: "DEFER" };
    if (s.data & (1 << 1)) return { open: false, label: "YES" };
    if (s.data & optional) return { open: false, label: "ASK" };
    return { open: false, label: "NO" };
  };
  /** @type {State} */
  const start = { open: true, data: 0 };
  const ids = new Map([[name(start), 0]]);
  const queue = [start];
  const transitions = [];
  const outputs = [];
  for (let head = 0; head < queue.length; head++) {
    const state = queue[head];
    const row = [];
    for (let symbol = 0; symbol < ALPHABET.length; symbol++) {
      const next = advance(state, symbol);
      const key = name(next);
      if (!ids.has(key)) {
        ids.set(key, ids.size);
        queue.push(next);
      }
      row.push(/** @type {number} */ (ids.get(key)));
    }
    transitions.push(Object.freeze(row));
    outputs.push(state.open ? "WAIT" : state.label);
  }
  REFERENCE = Object.freeze({
    outputs: Object.freeze(outputs),
    transitions: Object.freeze(transitions),
    start: 0,
  });
  return REFERENCE;
}

/**
 * Reads `word` through a table from its start state and returns the output reached.
 * @param {Table} m
 * @param {number[]} word
 * @returns {string | number}
 * @throws {TypeError | RangeError} on a malformed table or a symbol outside it
 */
export function runTable(m, word) {
  if (
    !isRecord(m) ||
    !Array.isArray(m.outputs) ||
    m.outputs.length === 0 ||
    !Array.isArray(m.transitions) ||
    m.transitions.length !== m.outputs.length
  )
    throw new TypeError("a table is {outputs, transitions, start} with one row per state");
  const n = m.outputs.length;
  if (!isIndex(m.start, n)) throw new RangeError(`start must be an integer state below ${n}`);
  if (!Array.isArray(word)) throw new TypeError("a word is an array of symbol indices");
  let state = m.start;
  for (let i = 0; i < word.length; i++) {
    const row = m.transitions[state];
    const a = word[i];
    if (!Array.isArray(row) || !isIndex(a, row.length))
      throw new RangeError(`symbol ${i} is outside the table's alphabet`);
    const next = row[a];
    if (!isIndex(next, n)) throw new RangeError(`transition (${state}, ${a}) leaves the table`);
    state = next;
  }
  return m.outputs[state];
}

/** The event for one job conclusion: neutral counts as success, anything unknown is invalid. */
function conclusionSymbol(conclusion) {
  if (conclusion === "neutral") return ALPHABET.indexOf("success");
  const i = ALPHABET.indexOf(conclusion);
  return i >= 0 && i < INVALID ? i : INVALID;
}

/** A job id this module can compare: a string or a finite number. */
const idKey = (row) => {
  if (!isRecord(row) || !Object.hasOwn(row, "id")) return null;
  const { id } = row;
  if (typeof id === "string") return `s:${id}`;
  return typeof id === "number" && Number.isFinite(id) ? `n:${id}` : null;
};

/**
 * The event word for one archived snapshot (ci.py `snapshot_word`): one event per job, neutral
 * as success, an unknown conclusion as invalid, then `seal`. The whole word is [invalid] when the
 * snapshot is not complete, is empty, has a count mismatch, or has a missing or duplicate id.
 * Historical replay only: a live decision seals through a verified receipt (decideAttention).
 * @param {any} run  {complete, total_count, jobs: [{id, conclusion}]}; anything else is invalid
 * @returns {number[]}
 */
export function jobsToWord(run) {
  if (!isRecord(run)) return [INVALID];
  const rows = run.jobs ?? [];
  if (
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length !== run.total_count ||
    run.complete !== true
  )
    return [INVALID];
  const keys = rows.map(idKey);
  if (keys.includes(null) || new Set(keys).size !== rows.length) return [INVALID];
  return [...rows.map((row) => conclusionSymbol(row.conclusion)), SEAL];
}

const ORACLE_KNOWN = new Set([...ALPHABET.slice(0, INVALID), "neutral"]);

/**
 * The independent job-set calculation (ci.py `job_oracle`): DEFER for an incomplete, empty,
 * miscounted or duplicated snapshot or an unknown conclusion; otherwise ASK when the four
 * meanings disagree, YES when all see attention, NO when none does. It shares no code with
 * jobsToWord, verdict or the machines.
 * @param {any} run  as jobsToWord
 * @returns {"DEFER" | "YES" | "NO" | "ASK"}
 */
export function jobOracle(run) {
  if (!isRecord(run)) return "DEFER";
  const rows = run.jobs;
  if (!Array.isArray(rows) || rows.length === 0 || !run.complete) return "DEFER";
  if (rows.length !== run.total_count) return "DEFER";
  const ids = new Set();
  for (const row of rows) {
    if (!isRecord(row)) return "DEFER";
    const { id } = row;
    if (typeof id !== "string" && !(typeof id === "number" && Number.isFinite(id))) return "DEFER";
    ids.add(`${typeof id}:${id}`);
  }
  if (ids.size !== rows.length) return "DEFER";
  const statuses = new Set(rows.map((row) => row.conclusion));
  for (const s of statuses) if (!ORACLE_KNOWN.has(s)) return "DEFER";
  const answers = new Set(MEANINGS.map((meaning) => meaning.some((m) => statuses.has(m))));
  if (answers.size === 2) return "ASK";
  return answers.has(true) ? "YES" : "NO";
}

// ------------------------------------------------------------------------------ shipped data

/**
 * @typedef {{provenance: Record<string, unknown>, alphabet: readonly string[], reference: Table,
 *   learned: Table, relation: readonly (readonly number[])[]}} AttentionData
 */

/** @type {AttentionData | null} */
let DATA = null;

const deepFreeze = (x) => {
  if (x && typeof x === "object") {
    for (const v of Object.values(x)) deepFreeze(v);
    Object.freeze(x);
  }
  return x;
};

/**
 * Loads data/ci_attention.json: the kit's reference table, the learned 8-state machine and the
 * 68-pair relation between them. Like the kit's try_workflow.checked_machine it refuses a file
 * whose alphabet or reference differs from this module's, or whose relation fails
 * checkRelation(reference, learned, relation), so a stale or edited table is never used.
 * [ESTABLISHED] By Theorem 4, an accepted relation proves learned = reference on every finite
 * word. The shipped file is cached after the first call; a `file` argument (another copy of
 * the data) is read and checked afresh every time.
 * @param {string} [file]  a path to read instead of the shipped file
 * @returns {AttentionData}  deep-frozen
 * @throws {Error} when the file does not implement this module's contract
 */
export function loadAttentionData(file) {
  if (file === undefined && DATA) return DATA;
  const path = file ?? join(BRAND.root, "data", "ci_attention.json");
  const data = checkedAttentionData(JSON.parse(readFileSync(path, "utf8")));
  if (file === undefined) DATA = data;
  return data;
}

/** @param {any} raw @returns {AttentionData} */
function checkedAttentionData(raw) {
  const contract =
    isRecord(raw) &&
    raw.kind === ATTENTION_KIND &&
    sameJson(raw.alphabet, ALPHABET) &&
    sameJson(raw.reference, reference()) &&
    isRecord(raw.learned) &&
    Array.isArray(raw.relation);
  if (!contract)
    throw new Error("data/ci_attention.json does not implement the shipped CI contract");
  const { learned } = raw;
  const n = Array.isArray(learned.outputs) ? learned.outputs.length : 0;
  const table =
    n > 0 &&
    isIndex(learned.start, n) &&
    learned.outputs.every((o) => ANSWERS.has(o)) &&
    Array.isArray(learned.transitions) &&
    learned.transitions.length === n &&
    learned.transitions.every(
      (row) =>
        Array.isArray(row) && row.length === ALPHABET.length && row.every((q) => isIndex(q, n)),
    );
  if (!table) throw new Error("data/ci_attention.json holds a malformed learned machine");
  if (!checkRelation(reference(), learned, raw.relation))
    throw new Error("data/ci_attention.json: the relation does not prove learned = reference");
  return deepFreeze({
    provenance: raw.provenance,
    alphabet: raw.alphabet,
    reference: raw.reference,
    learned: { outputs: learned.outputs, transitions: learned.transitions, start: learned.start },
    relation: raw.relation,
  });
}

// ------------------------------------------------------------------------------ deciding

const COMMON_ASSUMPTIONS = Object.freeze([
  "[ASSUMPTION] 'Needs attention' has four nested meanings: failure; plus timed_out and action_required; plus cancelled; plus skipped. YES when all four see attention, NO when none does, ASK when they disagree.",
  "[ASSUMPTION] A neutral job counts as success (clear) under this question.",
  `[ASSUMPTION] The shipped 8-state machine equals the 68-state reference on every finite word: proved in kit 1.1.0 (Lean), and ${BRAND.pkg} re-checks the 68-pair relation on load and all 4,681 words through length 4.`,
]);

/** @param {Table} m */
const machineId = (m) => ({
  states: m.outputs.length,
  sha256: createHash("sha256")
    .update(canonicalJson({ outputs: m.outputs, transitions: m.transitions, start: m.start }))
    .digest("hex"),
});

/** The snapshot fields jobsToWord and jobOracle read, as plain JSON that decides the same. */
function snapshotWitness(run) {
  const r = isRecord(run) ? run : {};
  const jobs = Array.isArray(r.jobs) ? r.jobs : [];
  return {
    id: Number.isSafeInteger(r.id) ? r.id : null,
    complete: r.complete === true,
    total_count: Number.isSafeInteger(r.total_count) ? r.total_count : null,
    jobs: jobs.map((row) => {
      const key = idKey(row);
      const conclusion = typeof row?.conclusion === "string" ? row.conclusion : null;
      return key === null ? { conclusion } : { id: row.id, conclusion };
    }),
  };
}

/** Marks an input field that is an accessor, so it is never read. */
const ACCESSOR = Symbol("accessor");

/** A frozen data snapshot of `value`, or null when it has accessors, proxies or non-JSON data. */
function snapshotOrNull(value, what) {
  try {
    return dataSnapshot(value, { what });
  } catch {
    return null;
  }
}

/** @param {unknown} scope */
function scopeOrNull(scope) {
  try {
    return normalizeScope(scope);
  } catch {
    return null;
  }
}

/**
 * The machine that answers: the shipped learned machine (relation-checked on load), or a
 * caller's table that must be equivalent to reference() on every finite word.
 * @param {unknown} custom
 * @returns {Table}
 */
function answeringMachine(custom) {
  if (custom === undefined) return loadAttentionData().learned;
  let m;
  try {
    // fsm.machine reads the table once into a validated, frozen copy; only the copy is used.
    m = fsmMachine(/** @type {any} */ (custom));
    if (equivalent(reference(), m).equal) return m;
  } catch (err) {
    throw new TypeError(
      `options.machine is not a valid table: ${err instanceof Error ? err.message : "?"}`,
    );
  }
  throw new TypeError("options.machine must be equivalent to reference() on every finite word");
}

/**
 * Decides the attention question and returns the verdict with its certificate. Exactly one
 * input form:
 *   - {receipt}: a live decision. verifyReceipt must accept it before the seal is emitted;
 *     options give the pinned publicKey, the operator's expectedScope, the decision time `now`
 *     (seconds) and maxAgeSeconds (default 900). Any refusal is DEFER with its reason. The
 *     word comes only from the frozen body verifyReceipt returns: the receipt is read once.
 *   - {snapshot}: historical replay of an archived run (jobsToWord); no receipt is involved.
 *     It is read once into a data snapshot; an accessor or proxy gives DEFER.
 *   - {events}: a simulation over event names (unknown names are invalid), as the kit's
 *     `try_workflow.py simulate`. The caller types the seal, so nothing is verified.
 * `options.machine` (default: the shipped learned machine) must be equivalent to reference(),
 * or decideAttention throws a TypeError before answering.
 * @param {{receipt?: unknown, snapshot?: unknown, events?: unknown[]}} input
 * @param {{publicKey?: unknown, expectedScope?: unknown, now?: number, maxAgeSeconds?: number,
 *   machine?: Table}} [options]
 * @returns {{verdict: string, reason: string | null, certificate: object}}
 */
export function decideAttention(input, options = {}) {
  const forms = ["receipt", "snapshot", "events"].filter(
    (k) => isRecord(input) && Object.hasOwn(input, k),
  );
  if (forms.length !== 1)
    throw new TypeError("decideAttention takes exactly one of {receipt}, {snapshot} or {events}");
  const form = forms[0];
  // Each input and option is read exactly once; an accessor on the input itself is not read.
  const field = Object.getOwnPropertyDescriptor(input, form);
  const given = field && "value" in field ? field.value : ACCESSOR;
  const {
    publicKey,
    expectedScope,
    now,
    maxAgeSeconds = MAX_AGE_SECONDS,
    machine: custom,
  } = options ?? {};
  const machine = answeringMachine(custom);
  const assumptions = [...COMMON_ASSUMPTIONS];
  /** @type {number[]} */
  let word;
  /** @type {Record<string, unknown>} */
  let witness;
  let scope = null;
  let reason = null;
  let mode;
  if (form === "events") {
    mode = "simulate";
    const events = snapshotOrNull(given, "events");
    if (!Array.isArray(events)) throw new TypeError("events must be an array of event names");
    word = events.map((e) => {
      const i = typeof e === "string" ? ALPHABET.indexOf(e) : -1;
      return i >= 0 ? i : INVALID;
    });
    witness = {};
    assumptions.push(
      "[ASSUMPTION] Simulated events: the caller typed the seal and no evidence was verified; an illustration only.",
    );
  } else if (form === "snapshot") {
    mode = "snapshot";
    const run = snapshotOrNull(given, "snapshot");
    if (run === null && given !== null) reason = "Malformed snapshot";
    word = jobsToWord(run);
    witness = { snapshot: snapshotWitness(run) };
    assumptions.push(
      "[ASSUMPTION] Historical replay: the seal comes from the archived snapshot's own completeness, not from a verified receipt.",
    );
  } else {
    mode = "receipt";
    scope = scopeOrNull(expectedScope);
    const checked = verifyReceipt(given === ACCESSOR ? undefined : given, {
      publicKey,
      expectedScope: scope ?? expectedScope,
      now,
      maxAgeSeconds,
    });
    if (checked.ok) {
      // Only the snapshot that was verified: its frozen body, never the caller's object.
      word = [...checked.body.jobs.map((j) => conclusionSymbol(j.conclusion)), SEAL];
      witness = {
        receipt: JSON.parse(JSON.stringify({ body: checked.body, signature: checked.signature })),
      };
    } else {
      reason = given === ACCESSOR ? "Malformed receipt" : checked.reason;
      word = [INVALID];
      witness = { receipt: null };
    }
    assumptions.push(
      "[ASSUMPTION] The pinned collector key is trusted and the collector read every row; a source that omits a row and understates its total cannot be detected by signatures alone.",
      `[ASSUMPTION] Decided at now=${JSON.stringify(now ?? null)} with a ${JSON.stringify(maxAgeSeconds)} s freshness window; the receipt describes the attempt at capture, not later.`,
    );
  }
  const answer = String(runTable(machine, word));
  const certificate = {
    kind: ATTENTION_KIND,
    version: 1,
    question: { text: ATTENTION_QUESTION, mode, scope },
    answer,
    witness: {
      word: word.map((i) => ALPHABET[i]),
      ...witness,
      reason,
      machine: machineId(machine),
    },
    assumptions,
    checker: { ...ATTENTION_CHECKER },
  };
  return { verdict: answer, reason, certificate };
}

// ------------------------------------------------------------------------------ checking

/** Why `x` is not an attention certificate envelope, or null. Shape only, no semantics. */
function envelopeProblem(x) {
  if (!isRecord(x)) return "a certificate is a JSON object";
  if (!hasExactly(x, ENVELOPE_KEYS)) return `the envelope has exactly ${ENVELOPE_KEYS.join(", ")}`;
  if (x.kind !== ATTENTION_KIND) return `kind must be "${ATTENTION_KIND}"`;
  if (x.version !== 1) return "version must be 1";
  const { assumptions, checker } = x;
  if (!Array.isArray(assumptions) || assumptions.some((a) => typeof a !== "string" || !a.trim()))
    return "assumptions must be a list of non-empty strings";
  if (!isRecord(checker) || !hasExactly(checker, ["name", "version"]))
    return "checker must be {name, version}";
  return null;
}

const refuse = (reason) => ({ ok: false, reason, signed: false });

/**
 * @param {any} cert  a frozen data snapshot
 * @param {{publicKey?: unknown, expectedScope?: unknown, now?: any, maxAgeSeconds?: any}} context
 * @returns {{ok: boolean, reason: string, signed: boolean}}
 */
function recheck(cert, context) {
  const problem = envelopeProblem(cert);
  if (problem) return refuse(problem);
  const { question, answer, witness } = cert;
  if (!isRecord(question) || question.text !== ATTENTION_QUESTION || !MODES.includes(question.mode))
    return refuse("the question is not the CI attention question");
  if (!ANSWERS.has(answer)) return refuse(`unknown answer ${JSON.stringify(answer)}`);
  if (!isRecord(witness) || !Array.isArray(witness.word)) return refuse("witness.word is missing");
  const word = [];
  for (const event of witness.word) {
    const i = typeof event === "string" ? ALPHABET.indexOf(event) : -1;
    if (i < 0) return refuse(`unknown event ${JSON.stringify(event)} in the witness word`);
    word.push(i);
  }
  const batch = verdict(word);
  if (batch !== answer) return refuse(`the batch semantics give ${batch}, not ${answer}`);
  const table = runTable(reference(), word);
  if (table !== answer) return refuse(`the reference table gives ${table}, not ${answer}`);
  if (question.mode === "snapshot") {
    if (!isRecord(witness.snapshot)) return refuse("witness.snapshot is missing");
    if (!sameJson(jobsToWord(witness.snapshot), word))
      return refuse("the word does not follow from the snapshot's jobs");
    const oracle = jobOracle(witness.snapshot);
    if (oracle !== answer) return refuse(`the job-set calculation gives ${oracle}, not ${answer}`);
  }
  if (question.mode !== "receipt") return { ok: true, reason: "consistent", signed: false };
  if (answer === "WAIT") return refuse("a receipt decision is never WAIT");
  // DEFER is always a safe non-answer; a definite answer must rest on a receipt that verifies
  // against what the OPERATOR supplies now: key, scope and time. Nothing in the certificate
  // stands in for them.
  if (answer === "DEFER") return { ok: true, reason: "consistent", signed: false };
  const { publicKey, expectedScope, now, maxAgeSeconds = MAX_AGE_SECONDS } = context;
  const missing = [
    ["publicKey", publicKey],
    ["expectedScope", expectedScope],
    ["now", now],
  ]
    .filter(([, v]) => v === undefined || v === null)
    .map(([k]) => k);
  if (missing.length)
    return refuse(`a definite receipt answer needs the operator's ${missing.join(", ")}`);
  const operatorScope = scopeOrNull(expectedScope);
  if (!operatorScope) return refuse("the operator's expectedScope is invalid");
  const claimed = scopeOrNull(question.scope);
  if (!claimed || !sameJson(claimed, operatorScope))
    return refuse("the certificate's scope differs from the operator's expectedScope");
  const checked = verifyReceipt(witness.receipt, {
    publicKey,
    expectedScope: operatorScope,
    now,
    maxAgeSeconds,
  });
  if (!checked.ok) return refuse(`the receipt does not verify: ${checked.reason}`);
  const derived = [...checked.body.jobs.map((j) => conclusionSymbol(j.conclusion)), SEAL];
  if (!sameJson(derived, word)) return refuse("the word does not follow from the receipt's jobs");
  return { ok: true, reason: "consistent", signed: true };
}

/**
 * The independent checker for kind "ci-attention". It reads the certificate once into a data
 * snapshot, re-derives the answer from the witness word with the batch semantics and the
 * reference table (not the learned machine), and re-derives the word from the snapshot or the
 * receipt. A definite receipt answer (YES, NO, ASK) needs the operator's context, and nothing
 * in the certificate replaces it: the pinned `publicKey`, the `expectedScope` (which must equal
 * both the receipt's signed scope and the certificate's claim) and the decision time `now`
 * (seconds) for freshness, with `maxAgeSeconds` (default 900). A DEFER certificate checks
 * without context. Never throws.
 * @param {unknown} cert
 * @param {{publicKey?: unknown, expectedScope?: unknown, now?: number,
 *   maxAgeSeconds?: number}} [context]
 * @returns {{ok: boolean, reason: string, mode: string | null, signed: boolean}}
 *   mode: the certificate's mode when readable; signed: true only for a definite answer from a
 *   receipt that verified here
 */
export function checkAttentionCertificate(cert, context) {
  let data;
  try {
    data = dataSnapshot(cert, { what: "certificate" });
  } catch {
    return {
      ok: false,
      reason: "malformed certificate: data properties only (no accessor, proxy or non-JSON value)",
      mode: null,
      signed: false,
    };
  }
  const mode =
    isRecord(data) && isRecord(data.question) && MODES.includes(data.question.mode)
      ? data.question.mode
      : null;
  try {
    const { publicKey, expectedScope, now, maxAgeSeconds } = isRecord(context) ? context : {};
    const result = recheck(data, { publicKey, expectedScope, now, maxAgeSeconds });
    return { ok: result.ok, reason: result.reason, mode, signed: result.ok && result.signed };
  } catch (err) {
    return {
      ok: false,
      reason: `the checker refused malformed input: ${err instanceof Error ? err.message : "?"}`,
      mode,
      signed: false,
    };
  }
}

/**
 * Certificate (de)serialisation for this kind: canonical JSON (sorted keys, no whitespace), so a
 * certificate has one text form. decode checks the envelope shape; checkAttentionCertificate
 * decides whether the content holds.
 */
export const attentionCertificateCodec = Object.freeze({
  /** @param {unknown} cert @returns {string} */
  encode(cert) {
    const problem = envelopeProblem(cert);
    if (problem) throw new TypeError(`ci-attention encode: ${problem}`);
    return canonicalJson(cert);
  },
  /** @param {string} text @returns {object} */
  decode(text) {
    if (typeof text !== "string") throw new TypeError("ci-attention decode: text must be a string");
    let parsed;
    try {
      parsed = JSON.parse(text.replace(/^﻿/, ""));
    } catch (err) {
      throw new SyntaxError(
        `ci-attention decode: not JSON: ${err instanceof Error ? err.message : "?"}`,
      );
    }
    const problem = envelopeProblem(parsed);
    if (problem) throw new TypeError(`ci-attention decode: ${problem}`);
    return parsed;
  },
});
