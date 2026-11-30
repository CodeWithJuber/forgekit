// Trajectory checks: score the tool calls an agent made against an expected sequence, apart from
// its final answer. Agent evaluation scores the two separately (Vertex AI's
// trajectory_exact_match / in_order_match / any_order_match; LangChain agentevals' strict,
// unordered and subset modes with a separate argument rule); the harness verifier already judges
// the answer, and this judges the path. Pure functions plus one reader of a recorded harness run:
// no model, no clock, nothing executed. The format and the rules are in
// intent/2026-11-30-expected-tool-call-checks/spec.md.
import { isDeepStrictEqual } from "node:util";
import { listHarnessSteps, readHarnessRun, readHarnessStep } from "./harness_trace.js";

export const TRAJECTORY_MODES = Object.freeze(["exact", "in-order", "any-order"]);
// Hand-set limits (not calibrated). The two sizes bound the alignment table, which holds
// (steps + 1) × (calls + 1) 32-bit cells: at most 257 × 10001, about 10 MB.
export const MAX_EXPECTED_STEPS = 256;
export const MAX_ACTUAL_CALLS = 10000;
// Hand-set: a longer pattern is refused, and a value whose string form is longer never matches a
// pattern; 4096 sits just above the 4000 bytes the harness keeps of a step's arguments.
export const MAX_PATTERN_LENGTH = 256;
export const MAX_MATCH_INPUT = 4096;
// Hand-set bounds of the pattern matcher: a counted repeat {n,m} up to 1000, and at most 2048 NFA
// states. One match then costs at most states × input length steps: 2048 × 4096, about 8.4 M,
// measured at 130–200 ms on the runner (Node 24, 2026-11-30, load average about 13). 4096 states
// doubled that and left a 2 s test bound little margin under load; one {0,1000} per pattern (2001
// states) still fits.
export const MAX_REPEAT = 1000;
export const MAX_NFA_STATES = 2048;
// Hand-set: building the NFA may take at most this many steps, a step being one node visited or
// one turn of a repeat's loop, a turn that adds no state included. The state cap alone does not
// bound that work: a repeat of something with no state, such as (a{0}){1000}, adds none, so
// nesting it multiplied the work by 1000 per level. Ordinary patterns take 2 to 4 steps per state.
export const MAX_COMPILE_STEPS = 4 * MAX_NFA_STATES;

