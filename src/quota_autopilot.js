// forge quota autopilot — when left alone, take the most important approved task that fits the
// limits, and run it on the agent and model the plan chose. What keeps it safe:
//   - only tasks a person approved are run (`forge quota queue approve <id>`); approvals are kept
//     in the user's own state folder, so a queue file a repository ships cannot approve itself;
//   - it is a dry run unless --go: it prints the task, the agent, the folder and the command;
//   - the work happens in its own git worktree on its own branch; the main checkout is untouched;
//   - the agent runs in its normal permission mode (no bypass flag), so anything its settings do
//     not allow is refused, not asked;
//   - it never pushes, merges or deploys: the branch waits for a person to review it;
//   - the task is claimed first, so another session or autopilot run leaves it alone.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { MODELS } from "./model_tiers.js";
import { quotaStatus } from "./quota.js";
import {
  approvals,
  claim,
  learnedCosts,
  liveClaims,
  planQuota,
  readQueue,
  TASK_ID,
  updateTask,
} from "./quota_plan.js";

/** The commands each agent runs non-interactively. `{prompt}` and `{model}` are filled in. */
export const RUNNERS = {
  claude: [
    "claude",
    "-p",
    "{prompt}",
    "--model",
    "{model}",
    "--output-format",
    "stream-json",
    "--verbose",
  ],
  codex: ["codex", "exec", "--sandbox", "workspace-write", "{prompt}"],
  gemini: ["gemini", "-p", "{prompt}"],
};

