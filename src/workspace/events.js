// Workspace event schema v1 (FR-001): the one shape every agent driver, the session store, the
// status rules and the dashboard share. Pure: no clock, no I/O.
//
// Every stored event is `{v: 1, session, seq, at, kind, ...fields}`. A driver builds a DRAFT
// (`makeEvent`, `rawEvent`, `fromDriverEvent`): the same object without `session`, `seq` and
// `at`, which the store assigns (src/workspace/store.js). `validateEvent` is the gate: an
// unknown kind, an unknown field (top level, in a tool-content item or in a plan entry) or a
// field of the wrong type is refused; nothing is coerced.
//
// Caps are hand-set and exported. `makeEvent` cuts an over-long string to its cap (ending in
// "…") and replaces an oversized or over-deep tool `input` with a `{truncated}` marker;
// `validateEvent` refuses anything over a cap, so a stored event is always within them. A cut
// would otherwise keep the front half of a secret that straddles the cap, which the redaction
// grammar may no longer recognise, so a string that must be cut is redacted first.

import { createHash } from "node:crypto";
import { canonicalize } from "../ledger.js";
import { redactSecrets } from "../secrets.js";
import { STATUSES } from "./status.js";

export const EVENT_VERSION = 1;

/**
 * @typedef {"session.started"|"message.delta"|"message"|"thought"|"tool.call"|"tool.update"|
 *   "plan"|"permission.request"|"permission.resolved"|"usage"|"status"|"verify"|"error"|
 *   "session.ended"|"raw"} EventKind
 */
/** @type {readonly EventKind[]} */
export const EVENT_KINDS = Object.freeze([
  "session.started",
  "message.delta",
  "message",
  "thought",
  "tool.call",
  "tool.update",
  "plan",
  "permission.request",
  "permission.resolved",
  "usage",
  "status",
  "verify",
  "error",
  "session.ended",
  "raw",
]);

// Caps in UTF-16 code units unless the name says BYTES. Hand-set: large enough for real
// content, small enough that one event line stays a few MiB at worst (CONTENT_MAX items of
// OUTPUT_MAX each) and a session log stays readable in one pass.
export const ID_MAX = 256; // call, request and vendor-session ids
export const NAME_MAX = 256; // agent, model, tool, branch, version, risk, error code, source
export const LINE_MAX = 2000; // one-line prose: titles, reasons, plan steps
export const PATH_MAX = 4096; // a filesystem path (Linux PATH_MAX)
export const TEXT_MAX = 65536; // a message, a thought, a text block, an error, a verify summary
export const OUTPUT_MAX = 131072; // one diff patch or one terminal output
export const RAW_MAX = 4096; // one vendor line nobody understood
export const INPUT_MAX_BYTES = 65536; // a tool input, serialized as JSON
export const INPUT_MAX_DEPTH = 16; // nesting of a tool input (the input object itself is 1)
export const INPUT_PREVIEW_MAX = 2000; // the preview kept when an input is too large
export const CONTENT_MAX = 32; // items in one tool.update
export const PLAN_MAX = 200; // entries in one plan

/** A session id: a lowercase UUID (crypto.randomUUID), so it can never spell a path. */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An environment variable NAME (never a value): `keyVar` of an api-key login. */
export const KEY_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export const MODES = Object.freeze(["plan", "ask", "accept-edits"]);
export const LOGIN_MODES = Object.freeze(["subscription", "api-key"]);
export const DECISIONS = Object.freeze(["allow_once", "allow_session", "deny"]);
export const VERDICTS = Object.freeze(["PASS", "FAIL", "INCOMPLETE", "NOT_CONFIGURED"]);
export const END_REASONS = Object.freeze(["completed", "cancelled", "failed", "budget", "crashed"]);

/**
 * @typedef {{type: "text", text: string}|{type: "diff", path: string, patch: string}|
 *   {type: "terminal", output: string}} ToolContent
 * @typedef {{text: string, status: "pending"|"in_progress"|"done"}} PlanEntry
 * @typedef {{truncated: "size"|"depth"|"type", bytes?: number, preview?: string}} TruncatedInput
 *   what `makeEvent` stores instead of a tool input over INPUT_MAX_BYTES or INPUT_MAX_DEPTH
 *   (or one that is not JSON data)
 */
