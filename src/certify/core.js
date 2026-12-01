// Certified answers: the shared contract of src/certify/, after the research note "When can a
// local agent be 100% correct?" (kit v1.1.0). A proposer (a model, a person or a hint) suggests
// an answer with a certificate. A separate checker that always terminates decides. A complete
// fallback search keeps the answer correct whoever proposed it. Nothing is guessed: a verdict is
// YES or NO with a certificate, ASK, DEFER, WAIT, or UNKNOWN when the budget runs out.
//
// This module holds what every certify unit shares:
//   - the certificate envelope, a strict shape check and a canonical JSON codec;
//   - a registry, so each kind registers its own independent checker;
//   - fairSearch, Theorem 1's interleaving of systematic candidates with ready proposals;
//   - checkDecomposition, Theorem 2's obligations on a declared plan tree;
//   - the shared claim labels and test statuses, and completionReport.
//
// Layer: core. It imports only node: built-ins, so any module may build on it. Comments label
// claims with the vocabulary defined below (CLAIM_LABELS).
import { Buffer } from "node:buffer";
import { types } from "node:util";

// ------------------------------------------------------------------------------ verdicts

/** The six honest verdicts. Each value equals its key. */
export const VERDICTS = Object.freeze({
  YES: "YES",
  NO: "NO",
  ASK: "ASK",
  DEFER: "DEFER",
  WAIT: "WAIT",
  UNKNOWN: "UNKNOWN",
});

/** One line per verdict: what it promises. */
export const VERDICT_MEANINGS = Object.freeze({
  YES: "the claim holds, and the witness lets an independent checker confirm it",
  NO: "the claim fails, and the witness lets an independent checker confirm that",
  ASK: "the question's declared meanings disagree on the answer, so it must be clarified",
  DEFER: "the evidence is invalid or incomplete, so no answer is given",
  WAIT: "the input stream is not sealed yet, so the answer may still change",
  UNKNOWN: "the budget ran out before any answer passed the checker; nothing is guessed",
});

// ------------------------------------------------------------------------------ the envelope

/** The envelope version every certificate carries. */
export const CERTIFICATE_VERSION = 1;

/**
 * The codec's default size cap, in UTF-8 bytes. [INFERENCE] 4 MiB holds the paper's largest
 * witnesses (a 10,000-vertex path, a 9,999-vertex closed set) with a wide margin.
 */
export const MAX_CERTIFICATE_BYTES = 4 * 1024 * 1024;

const MAX_JSON_DEPTH = 256;
const KIND = /^[a-z][a-z0-9._-]{0,63}$/;
const ENVELOPE_KEYS = Object.freeze([
  "kind",
  "version",
  "question",
  "answer",
  "witness",
  "assumptions",
  "checker",
]);

/**
 * A certificate: a claimed answer to a question, with the witness an independent checker needs.
 * `question`, `answer` and `witness` are plain JSON data (`witness` is null when there is none,
 * as for UNKNOWN). `assumptions` names every bound or premise the answer depends on.
 * `checker` names the checker meant to decide it; it is informative only, since
 * checkCertificate picks the checker by `kind`.
 * @typedef {object} Certificate
 * @property {string} kind  lower case, e.g. "reach"; matches /^[a-z][a-z0-9._-]{0,63}$/
 * @property {1} version
 * @property {unknown} question
 * @property {unknown} answer
 * @property {unknown} witness
 * @property {string[]} assumptions  non-empty strings
 * @property {{name: string, version: string | number}} checker
 */

/** @param {unknown} n */
const isNatural = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;

/** A short description of any value that never throws and never runs user code. */
const describe = (value) => {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || value === undefined) return String(value);
  return `a ${typeof value}`;
};

/** The message of a thrown value, without letting a hostile value throw again. */
const messageOf = (err) => {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return "an unprintable error";
  }
};

/**
 * Why `value` is not plain JSON data, or null when it is. It reads own property descriptors
 * only, so no getter or proxy trap ever runs, and it caps depth and refuses cycles: the check
 * terminates on any input. Each object is validated once and remembered with its height, so a
 * shared in-memory DAG costs O(size), not O(2^depth), while the cycle and depth rules hold.
 */
function jsonProblem(value, path = "value") {
  const result = measure(value, path, 0, { onPath: new Set(), heights: new Map() });
  return typeof result === "string" ? result : null;
}

/**
 * The number of nested container levels in a valid value (0 for a primitive), or why it is not
 * JSON. `seen.onPath` holds the containers on the current path (a cycle); `seen.heights` the
 * containers already validated, with their heights.
 * @returns {number | string}
 */
