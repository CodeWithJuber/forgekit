// forge json repair — deterministic, conservative repair of the almost-JSON a model returns.
// Asked for strict JSON, a model still answers with a code fence, a trailing comma, single
// quotes, Python's True/None, a // comment, smart quotes, bare keys, or a reply max_tokens cut
// off. The strict parse drops that proposal and the deterministic fallback runs: safe, but the
// answer was right there. This module applies only named repairs that a tokenizer can place
// outside strings. It never invents content: no guessed value, no merged objects, and a
// truncated reply is closed only on the caller's explicit opt-in. If the repaired text still
// does not JSON.parse, the answer is null — and the caller validates a repaired value exactly
// as it validates a clean one. Pure, zero-dep.

/** Every repair `repairJson` can apply, in the order a result lists them. */
export const JSON_REPAIRS = Object.freeze([
  "fence",
  "comment",
  "trailing_comma",
  "single_quote",
  "smart_quote",
  "bare_key",
  "literal",
  "non_finite",
  "control_char",
  "missing_comma",
  "truncated",
]);

const CLOSE = { "{": "}", "[": "]" };
const IDENT_START = /[A-Za-z_$]/;
const IDENT = /[\w$]/;
const NUMBER = /[\d.eE+-]/;
// A smart quote delimits a string only together with its own pair: “…” or ‘…’.
const SMART = { "“": "d", "”": "d", "‘": "s", "’": "s" };
const ESCAPES = { "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
// Literals outside strings → [JSON text, repair name] (null: already JSON).
const LITERALS = new Map([
  ["true", ["true", null]],
  ["false", ["false", null]],
  ["null", ["null", null]],
  ["True", ["true", "literal"]],
  ["False", ["false", "literal"]],
  ["None", ["null", "literal"]],
  ["undefined", ["null", "literal"]],
  ["NaN", ["null", "non_finite"]],
  ["Infinity", ["null", "non_finite"]],
  ["-Infinity", ["null", "non_finite"]],
]);
const FENCE = /```[^\n`]*\n([\s\S]*?)(?:```|$)/g;
const MAX_DEPTH = 256;

function nextOpen(s, from, opens) {
  for (let i = from; i < s.length; i++) if (opens.includes(s[i])) return i;
  return -1;
}

/** The balanced span opened at s[i] (string-aware, its own bracket kind) strictly parsed, else
 *  undefined: a span that never closes, or does not parse, is not grown. */
function strictAt(s, i) {
  const open = s[i];
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === open) depth++;
    else if (c === CLOSE[open] && --depth === 0) {
      try {
        return JSON.parse(s.slice(i, j + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * The FIRST balanced `{…}` that JSON.parse accepts, else null — src/adjudicate.js extractJson's
 * strict scan. A candidate that does not parse is skipped for the next opening brace.
 * @param {unknown} text
 * @returns {any}
 */
export function strictJson(text) {
  const s = String(text ?? "");
  for (let i = s.indexOf("{"); i !== -1; i = s.indexOf("{", i + 1)) {
    const value = strictAt(s, i);
    if (value !== undefined) return value;
  }
  return null;
}

/** One string token at s[i] (a quote) → [JSON string text, index after it], or null. */
function lexString(s, i, allowTruncated, used) {
  const q = s[i];
  const family = SMART[q];
  if (family) used.add("smart_quote");
  else if (q === "'") used.add("single_quote");
  let out = '"';
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (family ? SMART[c] === family : c === q) return [`${out}"`, j + 1];
    if (c === "\\") {
      if (s[j + 1] === "u") {
        if (j + 6 > s.length) break; // cut inside \uXXXX: the partial escape is dropped
        out += s.slice(j, j + 6);
        j += 6;
      } else if (j + 1 < s.length) {
        out += s[j + 1] === "'" && q !== '"' ? "'" : s.slice(j, j + 2);
        j += 2;
      } else break;
      continue;
    }
    if (c === '"') out += '\\"';
    else if (c < " ") {
      used.add("control_char");
      out += ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
    } else out += c;
    j++;
  }
  if (!allowTruncated) return null;
  used.add("truncated");
  return [`${out}"`, s.length];
}

