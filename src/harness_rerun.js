// forge harness replay --rerun: run a recorded run again against the current harness and
// compare the outcomes. The run's recorded model decisions are played back (the tool calls it
// asked for, its answers, its checkpoint verdicts); the current policy, gate, validators,
// budgets and loop decide what happens to them; every tool output and every verification
// verdict is served from the trace. Nothing runs: no tool executor, no command, no network and
// no model call. The rerun's own record lives in memory (memoryHarnessRun), so no file is
// written either. What a trace does not hold (arguments cut at 4000 characters, a draft that
// failed verification, an advisor's reasoning) is reported in `notReplayed`, never guessed.
// The loop is reached through src/harness_runtime_core.js, the one module that calls it.
import { runScriptTool, SCRIPT_BUDGET } from "./harness_codemode.js";
import { createHarnessHooks } from "./harness_hooks.js";
import { readStepTool, rerunHarnessLoop } from "./harness_runtime_core.js";
import {
  harnessDigest,
  listHarnessSteps,
  memoryHarnessRun,
  readHarnessRun,
  readHarnessStep,
} from "./harness_trace.js";

/** A stop the loop records as the run's status. Zero usage: nothing was spent. */
const stop = (status, message) =>
  Object.assign(new Error(message), { status, usage: { tokens: 0, costUsd: 0 } });
const callKey = (name, args) => harnessDigest([name, harnessDigest(args)]);
const direct = (e) => !e.data?.via;

/** A recorded string parsed as JSON; undefined when it is not a string or not JSON (an output
 *  cut at its byte cap, or text). */
