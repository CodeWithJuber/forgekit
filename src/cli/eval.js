// forge CLI — `forge eval`: rollout evals of the harness (src/rollout_eval.js).
//
//   run           every task of the suite (or its frozen lite set) `--repeats` times; pass@k and
//                 pass^k per task and overall
//   ab            the same tasks under two harness profiles on one route, graded on the
//                 equal-budget ladder (src/ladder.js)
//   freeze        write the lite set: task ids and each task's SHA-256
//   add-failure   a failed recorded harness run → a redacted regression task in the suite
//
// The suite and its lite set are plain JSON in the repository (default .forge/evals/), so a
// review sees every change to them. Runs go through the project's trusted harness
// (src/harness_runtime.js); each one is a recorded harness run, so a failed attempt can be fed
// back with add-failure. Tests pass `runner` and `root` instead of using the real harness.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BRAND } from "../brand.js";
// One bounded, symlink-refusing JSON reader for CLI inputs, shared with forge certify.
import { inputJson } from "./certify.js";

const SUITE_CAP = 4 * 1024 * 1024;
const DEFAULT_REPEATS = 3;

const suiteFile = (root, given) =>
  given ? resolve(process.cwd(), given) : join(root, ".forge", "evals", "suite.json");
const liteFile = (suite) => suite.replace(/(\.json)?$/i, ".lite.json");

const missing = (path) => {
  try {
    lstatSync(path);
    return false;
  } catch (err) {
    if (/** @type {{code?: string}} */ (err).code === "ENOENT") return true;
    throw err;
  }
};

/** Replace a JSON file atomically; never through a symbolic link or onto a non-file. */
function writeJsonFile(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  if (!missing(path) && !lstatSync(path).isFile())
    throw new Error(`${path} is not a regular file (a symbolic link?); refusing to write it`);
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", mode: 0o644 });
  try {
    renameSync(temp, path);
  } catch (err) {
    unlinkSync(temp);
    throw err;
  }
}

/**
 * The real runner: one recorded harness run per attempt, judged by its own verification. Each
 * attempt works in a fresh git worktree of HEAD (`.forge/worktrees/evals/<uuid>`), thrown away
 * after it, so no repeat starts from an earlier attempt's edits. The run's record, approvals and
 * trust stay with the project. Tests pass `runHarness` in place of runProjectHarness.
 * @param {string} root
 * @param {Function} [runHarness]
 */
async function harnessRunner(root, runHarness) {
  const run = runHarness ?? (await import("../harness_runtime.js")).runProjectHarness;
  const W = await import("../workspace/worktrees.js");
  try {
    W.resolveBase(root, "HEAD");
  } catch {
    throw new Error(
      `${BRAND.cli} eval runs each attempt in a fresh worktree of HEAD, so it needs a git repository with a commit`,
    );
  }
  return ({ profile, route }) =>
    async (task, { attempt }) => {
      const id = randomUUID();
      const runId = `eval-${task.id}-${attempt}-${id.slice(0, 8)}`;
      const worktree = W.createWorktree(root, id, { kind: "evals" });
      try {
        const outcome = await run(
          root,
          { id: runId, task: task.task, acceptance: task.acceptance, profile },
          { ...(route ? { route } : {}), workdir: worktree.path },
        );
        return {
          passed: outcome?.status === "done" && outcome?.evidence?.ok === true,
          tokens: Number(outcome?.usage?.tokens) || 0,
          costUsd: Number(outcome?.usage?.costUsd) || 0,
          runId,
        };
      } finally {
        W.discardWorktree(root, id);
      }
    };
}

/** The suite's tasks, or its lite set's (checked against their frozen SHA-256). */
async function selectTasks(path, v) {
  const E = await import("../rollout_eval.js");
  const suite = E.checkEvalSuite(inputJson(path, "eval suite", SUITE_CAP));
  if (!v.lite) return { tasks: suite.tasks, lite: false, refrozen: [] };
  const lite = liteFile(path);
  const picked = E.liteTasks(suite, inputJson(lite, "lite set", SUITE_CAP), {
    refreeze: v.refreeze === true,
  });
  if (picked.changed.length) writeJsonFile(lite, picked.lite);
  return { tasks: picked.tasks, lite: true, refrozen: picked.changed };
}