const TOP_KEYS = new Set(["mode", "steps", "allowExtra"]);
const STEP_KEYS = new Set(["tool", "args", "optional"]);
const plainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const keyPath = (key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`);

/**
 * @typedef {{ tool: string, args?: Record<string, any> | null }} ToolCall
 * @typedef {{ tool: string, optional: boolean, checks: [string, (v: any) => boolean][] | null }} CompiledStep
 * @typedef {{ pass: boolean, mode: string, matched: {expectedIndex: number, actualIndex: number}[],
 *   missing: number[], unexpected: number[], outOfOrder: number[], score: number }} TrajectoryResult
 */

// ── Patterns: a linear-time matcher ─────────────────────────────────────────
// Patterns come from the expected file and values from an agent's run. JavaScript's RegExp
// backtracks, and `.*.*x` alone takes over 20 s on 4096 characters, so no shape check or quantifier
// cap can make it safe. Patterns therefore run on this module's own matcher: a parser for a subset
// of the RegExp syntax with RegExp's meaning (no flags, UTF-16 code units, an unanchored search
// like re.test), compiled to a Thompson NFA and run over sets of states (a Pike VM without
// captures). Nothing backtracks: a match costs O(states × input length). A construct outside the
// subset is refused by name.

const PATTERN_ERROR = "TRAJECTORY_PATTERN"; // tells a refused pattern apart from a bug
const UNIT_MAX = 0xffff;

/** Sorted, merged [lo, hi] ranges of UTF-16 code units. */
function normalize(ranges) {
  const out = [];
  for (const [lo, hi] of ranges.map(([a, b]) => [a, b]).sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/** Every code unit not in `ranges`. */
function complement(ranges) {
  const out = [];
  let next = 0;
  for (const [lo, hi] of normalize(ranges)) {
    if (lo > next) out.push([next, lo - 1]);
    next = hi + 1;
  }
  if (next <= UNIT_MAX) out.push([next, UNIT_MAX]);
  return out;
}

const DIGIT = [[48, 57]];
const WORD = [
  [48, 57],
  [65, 90],
  [95, 95],
  [97, 122],
];
// RegExp's \s: WhiteSpace (tab, VT, FF, U+FEFF and the Zs category) plus the line terminators.
const SPACE = [
  [9, 13],
  [32, 32],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];
// RegExp's `.` without the s flag: every code unit but \n, \r, U+2028 and U+2029.
const DOT = complement([
  [10, 10],
  [13, 13],
  [0x2028, 0x2029],
]);
const CLASS_ESCAPES = {
  d: DIGIT,
  D: complement(DIGIT),
  w: WORD,
  W: complement(WORD),
  s: SPACE,
  S: complement(SPACE),
};
const CONTROL_ESCAPES = { t: 9, n: 10, v: 11, f: 12, r: 13 };
const isDigit = (ch) => ch >= "0" && ch <= "9";
const isHex = (ch) => isDigit(ch) || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
const isAlnum = (ch) => isDigit(ch) || (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z");

function patternError(message) {
  return Object.assign(new Error(message), { code: PATTERN_ERROR });
}

/**
 * Parse a pattern into a tree: set {ranges}, bol, eol, empty, seq {items}, alt {options} and
 * repeat {node, min, max}. Throws a PATTERN_ERROR that names the construct and its position.
 * Supported: literals and escaped metacharacters, `.`, classes `[...]` and `[^...]` with ranges,
 * \d \D \w \W \s \S, \t \n \v \f \r, \xHH, \uHHHH, groups `( )` and `(?: )`, `|`, the quantifiers
 * `* + ? {n} {n,} {n,m}` with an optional lazy `?`, and the anchors `^` and `$`.
 * @param {string} src
 */
function parsePattern(src) {
  let i = 0;
  const fail = (what, at = i) => {
    throw patternError(`${what} at position ${at}`);
  };
  /** `{n}`, `{n,}` or `{n,m}` at `at`, or null: then RegExp reads the "{" as a literal. */
  function braces(at) {
    let j = at + 1;
    const digits = () => {
      const from = j;
      while (isDigit(src[j])) j++;
      return src.slice(from, j);
    };
    const min = digits();
    if (!min) return null;
    let max = min;
    if (src[j] === ",") {
      j++;
      max = digits();
    }
    if (src[j] !== "}") return null;
    return {
      min: Number(min),
      max: max === "" ? Number.POSITIVE_INFINITY : Number(max),
      end: j + 1,
      text: src.slice(at, j + 1),
    };
  }
  /** The escape at i: its ranges, and its code unit when it stands for exactly one. */
  function readEscape(inClass) {
    const at = i;
    const ch = src[i + 1];
    if (ch === undefined) fail("a trailing backslash", at);
    i += 2;
    if (Object.hasOwn(CLASS_ESCAPES, ch)) return { ranges: CLASS_ESCAPES[ch], code: null };
    if (Object.hasOwn(CONTROL_ESCAPES, ch)) {
      const code = CONTROL_ESCAPES[ch];
      return { ranges: [[code, code]], code };
    }
    if (ch === "x" || ch === "u") {
      const width = ch === "x" ? 2 : 4;
      const hex = src.slice(i, i + width);
      if (hex.length < width || ![...hex].every(isHex))
        fail(`"\\${ch}" without ${width} hex digits`, at);
      i += width;
      const code = Number.parseInt(hex, 16);
      return { ranges: [[code, code]], code };
    }
    if (ch === "b" || ch === "B")
      fail(
        inClass ? `unsupported escape "\\${ch}" in a class` : `unsupported word boundary "\\${ch}"`,
        at,
      );
    if (ch >= "1" && ch <= "9") fail(`unsupported backreference "\\${ch}"`, at);
    if (ch === "k") fail('unsupported named backreference "\\k"', at);
    if (ch === "p" || ch === "P") fail(`unsupported Unicode property escape "\\${ch}"`, at);
    if (ch === "c") fail('unsupported control escape "\\c"', at);
    if (isAlnum(ch)) fail(`unsupported escape "\\${ch}"`, at);
    // Any other escaped character stands for itself, as in RegExp.
    const code = ch.charCodeAt(0);
    return { ranges: [[code, code]], code };
  }
  function charClass() {
    const at = i;
    i++;
    const negate = src[i] === "^";
    if (negate) i++;
    const ranges = [];
    const atom = () => {
      if (src[i] === "\\") return readEscape(true);
      const code = src.charCodeAt(i++);
      return { ranges: [[code, code]], code };
    };
    while (i < src.length && src[i] !== "]") {
      const from = atom();
      if (src[i] === "-" && i + 1 < src.length && src[i + 1] !== "]") {
        const dash = i;
        i++;
        const to = atom();
        if (from.code === null || to.code === null)
          fail("a class range with \\d, \\w or \\s at an end", dash);
        if (from.code > to.code) fail("a class range out of order", dash);
        ranges.push([from.code, to.code]);
      } else ranges.push(...from.ranges);
    }
    if (src[i] !== "]") fail("an unterminated character class", at);
    i++;
    return { type: "set", ranges: negate ? complement(ranges) : normalize(ranges) };
  }
  function group() {
    const at = i;
    i++;
    if (src[i] === "?") {
      const next = src[i + 1];
      if (next === ":") i += 2;
      else if (next === "=" || next === "!") fail(`unsupported lookahead "(?${next}"`, at);
      else if (next === "<" && (src[i + 2] === "=" || src[i + 2] === "!"))
        fail(`unsupported lookbehind "(?<${src[i + 2]}"`, at);
      else if (next === "<") fail('unsupported named group "(?<"', at);
      else fail(`unsupported inline flags or group modifier "(?${next ?? ""}"`, at);
    }
    const inner = disjunction();
    if (src[i] !== ")") fail("an unterminated group", at);
    i++;
    return inner;
  }
  function atom() {
    const ch = src[i];
    if (ch === "(") return group();
    if (ch === "[") return charClass();
    if (ch === "\\") return { type: "set", ranges: readEscape(false).ranges };
    if (ch === ".") {
      i++;
      return { type: "set", ranges: DOT };
    }
    if (ch === "*" || ch === "+" || ch === "?") fail("nothing to repeat");
    // RegExp reads a "{" that starts no quantifier as a literal; requiring \{ keeps it plain.
    if (ch === "{") fail(braces(i) ? "nothing to repeat" : 'an unescaped "{" (write \\{)');
    i++;
    const code = ch.charCodeAt(0);
    return { type: "set", ranges: [[code, code]] };
  }
  function term() {
    const ch = src[i];
    if (ch === "^" || ch === "$") {
      i++;
      const q = src[i];
      if (q === "*" || q === "+" || q === "?" || (q === "{" && braces(i)))
        fail("nothing to repeat");
      return { type: ch === "^" ? "bol" : "eol" };
    }
    const node = atom();
    const at = i;
    let min = 0;
    let max = Number.POSITIVE_INFINITY;
    let end = i + 1;
    if (src[i] === "+") min = 1;
    else if (src[i] === "?") max = 1;
    else if (src[i] === "{" && braces(i)) {
      const b = braces(i);
      if (b.min > b.max) fail(`numbers out of order in ${b.text}`, at);
      if (b.min > MAX_REPEAT || (b.max !== Number.POSITIVE_INFINITY && b.max > MAX_REPEAT))
        fail(`a counted repeat ${b.text} above the limit of ${MAX_REPEAT}`, at);
      ({ min, max, end } = b);
    } else if (src[i] !== "*") return node;
    i = end;
    if (src[i] === "?") i++; // lazy: the same yes-or-no answer
    return { type: "repeat", node, min, max };
  }
  function alternative() {
    const items = [];
    while (i < src.length && src[i] !== "|" && src[i] !== ")") items.push(term());
    if (items.length === 0) return { type: "empty" };
    return items.length === 1 ? items[0] : { type: "seq", items };
  }
  function disjunction() {
    const options = [alternative()];
    while (src[i] === "|") {
      i++;
      options.push(alternative());
    }
    return options.length === 1 ? options[0] : { type: "alt", options };
  }
  const tree = disjunction();
  if (i < src.length) fail('an unmatched ")"');
  return tree;
}

// The NFA's instructions. SET consumes one code unit in its ranges; SPLIT and JMP are free moves.
const OP_SET = 0;
const OP_SPLIT = 1;
const OP_JMP = 2;
const OP_BOL = 3;
const OP_EOL = 4;
const OP_MATCH = 5;

/**
 * Compile a pattern to an NFA program, or throw a PATTERN_ERROR. Both bounds count the real work
 * as it happens, not an estimate made beforehand: every state added, and every step of the walk.
 * @param {string} src
 */
function compilePattern(src) {
  if (src.length > MAX_PATTERN_LENGTH)
    throw patternError(`longer than ${MAX_PATTERN_LENGTH} characters`);
  const tree = parsePattern(src);
  const op = [];
  const x = [];
  const y = [];
  const sets = [];
  let steps = 0;
  const step = () => {
    if (++steps > MAX_COMPILE_STEPS)
      throw patternError(
        `the pattern needs too much work to compile (more than ${MAX_COMPILE_STEPS} steps)`,
      );
  };
  const add = (code, a = 0, b = 0) => {
    if (op.length >= MAX_NFA_STATES)
      throw patternError(`too large: it needs more than ${MAX_NFA_STATES} matcher states`);
    op.push(code);
    x.push(a);
    y.push(b);
    return op.length - 1;
  };
  // A SPLIT whose first branch is the next instruction; its second is patched to `out` later.
  const split = () => add(OP_SPLIT, op.length + 1);
  function emit(node) {
    step();
    if (node.type === "set") {
      sets.push(Int32Array.from(node.ranges.flat()));
      add(OP_SET, sets.length - 1);
    } else if (node.type === "bol") add(OP_BOL);
    else if (node.type === "eol") add(OP_EOL);
    else if (node.type === "seq") for (const item of node.items) emit(item);
    else if (node.type === "alt") {
      const jumps = [];
      for (const option of node.options.slice(0, -1)) {
        const s = split();
        emit(option);
        jumps.push(add(OP_JMP));
        y[s] = op.length;
      }
      emit(node.options[node.options.length - 1]);
      for (const j of jumps) x[j] = op.length;
    } else if (node.type === "repeat") {
      for (let k = 0; k < node.min; k++) {
        step();
        emit(node.node);
      }
      if (node.max === Number.POSITIVE_INFINITY) {
        const s = split();
        emit(node.node);
        add(OP_JMP, s);
        y[s] = op.length;
      } else
        for (let k = node.min; k < node.max; k++) {
          step();
          const s = split();
          emit(node.node);
          y[s] = op.length;
        }
    }
  }
  emit(tree);
  add(OP_MATCH);
  const size = op.length;
  // Most sets are one range (a literal, \d, a-z): their bounds sit inline, so the hot loop needs no
  // call. lo is -1 for a set of several ranges, which inSet then scans.
  const lo = new Int32Array(size).fill(-1);
  const hi = new Int32Array(size);
  for (let pc = 0; pc < size; pc++)
    if (op[pc] === OP_SET && sets[x[pc]].length === 2) {
      lo[pc] = sets[x[pc]][0];
      hi[pc] = sets[x[pc]][1];
    }
  return {
    op: Int32Array.from(op),
    x: Int32Array.from(x),
    y: Int32Array.from(y),
    lo,
    hi,
    sets,
    // Work buffers, reused by every run of this program (runs are synchronous, never nested).
    current: new Int32Array(size),
    next: new Int32Array(size),
    seen: new Int32Array(size),
    stack: new Int32Array(2 * size + 1),
  };
}

/** Is code unit `c` in the flat, sorted [lo, hi, lo, hi, …] ranges? */
function inSet(flat, c) {
  for (let k = 0; k < flat.length && flat[k] <= c; k += 2) if (c <= flat[k + 1]) return true;
  return false;
}

/**
 * Does the program match anywhere in `text` (RegExp.test without flags)? One pass over the text
 * with the set of live states; each state is entered at most once per position, so the cost is
 * O(states × text length) whatever the pattern.
 */
function runProgram(program, text) {
  const { op, x, y, lo, hi, sets, seen, stack } = program;
  const length = text.length;
  let current = program.current;
  let next = program.next;
  seen.fill(-1);
  /** Add the states reachable from `start` by free moves at position `pos` to `list`. Returns the
   * new count, or -1 when MATCH is reachable. */
  function close(list, count, start, pos) {
    let top = 0;
    stack[top++] = start;
    while (top > 0) {
      const pc = stack[--top];
      if (seen[pc] === pos) continue;
      seen[pc] = pos;
      switch (op[pc]) {
        case OP_SET:
          list[count++] = pc;
          break;
        case OP_SPLIT:
          stack[top++] = y[pc];
          stack[top++] = x[pc];
          break;
        case OP_JMP:
          stack[top++] = x[pc];
          break;
        case OP_BOL:
          if (pos === 0) stack[top++] = pc + 1;
          break;
        case OP_EOL:
          if (pos === length) stack[top++] = pc + 1;
          break;
        default:
          return -1;
      }
    }
    return count;
  }
  let count = close(current, 0, 0, 0);
  for (let pos = 0; pos < length && count >= 0; pos++) {
    const c = text.charCodeAt(pos);
    const to = pos + 1;
    let nextCount = 0;
    for (let k = 0; k < count && nextCount >= 0; k++) {
      const pc = current[k];
      // A state already entered at pos + 1 adds nothing; skip the call (most do, in long chains).
      if (seen[pc + 1] === to) continue;
      const l = lo[pc];
      if (l >= 0 ? c >= l && c <= hi[pc] : inSet(sets[x[pc]], c))
        nextCount = close(next, nextCount, pc + 1, to);
    }
    // An unanchored search, as RegExp.test: a match may also start at the next position.
    if (nextCount >= 0) nextCount = close(next, nextCount, 0, to);
    [current, next] = [next, current];
    count = nextCount;
  }
  return count < 0;
}

// ── The expected format ─────────────────────────────────────────────────────

/** A predicate for one expected argument value: a matcher `{ match }` or a plain value. */
function compileArg(want, at, errors) {
  if (!plainObject(want) || !Object.hasOwn(want, "match"))
    return (value) => isDeepStrictEqual(value, want);
  const extra = Object.keys(want).filter((k) => k !== "match");
  if (extra.length) {
    errors.push(`${at}: a matcher takes only "match" (found ${extra.join(", ")})`);
    return null;
  }
  if (typeof want.match !== "string") {
    errors.push(`${at}.match: must be a string (a regular expression)`);
    return null;
  }
  let program;
  try {
    program = compilePattern(want.match);
    // The matcher's grammar is a subset of RegExp's; compiling (never running) the pattern with
    // RegExp too keeps that true, so a pattern RegExp would reject is never accepted here.
    RegExp(want.match);
  } catch (e) {
    if (e?.code === PATTERN_ERROR) errors.push(`${at}.match: ${e.message}`);
    else if (e instanceof SyntaxError)
      errors.push(`${at}.match: not a valid regular expression (${e.message})`);
    else throw e;
    return null;
  }
  return (value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return typeof text === "string" && text.length <= MAX_MATCH_INPUT && runProgram(program, text);
  };
}

/** @returns {CompiledStep | null} */
function compileStep(step, at, errors) {
  if (!plainObject(step)) {
    errors.push(`${at}: must be an object with a tool name`);
    return null;
  }
  const before = errors.length;
  for (const key of Object.keys(step))
    if (!STEP_KEYS.has(key))
      errors.push(`${at}${keyPath(key)}: unknown field (a step has tool, args and optional)`);
  if (typeof step.tool !== "string" || !step.tool.trim())
    errors.push(`${at}.tool: must be a nonempty string`);
  if (step.optional !== undefined && typeof step.optional !== "boolean")
    errors.push(`${at}.optional: must be true or false`);
  /** @type {[string, (v: any) => boolean][]} */
  const checks = [];
  if (step.args !== undefined) {
    if (!plainObject(step.args))
      errors.push(`${at}.args: must be an object of argument names to values or matchers`);
    else
      for (const [key, want] of Object.entries(step.args)) {
        const check = compileArg(want, `${at}.args${keyPath(key)}`, errors);
        if (check) checks.push([key, check]);
      }
  }
  if (errors.length > before) return null;
  return {
    tool: step.tool,
    optional: step.optional === true,
    checks: step.args === undefined ? null : checks,
  };
}

/** One pass for validation and use: every error found, and the steps as predicates. */
function compile(obj) {
  /** @type {string[]} */
  const errors = [];
  /** @type {CompiledStep[]} */
  const steps = [];
  if (!plainObject(obj)) {
    errors.push("expected: must be an object with mode and steps");
    return { errors, steps };
  }
  for (const key of Object.keys(obj))
    if (!TOP_KEYS.has(key))
      errors.push(`${key}: unknown field (the fields are mode, steps and allowExtra)`);
  if (!TRAJECTORY_MODES.includes(obj.mode))
    errors.push(`mode: must be one of ${TRAJECTORY_MODES.map((m) => `"${m}"`).join(", ")}`);
  if (obj.allowExtra !== undefined) {
    if (typeof obj.allowExtra !== "boolean") errors.push("allowExtra: must be true or false");
    else if (obj.allowExtra && obj.mode === "exact")
      errors.push(
        'allowExtra: mode "exact" never allows extra calls; use mode "in-order" to allow them',
      );
  }
  if (!Array.isArray(obj.steps)) errors.push("steps: must be an array");
  else if (obj.steps.length > MAX_EXPECTED_STEPS)
    errors.push(
      `steps: holds ${obj.steps.length} steps, more than the ${MAX_EXPECTED_STEPS} allowed`,
    );
  else
    for (const [i, step] of obj.steps.entries()) {
      const compiled = compileStep(step, `steps[${i}]`, errors);
      if (compiled) steps.push(compiled);
    }
  return { errors, steps };
}

/**
 * Check an expected trajectory against the format. Each error starts with the path of the bad
 * field (`mode`, `steps[2].tool`, `steps[0].args.path.match`, …).
 * @param {any} obj
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateExpected(obj) {
  const { errors } = compile(obj);
  return { ok: errors.length === 0, errors };
}

/** @param {any} actual */
function checkCalls(actual) {
  if (!Array.isArray(actual)) throw new TypeError("actual: must be an array of { tool, args }");
  if (actual.length > MAX_ACTUAL_CALLS)
    throw new RangeError(
      `actual: ${actual.length} calls, more than the ${MAX_ACTUAL_CALLS} a check accepts`,
    );
  for (const [j, call] of actual.entries()) {
    if (!plainObject(call)) throw new TypeError(`actual[${j}]: must be an object with a tool name`);
    if (typeof call.tool !== "string" || !call.tool)
      throw new TypeError(`actual[${j}].tool: must be a nonempty string`);
    if (call.args !== undefined && call.args !== null && !plainObject(call.args))
      throw new TypeError(`actual[${j}].args: must be an object or null`);
  }
}

/** @param {CompiledStep} step @param {ToolCall} call */
function stepMatches(step, call) {
  if (call.tool !== step.tool) return false;
  if (!step.checks) return true;
  if (!plainObject(call.args)) return false;
  for (const [key, check] of step.checks)
    if (!Object.hasOwn(call.args, key) || !check(call.args[key])) return false;
  return true;
}

// ── Matching ────────────────────────────────────────────────────────────────

/**
 * exact and in-order: the order-preserving alignment of steps to calls that matches the most
 * required steps, then the most optional ones. A dynamic program over suffixes; read forward,
 * taking a match whenever it keeps the best total, so each step gets the earliest call that does
 * (deterministic). Greedy fails `[A optional, A]` against `[A]`.
 * @returns {Int32Array} the call index of each step, or -1
 */
function alignInOrder(steps, A, matches) {
  const E = steps.length;
  const W = A + 1;
  // Hand-set weights: a required step outweighs all optional steps together.
  const weight = steps.map((s) => (s.optional ? 1 : E + 1));
  const best = new Int32Array((E + 1) * W);
  for (let i = E - 1; i >= 0; i--)
    for (let j = A - 1; j >= 0; j--) {
      let v = Math.max(best[(i + 1) * W + j], best[i * W + j + 1]);
      if (matches(i, j)) v = Math.max(v, weight[i] + best[(i + 1) * W + j + 1]);
      best[i * W + j] = v;
    }
  const pair = new Int32Array(E).fill(-1);
  let i = 0;
  let j = 0;
  while (i < E && j < A) {
    const here = best[i * W + j];
    if (matches(i, j) && weight[i] + best[(i + 1) * W + j + 1] === here) {
      pair[i++] = j++;
    } else if (best[i * W + j + 1] === here) j++;
    else i++;
  }
  return pair;
}

/** Kuhn's augmenting path from step `i`; reassigns calls without ever unmatching a step. */
function augment(i, state) {
  const { A, matches, owner, pair, seen } = state;
  for (let j = 0; j < A; j++) {
    if (seen[j] || !matches(i, j)) continue;
    seen[j] = 1;
    if (owner[j] < 0 || augment(owner[j], state)) {
      owner[j] = i;
      pair[i] = j;
      return true;
    }
  }
  return false;
}

/**
 * any-order: a maximum one-to-one matching of steps to calls, required steps first, then
 * optional ones. A greedy pass fails a general step listed before a specific one.
 * @returns {Int32Array} the call index of each step, or -1
 */
function matchAnyOrder(steps, A, matches) {
  const E = steps.length;
  const pair = new Int32Array(E).fill(-1);
  const owner = new Int32Array(A).fill(-1);
  const order = [...steps.keys()].sort(
    (a, b) => Number(steps[a].optional) - Number(steps[b].optional) || a - b,
  );
  for (const i of order) {
    // A free call is an augmenting path of length one; on real runs most steps find one here.
    let free = -1;
    for (let j = 0; j < A && free < 0; j++) if (owner[j] < 0 && matches(i, j)) free = j;
    if (free >= 0) {
      owner[free] = i;
      pair[i] = free;
    } else augment(i, { A, matches, owner, pair, seen: new Uint8Array(A) });
  }
  return pair;
}

/**
 * Score a list of tool calls against an expected trajectory. `score` is matched required steps
 * divided by required steps (1 when none is required); `pass` is the verdict, which also applies
 * the order and extra-call rules of the mode.
 * @param {any} expected `{ mode, steps: [{ tool, args?, optional? }], allowExtra? }`
 * @param {ToolCall[]} actual
 * @returns {TrajectoryResult}
 */
export function checkTrajectory(expected, actual) {
  const { errors, steps } = compile(expected);
  if (errors.length) throw new TypeError(`Invalid expected trajectory: ${errors.join("; ")}`);
  checkCalls(actual);
  const mode = expected.mode;
  const E = steps.length;
  const A = actual.length;
  const table = new Uint8Array(E * A);
  for (let i = 0; i < E; i++)
    for (let j = 0; j < A; j++) table[i * A + j] = stepMatches(steps[i], actual[j]) ? 1 : 0;
  const matches = (i, j) => table[i * A + j] === 1;
  const pair =
    mode === "any-order" ? matchAnyOrder(steps, A, matches) : alignInOrder(steps, A, matches);

  const used = new Uint8Array(A);
  for (const j of pair) if (j >= 0) used[j] = 1;
  const missing = [];
  const outOfOrder = [];
  for (let i = 0; i < E; i++) {
    if (steps[i].optional || pair[i] >= 0) continue;
    // Called, but not where the order allows: the step claims the earliest such call, so that
    // call is reported once, here, and not again as unexpected.
    let witness = -1;
    if (mode !== "any-order")
      for (let j = 0; j < A && witness < 0; j++) if (!used[j] && matches(i, j)) witness = j;
    if (witness >= 0) {
      used[witness] = 1;
      outOfOrder.push(i);
    } else missing.push(i);
  }
  const unexpected = [];
  for (let j = 0; j < A; j++) {
    if (used[j]) continue;
    // exact limits the count, so every leftover call is extra; the other modes only count a call
    // that matches no step at all (a repeat of an expected call is allowed).
    let known = false;
    if (mode !== "exact") for (let i = 0; i < E && !known; i++) known = matches(i, j);
    if (!known) unexpected.push(j);
  }
  const strict = mode === "exact" || expected.allowExtra === false;
  const matched = [];
  let required = 0;
  let matchedRequired = 0;
  for (let i = 0; i < E; i++) {
    if (pair[i] >= 0) matched.push({ expectedIndex: i, actualIndex: pair[i] });
    if (!steps[i].optional) {
      required++;
      if (pair[i] >= 0) matchedRequired++;
    }
  }
  return {
    pass: !missing.length && !outOfOrder.length && (!strict || !unexpected.length),
    mode,
    matched,
    missing,
    unexpected,
    outOfOrder,
    score: required ? matchedRequired / required : 1,
  };
}

// ── Reading a recorded run ──────────────────────────────────────────────────

/** A step stores its arguments as text (cut at 4000 bytes, secrets redacted); parse it back. */
function parseArgs(text) {
  if (typeof text !== "string") return null;
  try {
    const value = JSON.parse(text);
    return plainObject(value) ? value : null;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    // The text was cut, or a redaction broke the JSON: the arguments cannot be read back.
    return null;
  }
}

/**
 * The tool calls of a recorded harness run, in step order: each call the harness ran (executed or
 * failed) with its arguments. Denied calls are left out (a direct denied call writes no step), and
 * so are the loop's own advisor consultations; an agent's ask_advisor call stays. Only reads.
 * @param {string} root
 * @param {string} runId
 * @returns {{ step: number, tool: string, args: Record<string, any> | null, failed: boolean,
 *   via?: string, argsUnreadable?: true }[]}
 */
export function toolCallsFromRun(root, runId) {
  let run;
  try {
    run = readHarnessRun(root, runId);
  } catch (e) {
    // Only a missing record means "no such run"; a broken chain or an unsafe file stays as is.
    if (e?.code === "ENOENT" && String(e.path ?? "").endsWith("record.json"))
      throw new Error(`No recorded harness run "${runId}" in this workspace`);
    throw e;
  }
  if (run.prunedAt)
    throw new Error(
      `Harness run "${runId}" was pruned at ${run.prunedAt}: its step files, with the arguments of its tool calls, are gone`,
    );
  const calls = [];
  for (const { n } of listHarnessSteps(root, runId)) {
    const step = readHarnessStep(root, runId, n);
    if (!step || typeof step.tool !== "string" || step.denied === true) continue;
    if (step.via === "advisor" && step.trigger !== "ask") continue;
    const args = parseArgs(step.args);
    calls.push({
      step: n,
      tool: step.tool,
      args,
      failed: step.failed === true,
      ...(typeof step.via === "string" ? { via: step.via } : {}),
      ...(args === null ? { argsUnreadable: /** @type {const} */ (true) } : {}),
    });
  }
  // Every call the harness ran logs tool.executed or tool.failed (ask_advisor logs neither). Fewer
  // step files than those events means calls are lost, and a short list could pass a check that
  // forbids extra calls, so refuse it instead.
  const ran = run.events.filter((e) => e.type === "tool.executed" || e.type === "tool.failed");
  const stepped = calls.filter((c) => c.via !== "advisor").length;
  if (stepped < ran.length)
    throw new Error(
      `Harness run "${runId}" (status ${run.status}) logged ${ran.length} tool executions but has ${stepped} step files for them; its trajectory is incomplete`,
    );
  return calls;
}