function measure(value, path, depth, seen) {
  if (value === null) return 0;
  const type = typeof value;
  if (type === "string" || type === "boolean") return 0;
  if (type === "number") return Number.isFinite(value) ? 0 : `${path} is not a finite number`;
  if (type !== "object") {
    return `${path} is ${type === "undefined" ? "undefined" : `a ${type}`}, not JSON data`;
  }
  if (types.isProxy(value)) return `${path} is a proxy`;
  if (seen.onPath.has(value)) return `${path} is a cycle`;
  // A container at depth d with height h reaches depth d + h - 1, which must stay below the cap.
  const known = seen.heights.get(value);
  if (known !== undefined) {
    return depth + known > MAX_JSON_DEPTH
      ? `${path} nests deeper than ${MAX_JSON_DEPTH} levels`
      : known;
  }
  if (depth >= MAX_JSON_DEPTH) return `${path} nests deeper than ${MAX_JSON_DEPTH} levels`;
  seen.onPath.add(value);
  const result = Array.isArray(value)
    ? measureArray(value, path, depth, seen)
    : measureObject(value, path, depth, seen);
  seen.onPath.delete(value);
  if (typeof result === "number") seen.heights.set(value, result);
  return result;
}

/** @returns {number | string} */
function measureArray(value, path, depth, seen) {
  if (Object.getPrototypeOf(value) !== Array.prototype) return `${path} is not a plain array`;
  let height = 0;
  for (let i = 0; i < value.length; i++) {
    const own = Object.getOwnPropertyDescriptor(value, i);
    if (!own) return `${path}[${i}] is a hole`;
    if (!("value" in own)) return `${path}[${i}] is an accessor`;
    const item = measure(own.value, `${path}[${i}]`, depth + 1, seen);
    if (typeof item === "string") return item;
    if (item > height) height = item;
  }
  // An array's own keys are its indices plus "length"; anything else JSON would drop.
  if (Reflect.ownKeys(value).length !== value.length + 1) {
    return `${path} has properties besides its items`;
  }
  return height + 1;
}

/** @returns {number | string} */
function measureObject(value, path, depth, seen) {
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return `${path} is not a plain object`;
  let height = 0;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") return `${path} has a symbol key`;
    const own = Object.getOwnPropertyDescriptor(value, key);
    if (!("value" in own)) return `${path}.${key} is an accessor`;
    if (!own.enumerable) return `${path}.${key} is not enumerable`;
    const item = measure(own.value, `${path}.${key}`, depth + 1, seen);
    if (typeof item === "string") return item;
    if (item > height) height = item;
  }
  return height + 1;
}

/** Why `x` is not a well-formed certificate, or null when it is. Never throws. */
function certificateProblem(x) {
  const json = jsonProblem(x, "certificate");
  if (json) return json;
  if (x === null || typeof x !== "object" || Array.isArray(x))
    return "a certificate is a JSON object";
  const missing = ENVELOPE_KEYS.filter((key) => !Object.hasOwn(x, key));
  if (missing.length > 0) return `missing ${missing.join(", ")}`;
  const extra = Object.keys(x).filter((key) => !ENVELOPE_KEYS.includes(key));
  if (extra.length > 0) return `unexpected key ${extra.join(", ")}`;
  if (typeof x.kind !== "string" || !KIND.test(x.kind)) return `kind must match ${KIND}`;
  if (x.version !== CERTIFICATE_VERSION) return `version must be ${CERTIFICATE_VERSION}`;
  const { assumptions, checker } = x;
  if (!Array.isArray(assumptions) || assumptions.some((a) => typeof a !== "string" || !a.trim())) {
    return "assumptions must be a list of non-empty strings";
  }
  if (checker === null || typeof checker !== "object" || Array.isArray(checker)) {
    return "checker must be {name, version}";
  }
  const keys = Object.keys(checker);
  if (keys.length !== 2 || !Object.hasOwn(checker, "name") || !Object.hasOwn(checker, "version")) {
    return "checker must have exactly name and version";
  }
  if (typeof checker.name !== "string" || !checker.name.trim()) {
    return "checker.name must be a non-empty string";
  }
  const { version } = checker;
  if (!isNatural(version) && !(typeof version === "string" && version.trim())) {
    return "checker.version must be a natural number or a non-empty string";
  }
  return null;
}

/**
 * Builds a version-1 certificate. Every field is required, `witness` included (pass null when
 * there is none), so no default is ever guessed. The assumption list is copied.
 * @param {{kind: string, question: unknown, answer: unknown, witness: unknown,
 *   assumptions: string[], checker: {name: string, version: string | number}}} fields
 * @returns {Certificate}
 * @throws {TypeError} naming the first problem when the result would not be a certificate
 */
export function makeCertificate(fields) {
  const { kind, question, answer, witness, assumptions, checker } = fields ?? {};
  const cert = {
    kind,
    version: CERTIFICATE_VERSION,
    question,
    answer,
    witness,
    assumptions: Array.isArray(assumptions) ? [...assumptions] : assumptions,
    checker,
  };
  const problem = certificateProblem(cert);
  if (problem) throw new TypeError(`makeCertificate: ${problem}`);
  return /** @type {Certificate} */ (cert);
}

/**
 * Strict shape check: exactly the seven envelope keys, version 1, a valid kind, string
 * assumptions, a {name, version} checker, and plain JSON data throughout (no getters, proxies,
 * cycles, holes, class instances or non-finite numbers). Runs no user code; always terminates.
 * @param {unknown} x
 * @returns {x is Certificate}
 */
export function isCertificate(x) {
  return certificateProblem(x) === null;
}