/**
 * Event bodies by kind. A field typed `?: X|null` may be absent; absent and null mean the same.
 * @typedef {{kind: "session.started", agent: string, model?: string|null,
 *   mode: "plan"|"ask"|"accept-edits", cwd: string, worktree?: string|null,
 *   branch?: string|null, loginMode: "subscription"|"api-key", keyVar?: string,
 *   vendorSession?: string|null, cliVersion?: string|null}} SessionStartedBody
 *   `keyVar` only with loginMode "api-key", and only the variable's NAME.
 * @typedef {{kind: "message.delta", role: "assistant", text: string}} MessageDeltaBody
 * @typedef {{kind: "message", role: "user"|"assistant", text: string}} MessageBody
 * @typedef {{kind: "thought", text: string}} ThoughtBody
 * @typedef {{kind: "tool.call", toolCallId: string, tool: string,
 *   input: Record<string, unknown>, title?: string}} ToolCallBody
 * @typedef {{kind: "tool.update", toolCallId: string, status: "running"|"done"|"failed",
 *   content?: ToolContent[]}} ToolUpdateBody
 * @typedef {{kind: "plan", entries: PlanEntry[], hash?: string, needsApproval?: boolean}} PlanBody
 *   A plan with `needsApproval: true` must carry a `hash`; a `permission.resolved` whose
 *   `requestId` is that hash answers it.
 * @typedef {{kind: "permission.request", requestId: string, toolCallId?: string, tool: string,
 *   input: Record<string, unknown>, argsHash: string, risk?: string|null,
 *   minimum?: string|null, expiresAt: string}} PermissionRequestBody
 *   `argsHash` is canonicalArgsHash(tool, input) of the input as the agent sent it. The store
 *   redacts (and may cap) `input` AFTER the broker computed the hash, so the stored input may
 *   not re-hash to `argsHash`: the broker keeps the unredacted input in memory and binds an
 *   answer by `requestId` + `argsHash`, never by re-hashing what the log holds.
 * @typedef {{kind: "permission.resolved", requestId: string,
 *   decision: "allow_once"|"allow_session"|"deny", reason?: string,
 *   by: "person"|"policy"|"timeout"}} PermissionResolvedBody
 * @typedef {{kind: "usage", inputTokens?: number, outputTokens?: number,
 *   cacheReadTokens?: number, costUsd?: number|null}} UsageBody
 *   An increment: summarize() adds usage events up.
 * @typedef {{kind: "status", status: import("./status.js").Status, reason?: string}} StatusBody
 * @typedef {{kind: "verify", verdict: "PASS"|"FAIL"|"INCOMPLETE"|"NOT_CONFIGURED",
 *   summary: string}} VerifyBody
 * @typedef {{kind: "error", message: string, code?: string}} ErrorBody
 * @typedef {{kind: "session.ended",
 *   reason: "completed"|"cancelled"|"failed"|"budget"|"crashed", exitCode?: number|null,
 *   vendorSession?: string|null}} SessionEndedBody
 * @typedef {{kind: "raw", source: string, text: string}} RawBody
 * @typedef {SessionStartedBody|MessageDeltaBody|MessageBody|ThoughtBody|ToolCallBody|
 *   ToolUpdateBody|PlanBody|PermissionRequestBody|PermissionResolvedBody|UsageBody|StatusBody|
 *   VerifyBody|ErrorBody|SessionEndedBody|RawBody} EventBody
 * @typedef {{v: 1} & EventBody} EventDraft what drivers build; the store completes it
 * @typedef {{v: 1, session: string, seq: number, at: string} & EventBody} WorkspaceEvent
 *   a stored event: `seq` starts at 1 and grows by one per session; `at` is ISO 8601 UTC
 * @typedef {{ok: boolean, error?: string}} Validation `{ok: true}`, or `{ok: false, error}`
 */

/**
 * @typedef {{t: "str", max: number, min?: number, re?: RegExp}|
 *   {t: "enum", values: readonly unknown[]}|{t: "num"}|{t: "int"}|{t: "bool"}|{t: "iso"}|
 *   {t: "input"}|{t: "content"}|{t: "entries"}} RuleShape
 * @typedef {RuleShape & {optional?: boolean, nullable?: boolean}} Rule
 */

