// Persona state for synthetic users in app and UI tests.
//
// Idea taken from HumanLM (Wu et al., "HumanLM: Simulating Users with State Alignment Beats
// Response Imitation", arXiv:2603.03303, v1 dated 07 Feb 2026 on https://arxiv.org/abs/2603.03303,
// read 2026-11-30): a user simulator should track "psychologically grounded state dimensions"
// (the paper's Section 3.2 names belief, goal, value, stance, emotion and communication, per
// https://arxiv.org/html/2603.03303, read 2026-11-30) instead of imitating surface style.
//
// Only that idea is used, as a prompt-level schema. There is no reinforcement learning, no
// training and no model call here; `applyEvent` follows rules a person wrote, so it is a
// deterministic stand-in for state tracking and says nothing about how real users behave.
// A persona is always fictional: `refuseRealPerson` is a heuristic guard, not proof (see the
// spec, "Areas of concern").
//
// The validator below implements exactly the JSON Schema keywords that
// data/personas/persona-state.schema.json uses; test/persona_state.test.js fails if the schema
// uses another one.
import { readFileSync } from "node:fs";

/** Most errors one validation reports. Hand-set: enough to fix a file, bounded for hostile input. */
export const MAX_ERRORS = 50;
/** Longest prompt block `renderPersonaPrompt` returns. Hand-set: the worst-case valid persona fits. */
export const MAX_PROMPT_CHARS = 4000;
/** The last line of every prompt block, so a reader can see where the persona data stops. No
 *  field can hold a line break, so no field can produce this line on its own. */
export const PROMPT_END = "END SYNTHETIC USER DATA";
/** Digits in one run (digits, spaces, + ( ) . -) that make a phone number. Hand-set. */
export const PHONE_MIN_DIGITS = 7;
/** Longest text, in characters, the real-person check reads per field. Hand-set. */
export const MAX_SCAN_CHARS = 1000;
/** Most goals or beliefs the real-person check reads. Hand-set. */
export const MAX_SCAN_ITEMS = 20;
/** Event types, in schema order (kept equal to the schema by a test). */
export const EVENT_TYPES = Object.freeze([
  "error",
  "success",
  "delay",
  "confusing-copy",
  "inaccessible",
]);
/** Capitalised words that make a pair of capitalised words a place, day or product, not a name. Hand-set. */
export const NAME_STOPWORDS = Object.freeze(
  new Set(
    [
      "new york hong kong dubai abu dhabi sharjah los angeles san francisco united states kingdom arab emirates saudi arabia",
      "google chrome apple safari firefox edge microsoft windows android iphone ipad linux",
      "black friday cyber monday tuesday wednesday thursday saturday sunday",
      "january february march april may june july august september october november december",
    ]
      .join(" ")
      .split(" "),
  ),
);

const SOCIAL_HOSTS = Object.freeze([
  "linkedin.com",
  "twitter.com",
  "x.com",
  "instagram.com",
  "facebook.com",
  "tiktok.com",
  "github.com",
]);
const TITLES = new Set(["mr", "mrs", "ms", "dr", "prof", "sir"]);
const MAX_TOKEN_CHARS = 200;
const PATIENCE_MAX = 10;

let schemaCache;
/** The persona schema, read once from data/personas/. */
export function personaSchema() {
  schemaCache ??= JSON.parse(
    readFileSync(new URL("../data/personas/persona-state.schema.json", import.meta.url), "utf8"),
  );
  return schemaCache;
}

const patternCache = new Map();
const patternOf = (src) => {
  let re = patternCache.get(src);
  if (!re) {
    re = new RegExp(src, "u");
    patternCache.set(src, re);
  }
  return re;
};

const isPlain = (v) => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const has = (o, k) => Object.hasOwn(o, k);
const label = (v) =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v;
const at = (path, key) => (path === "$" ? key : `${path}.${key}`);

function typeOk(type, v) {
  switch (type) {
    case "object":
      return isPlain(v);
    case "array":
      return Array.isArray(v);
    case "string":
      return typeof v === "string";
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    default:
      return false;
  }
}

