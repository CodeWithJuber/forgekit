// Signed receipts for one GitHub Actions attempt: a port of src/attestation.py from the research
// kit "Exact guarantees for local agent workflows" 1.1.0 (MIT, (c) 2026 Juber Shaikh), with
// Ed25519 through node:crypto.
//
// A trusted collector reads one attempt and every jobs page, checks row identities, terminal
// states, known conclusions, counts and duplicates, then signs a versioned body: the scope
// (repository, workflow, run, attempt, full commit), the capture time, the page counts and the
// ordered job ids, names and conclusions. The verifier pins the collector's public key, takes
// the expected scope and the decision time from the operator (never from the receipt), reads
// the receipt once into a frozen snapshot, and answers {ok, reason}, plus on ok the exact body
// it verified. Only after ok may the CI attention runner emit its `seal` event, and only from
// that body; any refusal is DEFER (see ci_attention.js decideAttention).
//
// [INFERENCE] The canonical bytes match CPython's json.dumps(sort_keys=True, ensure_ascii=True,
// separators=(",", ":")) on every body this module accepts (golden test in
// test/certify_receipts.test.js), so a receipt signed by the kit's collector would verify here
// with the kit's key. The kit signatures themselves are not re-verified in this repo: the study
// public key is a .pem file, which the path guard here refuses.
//
// [ASSUMPTION] A trusted collector can still be mistaken, and a source that omits a row and
// understates its total cannot be detected by signatures alone.
//
// Layer: core. Imports only node: built-ins. No network: the caller fetches the rows.
import { Buffer } from "node:buffer";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  sign,
  verify,
} from "node:crypto";
import { types } from "node:util";

/** The versioned body schema; changing the body shape needs a new version. */
export const RECEIPT_SCHEMA = "ci-attention/github-attempt/v1";
/** GitHub's jobs page size the collector reads with (per_page=100). */
export const PAGE_SIZE = 100;
/** The default freshness window, in seconds. */
export const MAX_AGE_SECONDS = 900;
/** Terminal job conclusions the attention question knows; anything else is refused. */
export const KNOWN_CONCLUSIONS = Object.freeze([
  "success",
  "failure",
  "timed_out",
  "action_required",
  "cancelled",
  "skipped",
  "neutral",
]);

const KNOWN = new Set(KNOWN_CONCLUSIONS);
const BODY_KEYS = ["jobs", "observed_at", "page_counts", "schema", "scope", "total_count"];
const ROW_KEYS = ["conclusion", "id", "name"];
const SCOPE_KEYS = ["attempt", "head_sha", "repository", "run_id", "workflow"];
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** No usable evidence for this request. Its message is the refusal reason. */
export class ReceiptError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ReceiptError";
  }
}

/**
 * The scope a receipt is bound to, in the kit's wire form.
 * @typedef {{repository: string, workflow: string, run_id: number, attempt: number,
 *   head_sha: string}} ReceiptScope
 */
/**
 * @typedef {{schema: string, scope: ReceiptScope, observed_at: number, total_count: number,
 *   page_counts: number[], jobs: {id: number, name: string, conclusion: string}[]}} ReceiptBody
 * @typedef {{body: ReceiptBody, signature: string}} Receipt
 */

/** @param {unknown} test @param {string} message @returns {asserts test} */
function need(test, message) {
  if (!test) throw new ReceiptError(message);
}

/** A positive safe integer, never a boolean (Python's `type(n) is int and n > 0`). */
const positive = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) > 0;

/** A plain object (not an array, not null). */
const isRecord = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** True when `x` has exactly the sorted `keys` as own enumerable keys. */
const hasExactly = (x, keys) => {
  const own = Object.keys(x).sort();
  return own.length === keys.length && own.every((k, i) => k === keys[i]);
};