/** The prompt an autopilot run starts with: the task, and the rules the run keeps. */
export function promptFor(task, branch) {
  return [
    `Task ${task.id}: ${task.title}`,
    task.notes ? `\nNotes from the person who queued it:\n${task.notes}` : "",
    "",
    `You are working alone, in a git worktree on branch ${branch}. Rules:`,
    "- Work only inside this folder. Do not push, merge, deploy, or change anything outside it.",
    "- Commit in small steps with clear messages, so stopping early loses little.",
    "- Run the project's tests before you finish, and say what passed and what did not.",
    "- If forge says a usage window is near its limit, commit what works, then write what is",
    "  left with `forge handoff`, and stop.",
    "- When you finish, end with DONE and a short summary; if you cannot finish, say why.",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/** The concrete model id for a planned model (a family name for Claude). */
export function modelId(agent, model) {
  if (agent === "claude") return MODELS[model]?.id ?? model;
  return model;
}

/**
 * The command line for a run: a configured template (with {prompt} and {model}), or the default.
 * @param {string} agent
 * @param {string} model
 * @param {string} prompt
 * @param {string[]} [template]
 */
export function commandFor(agent, model, prompt, template) {
  const t =
    template ??
    (Object.hasOwn(RUNNERS, agent) ? RUNNERS[/** @type {keyof typeof RUNNERS} */ (agent)] : null);
  if (!t) return null;
  // Function replacers: a "$&" or "$'" in a task's title is text, not a replacement pattern.
  const args = t.map((a) =>
    a.replace("{prompt}", () => prompt).replace("{model}", () => modelId(agent, model)),
  );
  // A default model on an agent without model choice drops the --model pair.
  if (model === "default") {
    const i = args.indexOf("--model");
    if (i >= 0 && t[i + 1] === "{model}") args.splice(i, 2);
  }
  return args;
}

/** One agent's windows as {label: percent used}. */
const windowsOf = (st, agent) =>
  Object.fromEntries(
    (st?.windows ?? [])
      .filter((w) => w.agent === agent && w.used !== null)
      .map((w) => [w.window, w.used]),
  );

const git = (cwd, args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

/** An unattended run decides on readings no older than this. */
export const FRESH_MS = 30 * 60000;

/** @typedef {{task: import("./quota_plan.js").Task|null, agent?: string, model?: string, when?: string,
 *   estimate?: string, why?: string, branch?: string, dir?: string, prompt?: string,
 *   command?: string[]|null, plan: any, none?: string}} Run */

/**
 * The next run: the plan's top approved task, and what would be executed. Pure apart from reads.
 * Only agents with a reading from the last 30 minutes are used: a window that reset while nobody
 * watched may already be in use from another machine.
 * @param {string} root
 * @param {{now?: number, me?: string, status?: any, templates?: Record<string, string[]>, has?: (bin: string) => boolean, approved?: (t: any) => boolean}} [o]
 * @returns {Run}
 */
export function nextRun(
  root,
  { now = Date.now(), me = "autopilot", status, templates = {}, has, approved } = {},
) {
  const st = status ?? quotaStatus({ now });
  const fresh = new Set(
    (st.windows ?? [])
      .filter((w) => w.exact !== false && Number.isFinite(w.at) && now - w.at <= FRESH_MS)
      .map((w) => w.agent),
  );
  const plan = planQuota({
    windows: (st.windows ?? []).filter((w) => fresh.has(w.agent)),
    tasks: readQueue(root),
    claims: liveClaims(root, now),
    now,
    me,
    approvedOnly: true,
    approved: approved ?? approvals(root),
    cost: learnedCosts(root),
  });
  const exists =
    has ??
    ((bin) => spawnSync(bin, ["--version"], { stdio: "ignore", timeout: 10000 }).status === 0);
  for (const a of plan.assigned) {
    if (a.when !== "now" || !TASK_ID.test(a.task.id)) continue;
    const template = Object.hasOwn(templates, a.agent) ? templates[a.agent] : undefined;
    const command = commandFor(a.agent, a.model, "", template);
    if (!command || !exists(command[0])) continue;
    const branch = `autopilot/${a.task.id}`;
    const dir = join(root, ".forge", "autopilot", a.task.id);
    const prompt = promptFor(a.task, branch);
    return {
      ...a,
      branch,
      dir,
      prompt,
      command: commandFor(a.agent, a.model, prompt, template),
      plan,
    };
  }
  return {
    task: null,
    plan,
    none: !fresh.size
      ? "no agent has a usage reading from the last 30 minutes; open a session (or record one with forge quota note) first"
      : plan.assigned.some((a) => a.when === "now")
        ? "no planned task's agent CLI is installed here"
        : "no approved task fits the limits right now",
  };
}

/** Stop a run and everything it started: the process group, then a hard kill if it lingers. */
function stopTree(child) {
  const kill = (sig) => {
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {}
  };
  kill("SIGTERM");
  setTimeout(() => kill("SIGKILL"), 10000).unref();
}

/**
 * Run one task: claim it, make its worktree, run the agent there with a time limit, then
 * record what happened. Never pushes or merges. The claim is released on any failure.
 * @param {string} root
 * @param {Run} run
 * @param {{maxMinutes?: number, me?: string, log?: (s: string) => void, usage?: () => {windows: any[]}}} [o]
 */
export async function runTask(
  root,
  run,
  {
    maxMinutes = 90,
    me = "autopilot",
    log = () => {},
    usage = () => quotaStatus({ fable: false }),
  } = {},
) {
  if (!run.task || !run.command || !run.dir || !run.branch || !run.agent)
    throw new Error("nothing to run");
  if (!TASK_ID.test(run.task.id)) throw new Error(`not a task id: ${run.task.id}`);
  if (!approvals(root)(run.task)) throw new Error(`${run.task.id} is not approved`);
  // The worktree stays inside .forge/autopilot, whatever the id says.
  const home = join(root, ".forge", "autopilot");
  const rel = relative(home, run.dir);
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    throw new Error("the worktree must be inside .forge/autopilot");
  const task = run.task;
  const agent = run.agent;
  const before = windowsOf(usage(), agent);
  claim(root, task.id, me, "claimed");
  let released = false;
  try {
    const base = git(root, ["rev-parse", "HEAD"]).stdout.trim();
    if (!base) throw new Error("not a git repository with a commit");
    const branchTip = git(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${run.branch}`,
    ]).stdout.trim();
    if (!existsSync(run.dir)) {
      mkdirSync(home, { recursive: true });
      // An existing branch holds an earlier run's commits: check it out as it is, never reset it.
      const r = branchTip
        ? git(root, ["worktree", "add", run.dir, run.branch])
        : git(root, ["worktree", "add", "-b", run.branch, run.dir, base]);
      if (r.status !== 0)
        throw new Error(`could not make the worktree: ${r.stderr.trim().slice(0, 200)}`);
    }
    // Commits are counted from where this run started, not from the main checkout.
    const start = git(run.dir, ["rev-parse", "HEAD"]).stdout.trim();
    const logs = join(root, ".forge", "quota", "runs");
    mkdirSync(logs, { recursive: true });
    const logFile = join(logs, `${task.id}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
    const out = createWriteStream(logFile);
    const [bin, ...args] = run.command;
    let limitNote = "";
    const code = await new Promise((done) => {
      const child = spawn(bin, args, {
        cwd: run.dir,
        stdio: ["ignore", "pipe", "pipe"],
        // Its own process group, so a time limit stops what the agent started too.
        detached: process.platform !== "win32",
      });
      const timer = setTimeout(() => {
        log(`  time limit (${maxMinutes} min) reached; stopping the run`);
        stopTree(child);
      }, maxMinutes * 60000);
      child.stdout.on("data", (d) => {
        out.write(d);
        // Claude's stream-json reports its own rate limits as it goes.
        for (const line of String(d).split("\n")) {
          if (!line.includes('"rate_limit_event"')) continue;
          try {
            const info = JSON.parse(line).rate_limit_info;
            if (info?.status && info.status !== "allowed")
              limitNote = `the agent reported ${info.status}`;
          } catch {}
        }
      });
      child.stderr.on("data", (d) => out.write(d));
      child.on("error", (e) => {
        out.write(`\n[spawn error] ${e.message}\n`);
        clearTimeout(timer);
        done(-1);
      });
      child.on("close", (c) => {
        clearTimeout(timer);
        done(c ?? -1);
      });
    });
    out.end();
    const commits = start
      ? Number(git(run.dir, ["rev-list", "--count", `${start}..HEAD`]).stdout.trim()) || 0
      : 0;
    const finished = code === 0 && commits > 0;
    // What the run used of each window: the calibration the plan learns task costs from.
    /** @type {Record<string, number>} */
    const delta = {};
    try {
      const after = windowsOf(usage(), agent);
      for (const [w, v] of Object.entries(after))
        if (Object.hasOwn(before, w) && v >= before[w])
          delta[w] = Math.round((v - before[w]) * 10) / 10;
    } catch {}
    claim(root, task.id, me, finished ? "done" : "checkpointed", {
      usage: Object.keys(delta).length ? { [agent]: delta } : null,
    });
    released = true;
    updateTask(root, task.id, {
      status: finished ? "review" : "partial",
      branch: run.branch,
      ran: new Date().toISOString(),
    });
    return { code, commits, finished, branch: run.branch, dir: run.dir, logFile, limitNote };
  } finally {
    if (!released) claim(root, task.id, me, "released");
  }
}
