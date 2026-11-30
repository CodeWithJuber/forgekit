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
// pattern. JavaScript's engine backtracks, so these cap the polynomial cost the structure check
// below leaves; 4096 sits just above the 4000 bytes the harness keeps of a step's arguments.
export const MAX_PATTERN_LENGTH = 256;
export const MAX_MATCH_INPUT = 4096;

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

// ── Pattern safety ──────────────────────────────────────────────────────────

/** The quantifier at `i` (`*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`): its length and whether it can
 * repeat its atom, or null when there is none (a `{` that is not a quantifier is a literal). */
function quantifierAt(src, i) {
  const c = src[i];
  if (c === "*" || c === "+") return { length: 1, repeats: true };
  if (c === "?") return { length: 1, repeats: false };
  if (c !== "{") return null;
  let j = i + 1;
  const digits = () => {
    const from = j;
    while (j < src.length && src[j] >= "0" && src[j] <= "9") j++;
    return src.slice(from, j);
  };
  const min = digits();
  if (!min) return null;
  let max = min;
  if (src[j] === ",") {
    j++;
    max = digits(); // "" means no upper bound
  }
  if (src[j] !== "}") return null;
  return { length: j + 1 - i, repeats: max === "" || Number(max) > 1 };
}

/** Where a group's body starts, `i` being just after its `(`: past `?:`, `?=`, `?!`, `?<=`,
 * `?<!`, `?<name>` or a modifier prefix such as `?i:`. */
function groupBodyStart(src, i) {
  if (src[i] !== "?") return i;
  const next = src[i + 1];
  if (next === ":" || next === "=" || next === "!") return i + 2;
  if (next === "<") {
    if (src[i + 2] === "=" || src[i + 2] === "!") return i + 3;
    const end = src.indexOf(">", i + 2);
    return end < 0 ? src.length : end + 1;
  }
  let j = i + 1;
  while (j < src.length && (src[j] === "-" || (src[j] >= "a" && src[j] <= "z"))) j++;
  return src[j] === ":" ? j + 1 : j;
}

/**
 * Why a pattern is refused, or null. One left-to-right pass, no regular expression of its own over
 * the pattern. It refuses the shapes that backtrack exponentially: a backreference, and a group
 * repeated by `*`, `+` or `{n,m}` that itself holds a quantifier or an alternation ((a+)+,
 * (a|aa)*, (\w+\s?)*). Overlapping quantifiers in sequence (.*a.*b) stay polynomial and are
 * bounded by MAX_PATTERN_LENGTH and MAX_MATCH_INPUT instead. Syntax errors are left to RegExp.
 * @param {string} src
 */
function patternProblem(src) {
  if (src.length > MAX_PATTERN_LENGTH) return `longer than ${MAX_PATTERN_LENGTH} characters`;
  // One frame per open group; frames[0] is the whole pattern. `nested` is set once the group holds
  // a quantifier or an alternation, directly or in a group inside it.
  const frames = [{ nested: false }];
  let closed = null; // the group that ended right before position i, if any
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const group = closed;
    closed = null;
    if (c === "\\") {
      const next = src[i + 1] ?? "";
      if ((next >= "1" && next <= "9") || (next === "k" && src[i + 2] === "<"))
        return "it holds a backreference";
      i += 2;
    } else if (c === "[") {
      i++;
      if (src[i] === "^") i++;
      while (i < src.length && src[i] !== "]") i += src[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "(") {
      frames.push({ nested: false });
      i = groupBodyStart(src, i + 1);
    } else if (c === ")") {
      // An unbalanced ")" is a syntax error RegExp reports; the scan just carries on.
      const done = frames.length > 1 ? frames.pop() : { nested: false };
      if (done.nested) frames[frames.length - 1].nested = true;
      closed = done;
      i++;
    } else if (c === "|") {
      frames[frames.length - 1].nested = true;
      i++;
    } else {
      const q = quantifierAt(src, i);
      if (!q) {
        i++;
        continue;
      }
      if (q.repeats && group?.nested)
        return "it repeats a group that holds a quantifier or an alternation (exponential backtracking)";
      frames[frames.length - 1].nested = true;
      i += q.length;
      if (src[i] === "?") i++; // a lazy quantifier's "?" is not a second quantifier
    }
  }
  return null;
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
  const problem = patternProblem(want.match);
  if (problem) {
    errors.push(`${at}.match: refused, ${problem}`);
    return null;
  }
  let re;
  try {
    re = new RegExp(want.match);
  } catch (e) {
    errors.push(`${at}.match: not a valid regular expression (${e.message})`);
    return null;
  }
  return (value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return typeof text === "string" && text.length <= MAX_MATCH_INPUT && re.test(text);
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