/**
 * One pass over a value's own data properties into a fresh, deep-frozen copy of plain JSON
 * data, so whatever reads the copy later sees exactly what was checked. Reading property
 * descriptors runs no getter. Refused: an accessor property, a proxy, a symbol or
 * non-enumerable key, an object that is not plain, an array hole or extra array property, a
 * non-finite number (any non-integer with `integersOnly`), nesting past 64 levels, and a
 * cycle. A node shared in memory is copied once and stays shared in the copy, so the cost is
 * the input's size, not the size of the tree it stands for.
 * @param {unknown} value
 * @param {{what?: string, integersOnly?: boolean}} [options]  `what` names the refusal
 * @returns {any}
 * @throws {ReceiptError} "Malformed <what>"
 */
export function dataSnapshot(value, { what = "data", integersOnly = false } = {}) {
  const fail = `Malformed ${what}`;
  /** Finished nodes: the copy and its height (levels below it), so a node met again at a
   * deeper place is still held to the nesting cap there. @type {Map<object, {copy: any, height: number}>} */
  const done = new Map();
  /** Nodes being copied: meeting one again is a cycle. @type {Set<object>} */
  const open = new Set();
  /** @returns {[any, number]} the copy and its height */
  const copy = (v, depth) => {
    need(depth < 64, fail);
    if (v === null || typeof v === "boolean" || typeof v === "string") return [v, 0];
    if (typeof v === "number") {
      need(integersOnly ? Number.isSafeInteger(v) : Number.isFinite(v), fail);
      return [v, 0];
    }
    need(typeof v === "object" && !types.isProxy(v), fail);
    const seen = done.get(v);
    if (seen) {
      need(depth + seen.height < 64, fail);
      return [seen.copy, seen.height];
    }
    need(!open.has(v), fail);
    open.add(v);
    let height = 0;
    const child = (item) => {
      const [c, h] = copy(item, depth + 1);
      if (h + 1 > height) height = h + 1;
      return c;
    };
    const keys = Reflect.ownKeys(v);
    let out;
    if (Array.isArray(v)) {
      need(Object.getPrototypeOf(v) === Array.prototype && keys.length === v.length + 1, fail);
      const items = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        need(d !== undefined && "value" in d && d.enumerable === true, fail);
        items.push(child(d.value));
      }
      out = Object.freeze(items);
    } else {
      const proto = Object.getPrototypeOf(v);
      need(proto === Object.prototype || proto === null, fail);
      const fields = {};
      for (const key of keys) {
        need(typeof key === "string", fail);
        const d = Object.getOwnPropertyDescriptor(v, key);
        need(d !== undefined && "value" in d && d.enumerable === true, fail);
        // defineProperty keeps a "__proto__" key as plain data.
        Object.defineProperty(fields, key, {
          value: child(d.value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      out = Object.freeze(fields);
    }
    open.delete(v);
    done.set(v, { copy: out, height });
    return [out, height];
  };
  return copy(value, 0)[0];
}

/**
 * Validates a scope and returns it normalised: the five wire keys, repository lower-cased
 * (GitHub names compare case-insensitively). Port of attestation.Scope.
 * @param {unknown} scope
 * @returns {ReceiptScope}
 * @throws {ReceiptError}
 */
export function normalizeScope(scope) {
  need(isRecord(scope) && hasExactly(scope, SCOPE_KEYS), "Malformed receipt");
  const { repository, workflow, run_id, attempt, head_sha } = /** @type {any} */ (scope);
  need(
    typeof repository === "string" &&
      REPOSITORY.test(repository) &&
      repository.split("/")[1] !== "." &&
      repository.split("/")[1] !== "..",
    "Invalid repository",
  );
  need(typeof workflow === "string" && WORKFLOW.test(workflow), "Invalid workflow");
  need(positive(run_id) && positive(attempt), "Invalid run or attempt");
  need(typeof head_sha === "string" && FULL_SHA.test(head_sha), "Expected a full Git commit SHA");
  return { repository: repository.toLowerCase(), workflow, run_id, attempt, head_sha };
}

/** Compares strings by Unicode code point, as Python sorts str keys. */
function byCodePoint(a, b) {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d =
      /** @type {number} */ (x[i].codePointAt(0)) - /** @type {number} */ (y[i].codePointAt(0));
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** JSON string text with every character outside printable ASCII escaped, as ensure_ascii. */
const asciiString = (s) =>
  JSON.stringify(s).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

function writeCanonical(value, depth) {
  need(depth < 64, "Malformed receipt");
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    // Integers only: CPython and V8 write them alike, and no receipt field is fractional.
    need(Number.isSafeInteger(value), "Malformed receipt");
    return String(value);
  }
  if (typeof value === "string") return asciiString(value);
  need(typeof value === "object", "Malformed receipt");
  if (Array.isArray(value)) return `[${value.map((v) => writeCanonical(v, depth + 1)).join(",")}]`;
  const proto = Object.getPrototypeOf(value);
  need(proto === Object.prototype || proto === null, "Malformed receipt");
  const keys = Object.keys(value).sort(byCodePoint);
  return `{${keys.map((k) => `${asciiString(k)}:${writeCanonical(value[k], depth + 1)}`).join(",")}}`;
}

/**
 * The exact bytes that are signed: sorted keys, no whitespace, ASCII only, integers only. The
 * body is read once, through dataSnapshot, so data properties only: no getter or proxy.
 * @param {unknown} body
 * @returns {Buffer}
 * @throws {ReceiptError} "Malformed receipt" for anything that is not integer-only JSON data
 */
export function canonicalReceiptBytes(body) {
  const data = dataSnapshot(body, { what: "receipt", integersOnly: true });
  return Buffer.from(writeCanonical(data, 0), "ascii");
}

/**
 * Port of attestation.validate_body: the body's fields, scope, counts, pagination and rows.
 * @param {unknown} body
 * @param {ReceiptScope} expected  already normalised
 */
function validateBody(body, expected) {
  need(isRecord(body) && hasExactly(body, BODY_KEYS), "Unexpected receipt fields");
  const b = /** @type {any} */ (body);
  const scope = normalizeScope(b.scope);
  need(
    b.schema === RECEIPT_SCHEMA && SCOPE_KEYS.every((k) => scope[k] === expected[k]),
    "Receipt scope differs from request",
  );
  need(positive(b.observed_at), "Invalid observation time");
  const { total_count: count, jobs: rows, page_counts: pages } = b;
  need(
    positive(count) && Array.isArray(rows) && rows.length === count,
    "Missing jobs or count mismatch",
  );
  need(
    Array.isArray(pages) &&
      pages.length === Math.ceil(count / PAGE_SIZE) &&
      pages.every((n, i) => positive(n) && n === Math.min(PAGE_SIZE, count - PAGE_SIZE * i)),
    "Incomplete pagination",
  );
  let previous = 0;
  for (const job of rows) {
    need(
      isRecord(job) && hasExactly(job, ROW_KEYS) && positive(job.id) && job.id > previous,
      "Unordered, duplicated or invalid job ID",
    );
    need(
      typeof job.name === "string" && job.name.length > 0 && KNOWN.has(job.conclusion),
      "Invalid name or unsupported conclusion",
    );
    previous = job.id;
  }
}

/** @param {unknown} key @returns {KeyObject} */
function collectorKey(key) {
  try {
    const k = key instanceof KeyObject ? key : createPrivateKey(/** @type {string} */ (key));
    need(
      k.type === "private" && k.asymmetricKeyType === "ed25519",
      "Expected an Ed25519 collector key",
    );
    return k;
  } catch (err) {
    if (err instanceof ReceiptError) throw err;
    throw new ReceiptError("Expected an Ed25519 collector key");
  }
}

/**
 * The trusted collector's half: checks one attempt's rows and signs its receipt. Port of
 * attestation.collect after the HTTP reads, which the caller does. Throws on any problem, so a
 * bad attempt yields no receipt at all (the kit's "collector error with no receipt").
 *
 * @param {{scope: ReceiptScope, capturedAt: number, pages: number[], jobs: object[],
 *   totalCount?: number, meta?: object}} attempt
 *   - scope: the operator's expected scope; repository may use any case.
 *   - capturedAt: the capture time, whole seconds since the Unix epoch.
 *   - pages: the number of rows each jobs page returned, in read order.
 *   - jobs: GitHub API job rows in read order, each with id, name, conclusion, status, run_id,
 *     run_attempt and head_sha.
 *   - totalCount: the API's total_count. Pass it: without it a short read cannot be told from
 *     a complete one, and the row count stands in for it.
 *   - meta: the attempt object (GET …/runs/{id}/attempts/{n}); when given it must match the
 *     scope and be completed with a known conclusion.
 * @param {KeyObject | string} privateKey  the collector's Ed25519 private key (KeyObject or PEM)
 * @returns {Receipt}
 * @throws {ReceiptError}
 */
export function signReceipt(attempt, privateKey) {
  const key = collectorKey(privateKey);
  need(isRecord(attempt), "Malformed receipt");
  const { scope: raw, capturedAt, pages, jobs, meta } = attempt;
  const scope = normalizeScope(raw);
  if (meta !== undefined) {
    const m = /** @type {any} */ (meta);
    need(
      isRecord(m) &&
        isRecord(m.repository) &&
        typeof m.repository.full_name === "string" &&
        m.repository.full_name.toLowerCase() === scope.repository &&
        m.path === scope.workflow &&
        m.id === scope.run_id &&
        m.run_attempt === scope.attempt &&
        m.head_sha === scope.head_sha,
      "GitHub attempt differs from requested scope",
    );
    need(
      m.status === "completed" && KNOWN.has(m.conclusion),
      "Run attempt has no supported terminal conclusion",
    );
  }
  need(Array.isArray(jobs), "Incomplete job page");
  const total = attempt.totalCount ?? jobs.length;
  need(positive(total), "Attempt returned zero jobs or an invalid count");
  need(
    jobs.length === total &&
      Array.isArray(pages) &&
      pages.length === Math.ceil(total / PAGE_SIZE) &&
      pages.every((n, i) => n === Math.min(PAGE_SIZE, total - PAGE_SIZE * i)),
    "Incomplete job page",
  );
  const rows = [];
  for (const row of jobs) {
    need(
      isRecord(row) &&
        positive(row.run_id) &&
        row.run_id === scope.run_id &&
        positive(row.run_attempt) &&
        row.run_attempt === scope.attempt &&
        row.head_sha === scope.head_sha,
      "Job belongs to a different attempt or commit",
    );
    need(row.status === "completed", "Nonterminal job in attempt");
    rows.push({ id: row.id, name: row.name, conclusion: row.conclusion });
  }
  need(positive(capturedAt), "Invalid observation time");
  // Sorted by id; a non-numeric id sorts anywhere and is refused by validateBody below.
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  /** @type {ReceiptBody} */
  const body = {
    schema: RECEIPT_SCHEMA,
    scope,
    observed_at: capturedAt,
    total_count: total,
    page_counts: [...pages],
    jobs: rows,
  };
  validateBody(body, scope);
  const signature = sign(null, canonicalReceiptBytes(body), key).toString("base64");
  return { body, signature };
}

/** The decision time in whole seconds, as int(clock()). */
function decisionTime(now) {
  need(
    typeof now === "number" && Number.isFinite(now) && now >= 0,
    "A decision time (now, in seconds) is required",
  );
  return Math.floor(now);
}

/**
 * Scope and freshness for a body that is already a snapshot. Throws ReceiptError.
 * @param {any} body
 * @param {{expectedScope?: unknown, now?: any, maxAgeSeconds?: any}} options
 */
function checkBody(body, { expectedScope, now, maxAgeSeconds = MAX_AGE_SECONDS }) {
  const expected = normalizeScope(expectedScope);
  const at = decisionTime(now);
  need(Number.isSafeInteger(maxAgeSeconds) && maxAgeSeconds >= 0, "Invalid maximum age");
  validateBody(body, expected);
  const age = at - body.observed_at;
  need(age >= 0 && age <= maxAgeSeconds, "Stale or future-dated receipt");
}

/** @param {unknown} err */
const refusal = (err) => ({
  ok: /** @type {const} */ (false),
  reason: err instanceof ReceiptError ? err.message : "Malformed receipt",
});

/**
 * HISTORICAL REPLAY ONLY: NO SIGNATURE CHECK; NEVER USE FOR LIVE ANSWERS. Checks a receipt
 * body's structure, scope and freshness exactly as verifyReceipt does after the signature,
 * for bodies whose signatures were checked elsewhere (or, as with the kit's archived
 * receipts, cannot be re-checked here). Anyone can write a body that passes it.
 * @param {unknown} body
 * @param {{expectedScope?: unknown, now?: number, maxAgeSeconds?: number}} options
 * @returns {{ok: true, reason: "unsigned body checked", body: ReceiptBody} |
 *   {ok: false, reason: string}}
 */
export function checkUnsignedBodyForReplay(body, options) {
  try {
    const { expectedScope, now, maxAgeSeconds } = options ?? {};
    const data = dataSnapshot(body, { what: "receipt", integersOnly: true });
    checkBody(data, { expectedScope, now, maxAgeSeconds });
    return { ok: true, reason: "unsigned body checked", body: data };
  } catch (err) {
    return refusal(err);
  }
}

/** @param {unknown} key @returns {KeyObject | null} */
function pinnedKey(key) {
  try {
    if (key instanceof KeyObject)
      return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : null;
    // PEM text must be a public key: a private PEM would silently yield its public half.
    if (typeof key !== "string" || !key.trimStart().startsWith("-----BEGIN PUBLIC KEY-----"))
      return null;
    const k = createPublicKey(key);
    return k.asymmetricKeyType === "ed25519" ? k : null;
  } catch {
    return null;
  }
}

/**
 * The verifier: releases the seal only for a receipt signed by the pinned key, bound to the
 * expected scope, structurally complete and at most `maxAgeSeconds` old at `now`. Port of
 * attestation.verified_word. Never throws.
 *
 * The receipt is read ONCE, into a frozen snapshot of its data properties (dataSnapshot); the
 * signature, the checks and the returned `body` all use that snapshot, so a getter or proxy
 * cannot show the verifier one body and the caller another. Use only the returned body.
 * @param {unknown} receipt  {body, signature} with a base64 detached signature
 * @param {{publicKey?: unknown, expectedScope?: unknown, now?: number,
 *   maxAgeSeconds?: number}} options  every field is checked at run time; a bad one refuses
 *   - publicKey: the operator-pinned Ed25519 public key (KeyObject or public PEM text).
 *   - expectedScope: from the operator, independent of the receipt.
 *   - now: the decision time in seconds since the epoch; there is no hidden clock.
 * @returns {{ok: true, reason: "verified", body: ReceiptBody, signature: string} |
 *   {ok: false, reason: string}}  on ok, the exact frozen snapshot that was verified
 */
export function verifyReceipt(receipt, options) {
  const { publicKey, expectedScope, now, maxAgeSeconds } = options ?? /** @type {any} */ ({});
  const key = pinnedKey(publicKey);
  if (!key) return { ok: false, reason: "An operator-pinned Ed25519 public key is required" };
  let snapshot;
  try {
    snapshot = dataSnapshot(receipt, { what: "receipt", integersOnly: true });
  } catch (err) {
    return refusal(err);
  }
  if (!isRecord(snapshot) || !hasExactly(snapshot, ["body", "signature"]))
    return { ok: false, reason: "Receipt and detached signature required" };
  const { body, signature } = snapshot;
  if (typeof signature !== "string" || !BASE64.test(signature))
    return { ok: false, reason: "Malformed receipt" };
  try {
    if (!verify(null, canonicalReceiptBytes(body), key, Buffer.from(signature, "base64")))
      return { ok: false, reason: "Signature does not verify with the pinned key" };
    checkBody(body, { expectedScope, now, maxAgeSeconds });
  } catch (err) {
    return refusal(err);
  }
  return { ok: true, reason: "verified", body, signature };
}

/**
 * A fresh Ed25519 key pair as PEM text (SPKI public, PKCS#8 private). The caller writes the
 * private half where only the collector can read it (mode 0600) and pins the public half in
 * the verifier's configuration.
 * @returns {{publicKey: string, privateKey: string}}
 */
export function generateReceiptKeyPair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}