/** Tokens of the candidate opened at s[start], up to its matching close (or the end), or null. */
function lex(s, start, allowTruncated, used) {
  const tokens = [];
  const stack = [];
  let nl = false; // a newline since the previous token: where a missing comma may be restored
  const push = (t, v = t) => {
    tokens.push({ t, v, nl });
    nl = false;
  };
  const word = (from) => {
    let j = from;
    while (j < s.length && IDENT.test(s[j])) j++;
    return j;
  };
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      if (c === "\n") nl = true;
      i++;
    } else if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      // A comment that runs to the end of input swallowed the rest: never a cut to close.
      const line = s[i + 1] === "/";
      const end = s.indexOf(line ? "\n" : "*/", i + 2);
      if (end === -1) return null;
      used.add("comment");
      if (!line && s.slice(i, end).includes("\n")) nl = true;
      i = line ? end : end + 2;
    } else if (c === "{" || c === "[") {
      stack.push(CLOSE[c]);
      push(c);
      i++;
    } else if (c === "}" || c === "]") {
      if (stack.pop() !== c) return null;
      push(c);
      i++;
      if (!stack.length) return tokens;
    } else if (c === ":" || c === ",") {
      push(c);
      i++;
    } else if (c === '"' || c === "'" || SMART[c]) {
      const str = lexString(s, i, allowTruncated, used);
      if (!str) return null;
      push("str", str[0]);
      i = str[1];
    } else if (c === "-" && IDENT_START.test(s[i + 1] ?? "")) {
      const j = word(i + 1);
      push("id", s.slice(i, j)); // only -Infinity means anything
      i = j;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i + 1;
      while (j < s.length && NUMBER.test(s[j])) j++;
      push("num", s.slice(i, j)); // JSON.parse judges the grammar
      i = j;
    } else if (IDENT_START.test(c)) {
      const j = word(i);
      push("id", s.slice(i, j));
      i = j;
    } else return null;
  }
  if (!allowTruncated) return null; // open brackets at the end of input
  used.add("truncated");
  return tokens;
}

/** Re-emit a token list as JSON text, applying the structural repairs, or null. */
function emit(tokens, used) {
  const out = [];
  let k = 0;
  function value(depth) {
    const t = tokens[k];
    if (t.t === "{" || t.t === "[") return container(depth + 1);
    k++;
    if (t.t === "str" || t.t === "num") return out.push(t.v) > 0;
    const lit = t.t === "id" && LITERALS.get(t.v);
    if (!lit) return false;
    if (lit[1]) used.add(lit[1]);
    return out.push(lit[0]) > 0;
  }
  function container(depth) {
    if (depth > MAX_DEPTH) return false;
    const close = CLOSE[tokens[k].t];
    out.push(tokens[k++].t);
    for (let count = 0; ; ) {
      let t = tokens[k];
      if (count > 0 && t && t.t !== close) {
        if (t.t === ",") {
          t = tokens[++k];
          if (t?.t === close) used.add("trailing_comma");
        } else if (t.nl && t.t !== ":") used.add("missing_comma");
        else return false;
      }
      if (!t || t.t === close) {
        out.push(close); // no token: a truncated reply the lexer already allowed
        if (t) k++;
        return true;
      }
      const mark = out.length;
      if (count > 0) out.push(",");
      if (close === "}") {
        if (t.t === "str") out.push(t.v);
        else if (t.t === "id" && IDENT_START.test(t.v)) {
          used.add("bare_key");
          out.push(JSON.stringify(t.v));
        } else return false;
        k++;
        if (tokens[k]?.t === ":") k++;
        else if (tokens[k]) return false;
        if (!tokens[k]) {
          out.length = mark; // a dangling key at the cut: dropped, never given a value
          continue;
        }
        out.push(":");
      }
      if (!value(depth)) return false;
      count++;
    }
  }
  return container(1) && k === tokens.length ? out.join("") : null;
}

/**
 * Parse the first JSON object or array in a model reply, repairing almost-JSON. Candidates are
 * tried in order, each strict first: one that already parses is returned with `repairs: []`
 * (so a reply extractJson parses gives its value), else the named repairs (JSON_REPAIRS) are
 * applied to it; "fence" marks one found inside a markdown code fence, which also bounds it. A
 * reply cut off inside a string or with open brackets is closed only with `allowTruncated`
 * (repair "truncated"; a dangling key with no value is dropped, and a cut reply left with no key
 * or value at all is refused). Nothing that still fails JSON.parse is returned.
 * @param {unknown} text
 * @param {{allowTruncated?: boolean, arrays?: boolean}} [opts] `arrays: false` → objects only
 * @returns {{value: any, repairs: string[]} | null}
 */
export function repairJson(text, { allowTruncated = false, arrays = true } = {}) {
  const s = String(text ?? "");
  const opens = arrays ? "{[" : "{";
  const fences = Array.from(s.matchAll(FENCE), (m) => {
    const start = (m.index ?? 0) + m[0].indexOf("\n") + 1;
    return [start, start + m[1].length];
  });
  for (let i = nextOpen(s, 0, opens); i !== -1; i = nextOpen(s, i + 1, opens)) {
    const clean = strictAt(s, i);
    if (clean !== undefined) return { value: clean, repairs: [] };
    const fence = fences.find(([start, end]) => i >= start && i < end);
    let used = new Set(fence ? ["fence"] : []);
    let tokens = lex(s, i, allowTruncated, used);
    if (!tokens && fence) {
      used = new Set(["fence"]); // a reply cut off before its closing fence: end it there
      tokens = lex(s.slice(0, fence[1]), i, allowTruncated, used);
    }
    const json = tokens && emit(tokens, used);
    // A cut reply that kept no key or value is not an answer (a stray "{" at the end of prose).
    if (json == null || (used.has("truncated") && /^[[\]{}]*$/.test(json))) continue;
    try {
      return { value: JSON.parse(json), repairs: JSON_REPAIRS.filter((r) => used.has(r)) };
    } catch {}
  }
  return null;
}