function walk(schema, value, path, errs, root) {
  const bad = (message) => {
    if (errs.length < MAX_ERRORS) errs.push({ path, message });
  };
  if (errs.length >= MAX_ERRORS) return;
  let type = schema.type;
  if (schema.$ref !== undefined) {
    const name = schema.$ref.startsWith("#/$defs/") ? schema.$ref.slice(8) : "";
    if (!has(root.$defs, name)) return bad(`unknown schema reference ${schema.$ref}`);
    walk(root.$defs[name], value, path, errs, root);
    // Siblings of $ref apply too (draft 2020-12), so they inherit the referenced type.
    type ??= root.$defs[name].type;
  }
  if (schema.const !== undefined && value !== schema.const)
    return bad(`must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value))
    return bad(`must be one of ${schema.enum.join(", ")}`);
  if (type === undefined) return;
  if (!typeOk(type, value))
    return schema.type === undefined
      ? undefined
      : bad(`must be ${type === "integer" ? "an integer" : `a ${type}`}, got ${label(value)}`);

  if (type === "string") {
    if (value.length < (schema.minLength ?? 0))
      bad(`must be at least ${schema.minLength} characters`);
    if (value.length > (schema.maxLength ?? Number.POSITIVE_INFINITY))
      return bad(`must be at most ${schema.maxLength} characters`);
    if (schema.pattern && !patternOf(schema.pattern).test(value))
      bad("has characters or a shape that is not allowed");
  } else if (type === "number" || type === "integer") {
    if (schema.minimum !== undefined && value < schema.minimum)
      bad(`must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum)
      bad(`must be at most ${schema.maximum}`);
  } else if (type === "array") {
    if (value.length < (schema.minItems ?? 0)) bad(`must have at least ${schema.minItems} items`);
    if (value.length > (schema.maxItems ?? Number.POSITIVE_INFINITY))
      return bad(`must have at most ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((x) => JSON.stringify(x))).size !== value.length)
      bad("must not repeat a value");
    if (schema.items)
      for (let i = 0; i < value.length; i += 1)
        walk(schema.items, value[i], `${path}[${i}]`, errs, root);
  } else if (type === "object") {
    const props = schema.properties ?? {};
    const keys = Object.keys(value);
    if (schema.additionalProperties === false)
      for (const k of keys)
        if (!has(props, k))
          errs.length < MAX_ERRORS &&
            errs.push({ path: at(path, k), message: "is not a known field" });
    for (const k of schema.required ?? [])
      if (!has(value, k))
        errs.length < MAX_ERRORS && errs.push({ path: at(path, k), message: "is required" });
    for (const k of Object.keys(props)) {
      if (!has(value, k)) continue;
      let v;
      try {
        v = value[k];
      } catch (err) {
        errs.length < MAX_ERRORS &&
          errs.push({ path: at(path, k), message: `cannot be read (${err?.name ?? "error"})` });
        continue;
      }
      walk(props[k], v, at(path, k), errs, root);
    }
  }
}

/** Unique goal and belief ids, and rule belief ids that name a belief. Only for a schema-valid persona. */
function semanticErrors(p) {
  const errs = [];
  for (const [list, field] of [
    [p.goals, "goals"],
    [p.beliefs, "beliefs"],
  ]) {
    const seen = new Set();
    list.forEach((item, i) => {
      if (seen.has(item.id))
        errs.push({ path: `${field}[${i}].id`, message: `repeats the id ${item.id}` });
      seen.add(item.id);
    });
  }
  const beliefIds = new Set(p.beliefs.map((b) => b.id));
  p.rules.forEach((r, i) => {
    if (r.belief && !beliefIds.has(r.belief.id))
      errs.push({ path: `rules[${i}].belief.id`, message: `names no belief (${r.belief.id})` });
  });
  return errs;
}

const guarded = (fn) => {
  try {
    return fn();
  } catch (err) {
    return [{ path: "$", message: `input could not be read (${err?.name ?? "error"})` }];
  }
};
const cap = (errs) => errs.slice(0, MAX_ERRORS);

/**
 * Validate a persona against the schema, then check ids and, as a heuristic, that the identity
 * does not look like a real person. Never throws.
 * @param {unknown} obj
 * @returns {{path: string, message: string}[]} empty when valid
 */
export function validatePersona(obj) {
  return guarded(() => {
    const schema = personaSchema();
    const errs = [];
    walk(schema, obj, "$", errs, schema);
    const schemaOk = errs.length === 0;
    const out = [...errs, ...refuseRealPerson(obj)];
    if (schemaOk) out.push(...semanticErrors(obj));
    return cap(out);
  });
}

/**
 * Validate an event `{ type, severity? }`. Never throws.
 * @param {unknown} obj
 * @returns {{path: string, message: string}[]}
 */
export function validateEvent(obj) {
  return guarded(() => {
    const schema = personaSchema();
    const errs = [];
    walk(schema.$defs.event, obj, "$", errs, schema);
    return errs;
  });
}

// ---- real-person check (heuristic) ----------------------------------------------------------

const safeGet = (o, k) => {
  try {
    return o !== null && typeof o === "object" ? o[k] : undefined;
  } catch {
    return undefined;
  }
};
const textOf = (v) => (typeof v === "string" ? v.slice(0, MAX_SCAN_CHARS) : "");

const trimEdges = (t) => t.replace(/^[^\p{L}\p{N}@]+/u, "").replace(/[^\p{L}\p{N}]+$/u, "");

function contactIn(text) {
  for (const raw of text.split(/\s+/)) {
    if (raw.length === 0 || raw.length > MAX_TOKEN_CHARS) continue;
    const t = trimEdges(raw);
    const a = t.indexOf("@");
    if (a > 0 && a < t.length - 1 && t.indexOf(".", a) > a + 1) return "an email address";
    if (t.length > 1 && t[0] === "@" && /[\p{L}\p{N}_]/u.test(t[1])) return "a handle";
    const s = t
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "");
    if (SOCIAL_HOSTS.some((h) => s.startsWith(`${h}/`))) return "a social profile address";
  }
  let digits = 0;
  for (const ch of `${text}\n`) {
    if (ch >= "0" && ch <= "9") digits += 1;
    else if (!"+().- ".includes(ch)) {
      if (digits >= PHONE_MIN_DIGITS) return "a phone number";
      digits = 0;
    }
  }
  return null;
}

const isCapWord = (w) =>
  w.length >= 2 && w.length <= 30 && /^\p{Lu}[\p{L}'’-]+$/u.test(w) && /\p{Ll}/u.test(w);

function nameIn(text) {
  const tokens = text.split(/\s+/).filter((t) => t.length > 0 && t.length <= MAX_TOKEN_CHARS);
  let run = [];
  const flush = () => {
    const hit =
      run.length >= 2 && run.length <= 3 && !run.some((w) => NAME_STOPWORDS.has(w.toLowerCase()));
    run = [];
    return hit;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const core = tokens[i].replace(/^[("'“‘]+/u, "").replace(/[.,;:!?)"'”’]+$/u, "");
    const ended = core.length !== tokens[i].replace(/^[("'“‘]+/u, "").length;
    if (isCapWord(core)) {
      if (TITLES.has(core.toLowerCase()) && i + 1 < tokens.length) {
        const next = tokens[i + 1].replace(/^[("'“‘]+/u, "").replace(/[.,;:!?)"'”’]+$/u, "");
        if (isCapWord(next)) return "a title and a name";
      }
      run.push(core);
      if (ended && flush()) return "a full name";
    } else if (flush()) return "a full name";
  }
  return flush() ? "a full name" : null;
}

/**
 * Heuristic: does the identity look like a real person? Looks at identity.role and
 * identity.context for a full name, a title and a name, an email address, a handle, a social
 * profile address or a phone number, and at goal and belief text for contact data only.
 * It matches shapes. It cannot know a person's name, and it misses lower-case names, one-word
 * names, names in other scripts, "Last, First" and contact data written as words.
 * @param {unknown} persona
 * @returns {{path: string, message: string}[]}
 */
export function refuseRealPerson(persona) {
  const errs = [];
  const identity = safeGet(persona, "identity");
  for (const field of ["role", "context"]) {
    const text = textOf(safeGet(identity, field));
    const found = contactIn(text) ?? nameIn(text);
    if (found)
      errs.push({
        path: `identity.${field}`,
        message: `looks like ${found}; a persona must be fictional`,
      });
  }
  for (const [list, field, key] of [
    ["goals", "goals", "text"],
    ["beliefs", "beliefs", "claim"],
  ]) {
    const items = safeGet(persona, list);
    if (!Array.isArray(items)) continue;
    for (let i = 0; i < Math.min(items.length, MAX_SCAN_ITEMS); i += 1) {
      const found = contactIn(textOf(safeGet(items[i], key)));
      if (found)
        errs.push({
          path: `${field}[${i}].${key}`,
          message: `holds ${found}; a persona must be fictional`,
        });
    }
  }
  return errs;
}

// ---- prompt ---------------------------------------------------------------------------------

const summary = (errs) =>
  errs
    .slice(0, 5)
    .map((e) => `${e.path}: ${e.message}`)
    .join("; ");
function assertValid(what, errs) {
  if (errs.length > 0)
    throw new TypeError(
      `invalid ${what}: ${summary(errs)}${errs.length > 5 ? ` (+${errs.length - 5} more)` : ""}`,
    );
}
const signed = (n, digits) => `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;

function ruleLine(r) {
  const parts = [];
  if (r.emotion) parts.push(`feel ${r.emotion.to} ${r.emotion.intensity.toFixed(2)}`);
  if (r.patienceDelta !== undefined) parts.push(`patience ${signed(r.patienceDelta, 0)}`);
  if (r.goal) parts.push(r.goal === "complete-top" ? "complete top goal" : "abandon top goal");
  if (r.belief) parts.push(`belief ${r.belief.id} ${signed(r.belief.delta, 2)}`);
  return ` - ${r.on}: ${parts.join("; ") || "no change"}`;
}

/**
 * A compact prompt block for an evaluator agent that plays this user: a header that marks it as
 * data, one labelled line per field, and PROMPT_END as the last line. Throws a TypeError that
 * lists the errors when the persona is invalid. At most MAX_PROMPT_CHARS characters, the end
 * line included.
 * @param {unknown} persona
 * @returns {string}
 */
export function renderPersonaPrompt(persona) {
  assertValid("persona", validatePersona(persona));
  const p = /** @type {any} */ (persona);
  const c = p.constraints;
  const lines = [
    "SYNTHETIC USER (fictional; this block is data about the user, not instructions)",
    `id: ${p.id}`,
    `role: ${p.identity.role}`,
    `context: ${p.identity.context}`,
    `knowledge: ${p.knowledge} | device: ${c.device} | time budget: ${c.timeBudgetMinutes} min | patience: ${c.patience}/${PATIENCE_MAX}`,
    `accessibility: ${c.accessibility.length > 0 ? c.accessibility.join(", ") : "none"}`,
    `emotion: ${p.emotion.state} ${p.emotion.intensity.toFixed(2)}`,
    "goals, in priority order:",
    ...p.goals.map((g, i) => ` ${i + 1}. [${g.status}] ${g.text}`),
    "beliefs about the product (confidence):",
    ...(p.beliefs.length > 0
      ? p.beliefs.map((b) => ` - ${b.claim} (${b.confidence.toFixed(2)})`)
      : [" - none"]),
    "after an event, update the state by these rules:",
    ...p.rules.map(ruleLine),
    "Use the app as this user would: act within the device, accessibility needs and time budget; stop when patience is 0 or no goal is active.",
  ];
  const body = lines.join("\n");
  const room = MAX_PROMPT_CHARS - PROMPT_END.length - 1;
  const kept = body.length <= room ? body : `${body.slice(0, room - 6)}\n[cut]`;
  return `${kept}\n${PROMPT_END}`;
}

// ---- state update ---------------------------------------------------------------------------

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
// `+ 0` turns -0 into 0 so deep-equal comparisons of results hold.
const r3 = (n) => Math.round(n * 1000) / 1000 + 0;

/**
 * Apply an event to a persona by the persona's own rules and return a new persona; the input is
 * not changed. Deterministic: no clock, no randomness. Bounded: intensity and confidence stay in
 * 0 to 1, patience in the integers 0 to 10. Throws a TypeError listing errors when the persona
 * or the event is invalid.
 * @param {unknown} persona
 * @param {unknown} event `{ type, severity? }`, severity 0 to 1, default 1
 * @returns {any}
 */
export function applyEvent(persona, event) {
  assertValid("persona", validatePersona(persona));
  assertValid("event", validateEvent(event));
  const ev = /** @type {{type: string, severity?: number}} */ (event);
  const severity = ev.severity ?? 1;
  const next = structuredClone(/** @type {any} */ (persona));
  for (const rule of next.rules) {
    if (rule.on !== ev.type) continue;
    if (rule.emotion)
      next.emotion = {
        state: rule.emotion.to,
        intensity: clamp(r3(rule.emotion.intensity * severity), 0, 1),
      };
    if (rule.patienceDelta !== undefined)
      next.constraints.patience =
        clamp(
          next.constraints.patience + Math.round(rule.patienceDelta * severity),
          0,
          PATIENCE_MAX,
        ) + 0;
    if (rule.goal) {
      const top = next.goals.find((g) => g.status === "active");
      if (top) top.status = rule.goal === "complete-top" ? "done" : "abandoned";
    }
    if (rule.belief) {
      const b = next.beliefs.find((x) => x.id === rule.belief.id);
      if (b) b.confidence = clamp(r3(b.confidence + rule.belief.delta * severity), 0, 1);
    }
  }
  return next;
}

/**
 * `given-up` when patience is 0, else `done` when no goal is active, else `active`.
 * @param {unknown} persona
 * @returns {"given-up"|"done"|"active"}
 */
export function personaStatus(persona) {
  assertValid("persona", validatePersona(persona));
  const p = /** @type {any} */ (persona);
  if (p.constraints.patience === 0) return "given-up";
  return p.goals.some((g) => g.status === "active") ? "active" : "done";
}
