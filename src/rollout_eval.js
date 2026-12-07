// Offline, paired release decision. A frozen plan pins task definitions, controls
// and both configurations. Neither a template nor a simulation is a measured run.
//
// Below it, the rollout eval runner (`forge eval`): every task runs n times, because one run
// per task cannot tell a flaky harness from a reliable one. pass@k is the chance that at
// least one of k runs passes, pass^k the chance that all k do; a frozen lite set pins a small
// suite by each task's SHA-256 so scores stay comparable over time; a failed recorded run
// becomes a regression task; and two harness profiles are compared at an equal budget on the
// ladder (src/ladder.js).
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { gradeLadder, LADDER_ALPHA, LADDER_LEVELS, passAllN, passAtN } from "./ladder.js";
import { hasSecret, redactSecrets } from "./secrets.js";

const VERSION = 1;
const MIN_TASKS = 20;
const fields = [
  "seconds",
  "costUsd",
  "tokens",
  "toolCalls",
  "newDuplicates",
  "wrongPackages",
  "quality",
];
const nonnegativeInteger = (v) => Number.isSafeInteger(v) && v >= 0;
function value(s, name, max = 500) {
  if (
    typeof s !== "string" ||
    !s.trim() ||
    s.length > max ||
    /[\p{Cc}\p{Cf}]/u.test(s) ||
    hasSecret(s)
  )
    throw new Error(`Expected a short, non-secret ${name}`);
  return s.trim();
}