function counts(v) {
  const repeats = v.repeats === undefined ? DEFAULT_REPEATS : Number(v.repeats);
  const k = v.k === undefined ? repeats : Number(v.k);
  if (k > repeats)
    throw new Error(
      `--k (${k}) cannot exceed --repeats (${repeats}): k runs are drawn from the repeats`,
    );
  return { repeats, k };
}

/** The project's verifier mode, and a caution when it is the receipt (src/harness_verify.js). */
async function verifierNote(root) {
  const { localVerifier } = await import("../harness_config.js");
  const verifier = (await localVerifier(root)).mode;
  if (verifier !== "receipt") return { verifier };
  return {
    verifier,
    caution: `the receipt verifier passes an attempt only if it leaves the tree exactly as \`${BRAND.cli} verify\` verified it, so a task that edits files cannot pass; bind a container verifier with \`${BRAND.cli} harness verifier set\` to evaluate tasks that edit`,
  };
}

const f3 = (x) => Number(x).toFixed(3);
function printRun(r) {
  const lines = [
    `eval: ${r.tasks.length} task(s) × ${r.repeats} run(s)${r.lite ? " (lite)" : ""} · pass@${r.k} ${f3(r.passAtK)} · pass^${r.k} ${f3(r.passHatK)} · ${r.tokens} tokens`,
  ];
  if (r.refrozen.length) lines.push(`  refroze the lite set: ${r.refrozen.join(", ")}`);
  if (r.caution) lines.push(`  ! ${r.caution}`);
  for (const t of r.tasks)
    lines.push(
      `  ${t.id.padEnd(24)} ${t.c}/${t.n} passed  pass@k ${f3(t.passAtK)}  pass^k ${f3(t.passHatK)}`,
    );
  console.log(lines.join("\n"));
}
function printAb(r) {
  const arm = (x) =>
    `  ${x.name.padEnd(20)} pass@${r.k} ${f3(x.passAtK)}  pass^${r.k} ${f3(x.passHatK)}  ${x.tokens} tokens`;
  const lines = [`eval ab: ${r.tasks} task(s) × ${r.repeats} run(s) per arm`, arm(r.a), arm(r.b)];
  lines.push(`  ladder: n_B ${r.ladder.nB} · level ${r.ladder.level} of 3`);
  for (const w of r.ladder.warnings) lines.push(`  ! ${w}`);
  if (r.caution) lines.push(`  ! ${r.caution}`);
  lines.push(`  ${r.verdict}`);
  console.log(lines.join("\n"));
}

/**
 * @param {string[]} argv argv[0] is "eval"
 * @param {{root?: string, runner?: (arm: {profile: string, route?: string}) =>
 *   (task: object, ctx: {attempt: number, arm: string}) => Promise<object>,
 *   runHarness?: Function}} [opts]
 */