const OPT = { optional: true };
const NUL = { optional: true, nullable: true };
/** @returns {Rule} */
const str = (max, o = {}) => ({ t: "str", max, ...o });
/** @returns {Rule} */
const id = (o = {}) => str(ID_MAX, { min: 1, ...o });
/** @returns {Rule} */
const oneOf = (values, o = {}) => ({ t: "enum", values, ...o });
/** @returns {Rule} */
const count = (o = {}) => ({ t: "num", ...o });

/** @type {Record<string, Record<string, Rule>>} */
const FIELDS = {
  "session.started": {
    agent: str(NAME_MAX, { min: 1 }),
    model: str(NAME_MAX, NUL),
    mode: oneOf(MODES),
    cwd: str(PATH_MAX, { min: 1 }),
    worktree: str(PATH_MAX, NUL),
    branch: str(NAME_MAX, NUL),
    loginMode: oneOf(LOGIN_MODES),
    keyVar: str(NAME_MAX, { ...OPT, re: KEY_VAR_RE }),
    vendorSession: str(ID_MAX, NUL),
    cliVersion: str(NAME_MAX, NUL),
  },
  "message.delta": { role: oneOf(["assistant"]), text: str(TEXT_MAX) },
  message: { role: oneOf(["user", "assistant"]), text: str(TEXT_MAX) },
  thought: { text: str(TEXT_MAX) },
  "tool.call": {
    toolCallId: id(),
    tool: str(NAME_MAX, { min: 1 }),
    input: { t: "input" },
    title: str(LINE_MAX, OPT),
  },
  "tool.update": {
    toolCallId: id(),
    status: oneOf(["running", "done", "failed"]),
    content: { t: "content", ...OPT },
  },
  plan: { entries: { t: "entries" }, hash: id(OPT), needsApproval: { t: "bool", ...OPT } },
  "permission.request": {
    requestId: id(),
    toolCallId: id(OPT),
    tool: str(NAME_MAX, { min: 1 }),
    input: { t: "input" },
    argsHash: str(64, { re: HEX64_RE }),
    risk: str(NAME_MAX, NUL),
    minimum: str(NAME_MAX, NUL),
    expiresAt: { t: "iso" },
  },
  "permission.resolved": {
    requestId: id(),
    decision: oneOf(DECISIONS),
    reason: str(LINE_MAX, OPT),
    by: oneOf(["person", "policy", "timeout"]),
  },
  usage: {
    inputTokens: count(OPT),
    outputTokens: count(OPT),
    cacheReadTokens: count(OPT),
    costUsd: count(NUL),
  },
  status: { status: oneOf(STATUSES), reason: str(LINE_MAX, OPT) },
  verify: { verdict: oneOf(VERDICTS), summary: str(TEXT_MAX) },
  error: { message: str(TEXT_MAX), code: str(NAME_MAX, OPT) },
  "session.ended": {
    reason: oneOf(END_REASONS),
    exitCode: { t: "int", ...NUL },
    vendorSession: str(ID_MAX, NUL),
  },
  raw: { source: str(NAME_MAX, { min: 1 }), text: str(RAW_MAX) },
};

/** @type {Record<string, Record<string, Rule>>} */
const CONTENT_ITEMS = {
  text: { text: str(TEXT_MAX) },
  diff: { path: str(PATH_MAX, { min: 1 }), patch: str(OUTPUT_MAX) },
  terminal: { output: str(OUTPUT_MAX) },
};
/** @type {Record<string, Rule>} */
const PLAN_ENTRY = { text: str(LINE_MAX), status: oneOf(["pending", "in_progress", "done"]) };

const COMMON = new Set(["v", "session", "seq", "at", "kind"]);
const CONTENT_KEYS = new Set(["type"]);
const NO_KEYS = new Set();

/** A plain object: `{}` or `Object.create(null)`, never an array, class instance or Date. */
function isPlain(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const isIso = (v) => typeof v === "string" && ISO_RE.test(v) && Number.isFinite(Date.parse(v));

/** Why `v` is not JSON data within the depth cap, or null. `depth` counts containers. */
function jsonShapeError(v, depth) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? null : "holds a non-finite number";
  if (typeof v !== "object") return `holds a ${typeof v}`;
  if (depth > INPUT_MAX_DEPTH) return `is nested deeper than ${INPUT_MAX_DEPTH}`;
  const items = Array.isArray(v) ? v : isPlain(v) ? Object.values(v) : null;
  if (!items) return "holds an object that is not plain data";
  for (const x of items) {
    const err = jsonShapeError(x, depth + 1);
    if (err) return err;
  }
  return null;
}