function parseJson(text) {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The arguments a step recorded, and whether they are the exact ones (the digest matches). */
function stepArgs(step) {
  const args = parseJson(step?.args);
  return args && typeof args === "object" && !Array.isArray(args)
    ? { args, exact: harnessDigest(args) === step.argsDigest }
    : { args: {}, exact: false };
}

/** @typedef {{name: string, args: any, exact: boolean, argsDigest?: string, step: any}} RecordedCall */
/** @typedef {{tokens: number, costUsd: number, error?: string}} Bill */
/** @typedef {Bill & {turn?: number, calls: RecordedCall[], final: boolean, unknown?: boolean,
 *   text?: string}} Turn */

/**
 * The recorded model decisions, rebuilt from the event trace and the step files: one entry
 * per code turn (its tool calls in order, or a final answer), the checkpoint replies, the
 * verification verdicts and the approval decisions, in the order the run met them.
 * @param {any} view the recorded run (readHarnessRun)
 * @param {any[]} steps its full step records
 */
export function recordedScript(view, steps) {
  const byAttempt = new Map();
  const byNumber = new Map();
  for (const st of steps) {
    byNumber.set(st.n, st);
    if (!st.via && typeof st.attempt === "string") byAttempt.set(st.attempt, st);
  }
  /** @type {Turn[]} */
  const code = [];
  /** @type {Bill[]} */
  const checkpoints = [];
  const verdicts = [],
    approvals = [];
  /** @type {Turn|null} */
  let turn = null;
  /** @type {Bill|null} */
  let pending = null;
  let open = null;
  /** @returns {RecordedCall} */
  const unrecorded = (tool, argsDigest) => ({
    name: tool,
    args: {},
    exact: false,
    argsDigest,
    step: null,
  });
  /** @returns {RecordedCall} */
  const fromStep = (tool, step, argsDigest) => {
    const { args, exact } = stepArgs(step);
    return { name: tool, args, exact, argsDigest: step?.argsDigest ?? argsDigest, step };
  };
  // A call stopped at an approval that was never granted executed nothing and left no step.
  const settleOpen = () => {
    if (open && turn) turn.calls.push(unrecorded(open.tool, open.argsDigest));
    open = null;
  };
  for (const e of view.events) {
    const d = e.data ?? {};
    if (e.type === "provider.started") {
      settleOpen();
      if (d.step === "code") {
        turn = { turn: d.turn, calls: [], final: false, tokens: 0, costUsd: 0 };
        pending = turn;
        code.push(turn);
      } else {
        pending = { tokens: 0, costUsd: 0 };
        checkpoints.push(pending);
      }
    } else if (e.type === "provider.completed" && pending) {
      pending.tokens = Number.isSafeInteger(d.tokens) ? d.tokens : 0;
      pending.costUsd = Number.isFinite(d.costUsd) ? d.costUsd : 0;
      pending = null;
    } else if (e.type === "provider.failed" && pending) {
      pending.error = typeof d.error === "string" && d.error ? d.error : "Provider failed";
      pending = null;
    } else if (e.type === "verify.started") {
      if (turn) turn.final = true;
    } else if (e.type === "verify.passed" || e.type === "verify.failed") {
      verdicts.push({
        ok: e.type === "verify.passed",
        output: d.output,
        command: d.command,
        scope: d.scope,
        fingerprint: d.fingerprint,
      });
    }
    // The calls of the current turn. A script's own calls are served with the script.
    if (!turn || !direct(e)) continue;
    if (e.type === "tool.executed" || e.type === "tool.failed") {
      if (open?.tool === d.tool) open = null;
      turn.calls.push(fromStep(d.tool, byAttempt.get(d.attempt), d.argsDigest));
    } else if (e.type === "gate.denied") {
      turn.calls.push(unrecorded(d.tool, d.argsDigest));
    } else if (e.type === "gate.approval_requested") {
      approvals.push({ tool: d.tool, argsDigest: d.argsDigest, status: d.status });
      open = d.status === "granted" ? null : { tool: d.tool, argsDigest: d.argsDigest };
    } else if (e.type === "advisor.consulted" && d.trigger === "ask") {
      turn.calls.push(fromStep("ask_advisor", byNumber.get(d.step), undefined));
    } else if (e.type === "advisor.refused" && d.trigger === "ask") {
      turn.calls.push(unrecorded("ask_advisor", undefined));
    }
  }
  settleOpen();
  // The call that tripped the repeat limit closed the run before any event named it: it was
  // identical to an earlier call of the same tool.
  const last = code.at(-1);
  const repeated = /^Repeated (.+) with identical arguments$/.exec(view.reason ?? "")?.[1];
  if (view.status === "stuck_repeat" && last && repeated) {
    const prior = code
      .flatMap((t) => t.calls)
      .reverse()
      .find((c) => c.name === repeated);
    if (prior) last.calls.push({ ...prior });
  }
  // A code turn returns tool calls or an answer. With no call recorded, the turn answered (a
  // later turn followed, or verification started); the last one may also have been cut short
  // before its reply was recorded, and then the rerun stops there rather than guess.
  for (const [i, t] of code.entries()) {
    if (t.error || t.calls.length || t.final) continue;
    if (i < code.length - 1) t.final = true;
    else t.unknown = true;
  }
  const finals = code.filter((t) => t.final);
  for (const t of finals)
    t.text =
      t === finals.at(-1) && view.status === "done" && typeof view.answer === "string"
        ? view.answer
        : `[rerun] the text of turn ${t.turn}'s answer is not recorded`;
  // An approval asked twice (pending, then decided after a resume) counts once, as decided.
  const decided = [];
  for (const a of approvals) {
    const earlier = [...decided]
      .reverse()
      .find((r) => r.tool === a.tool && r.argsDigest === a.argsDigest && r.status === "pending");
    if (earlier) earlier.status = a.status;
    else decided.push({ ...a });
  }
  return { code, checkpoints, verdicts, approvals: decided };
}

/** The model, played back: each code turn as recorded, each checkpoint as recorded. */
function playback(script, view) {
  const code = [...script.code],
    checkpoints = [...script.checkpoints];
  const lastCheckpoint = checkpoints.at(-1);
  return async ({ step }) => {
    if (step !== "code") {
      const cp = checkpoints.shift();
      if (cp?.error) throw new Error(cp.error);
      const bill = { tokens: cp?.tokens ?? 0, costUsd: cp?.costUsd ?? 0, route: "rerun" };
      // A recorded run that a checkpoint stopped (drift) or that got an invalid verdict.
      if (cp && cp === lastCheckpoint && view.status === "checkpoint_failed")
        return { finalText: "[rerun] the recorded checkpoint verdict was invalid", ...bill };
      const verdict =
        cp && cp === lastCheckpoint && view.status === "drift"
          ? { verdict: "stop", next: view.reason }
          : { verdict: "continue", next: "[rerun] continue as recorded" };
      return { finalText: JSON.stringify(verdict), ...bill };
    }
    const t = code.shift();
    if (!t) throw stop("replay_exhausted", "The recorded run has no further model turn to play");
    if (t.unknown)
      throw stop("replay_exhausted", `The recorded run stopped before turn ${t.turn}'s reply`);
    if (t.error) throw new Error(t.error);
    const bill = { tokens: t.tokens, costUsd: t.costUsd, route: "rerun" };
    return t.final
      ? { finalText: t.text, ...bill }
      : {
          toolCalls: t.calls.map((c) => ({ name: c.name, args: structuredClone(c.args) })),
          ...bill,
        };
  };
}

/** A recorded output as the tool returned it: the JSON value when it parses back exactly. */
function revive(step) {
  const value = parseJson(step.output);
  return value !== undefined && harnessDigest(value) === step.resultDigest ? value : step.output;
}

/** The current tool descriptors with every executor replaced by the recorded outputs. */
function servedTools(tools, script, { codeMode, budget }) {
  const queues = new Map();
  for (const t of script.code)
    for (const c of t.calls) {
      if (!c.step) continue;
      const k = callKey(c.name, c.args);
      if (!queues.has(k)) queues.set(k, []);
      queues.get(k).push(c.step);
    }
  const counter = { served: 0 };
  const serve = (name) => async (args) => {
    const step = queues.get(callKey(name, args))?.shift();
    if (!step)
      throw new Error(
        `No recorded output for this ${name} call: a rerun serves recorded outputs and never runs a tool`,
      );
    counter.served++;
    if (step.failed) throw new Error(String(step.output));
    return revive(step);
  };
  const wrap = (t) => ({
    ...t,
    execute: serve(t.name),
    ...(typeof t.executeSandbox === "function" ? { executeSandbox: serve(t.name) } : {}),
  });
  const served = tools.map(wrap);
  const names = new Set(served.map((t) => t.name));
  const recorded = new Set(script.code.flatMap((t) => t.calls.map((c) => c.name)));
  // The loop's own tools: read_step pages back a step (served too), and run_script exists only
  // when the current harness has Code Mode on (its script is served whole, never run).
  if (recorded.has("read_step") && !names.has("read_step"))
    served.push({ ...readStepTool(null), execute: serve("read_step") });
  if (codeMode && recorded.has("run_script") && !names.has("run_script")) {
    served.push(
      runScriptTool(serve("run_script"), {
        scriptTimeoutMs: budget?.scriptTimeoutMs ?? SCRIPT_BUDGET.scriptTimeoutMs.default,
        scriptMaxOutputBytes:
          budget?.scriptMaxOutputBytes ?? SCRIPT_BUDGET.scriptMaxOutputBytes.default,
      }),
    );
  }
  return { tools: served, counter };
}

/** Approvals as the recorded run met them: granted, denied, expired or still pending. */
function recordedApprovals(rows) {
  let n = 0;
  return {
    request(binding) {
      const digest = harnessDigest(binding.call.args);
      const free = (r) => !r.used && r.tool === binding.call.name;
      const row = rows.find((r) => free(r) && r.argsDigest === digest) ?? rows.find((r) => free(r));
      if (row) row.used = true;
      return { id: `rerun-approval-${++n}`, status: row?.status ?? "pending" };
    },
    consume: () => true,
  };
}

/** What a run did, in the terms two runs are compared by. */
export function runOutcome(view) {
  const events = view.events ?? [];
  const u = view.usage ?? {};
  return {
    status: view.status,
    reason: view.reason,
    usage: {
      turns: u.turns,
      toolCalls: u.toolCalls,
      repairs: u.repairs,
      tokens: u.tokens,
      costUsd: u.costUsd,
    },
    calls: events
      .filter((e) => (e.type === "tool.executed" || e.type === "tool.failed") && direct(e))
      .map((e) => ({
        tool: e.data.tool,
        argsDigest: e.data.argsDigest,
        failed: e.type === "tool.failed",
      })),
    denied: events
      .filter((e) => e.type === "gate.denied" && direct(e))
      .map((e) => ({ tool: e.data.tool, reason: e.data.reason })),
    verifications: events
      .filter((e) => e.type === "verify.passed" || e.type === "verify.failed")
      .map((e) => e.type === "verify.passed"),
  };
}

/** Each way two outcomes differ; a list differs at its first unequal entry. */
export function compareOutcomes(a, b) {
  const out = [];
  const same = (x, y) => harnessDigest(x ?? null) === harnessDigest(y ?? null);
  if (a.status !== b.status) out.push({ field: "status", recorded: a.status, rerun: b.status });
  for (const k of Object.keys(a.usage))
    if (!same(a.usage[k], b.usage[k]))
      out.push({ field: `usage.${k}`, recorded: a.usage[k], rerun: b.usage[k] });
  for (const field of ["calls", "denied", "verifications"]) {
    const x = a[field],
      y = b[field];
    const at = Array.from({ length: Math.max(x.length, y.length) }, (_, i) => i).find(
      (i) => !same(x[i], y[i]),
    );
    if (at !== undefined) out.push({ field, at, recorded: x[at] ?? null, rerun: y[at] ?? null });
  }
  return out;
}

/**
 * Re-run recorded run `id` against the harness given here and compare it with the recording.
 * @param {string} root
 * @param {string} id
 * @param {{policy: any, tools: any[], budget?: any, policyDigest?: string, codeMode?: boolean,
 *   modelId?: string, notes?: string[]}} options the current harness: its policy, its tool
 *   descriptors (their executors are never called), and its budget (default: the run's own)
 */
export async function rerunHarnessRun(root, id, options) {
  const { policy, tools } = options ?? {};
  if (!policy?.profiles || !Array.isArray(tools))
    throw new Error("A rerun needs the current harness policy and tool descriptors");
  const view = readHarnessRun(root, id);
  if (view.prunedAt)
    throw new Error(
      `Run ${id} was pruned at ${view.prunedAt}: its tool outputs are gone, so a rerun has nothing to serve`,
    );
  const steps = listHarnessSteps(root, id).map((s) => readHarnessStep(root, id, s.n));
  const script = recordedScript(view, steps);
  const budget = options.budget ?? view.budget;
  const served = servedTools(tools, script, { codeMode: options.codeMode === true, budget });
  const record = memoryHarnessRun(id);
  const verdicts = [...script.verdicts];
  const result = await rerunHarnessLoop({
    root,
    request: { ...structuredClone(view.request), id },
    record,
    policy,
    policyDigest: options.policyDigest,
    budget,
    model: playback(script, view),
    modelId: options.modelId ?? view.modelProfile?.model ?? "",
    tools: served.tools,
    verify: async () =>
      verdicts.shift() ?? {
        ok: false,
        command: "rerun",
        output: "No recorded verification left to serve: a rerun runs no checks",
      },
    approvals: recordedApprovals(script.approvals),
    hooks: createHarnessHooks(),
  });
  const recorded = runOutcome(view);
  const rerun = runOutcome(result);
  const differences = compareOutcomes(recorded, rerun);
  const calls = script.code.flatMap((t) => t.calls);
  const offered = new Set(served.tools.map((t) => t.name));
  const notReplayed = [
    ...(options.notes ?? []),
    ...[...new Set(calls.filter((c) => !c.exact).map((c) => c.name))].map(
      (name) => `${name}: arguments not recorded in full; the call was played with what was kept`,
    ),
    ...[...new Set(calls.map((c) => c.name).filter((n) => !offered.has(n)))].map(
      (name) => `${name}: not a tool of the current harness, so its recorded calls are refused`,
    ),
    ...(view.events.some((e) => e.type.startsWith("advisor."))
      ? ["advisor consultations are not re-run"]
      : []),
    "elapsed time is not replayed: the time budget does not bind a rerun",
  ];
  return {
    id,
    same: differences.length === 0,
    differences,
    recorded,
    rerun,
    served: served.counter.served,
    notReplayed,
  };
}

/** The CLI's rerun: the harness as it now stands in this worktree, trusted or not (a rerun
 *  runs nothing, so an edit can be tried before `harness trust`). Extensions are not loaded:
 *  loading one runs its code. `adapters.skills.tools(root)` adds approved skill tools (forge's
 *  are FORGE_HARNESS_ADAPTERS in src/harness_runtime.js); the core alone has the built-in ones.
 * @param {string} root @param {string} id
 * @param {{skills?: {tools?: Function}}} [adapters] */
export async function rerunProjectHarness(root, id, adapters = {}) {
  const { harnessBudget, loadHarnessConfig } = await import("./harness_config.js");
  const { createHarnessTools } = await import("./harness_tools.js");
  const config = loadHarnessConfig(root, { trusted: false });
  const view = readHarnessRun(root, id);
  const skillTools = adapters.skills?.tools ? adapters.skills.tools(root) : [];
  return rerunHarnessRun(root, id, {
    policy: config.policy,
    policyDigest: config.digest,
    tools: [...createHarnessTools(), ...skillTools],
    codeMode: config.policy.codeMode === true,
    budget: harnessBudget(config, view.request?.priority ?? "P1", {}),
    notes: ["harness extensions are not loaded on a rerun: their tools and hooks are absent"],
  });
}