/** Copies validated JSON data; `copies` maps each container to its copy, so sharing is kept. */
function copyJson(value, copies) {
  if (value === null || typeof value !== "object") return value;
  const done = copies.get(value);
  if (done !== undefined) return done;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    copies.set(value, out);
    for (let i = 0; i < value.length; i++) out[i] = copyJson(value[i], copies);
    return out;
  }
  const out = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
  copies.set(value, out);
  for (const key of Object.keys(value)) {
    // defineProperty, not assignment, so a "__proto__" key stays an own data key.
    Object.defineProperty(out, key, {
      value: copyJson(value[key], copies),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * A deep copy of plain JSON data, made without running any getter or proxy trap. Check the
 * copy, not the proposer's object: then nothing the proposer still holds can change what was
 * checked. A node shared in the input is copied once and stays shared, so this costs O(size).
 * @template T
 * @param {T} value  plain JSON data, by the rules isCertificate applies
 * @returns {T}
 * @throws {TypeError} naming the first problem when `value` is not plain JSON data
 */
export function snapshotJson(value) {
  const problem = jsonProblem(value);
  if (problem) throw new TypeError(`snapshotJson: ${problem}`);
  return copyJson(value, new Map());
}

// ------------------------------------------------------------------------------ the codec

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const OVER_LIMIT = new Error("the canonical text is over its limit");

/**
 * Writes validated JSON data canonically, stopping once the text passes `limit` UTF-16 code
 * units. A shared in-memory DAG can stand for exponentially long text, so each container's
 * text is written once and reused, and string concatenation shares storage: the cost is
 * bounded by the data and the limit, not by the length the DAG stands for. Returns the text,
 * cut to `limit` when incomplete.
 * @returns {{text: string, complete: boolean}}
 */
function writeCanonical(value, limit) {
  /** @type {Map<object, string>} */
  const written = new Map();
  /** The text so far of each container still open, outermost first. */
  const open = [];
  const add = (level, text) => {
    open[level] += text;
    if (open[level].length > limit) throw OVER_LIMIT;
  };
  const write = (item) => {
    if (item === null || typeof item !== "object") return JSON.stringify(item);
    const done = written.get(item);
    if (done !== undefined) return done;
    const level = open.length;
    if (Array.isArray(item)) {
      open.push("[");
      for (let i = 0; i < item.length; i++) {
        if (i > 0) add(level, ",");
        add(level, write(item[i]));
      }
      add(level, "]");
    } else {
      open.push("{");
      const keys = Object.keys(item).sort(byCodeUnit);
      for (let i = 0; i < keys.length; i++) {
        add(level, `${i > 0 ? "," : ""}${JSON.stringify(keys[i])}:`);
        add(level, write(item[keys[i]]));
      }
      add(level, "}");
    }
    const text = open.pop();
    written.set(item, text);
    return text;
  };
  try {
    const text = write(value);
    return text.length > limit
      ? { text: text.slice(0, limit), complete: false }
      : { text, complete: true };
  } catch (err) {
    if (err !== OVER_LIMIT) throw err;
    // The open containers' partial texts, outermost first, are the start of the whole text.
    return { text: open.join("").slice(0, limit), complete: false };
  }
}

/**
 * Stable JSON: object keys sorted by UTF-16 code unit at every depth, array order kept, no
 * whitespace, numbers and strings as JSON.stringify writes them. The same data always gives
 * the same text, whatever order its keys were built in.
 * @param {unknown} value  plain JSON data
 * @param {{maxBytes?: number}} [options]  the text's size cap in UTF-8 bytes (default
 *   MAX_CERTIFICATE_BYTES); a shared in-memory DAG can stand for far longer text than its size
 * @returns {string}
 * @throws {TypeError} when `value` is not plain JSON data; {RangeError} over the size cap
 */
export function canonicalJson(value, options) {
  const maxBytes = capOf(options, "canonicalJson");
  const problem = jsonProblem(value);
  if (problem) throw new TypeError(`canonicalJson: ${problem}`);
  return capped(writeCanonical(value, maxBytes), maxBytes, "canonicalJson");
}

/** The written text, or a RangeError when it is over `maxBytes` UTF-8 bytes. */
function capped({ text, complete }, maxBytes, who) {
  // A UTF-16 code unit is at least one UTF-8 byte, so an incomplete write is over the cap too.
  const bytes = complete ? Buffer.byteLength(text, "utf8") : Number.POSITIVE_INFINITY;
  if (bytes > maxBytes) {
    const size = complete ? `${bytes} bytes is` : `the text is`;
    throw new RangeError(`${who}: ${size} over the cap of ${maxBytes} bytes`);
  }
  return text;
}

const capOf = (options, who) => {
  const maxBytes = options?.maxBytes ?? MAX_CERTIFICATE_BYTES;
  if (!isNatural(maxBytes)) throw new RangeError(`${who}: maxBytes must be a natural number`);
  return maxBytes;
};

/**
 * Certificate (de)serialisation. `encode` writes canonical JSON (see canonicalJson), so a
 * certificate has exactly one text form. `decode` accepts any key order, a leading byte-order
 * mark and surrounding whitespace, and returns the certificate only if it passes
 * isCertificate. Both refuse text over `maxBytes` UTF-8 bytes (default MAX_CERTIFICATE_BYTES);
 * decode measures the size before it parses. A "__proto__" key stays plain data.
 */
export const certificateCodec = Object.freeze({
  maxBytes: MAX_CERTIFICATE_BYTES,
  /**
   * @param {Certificate} cert
   * @param {{maxBytes?: number}} [options]
   * @returns {string}
   * @throws {TypeError} not a certificate; {RangeError} over the size cap
   */
  encode(cert, options) {
    const maxBytes = capOf(options, "certificateCodec.encode");
    const problem = certificateProblem(cert);
    if (problem) throw new TypeError(`certificateCodec.encode: not a certificate: ${problem}`);
    return capped(writeCanonical(cert, maxBytes), maxBytes, "certificateCodec.encode");
  },
  /**
   * @param {string} text
   * @param {{maxBytes?: number}} [options]
   * @returns {Certificate}
   * @throws {TypeError} not a string or not a certificate; {RangeError} over the size cap;
   *   {SyntaxError} not JSON
   */
  decode(text, options) {
    if (typeof text !== "string") throw new TypeError("certificateCodec.decode: expected a string");
    const maxBytes = capOf(options, "certificateCodec.decode");
    const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const bytes = Buffer.byteLength(body, "utf8");
    if (bytes > maxBytes) {
      throw new RangeError(
        `certificateCodec.decode: ${bytes} bytes is over the cap of ${maxBytes}`,
      );
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (err) {
      throw new SyntaxError(`certificateCodec.decode: not JSON: ${messageOf(err)}`);
    }
    const problem = certificateProblem(parsed);
    if (problem) throw new TypeError(`certificateCodec.decode: not a certificate: ${problem}`);
    return parsed;
  },
});

// ------------------------------------------------------------------------------ the registry

/**
 * A kind's independent checker. It must decide synchronously and terminate on every input
 * (that totality is each kind's own obligation, not something this module can enforce). It
 * accepts by returning `true` or `{ok: true, reason?}`; anything else, a throw, or a promise
 * is a rejection.
 * @typedef {(cert: Certificate, context?: unknown) => unknown} Checker
 */

/** @type {Map<string, Checker>} */
const checkers = new Map();

/** @param {unknown} x */
const isThenable = (x) =>
  x !== null &&
  (typeof x === "object" || typeof x === "function") &&
  typeof (/** @type {{then?: unknown}} */ (x).then) === "function";

/** Only `true` or a non-promise `{ok: true}` accepts. May throw on a hostile value. */
const accepts = (verdict) =>
  verdict === true ||
  (verdict !== null && typeof verdict === "object" && !isThenable(verdict) && verdict.ok === true);

/**
 * Registers the independent checker for one kind. Kinds are registered by src/certify/index.js.
 * Registering the same function again is a no-op; a different function for a taken kind throws,
 * so a checker can never be silently replaced.
 * @param {string} kind
 * @param {Checker} check
 */
export function registerChecker(kind, check) {
  if (typeof kind !== "string" || !KIND.test(kind)) {
    throw new TypeError(`registerChecker: kind must match ${KIND}`);
  }
  if (typeof check !== "function") throw new TypeError("registerChecker: check must be a function");
  const existing = checkers.get(kind);
  if (existing === check) return;
  if (existing) throw new Error(`registerChecker: kind "${kind}" already has a checker`);
  checkers.set(kind, check);
}

/** The kinds that have a registered checker, sorted. @returns {string[]} */
export function checkerKinds() {
  return [...checkers.keys()].sort(byCodeUnit);
}

/**
 * Re-checks a certificate with its kind's registered checker. Fails closed: a malformed
 * certificate, an unknown kind, a checker that throws, returns a promise or returns anything
 * but `true` / `{ok: true}` all give `ok: false`. The checker is chosen by `kind` only, never by
 * the certificate's own `checker` field, so a forged name cannot pick a weaker checker. Never
 * throws; it terminates whenever the registered checker does.
 * @param {unknown} cert
 * @param {unknown} [context]  passed to the checker unchanged (e.g. the graph a path runs in)
 * @returns {{ok: boolean, reason: string}}
 */
export function checkCertificate(cert, context) {
  const problem = certificateProblem(cert);
  if (problem) return { ok: false, reason: `malformed certificate: ${problem}` };
  const { kind } = /** @type {Certificate} */ (cert);
  const check = checkers.get(kind);
  if (!check) return { ok: false, reason: `no checker is registered for kind "${kind}"` };
  try {
    const verdict = /** @type {any} */ (check(/** @type {Certificate} */ (cert), context));
    if (isThenable(verdict)) {
      return {
        ok: false,
        reason: `the ${kind} checker returned a promise; checkers decide synchronously`,
      };
    }
    const reason =
      verdict !== null && typeof verdict === "object" && typeof verdict.reason === "string"
        ? verdict.reason
        : undefined;
    if (accepts(verdict)) return { ok: true, reason: reason ?? `accepted by the ${kind} checker` };
    return { ok: false, reason: reason ?? `rejected by the ${kind} checker` };
  } catch (err) {
    return { ok: false, reason: `the ${kind} checker threw: ${messageOf(err)}` };
  }
}

// ------------------------------------------------------------------------------ Theorem 1

/**
 * @typedef {{answer: unknown, witness: unknown}} Candidate
 * @typedef {{ok: true, answer: unknown, witness: unknown, from: "proposal" | "systematic",
 *   steps: number}} SearchFound
 * @typedef {{ok: false, verdict: "UNKNOWN", steps: number, exhausted: boolean,
 *   reason: string}} SearchUnknown
 */

const NOT_READY = Object.freeze({ ready: false, value: undefined });

/** A synchronous iterator over `source`, refusing async sources rather than awaiting them. */
function syncIterator(source, who) {
  if (source === null || (typeof source !== "object" && typeof source !== "function")) {
    throw new TypeError(`fairSearch: ${who} must be a synchronous iterable or iterator`);
  }
  if (typeof source[Symbol.iterator] === "function") return source[Symbol.iterator]();
  if (typeof source[Symbol.asyncIterator] === "function") {
    throw new TypeError(
      `fairSearch: ${who} is asynchronous; fairSearch never awaits, so drain it into a queue or a poll function`,
    );
  }
  if (typeof source.next === "function") return source;
  throw new TypeError(`fairSearch: ${who} must be a synchronous iterable or iterator`);
}

/** Pulls the next systematic candidate; an enumerator that throws or goes async just ends. */
function openSystematic(enumerate) {
  const iterator = syncIterator(
    typeof enumerate === "function" ? enumerate() : enumerate,
    "enumerate",
  );
  return () => {
    try {
      const step = iterator.next();
      if (step === null || typeof step !== "object" || isThenable(step)) {
        return { done: true, error: "the enumerator did not answer synchronously" };
      }
      return step.done ? { done: true, error: null } : { done: false, value: step.value };
    } catch (err) {
      return { done: true, error: messageOf(err) };
    }
  };
}

/**
 * Takes one proposal if one is ready now, else NOT_READY. Never waits: a promise is "not
 * ready" and is never awaited; a proposer that throws is "not ready" too.
 */
function openProposals(proposals) {
  if (proposals === undefined || proposals === null) return () => NOT_READY;
  if (Array.isArray(proposals)) {
    let next = 0;
    return () => (next < proposals.length ? { ready: true, value: proposals[next++] } : NOT_READY);
  }
  if (typeof proposals === "function") {
    return () => {
      try {
        const value = proposals();
        return value === undefined || isThenable(value) ? NOT_READY : { ready: true, value };
      } catch {
        return NOT_READY;
      }
    };
  }
  const iterator = syncIterator(proposals, "proposals");
  let finished = false;
  return () => {
    if (finished) return NOT_READY;
    try {
      const step = iterator.next();
      if (isThenable(step)) return NOT_READY;
      if (step === null || typeof step !== "object" || step.done) {
        finished = true;
        return NOT_READY;
      }
      return { ready: true, value: step.value };
    } catch {
      finished = true;
      return NOT_READY;
    }
  };
}

/** An own data property's value (undefined when absent). Throws on an accessor: no getter runs. */
function ownValue(object, key) {
  const own = Object.getOwnPropertyDescriptor(object, key);
  if (own && !("value" in own)) throw new TypeError(`${key} is an accessor`);
  return own?.value;
}

/**
 * Theorem 1's fair search: walk systematic candidates and, between them, check at most
 * `proposalChecksPerCandidate` proposals that are ALREADY available. It never awaits a
 * proposer, so a slow, silent or hostile proposer can slow the search down but never block it
 * or make it return a wrong answer.
 *
 * - `enumerate`: a generator function (or a sync iterable) of `{answer, witness}` candidates,
 *   e.g. every finite pair by length then lexicographically. For the guarantee it must cover
 *   an accepted pair at a finite position and yield each candidate in finite time.
 * - `check(answer, witness)`: the independent checker, V(x, y, w) with x closed over. It never
 *   learns who proposed the candidate. Only `true` or `{ok: true}` accepts; any other value, a
 *   throw or a promise is a rejection.
 * - `proposals`: optional, non-blocking. An array read as a queue (items pushed later are
 *   seen), a function that synchronously returns the next ready proposal or undefined (a drain
 *   of an async source's buffer), or a sync iterator of ready items. A promise is never
 *   awaited; an async iterable is refused with a TypeError.
 * - `budget`: the most checker calls, a finite natural number. Every candidate taken costs one
 *   step, even a malformed one.
 *
 * Fairness [INFERENCE from the loop, EXECUTED by test/certify_core.test.js]: systematic
 * candidate k is checked by step k * (N + 1) + 1, whatever the proposer does. [ESTABLISHED]
 * the kit's Lean lemmas (emitted_is_valid, valid_witness_is_eventually_found) prove the same
 * for the plain systematic probe.
 *
 * @param {{enumerate: (() => Iterable<Candidate> | Iterator<Candidate>) | Iterable<Candidate>,
 *   check: (answer: unknown, witness: unknown) => unknown,
 *   proposals?: Candidate[] | (() => Candidate | undefined) | Iterable<Candidate> | Iterator<Candidate>,
 *   budget: number, proposalChecksPerCandidate?: number}} options
 * @returns {SearchFound | SearchUnknown}  UNKNOWN when the budget or the candidates run out;
 *   `exhausted` is true when a finite enumeration ended with nothing accepted
 * @throws {TypeError | RangeError} on inputs it cannot search fairly (before any check runs)
 */
export function fairSearch(options) {
  const { enumerate, check, proposals, budget, proposalChecksPerCandidate = 1 } = options ?? {};
  if (typeof check !== "function") throw new TypeError("fairSearch: check must be a function");
  if (!isNatural(budget))
    throw new RangeError("fairSearch: budget must be a finite natural number");
  if (!isNatural(proposalChecksPerCandidate)) {
    throw new RangeError("fairSearch: proposalChecksPerCandidate must be a finite natural number");
  }
  const nextSystematic = openSystematic(enumerate);
  const takeProposal = openProposals(proposals);
  let steps = 0;
  let systematicEnded = false;
  let enumeratorError = null;

  /** One checker call; returns the checked pair when accepted. */
  const tryCandidate = (candidate) => {
    steps++;
    try {
      if (candidate === null || typeof candidate !== "object" || types.isProxy(candidate))
        return null;
      const answer = ownValue(candidate, "answer");
      const witness = ownValue(candidate, "witness");
      return accepts(check(answer, witness)) ? { answer, witness } : null;
    } catch {
      return null; // a throwing check or a booby-trapped proposal is a rejection
    }
  };

  while (steps < budget) {
    if (!systematicEnded) {
      const next = nextSystematic();
      if (next.done) {
        systematicEnded = true;
        enumeratorError = next.error;
      } else {
        const hit = tryCandidate(next.value);
        if (hit)
          return { ok: true, answer: hit.answer, witness: hit.witness, from: "systematic", steps };
      }
    }
    let tookProposal = false;
    for (let i = 0; i < proposalChecksPerCandidate && steps < budget; i++) {
      const next = takeProposal();
      if (!next.ready) break;
      tookProposal = true;
      const hit = tryCandidate(next.value);
      if (hit)
        return { ok: true, answer: hit.answer, witness: hit.witness, from: "proposal", steps };
    }
    if (systematicEnded && !tookProposal) break;
  }
  const exhausted = systematicEnded && enumeratorError === null;
  let reason = `the budget of ${budget} checks ran out`;
  if (enumeratorError !== null) reason = `the enumerator failed: ${enumeratorError}`;
  else if (exhausted) reason = "the systematic candidates ran out with none accepted";
  return { ok: false, verdict: VERDICTS.UNKNOWN, steps, exhausted, reason };
}

// ------------------------------------------------------------------------------ Theorem 2

/** Default caps for checkDecomposition. */
export const DECOMPOSITION_LIMITS = Object.freeze({ maxChildren: 64, maxNodes: 10_000 });

/** @param {unknown} x */
const isNode = (x) => x !== null && typeof x === "object" && !Array.isArray(x) && !types.isProxy(x);

/**
 * An own property read from its descriptor, so no getter ever runs: `{value}` for data (value
 * undefined when absent), `{accessor: true}` for a getter or setter.
 * @returns {{value?: any, accessor?: true}}
 */
const readOwn = (object, key) => {
  const own = Object.getOwnPropertyDescriptor(object, key);
  if (own === undefined) return { value: undefined };
  return "value" in own ? { value: own.value } : { accessor: true };
};

/** A node's id when it is a non-empty string or a finite number, else null. Runs no getter. */
const idOf = (node) => {
  const { value: id } = readOwn(node, "id");
  return (typeof id === "string" && id.trim()) || (typeof id === "number" && Number.isFinite(id))
    ? id
    : null;
};

const NODE_FIELDS = Object.freeze(["id", "rank", "children", "combine"]);

/**
 * Theorem 2's obligations on a declared plan tree `{id, rank, children?: [...], combine?}`:
 * every rank is a natural number; every child's rank is strictly less than its parent's; every
 * node has an id, unique in the tree; branching is at most `maxChildren`; there are no cycles
 * and no node object used twice; every node with children declares a non-empty `combine` step.
 * The walk is iterative, and both caps apply before any child is expanded: a node over
 * `maxChildren` is reported and not expanded, and the walk stops before it could pass
 * `maxNodes`. So the cost is bounded by the caps on any input.
 * [ESTABLISHED] the kit's Lean `ranked_decomposition` proves a solver meeting these obligations
 * terminates; it is the application's job, checked here, to meet them. This refuses a circular
 * "solve the hardest remaining part" plan, whose step is no smaller than the problem.
 * @param {unknown} node
 * @param {{maxChildren?: number, maxNodes?: number}} [limits]
 * @returns {{ok: boolean, problems: {id: string | number | null, reason: string}[]}}
 *   problems in pre-order; `id` is the node at fault (the parent, for a child that is not a node)
 */
export function checkDecomposition(node, limits) {
  const maxChildren = limits?.maxChildren ?? DECOMPOSITION_LIMITS.maxChildren;
  const maxNodes = limits?.maxNodes ?? DECOMPOSITION_LIMITS.maxNodes;
  if (!isNatural(maxChildren) || !isNatural(maxNodes) || maxNodes === 0) {
    throw new RangeError("checkDecomposition: maxChildren and maxNodes must be natural numbers");
  }
  if (!isNode(node))
    return { ok: false, problems: [{ id: null, reason: "the plan is not a node object" }] };
  /** @type {{id: string | number | null, reason: string}[]} */
  const problems = [];
  const seen = new Set();
  const onPath = new Set();
  const ids = new Set();
  // `count` nodes visited so far, `pending` child frames pushed but not yet visited.
  let count = 0;
  let pending = 0;
  /** @type {any[]} */
  const stack = [{ node, parent: null, index: 0, parentRank: null }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame.leave) {
      onPath.delete(frame.leave);
      continue;
    }
    if (frame.parent !== null) pending--;
    const current = frame.node;
    if (frame.parent !== null) {
      if (frame.accessor) {
        problems.push({
          id: idOf(frame.parent),
          reason: `child ${frame.index} is an accessor, not data`,
        });
        continue;
      }
      if (!isNode(current)) {
        problems.push({
          id: idOf(frame.parent),
          reason: `child ${frame.index} is not a node object`,
        });
        continue;
      }
      if (onPath.has(current)) {
        problems.push({ id: idOf(current), reason: "cycle: the node is its own ancestor" });
        continue;
      }
      if (seen.has(current)) {
        problems.push({ id: idOf(current), reason: "node object is reused in two places" });
        continue;
      }
    }
    const id = idOf(current);
    count++;
    seen.add(current);
    onPath.add(current);
    // A plan is data: every field is read from its descriptor, and a getter fails the node
    // closed instead of running.
    const accessor = NODE_FIELDS.find((key) => readOwn(current, key).accessor);
    if (accessor !== undefined) {
      problems.push({ id, reason: `${accessor} is an accessor, not data` });
      stack.push({ leave: current });
      continue;
    }
    if (id === null)
      problems.push({ id, reason: "node has no id (a non-empty string or a finite number)" });
    else if (ids.has(id)) problems.push({ id, reason: `duplicate id ${describe(id)}` });
    else ids.add(id);

    const rank = readOwn(current, "rank").value;
    const combine = readOwn(current, "combine").value;
    const children = readOwn(current, "children").value ?? [];
    const rankOk = isNatural(rank);
    if (!rankOk)
      problems.push({ id, reason: `rank must be a natural number, got ${describe(rank)}` });
    else if (frame.parentRank !== null && rank >= frame.parentRank) {
      problems.push({
        id,
        reason: `rank ${rank} is not less than its parent's rank ${frame.parentRank}`,
      });
    }
    if (!Array.isArray(children) || types.isProxy(children)) {
      problems.push({ id, reason: "children must be an array" });
      stack.push({ leave: current });
      continue;
    }
    // Both caps apply BEFORE any child is expanded: `children.length` is read once and never
    // walked past a cap, so even a sparse `new Array(2 ** 32 - 1)` costs nothing.
    const width = children.length;
    const overWide = width > maxChildren;
    if (overWide)
      problems.push({ id, reason: `${width} children exceed the cap of ${maxChildren}` });
    if (width > 0 && !(typeof combine === "string" && combine.trim())) {
      problems.push({ id, reason: "a node with children must declare a combine step" });
    }
    stack.push({ leave: current });
    if (overWide) continue;
    if (count + pending + width > maxNodes) {
      problems.push({ id, reason: `the plan has more than ${maxNodes} nodes` });
      break;
    }
    pending += width;
    for (let i = width - 1; i >= 0; i--) {
      const child = readOwn(children, i);
      stack.push({
        node: child.value,
        accessor: child.accessor === true,
        parent: current,
        index: i,
        parentRank: rankOk ? rank : null,
      });
    }
  }
  return { ok: problems.length === 0, problems };
}

// ------------------------------------------------------------------------------ vocabulary

/** The frontier-weaver epistemic labels. Each value equals its key; labelClaim gives the tag. */
export const CLAIM_LABELS = Object.freeze({
  ESTABLISHED: "ESTABLISHED",
  CONTESTED: "CONTESTED",
  INFERENCE: "INFERENCE",
  NOVEL_HYPOTHESIS: "NOVEL_HYPOTHESIS",
  NEGATIVE_RESULT: "NEGATIVE_RESULT",
  UNVERIFIED: "UNVERIFIED",
});

/** One line per claim label. */
export const CLAIM_LABEL_MEANINGS = Object.freeze({
  ESTABLISHED: "strongly supported in its domain, with the proof, checker run or census named",
  CONTESTED: "credible sources, methods or interpretations conflict",
  INFERENCE: "a reasoned synthesis that is not itself directly demonstrated",
  NOVEL_HYPOTHESIS:
    "a candidate proposed in this cycle; novelty is provisional until prior art is searched",
  NEGATIVE_RESULT: "a completed test ruled out or weakened a candidate",
  UNVERIFIED: "a lead, quotation, result or status claim not yet checked",
});

/** Test statuses: a planned test is never reported as a measured one. */
export const TEST_STATUS = Object.freeze({
  DESIGNED: "DESIGNED",
  EXECUTED: "EXECUTED",
  BLOCKED: "BLOCKED",
});

/** One line per test status. */
export const TEST_STATUS_MEANINGS = Object.freeze({
  DESIGNED: "the test is specified but was not run, so its outcome is not a measurement",
  EXECUTED: "the test ran and its real result is recorded",
  BLOCKED: "the test could not run, and the blocker is named",
});

/**
 * The bracketed tag for a claim label, as reports print it: "NEGATIVE_RESULT" gives
 * "[NEGATIVE RESULT]". Only the CLAIM_LABELS keys are accepted, so no claim goes unlabelled.
 * @param {keyof typeof CLAIM_LABELS} kind
 * @returns {string}
 * @throws {RangeError} for anything else
 */
export function labelClaim(kind) {
  if (typeof kind !== "string" || !Object.hasOwn(CLAIM_LABELS, kind)) {
    throw new RangeError(
      `labelClaim: unknown label ${describe(kind)}; use one of ${Object.keys(CLAIM_LABELS).join(", ")}`,
    );
  }
  return `[${kind.replace(/_/g, " ")}]`;
}

// ------------------------------------------------------------------------------ completion

/** The verdicts of completionReport. Each value equals its key. */
export const COMPLETION_VERDICTS = Object.freeze({
  ALL_CRITERIA_MET: "ALL_CRITERIA_MET",
  PARTIAL: "PARTIAL",
  REFUTED: "REFUTED",
  NO_CRITERIA: "NO_CRITERIA",
});

const STATEMENT_WITNESS_CHARS = 200;

/** Evidence is a non-blank string or a non-empty list or object; flags and numbers are not. */
const hasEvidence = (evidence) => {
  if (typeof evidence === "string") return evidence.trim() !== "";
  if (Array.isArray(evidence)) return evidence.length > 0;
  if (evidence !== null && typeof evidence === "object") return Object.keys(evidence).length > 0;
  return false;
};

/**
 * When "100%" may be said. A checklist percentage measures coverage, not the truth of an open
 * claim.
 *
 * A criterion counts as passed only with `passed: true` AND evidence; `passed: false` counts
 * as failed; everything else is unchecked. The verdict is, in order: REFUTED when a verified
 * counterexample is given (the statement names it); NO_CRITERIA for an empty list (no claim
 * at all); ALL_CRITERIA_MET, stated as "100% of the agreed criteria passed", only when every
 * criterion passed with evidence AND the parent test ran and passed; otherwise PARTIAL, stated
 * with exact counts, never a rounded percentage.
 * @param {{criteria: {id: string, evidence?: unknown, passed?: boolean}[],
 *   parentTest?: {ran: boolean, passed?: boolean},
 *   counterexample?: {verified: boolean, witness: unknown}}} input
 * @returns {{total: number, withEvidence: number, passed: number, failed: number,
 *   unchecked: number, parentTestRan: boolean, parentTestPassed: boolean,
 *   verdict: keyof typeof COMPLETION_VERDICTS, statement: string}}
 * @throws {TypeError} when criteria is not an array, or a verified counterexample has no JSON
 *   witness to name
 */
export function completionReport(input) {
  const { criteria, parentTest, counterexample } = input ?? {};
  if (!Array.isArray(criteria)) throw new TypeError("completionReport: criteria must be an array");
  let withEvidence = 0;
  let passed = 0;
  let failed = 0;
  for (const criterion of criteria) {
    if (criterion === null || typeof criterion !== "object") continue;
    const evidenced = hasEvidence(criterion.evidence);
    if (evidenced) withEvidence++;
    if (criterion.passed === true && evidenced) passed++;
    else if (criterion.passed === false) failed++;
  }
  const total = criteria.length;
  const unchecked = total - passed - failed;
  const ran = parentTest !== null && typeof parentTest === "object" && parentTest.ran === true;
  const parentPassed = ran && parentTest.passed === true;
  const counts = {
    total,
    withEvidence,
    passed,
    failed,
    unchecked,
    parentTestRan: ran,
    parentTestPassed: parentPassed,
  };

  if (
    counterexample !== null &&
    typeof counterexample === "object" &&
    counterexample.verified === true
  ) {
    if (jsonProblem(counterexample.witness)) {
      throw new TypeError(
        "completionReport: a verified counterexample needs a JSON witness to name",
      );
    }
    // Only the start is written, so even a witness standing for huge text costs little.
    const { text, complete } = writeCanonical(counterexample.witness, STATEMENT_WITNESS_CHARS);
    const named = complete ? text : `${text}… (cut at ${STATEMENT_WITNESS_CHARS} characters)`;
    return {
      ...counts,
      verdict: "REFUTED",
      statement: `refuted by a verified counterexample: ${named}`,
    };
  }
  if (total === 0) {
    return {
      ...counts,
      verdict: "NO_CRITERIA",
      statement: "no criteria were agreed, so no completion claim is made",
    };
  }
  if (passed === total && parentPassed) {
    return {
      ...counts,
      verdict: "ALL_CRITERIA_MET",
      statement: "100% of the agreed criteria passed",
    };
  }
  let parent = "parent test not run";
  if (parentPassed) parent = "parent test passed";
  else if (ran && parentTest.passed === false) parent = "parent test failed";
  else if (ran) parent = "parent test result not recorded";
  return {
    ...counts,
    verdict: "PARTIAL",
    statement: `${passed} of ${total} criteria passed with evidence; ${failed} failed; ${unchecked} unchecked; ${parent}`,
  };
}