export async function handleEval(argv, opts = {}) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("eval", argv);
  // Every value flag of this entry is a string (src/cli/args.js); booleans are the switches.
  const raw = parsed?.values ?? {};
  const v = Object.fromEntries(
    Object.entries(raw).map(([key, x]) => [
      key,
      typeof x === "string" || x === true ? x : undefined,
    ]),
  );
  /** @param {unknown} x @returns {string | undefined} */
  const str = (x) => (typeof x === "string" ? x : undefined);
  const sub = parsed?.sub ?? null;
  const args = (parsed?.positionals ?? []).slice(sub ? 1 : 0);
  const { sourceWorkspaceRoot } = await import("../sources.js");
  const root = opts.root ?? sourceWorkspaceRoot(process.cwd());
  const path = suiteFile(root, str(v.suite));
  const E = await import("../rollout_eval.js");
  const show = (r, human) => {
    if (v.json) console.log(JSON.stringify(r, null, 2));
    else human(r);
    return r;
  };
  if (!sub)
    throw new Error(
      `${BRAND.cli} eval: ${args.length ? `unknown subcommand ${args[0]}` : "choose a subcommand: run, ab, freeze or add-failure"}`,
    );
  if (sub !== "add-failure" && args.length)
    throw new Error(`${BRAND.cli} eval ${sub}: unexpected argument ${args[0]}`);

  if (sub === "freeze") {
    const suite = E.checkEvalSuite(inputJson(path, "eval suite", SUITE_CAP));
    const ids = v.ids
      ? String(v.ids)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const lite = E.freezeLite(suite, ids);
    writeJsonFile(liteFile(path), lite);
    return show({ lite: liteFile(path), tasks: lite.tasks }, (r) =>
      console.log(`froze ${r.tasks.length} lite task(s) in ${r.lite}`),
    );
  }

  if (sub === "add-failure") {
    if (args.length !== 1)
      throw new Error(`${BRAND.cli} eval add-failure: name exactly one recorded run id`);
    const { readHarnessRun } = await import("../harness_trace.js");
    let record;
    try {
      record = readHarnessRun(root, args[0]);
    } catch (err) {
      if (/** @type {{code?: string}} */ (err).code !== "ENOENT") throw err;
      throw new Error(`No recorded harness run ${args[0]} in this workspace`);
    }
    const task = E.failureTask(record, { id: str(v.id) });
    const suite = missing(path)
      ? { version: 1, tasks: [] }
      : E.checkEvalSuite(inputJson(path, "eval suite", SUITE_CAP));
    const existing = suite.tasks.find((x) => x.id === task.id);
    let added = false;
    if (existing) {
      if (E.taskDigest(existing) !== E.taskDigest(task))
        throw new Error(
          `Task ${task.id} is already in ${path} with different content; pass --id to name the new one`,
        );
    } else {
      writeJsonFile(path, E.checkEvalSuite({ version: 1, tasks: [...suite.tasks, task] }));
      added = true;
    }
    return show({ added, suite: path, task }, (r) =>
      console.log(
        r.added
          ? `added regression task ${r.task.id} (from run ${r.task.source.run}) to ${r.suite}`
          : `regression task ${r.task.id} is already in ${r.suite}`,
      ),
    );
  }

  if (sub === "run" || sub === "ab") {
    const { repeats, k } = counts(v);
    const runner = opts.runner ?? (await harnessRunner(root, opts.runHarness));
    // The real runner verifies each attempt with the project's verifier. The default receipt
    // proves only an unedited tree, so attempts that edit can never pass under it: say so.
    const checked = opts.runner ? {} : await verifierNote(root);
    if (sub === "ab" && (!str(v.a) || !str(v.b)))
      throw new Error(`${BRAND.cli} eval ab: name both arms with --a and --b`);
    const picked = await selectTasks(path, v);
    const route = str(v.route);
    const [a, b] = [str(v.a), str(v.b)];
    if (sub === "run") {
      const records = await E.runRepeats({
        tasks: picked.tasks,
        repeats,
        run: (task, ctx) =>
          runner({ profile: str(v.profile) ?? task.profile ?? "coder", route })(task, ctx),
      });
      const summary = E.summarizeRepeats(records, k);
      return show(
        { ...summary, repeats, lite: picked.lite, refrozen: picked.refrozen, ...checked, records },
        printRun,
      );
    }
    const alpha = v.alpha === undefined ? undefined : Number(v.alpha);
    const r = await E.compareArms({
      tasks: picked.tasks,
      repeats,
      k,
      alpha,
      a: { name: a, run: runner({ profile: a, route }) },
      b: { name: b, run: runner({ profile: b, route }) },
    });
    return show({ ...r, lite: picked.lite, refrozen: picked.refrozen, ...checked }, printAb);
  }

  throw new Error(`${BRAND.cli} eval: unknown subcommand ${sub}`);
}