// Canonical reconstruction makes whitespace and JSON key order immaterial.
export function freezeSuite(raw) {
  if (
    raw?.version !== VERSION ||
    !Array.isArray(raw.tasks) ||
    raw.tasks.length < MIN_TASKS ||
    raw.tasks.length > 1000
  )
    throw new Error("A frozen suite must have 20–1000 tasks and version 1");
  const ids = new Set();
  const tasks = raw.tasks
    .map((t) => {
      const id = value(t?.id, "task ID", 80);
      if (ids.has(id)) throw new Error(`Duplicate task ID ${id}`);
      ids.add(id);
      return {
        id,
        repo: value(t.repo, "repository"),
        revision: value(t.revision, "frozen revision"),
        task: value(t.task, "task"),
        acceptance: value(t.acceptance, "executable acceptance or grading rubric"),
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!["parallel", "routing", "context"].includes(raw.purpose))
    throw new Error("Choose a parallel, routing or context evaluation");
  const spec = {
    version: VERSION,
    purpose: raw.purpose,
    baseline: value(raw.baseline, "baseline configuration"),
    candidate: value(raw.candidate, "candidate configuration"),
    controls: value(raw.controls, "fixed host, model, permissions and test conditions"),
    tasks,
  };
  if (spec.baseline === spec.candidate) throw new Error("The two named configurations must differ");
  const hash = createHash("sha256").update(JSON.stringify(spec)).digest("hex");
  return { spec, hash };
}

function checkMeasurement(m) {
  if (
    !m ||
    typeof m.accepted !== "boolean" ||
    fields.some((f) => typeof m[f] !== "number" || !Number.isFinite(m[f]) || m[f] < 0) ||
    ["tokens", "toolCalls", "newDuplicates", "wrongPackages"].some(
      (f) => !nonnegativeInteger(m[f]),
    ) ||
    m.seconds <= 0 ||
    m.quality > 100
  )
    throw new Error(
      "Each arm needs observed acceptance, positive wall seconds, cost, counts and 0–100 quality",
    );
  return {
    ...Object.fromEntries(fields.map((f) => [f, m[f]])),
    seconds: m.seconds,
    quality: m.quality,
    accepted: m.accepted,
    evidence: value(m.evidence, "log or run reference"),
  };
}

export function checkFrozen(frozen) {
  const result = freezeSuite(frozen?.spec);
  if (result.hash !== frozen.hash)
    throw new Error("The frozen suite hash does not match its contents");
  return result;
}

export function evaluateRollout(frozen, result) {
  const { spec, hash } = checkFrozen(frozen);
  if (result?.suiteHash !== hash)
    throw new Error("Run measurements belong to a different frozen suite");
  if (
    !["observed", "simulation"].includes(result.source) ||
    !Array.isArray(result.runs) ||
    result.runs.length !== spec.tasks.length
  )
    throw new Error("Supply observed or simulation results for every frozen task exactly once");
  const byId = new Map();
  for (const row of result.runs) {
    if (byId.has(row?.id)) throw new Error("Duplicate measured task ID");
    byId.set(row?.id, row);
  }
  const totals = () => Object.fromEntries([...fields, "accepted"].map((f) => [f, 0]));
  const baseline = totals(),
    candidate = totals(),
    regressions = [];
  let faster = 0,
    higherQuality = 0;
  for (const { id } of spec.tasks) {
    const row = byId.get(id);
    if (!row) throw new Error(`Missing measurements for ${id}`);
    const a = checkMeasurement(row.baseline),
      b = checkMeasurement(row.candidate);
    if (a.evidence === b.evidence)
      throw new Error(
        `Use distinct arm evidence locators for ${id} (a shared log can use two line numbers)`,
      );
    for (const f of fields) {
      baseline[f] += a[f];
      candidate[f] += b[f];
    }
    baseline.accepted += Number(a.accepted);
    candidate.accepted += Number(b.accepted);
    if (a.accepted && !b.accepted) regressions.push(id);
    if (b.seconds < a.seconds) faster++;
    if (b.quality > a.quality) higherQuality++;
  }
  const n = spec.tasks.length,
    timeSavedPct = (100 * (baseline.seconds - candidate.seconds)) / baseline.seconds;
  const qualityDelta = (candidate.quality - baseline.quality) / n;
  baseline.quality /= n;
  candidate.quality /= n;
  const qualityHeld = qualityDelta >= 0 && !regressions.length;
  const checks = {
    speedThreshold: timeSavedPct >= 20,
    qualityThreshold: qualityDelta >= 10,
    qualityHeld,
    costReduced: candidate.costUsd < baseline.costUsd,
    tokenVolumeReduced: candidate.tokens < baseline.tokens,
    acceptanceRegressions: regressions,
    wrongPackageCount: candidate.wrongPackages,
    newDuplicateCount: candidate.newDuplicates,
  };
  const meetsTarget =
    spec.purpose === "parallel"
      ? (checks.speedThreshold || checks.qualityThreshold) && !regressions.length
      : spec.purpose === "routing"
        ? checks.costReduced && qualityHeld
        : checks.tokenVolumeReduced && qualityHeld;
  const eligible = meetsTarget && candidate.wrongPackages === 0;
  return {
    suiteHash: hash,
    tasks: n,
    source: result.source,
    purpose: spec.purpose,
    verdict:
      result.source === "simulation" ? "simulation-only" : eligible ? "eligible" : "keep-baseline",
    meetsTarget,
    checks,
    baseline,
    candidate,
    timeSavedPct,
    qualityDelta,
    fasterTasks: faster,
    higherQualityTasks: higherQuality,
  };
}

const blankSpec = () => ({
  version: VERSION,
  purpose: "parallel",
  baseline: "single lead",
  candidate: "lead plus specialists",
  controls: "",
  tasks: Array.from({ length: MIN_TASKS }, (_, i) => ({
    id: `T${String(i + 1).padStart(2, "0")}`,
    repo: "",
    revision: "",
    task: "",
    acceptance: "",
  })),
});
function load(path) {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
      throw new Error("Evaluation input must be a JSON file of at most 4 MiB");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}
function save(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(path);
}

export function rolloutCommand(args) {
  const [action, input, output] = args;
  if (action === "init" && args.length === 2) return save(input, blankSpec());
  if (action === "freeze" && args.length === 3) return save(output, freezeSuite(load(input)));
  if (action === "template" && args.length === 3) {
    const { spec, hash } = checkFrozen(load(input));
    const blank = Object.fromEntries([...fields, "accepted", "evidence"].map((f) => [f, null]));
    return save(output, {
      suiteHash: hash,
      source: "observed",
      runs: spec.tasks.map((t) => ({ id: t.id, baseline: { ...blank }, candidate: { ...blank } })),
    });
  }
  if (action === "compare" && args.length === 3) {
    console.log(JSON.stringify(evaluateRollout(load(input), load(output)), null, 2));
    return;
  }
  throw new Error(
    "Use forge team evaluate init <suite>, freeze <suite> <frozen>, template <frozen> <runs>, or compare <frozen> <runs>",
  );
}

// ------------------------------------------------------------------ the eval runner

const EVAL_VERSION = 1;
/** A task id is also a file-safe, argument-safe name: no leading "-", no "/", no "..". */
const TASK_ID = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,79}$/;
/** Harness profile and route ids, as the job queue accepts them (src/harness_jobs.js). */
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
export const MAX_REPEATS = 100;
const MAX_TASKS = 1000;

function checkCounts(n, c, k) {
  if (
    !Number.isSafeInteger(n) ||
    !Number.isSafeInteger(c) ||
    !Number.isSafeInteger(k) ||
    n < 1 ||
    c < 0 ||
    c > n ||
    k < 1 ||
    k > n
  )
    throw new Error(
      `Need whole numbers with 0 ≤ passes ≤ runs and 1 ≤ k ≤ runs (got ${n} runs, ${c} passes, k = ${k})`,
    );
}
/** pass@k, unbiased (Chen et al. 2021): 1 − C(n−c,k)/C(n,k) from n runs with c passes. */
export function passAtK(n, c, k) {
  checkCounts(n, c, k);
  return passAtN(n, c, k);
}
/** pass^k: C(c,k)/C(n,k), the chance that k runs drawn from the n all pass. */
export function passHatK(n, c, k) {
  checkCounts(n, c, k);
  return passAllN(n, c, k);
}

function text(s, name, max) {
  // NUL and ESC would corrupt a terminal or a file name; newlines and tabs are fine in a task.
  if (
    typeof s !== "string" ||
    !s.trim() ||
    s.length > max ||
    s.includes("\0") ||
    s.includes("\u001b")
  )
    throw new Error(`Expected a ${name} of 1–${max} characters`);
  if (hasSecret(s)) throw new Error(`The ${name} contains secret-shaped material`);
  return s;
}
function taskId(id) {
  if (typeof id !== "string" || !TASK_ID.test(id))
    throw new Error(
      `Invalid task id ${JSON.stringify(String(id).slice(0, 90))}: use letters, digits, _ : - (at most 80, not starting with - )`,
    );
  return id;
}
/** @typedef {{id: string, task: string, acceptance: string[], profile?: string,
 *   source?: {run: string, status: string, reason?: string}}} EvalTask */
/** @returns {EvalTask} */
function checkTask(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) throw new Error("Each task is an object");
  const acceptance = t.acceptance ?? [];
  if (!Array.isArray(acceptance) || acceptance.length > 32)
    throw new Error("acceptance is a list of at most 32 criteria");
  if (t.profile !== undefined && (typeof t.profile !== "string" || !NAME.test(t.profile)))
    throw new Error("Invalid harness profile name");
  /** @type {EvalTask} */
  const out = {
    id: taskId(t.id),
    task: text(t.task, "task", 16384),
    acceptance: acceptance.map((a) => text(a, "acceptance criterion", 2048)),
    ...(t.profile === undefined ? {} : { profile: t.profile }),
  };
  if (t.source !== undefined) {
    const src = t.source;
    if (!src || typeof src !== "object" || Array.isArray(src))
      throw new Error("source is an object");
    out.source = {
      run: text(src.run, "source run id", 120),
      status: text(src.status, "source status", 80),
      ...(src.reason === undefined ? {} : { reason: text(src.reason, "source reason", 500) }),
    };
  }
  return out;
}