function inputError(v) {
  if (!isPlain(v)) return "must be an object";
  const err = jsonShapeError(v, 1);
  if (err) return err;
  return Buffer.byteLength(JSON.stringify(v)) > INPUT_MAX_BYTES
    ? `is larger than ${INPUT_MAX_BYTES} bytes`
    : null;
}

function listError(v, max, itemError) {
  if (!Array.isArray(v)) return "must be an array";
  if (v.length > max) return `has more than ${max} items`;
  for (const [i, item] of v.entries()) {
    const err = itemError(item);
    if (err) return `[${i}] ${err}`;
  }
  return null;
}

function contentItemError(item) {
  if (!isPlain(item)) return "must be an object";
  if (!Object.hasOwn(CONTENT_ITEMS, item.type)) return "type must be text, diff or terminal";
  return fieldsError(item, CONTENT_ITEMS[item.type], CONTENT_KEYS);
}

/** @param {Rule} rule */
function valueError(rule, v) {
  if (v === undefined) return rule.optional ? null : "is required";
  if (v === null) return rule.nullable ? null : "must not be null";
  switch (rule.t) {
    case "str":
      if (typeof v !== "string") return "must be a string";
      if (v.length > rule.max) return `is longer than ${rule.max}`;
      if (v.length < (rule.min ?? 0)) return "must not be empty";
      return rule.re && !rule.re.test(v) ? "has the wrong format" : null;
    case "enum":
      return rule.values.includes(v) ? null : `must be one of ${rule.values.join(", ")}`;
    case "num":
      return typeof v === "number" && Number.isFinite(v) && v >= 0
        ? null
        : "must be a non-negative number";
    case "int":
      return Number.isSafeInteger(v) ? null : "must be an integer";
    case "bool":
      return typeof v === "boolean" ? null : "must be a boolean";
    case "iso":
      return isIso(v) ? null : "must be an ISO 8601 UTC time";
    case "input":
      return inputError(v);
    case "content":
      return listError(v, CONTENT_MAX, contentItemError);
    case "entries":
      return listError(v, PLAN_MAX, (e) =>
        isPlain(e) ? fieldsError(e, PLAN_ENTRY, NO_KEYS) : "must be an object",
      );
  }
  return "has no rule";
}

/** The first problem with `obj` against `rules` (keys in `allowed` pass unchecked), or null. */
function fieldsError(obj, rules, allowed) {
  for (const key of Object.keys(obj))
    if (obj[key] !== undefined && !allowed.has(key) && !Object.hasOwn(rules, key))
      return `unknown field ${key}`;
  for (const [key, rule] of Object.entries(rules)) {
    const err = valueError(rule, obj[key]);
    if (err) return `${key} ${err}`;
  }
  return null;
}

/** Rules that span two fields. */
function crossFieldError(ev) {
  if (ev.kind === "session.started" && ev.keyVar !== undefined && ev.loginMode !== "api-key")
    return "keyVar is only for loginMode api-key";
  if (ev.kind === "plan" && ev.needsApproval === true && ev.hash === undefined)
    return "a plan that needs approval must carry a hash";
  return null;
}

/**
 * Check one event against schema v1. Error messages name fields, never echo values.
 * @param {unknown} ev
 * @param {{draft?: boolean}} [opts] `draft: true` checks a draft: `session`, `seq` and `at`
 *   must then be absent (the store assigns them)
 * @returns {Validation}
 */
export function validateEvent(ev, { draft = false } = {}) {
  const bad = (error) => ({ ok: false, error });
  if (!isPlain(ev)) return bad("an event must be an object");
  const e = /** @type {Record<string, any>} */ (ev);
  if (e.v !== EVENT_VERSION) return bad(`v must be ${EVENT_VERSION}`);
  if (typeof e.kind !== "string" || !Object.hasOwn(FIELDS, e.kind)) return bad("unknown kind");
  if (draft) {
    for (const key of ["session", "seq", "at"])
      if (e[key] !== undefined) return bad(`a draft must not carry ${key}`);
  } else {
    if (typeof e.session !== "string" || !SESSION_ID_RE.test(e.session))
      return bad("session must be a session id");
    if (!Number.isSafeInteger(e.seq) || e.seq < 1) return bad("seq must be an integer >= 1");
    if (!isIso(e.at)) return bad("at must be an ISO 8601 UTC time");
  }
  const err = fieldsError(e, FIELDS[e.kind], COMMON) ?? crossFieldError(e);
  return err ? bad(`${e.kind}: ${err}`) : { ok: true };
}