/** A validated eval suite: {version: 1, tasks: [{id, task, acceptance, profile?, source?}]}. */
export function checkEvalSuite(raw) {
  if (raw?.version !== EVAL_VERSION) throw new Error("An eval suite has version 1");
  if (!Array.isArray(raw.tasks) || raw.tasks.length < 1 || raw.tasks.length > MAX_TASKS)
    throw new Error(`An eval suite has 1–${MAX_TASKS} tasks`);
  const ids = new Set();
  const tasks = raw.tasks.map((t) => {
    const task = checkTask(t);
    if (ids.has(task.id)) throw new Error(`Duplicate task id ${task.id}`);
    ids.add(task.id);
    return task;
  });
  return { version: EVAL_VERSION, tasks };
}

/** SHA-256 of a task's content, rebuilt in a fixed key order (JSON key order is immaterial). */
export function taskDigest(task) {
  const t = checkTask(task);
  const canonical = {
    id: t.id,
    task: t.task,
    acceptance: t.acceptance,
    profile: t.profile ?? null,
    source: t.source
      ? { run: t.source.run, status: t.source.status, reason: t.source.reason ?? null }
      : null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Freeze a lite set: the named tasks (default all) with each one's SHA-256. */
export function freezeLite(suite, ids = suite.tasks.map((t) => t.id)) {
  const byId = new Map(suite.tasks.map((t) => [t.id, t]));
  if (!Array.isArray(ids) || !ids.length)
    throw new Error("Name at least one task for the lite set");
  if (new Set(ids).size !== ids.length) throw new Error("A lite set names each task once");
  return {
    version: EVAL_VERSION,
    tasks: ids.map((id) => {
      const task = byId.get(taskId(id));
      if (!task) throw new Error(`Task ${id} is not in the suite`);
      return { id, sha256: taskDigest(task) };
    }),
  };
}

function checkLite(raw) {
  if (raw?.version !== EVAL_VERSION || !Array.isArray(raw.tasks) || !raw.tasks.length)
    throw new Error("A lite set has version 1 and at least one task");
  if (raw.tasks.length > MAX_TASKS) throw new Error(`A lite set has at most ${MAX_TASKS} tasks`);
  const ids = new Set();
  return raw.tasks.map((t) => {
    if (typeof t?.sha256 !== "string" || !SHA256.test(t.sha256))
      throw new Error("Each lite task carries a lowercase hex SHA-256");
    if (ids.has(taskId(t.id))) throw new Error(`The lite set names ${t.id} twice`);
    ids.add(t.id);
    return { id: t.id, sha256: t.sha256 };
  });
}

/**
 * The lite tasks of a suite. Every frozen task must still be in the suite with the content it
 * had when frozen; otherwise this refuses, naming the task, unless `refreeze` accepts the new
 * content (and drops tasks that left the suite). Returns the tasks, the lite set to keep and
 * the ids whose hash changed or that were dropped.
 */
export function liteTasks(suite, lite, { refreeze = false } = {}) {
  const frozen = checkLite(lite);
  const byId = new Map(suite.tasks.map((t) => [t.id, t]));
  const tasks = [];
  const kept = [];
  const changed = [];
  for (const { id, sha256 } of frozen) {
    const task = byId.get(id);
    if (!task) {
      if (!refreeze)
        throw new Error(
          `The frozen lite task "${id}" is no longer in the suite. Restore it, or pass --refreeze to drop it from the lite set.`,
        );
      changed.push(id);
      continue;
    }
    const now = taskDigest(task);
    if (now !== sha256) {
      if (!refreeze)
        throw new Error(
          `The frozen lite task "${id}" changed since it was frozen (SHA-256 ${sha256.slice(0, 12)}…, now ${now.slice(0, 12)}…). Scores before and after would not be comparable. Restore the task, or pass --refreeze to accept its new content.`,
        );
      changed.push(id);
    }
    tasks.push(task);
    kept.push({ id, sha256: now });
  }
  if (!tasks.length) throw new Error("No lite task is left in the suite; freeze a new lite set");
  return { tasks, lite: { version: EVAL_VERSION, tasks: kept }, changed };
}

/**
 * Run every task `repeats` times, one after another. `run(task, {attempt, arm})` resolves to
 * {passed, tokens, costUsd?, runId?}; a thrown error stops the eval (an infrastructure
 * failure is not a task failure).
 */
export async function runRepeats({ tasks, repeats, run, arm = "default" }) {
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS)
    throw new Error(`repeats must be a whole number from 1 to ${MAX_REPEATS}`);
  const records = [];
  for (const task of tasks)
    for (let attempt = 1; attempt <= repeats; attempt++) {
      const r = await run(task, { attempt, arm });
      if (typeof r?.passed !== "boolean")
        throw new Error(`The runner must report passed: true/false (task ${task.id})`);
      if (!(typeof r.tokens === "number" && Number.isFinite(r.tokens) && r.tokens >= 0))
        throw new Error(`The runner must report non-negative tokens (task ${task.id})`);
      const costUsd = Number.isFinite(r.costUsd) && r.costUsd >= 0 ? r.costUsd : 0;
      records.push({
        id: task.id,
        attempt,
        passed: r.passed,
        tokens: r.tokens,
        costUsd,
        ...(typeof r.runId === "string" ? { runId: r.runId } : {}),
      });
    }
  return records;
}

/** pass@k and pass^k per task and their means over tasks, from repeat records. */
export function summarizeRepeats(records, k) {
  /** @type {Map<string, {n: number, c: number, tokens: number}>} */
  const byId = new Map();
  for (const r of records) {
    const t = byId.get(r.id) ?? { n: 0, c: 0, tokens: 0 };
    t.n++;
    t.c += Number(r.passed);
    t.tokens += r.tokens;
    byId.set(r.id, t);
  }
  if (!byId.size) throw new Error("No runs to summarize");
  const tasks = [...byId].map(([id, t]) => ({
    id,
    n: t.n,
    c: t.c,
    passAtK: passAtK(t.n, t.c, k),
    passHatK: passHatK(t.n, t.c, k),
    tokens: t.tokens,
  }));
  const mean = (f) => tasks.reduce((s, t) => s + t[f], 0) / tasks.length;
  return {
    k,
    runs: records.length,
    tokens: records.reduce((s, r) => s + r.tokens, 0),
    costUsd: records.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    passAtK: mean("passAtK"),
    passHatK: mean("passHatK"),
    tasks,
  };
}

/**
 * Harness A/B: the same tasks, `repeats` runs each, under arm a (the baseline) and arm b (the
 * candidate), each arm a profile of one harness. The ladder grades b's runs against a's as
 * independent runs at an equal token budget; b wins only on a level the ladder clears.
 */
export async function compareArms({ tasks, repeats, k, a, b, alpha = LADDER_ALPHA }) {
  if (!a?.name || !b?.name || a.name === b.name)
    throw new Error("The two arms must name different harness profiles");
  const ra = await runRepeats({ tasks, repeats, run: a.run, arm: a.name });
  const rb = await runRepeats({ tasks, repeats, run: b.run, arm: b.name });
  const rows = (records) => records.map((r) => ({ id: r.id, correct: r.passed, tokens: r.tokens }));
  const ladder = gradeLadder({ group: rows(rb), pool: rows(ra), alpha });
  const winner = ladder.level >= 1 ? b.name : null;
  return {
    k,
    repeats,
    tasks: tasks.length,
    a: { name: a.name, ...summarizeRepeats(ra, k) },
    b: { name: b.name, ...summarizeRepeats(rb, k) },
    ladder,
    winner,
    verdict: winner
      ? `${b.name} beats ${a.name} at an equal budget (ladder level ${ladder.level}: ${LADDER_LEVELS[ladder.level]})`
      : `no evidence that ${b.name} beats ${a.name} at an equal budget (ladder level 0)`,
  };
}

const UNFINISHED = new Set(["running", "pending", "approval_pending"]);
/**
 * A regression task from a failed recorded harness run (src/harness_trace.js readHarnessRun).
 * Every string it writes is redacted. The default id is derived from a digest of the run id,
 * so a run id never has to be a safe file or task name itself.
 */
export function failureTask(record, { id = undefined } = {}) {
  if (!record || typeof record !== "object" || typeof record.id !== "string")
    throw new Error("Expected a recorded harness run");
  if (record.status === "done" && record.evidence?.ok === true)
    throw new Error(
      `Run ${redactSecrets(record.id)} passed; only a failed run becomes a regression task`,
    );
  if (UNFINISHED.has(record.status))
    throw new Error(`Run ${redactSecrets(record.id)} has not finished (${record.status})`);
  const request = record.request ?? {};
  const clean = (s, max) => redactSecrets(String(s ?? "")).slice(0, max);
  const task = {
    id:
      id === undefined
        ? `regression-${createHash("sha256").update(record.id).digest("hex").slice(0, 12)}`
        : taskId(id),
    task: clean(request.task, 16384),
    acceptance: (Array.isArray(request.acceptance) ? request.acceptance : [])
      .slice(0, 32)
      .map((a) => clean(a, 2048))
      .filter((a) => a.trim()),
    ...(typeof request.profile === "string" && NAME.test(request.profile)
      ? { profile: redactSecrets(request.profile) }
      : {}),
    source: {
      run: clean(record.id, 120),
      status: clean(record.status ?? "unknown", 80) || "unknown",
      ...(record.reason ? { reason: clean(record.reason, 500) } : {}),
    },
  };
  if (!task.task.trim()) throw new Error("The run recorded no task text");
  return checkTask(task);
}