/** `s` within `max`: unchanged when it fits, else redacted first and cut, ending in "…". */
function capText(s, max) {
  if (s.length <= max) return s;
  const clean = redactSecrets(s);
  if (clean.length <= max) return clean;
  let end = max - 1;
  const c = clean.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1; // never split a surrogate pair
  return `${clean.slice(0, end)}…`;
}

// Every JSON value but the outermost costs at least two bytes ("0," or "[]"), so an input with
// more values than this cannot serialize within INPUT_MAX_BYTES.
const INPUT_MAX_VALUES = INPUT_MAX_BYTES / 2;

/**
 * "depth" or "size" when `v` cannot fit the input caps, found by a walk that visits at most
 * INPUT_MAX_VALUES values, else null. Bounding the walk (not the object) is what keeps a cycle
 * or a subtree shared many times over from making this, or the JSON.stringify after it, explode.
 */
function inputLimit(v) {
  let left = INPUT_MAX_VALUES + 1;
  const walk = (x, depth) => {
    if (--left < 0) return "size";
    if (x === null || typeof x !== "object") return null;
    if (depth > INPUT_MAX_DEPTH) return "depth";
    for (const y of Array.isArray(x) ? x : Object.values(x)) {
      const limit = walk(y, depth + 1);
      if (limit) return limit;
    }
    return null;
  };
  return walk(v, 1);
}

/**
 * A tool input as plain JSON data within the caps, or a TruncatedInput marker (`bytes` and
 * `preview` only when the input was small enough in values to serialize).
 */
function boundInput(v) {
  if (!isPlain(v)) return v; // left for validateEvent to refuse
  try {
    const limit = inputLimit(v);
    if (limit) return { truncated: limit };
    const json = JSON.stringify(v);
    const bytes = Buffer.byteLength(json);
    if (bytes > INPUT_MAX_BYTES)
      return { truncated: "size", bytes, preview: capText(json, INPUT_PREVIEW_MAX) };
    const data = JSON.parse(json); // drops undefined, turns Dates into strings
    return isPlain(data) ? data : { truncated: "type" };
  } catch {
    return { truncated: "type" }; // a BigInt, a cycle or a throwing getter
  }
}

/** @param {Rule} rule */
function capValue(rule, v) {
  if (rule.t === "str") return typeof v === "string" ? capText(v, rule.max) : v;
  if (rule.t === "input") return boundInput(v);
  if (rule.t === "entries")
    return Array.isArray(v)
      ? v.slice(0, PLAN_MAX).map((e) => (isPlain(e) ? capFields(e, PLAN_ENTRY) : e))
      : v;
  if (rule.t === "content" && Array.isArray(v)) {
    const kept =
      v.length > CONTENT_MAX
        ? [
            ...v.slice(0, CONTENT_MAX - 1),
            { type: "text", text: `… ${v.length - CONTENT_MAX + 1} more items not kept` },
          ]
        : v;
    return kept.map((item) =>
      isPlain(item) && Object.hasOwn(CONTENT_ITEMS, item.type)
        ? capFields(item, CONTENT_ITEMS[item.type])
        : item,
    );
  }
  return v;
}

/** A copy of `obj` with every field that has a rule capped; other fields kept as they are. */
function capFields(obj, rules) {
  return Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [k, Object.hasOwn(rules, k) ? capValue(rules[k], v) : v]),
  );
}

/**
 * A draft of `kind` from `fields`, with every cap applied. Never throws: an unknown kind or an
 * unknown field is kept as given, so `validateEvent` (and the store) refuse it rather than it
 * vanishing here. `v`, `kind` in `fields` are ignored.
 * @param {string} kind
 * @param {Record<string, unknown>} [fields]
 * @returns {EventDraft}
 */
export function makeEvent(kind, fields = {}) {
  const rest = Object.fromEntries(
    Object.entries(isPlain(fields) ? fields : {}).filter(([k]) => k !== "v" && k !== "kind"),
  );
  const rules = Object.hasOwn(FIELDS, kind) ? FIELDS[kind] : {};
  return /** @type {any} */ ({ v: EVENT_VERSION, kind, ...capFields(rest, rules) });
}

/**
 * The hash a permission is bound to: SHA-256 hex of canonical JSON (keys sorted at every level,
 * strings byte-exact) of `{tool, input}`. Key order never changes it; any value change does.
 * `input` must be JSON data (a cycle throws). Hash the input as the agent sent it, before any
 * redaction or cap: the stored copy is redacted, so it is not a source for this hash.
 * @param {string} tool
 * @param {unknown} input
 * @returns {string}
 */
export function canonicalArgsHash(tool, input) {
  return createHash("sha256")
    .update(canonicalize({ input, tool }, (s) => s))
    .digest("hex");
}

/**
 * A `raw` draft for a line no parser understood: redacted, then capped at RAW_MAX.
 * @param {string} source the driver or parser it came from
 * @param {unknown} line
 * @returns {EventDraft}
 */
export function rawEvent(source, line) {
  const from = typeof source === "string" && source ? source : "unknown";
  return /** @type {EventDraft} */ ({
    v: EVENT_VERSION,
    kind: "raw",
    source: capText(from, NAME_MAX),
    text: capText(redactSecrets(String(line ?? "")), RAW_MAX),
  });
}

const text = (x) => (typeof x === "string" ? x : "");
const figure = (x) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);

/** A usage draft from a parser's Usage, or null when it holds no figure this schema keeps. */
function usageDraft(u) {
  if (!u || typeof u !== "object") return null;
  const fields = {};
  const map = [
    ["inputTokens", "inputTokens"],
    ["outputTokens", "outputTokens"],
    ["cacheReadTokens", "cachedTokens"],
  ];
  for (const [to, from] of map) if (figure(u[from]) !== null) fields[to] = u[from];
  const cost = figure(u.costUsd);
  if (!Object.keys(fields).length && cost === null) return null;
  return makeEvent("usage", { ...fields, costUsd: cost });
}

/**
 * Drafts for one event of src/drivers/parsers.js, so the existing parsers plug in. One vendor
 * line can carry two facts (a failed result and its cost), so this returns a list: one draft,
 * plus a `usage` draft when the driver event has usage. Never empty, never throws.
 *
 * | driver kind | drafts |
 * | init        | status working (reason: the summary, e.g. "session <id>") |
 * | text        | message (assistant) |
 * | tool        | phase start: tool.call; end: tool.update done; other: tool.update running |
 * | usage       | usage |
 * | error       | error |
 * | result      | usage when it has usage (its text repeats the last message), else raw |
 * | raw, other  | raw |
 *
 * Lossy by design: a DriverEvent keeps a 200-character summary and no tool input or call id,
 * so tool calls get `{}` input and an id from the driver and seq, and a call and its update are
 * not paired. A driver that needs more maps its vendor lines itself.
 * @param {unknown} e a DriverEvent
 * @returns {EventDraft[]}
 */
export function fromDriverEvent(e) {
  try {
    if (!e || typeof e !== "object" || Array.isArray(e))
      return [rawEvent("driver", typeof e === "string" ? e : "")];
    const d = /** @type {Record<string, any>} */ (e);
    const source = text(d.driver) || "driver";
    const summary = text(d.summary);
    const usage = usageDraft(d.usage);
    const plus = (draft) => (usage ? [draft, usage] : [draft]);
    const callId = Number.isSafeInteger(d.seq) ? `${source}-${d.seq}` : `${source}-call`;
    switch (d.kind) {
      case "init":
        return plus(makeEvent("status", { status: "working", reason: summary || "started" }));
      case "text":
        return plus(makeEvent("message", { role: "assistant", text: summary }));
      case "tool":
        if (d.phase === "start")
          return plus(
            makeEvent("tool.call", {
              toolCallId: callId,
              tool: text(d.tool) || "unknown",
              input: {},
              ...(summary ? { title: summary } : {}),
            }),
          );
        return plus(
          makeEvent("tool.update", {
            toolCallId: callId,
            status: d.phase === "end" ? "done" : "running",
            content: summary ? [{ type: "text", text: summary }] : [],
          }),
        );
      case "usage":
        return [usage ?? makeEvent("usage", {})];
      case "error":
        return plus(makeEvent("error", { message: summary || "error" }));
      case "result":
        return usage ? [usage] : [rawEvent(source, summary)];
      default:
        return plus(rawEvent(source, summary));
    }
  } catch {
    return [rawEvent("driver", "a driver event that could not be mapped")];
  }
}
