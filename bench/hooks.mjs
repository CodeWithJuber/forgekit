// forge bench — hook start-up suite. For each event in hooks/hooks.json it starts that event's
// REAL hook chain (the same `node global/guards/run.mjs …` commands the manifest names, all at
// once, as the agent does) with a fixed small payload on stdin, and times the wall clock until
// every command in the chain has exited. The floor is a bare `node -e 0`.
//
// ISOLATION: the hooks write state (ledger, metrics, session files), so every run gets its own
// temporary project folder and temporary HOME / FORGE_HOME / XDG_* / CLAUDE_CONFIG_DIR. Nothing
// is written into the repository or the real home folder (same idea as test/_setup.js).
// TMPDIR / TMP / TEMP point inside the same folder too, because guards keep counters under the
// temp dir (doom-loop.sh, cost-budget.sh). Children get an ALLOW-list environment, never the
// parent's, so no token of the person running the bench reaches a hook.
//
// Detached work does not count: `cortex.sh stop` hands its node process to the background on
// purpose, so the Stop chain measures the launcher, not the distillation. But that job runs in
// the run's sandbox (its working directory, and it writes .forge/ledger there), so after timing a
// run the bench waits for it to end before the next run starts and before the scratch tree is
// removed. On POSIX every command starts its own process group, which a non-interactive shell's
// `&` job stays in, so "the group is empty" is exactly "nothing this command started still runs".
// Windows has no process groups; there the bench waits for the busy marker cortex.sh stop keeps
// in the run's own TMPDIR (inside the sandbox) until its job has exited.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Parent variables a child may inherit: locale and terminal only. PATH is needed to find node,
// bash and git; the Windows names are what a Windows process cannot start without.
const ALLOWED_PARENT = /^(PATH|Path|LANG|LANGUAGE|LC_.*|TERM|SystemRoot|ComSpec|PATHEXT)$/;
const PROCESS_GROUPS = process.platform !== "win32";

/**
 * Hand-set: how long the bench waits, after a run's launchers have exited, for the work they
 * left running (cortex.sh stop's node job: well under 1 s on Linux in a fresh sandbox). A run
 * whose work is still going after this is counted in `stopped`, so a hung job is visible.
 */
export const DETACHED_DRAIN_MS = 10000;
/** Hand-set: poll interval while waiting for a process group to empty or a marker to go. */
export const DRAIN_POLL_MS = 20;
/** The busy marker global/guards/cortex.sh keeps in $TMPDIR while its detached stop job runs. */
export const BUSY_MARKER_PREFIX = "forge-cortex-stop.";

/** Nearest-rank percentile; with few runs p95 is the max, which is honest. */
function percentile(xs, p) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** The tool the fixed payload names; a matcher that does not match it is not in that chain.
 *  PermissionRequest is measured on the one tool forgekit hooks there (ExitPlanMode). */
const TOOL = "Edit";
/** @param {string} event */
const toolFor = (event) => (event === "PermissionRequest" ? "ExitPlanMode" : TOOL);

/**
 * The fixed, small payload for one event, inside the project folder `cwd`.
 * @param {string} event
 * @param {string} cwd
 */
export function payloadFor(event, cwd) {
  const base = { session_id: "bench-session", cwd, hook_event_name: event };
  switch (event) {
    case "SessionStart":
      return { ...base, source: "startup" };
    case "UserPromptSubmit":
      return { ...base, prompt: "add a verbose flag to the build script" };
    case "Stop":
      return { ...base, stop_hook_active: false };
    case "PreCompact":
      return { ...base, trigger: "auto" };
    case "PermissionRequest":
      // A one-step read plan: reviewed, nothing risky, so the gate answers with no decision.
      return { ...base, tool_name: toolFor(event), tool_input: { plan: "1. Read the README" } };
    default:
      return {
        ...base,
        tool_name: TOOL,
        tool_input: { file_path: join(cwd, "a.js"), old_string: "a", new_string: "b" },
        tool_response: { success: true },
      };
  }
}

/**
 * The hook chains of the manifest: `{ event: [{ command, args }] }`, limited to the commands
 * whose matcher accepts the payload's tool, with `${CLAUDE_PLUGIN_ROOT}` filled in.
 * @param {string} [manifestPath]
 */
export function hookChains(manifestPath = join(REPO_ROOT, "hooks", "hooks.json")) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  /** @type {Record<string, {command: string, args: string[]}[]>} */
  const chains = {};
  for (const [event, groups] of Object.entries(manifest.hooks)) {
    chains[event] = [];
    for (const group of groups) {
      if (
        group.matcher &&
        group.matcher !== "*" &&
        !new RegExp(`^(?:${group.matcher})$`).test(
          event === "SessionStart" ? "startup" : toolFor(event),
        )
      )
        continue;
      for (const h of group.hooks) {
        chains[event].push({
          command: h.command,
          args: (h.args ?? []).map((a) => a.replaceAll("$" + "{CLAUDE_PLUGIN_ROOT}", REPO_ROOT)),
        });
      }
    }
  }
  return chains;
}

/**
 * A fresh environment whose every state location sits under `home`; only ALLOWED_PARENT names
 * are copied from the parent.
 * @param {string} home
 */
export function isolatedEnv(home) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env))
    if (ALLOWED_PARENT.test(k) && v !== undefined) env[k] = v;
  const dir = (...p) => {
    const d = join(home, ...p);
    mkdirSync(d, { recursive: true });
    return d;
  };
  const tmp = dir(".tmp");
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    // Opt in to cortex.sh stop's busy marker, so the bench can wait for the detached job
    // before it removes this folder. Real Stop hooks write no marker.
    FORGE_HOOK_BUSY_MARKER: "1",
    FORGE_HOME: dir(".forge-home"),
    XDG_STATE_HOME: dir(".state"),
    XDG_CONFIG_HOME: dir(".config"),
    CLAUDE_CONFIG_DIR: dir(".claude"),
    CLAUDE_PLUGIN_ROOT: REPO_ROOT,
    FORGE_AUTHOR: "bench",
  };
}

/**
 * Start one command, feed it `input`, resolve when it has exited. On POSIX the command leads a
 * new process group (its pid is pushed onto `groups`) that everything it starts inherits.
 * @param {string} command
 * @param {string[]} args
 * @param {string} input
 * @param {{cwd: string, env: Record<string, string>, groups: number[]}} opts
 * @returns {Promise<{code: number | null, error?: string}>}
 */
function runOne(command, args, input, { cwd, env, groups }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: PROCESS_GROUPS,
      stdio: ["pipe", "ignore", "ignore"],
    });
    if (PROCESS_GROUPS && child.pid) groups.push(child.pid);
    child.on("error", (e) => resolve({ code: null, error: e.message }));
    child.on("close", (code) => resolve({ code }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/**
 * Send `signal` (0 only probes) to process group `pgid`; whether the group is still there.
 * ESRCH: it is gone. EPERM: a member is there that this process may not signal. On macOS that
 * is a member which has exited but is not yet reaped, so the drain waits for it as for any
 * other member, and a SIGKILL at the deadline counts the run as stopped instead of throwing.
 * @param {number} pgid
 * @param {string | number} signal
 * @param {(pid: number, signal?: string | number) => true} [kill]
 * @returns {boolean}
 */
export function signalGroup(pgid, signal, kill = process.kill) {
  try {
    kill(-pgid, signal);
    return true;
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw e;
  }
}

/** Does any process of process group `pgid` still exist? */
const groupAlive = (/** @type {number} */ pgid) => signalGroup(pgid, 0);

/** The cortex.sh busy markers still present in `tmp` (a run's TMPDIR). */
function busyMarkers(tmp) {
  try {
    return readdirSync(tmp).filter((n) => n.startsWith(BUSY_MARKER_PREFIX));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw e;
  }
}

/**
 * Wait, within one DETACHED_DRAIN_MS deadline, until every process group in `groups` is empty
 * (POSIX) and no busy marker is left in `tmp` (every OS; the only signal on Windows). A group
 * still running at the deadline is killed; a marker still there means a job left running
 * (Windows gives the bench no handle on it). Untimed: called after a run has been measured.
 * @param {number[]} groups
 * @param {string} tmp the run's TMPDIR
 * @returns {Promise<boolean>} whether everything the run left behind ended on its own
 */
async function drainRun(groups, tmp) {
  const deadline = Date.now() + DETACHED_DRAIN_MS;
  let ended = true;
  for (const pgid of groups) {
    while (groupAlive(pgid)) {
      if (Date.now() >= deadline) {
        signalGroup(pgid, "SIGKILL");
        ended = false;
        break;
      }
      await sleep(DRAIN_POLL_MS);
    }
  }
  while (busyMarkers(tmp).length) {
    if (Date.now() >= deadline) return false;
    await sleep(DRAIN_POLL_MS);
  }
  return ended;
}

/** Wall time of `fn` in ms. */
async function timed(fn) {
  const t0 = performance.now();
  const value = await fn();
  return { ms: performance.now() - t0, value };
}

/**
 * Time every hook event's chain.
 * @param {{runs?: number, manifestPath?: string}} [opts] runs per event (default 5)
 * `stopped` counts runs whose detached work had not ended DETACHED_DRAIN_MS after the run: on
 * POSIX its process groups were then killed; on Windows a cortex.sh busy marker was still there.
 * @returns {Promise<{floor: {p50: number, p95: number, runs: number},
 *   events: Record<string, {p50: number, p95: number, runs: number, commands: number,
 *     exits: {code: number | null, error?: string}[]}>,
 *   stopped: number, leftover: string | null}>}
 */
export async function runHookBench({ runs = 5, manifestPath } = {}) {
  const chains = hookChains(manifestPath);
  const scratch = mkdtempSync(join(tmpdir(), "forge-bench-hooks-"));
  let stopped = 0;
  try {
    const sandbox = (label, i) => {
      const home = join(scratch, `${label}-${i}`);
      const project = join(home, "project");
      mkdirSync(project, { recursive: true });
      return { project, env: isolatedEnv(home), groups: [] };
    };
    const floorMs = [];
    for (let i = 0; i < runs; i++) {
      const { project, env, groups } = sandbox("floor", i);
      const t = await timed(() =>
        runOne(process.execPath, ["-e", "0"], "", { cwd: project, env, groups }),
      );
      floorMs.push(t.ms);
      if (!(await drainRun(groups, env.TMPDIR))) stopped++;
    }
    const events = {};
    for (const [event, chain] of Object.entries(chains)) {
      const ms = [];
      const exits = [];
      for (let i = 0; i < runs; i++) {
        const { project, env, groups } = sandbox(event, i);
        const input = JSON.stringify(payloadFor(event, project));
        const t = await timed(() =>
          Promise.all(
            chain.map((c) => runOne(c.command, c.args, input, { cwd: project, env, groups })),
          ),
        );
        ms.push(t.ms);
        exits.push(...t.value);
        // Outside the timing: what the chain detached ends before the next run starts.
        if (!(await drainRun(groups, env.TMPDIR))) stopped++;
      }
      events[event] = {
        p50: median(ms),
        p95: percentile(ms, 0.95),
        runs,
        commands: chain.length,
        exits,
      };
    }
    return {
      floor: { p50: median(floorMs), p95: percentile(floorMs, 0.95), runs },
      events,
      stopped,
      leftover: removeScratch(scratch),
    };
  } catch (e) {
    removeScratch(scratch);
    throw e;
  }
}

/**
 * Remove the scratch tree, retrying a short transient hold (a virus scanner on Windows) and
 * reporting the path when it still fails. On Windows a detached job that outlived
 * DETACHED_DRAIN_MS (counted in `stopped`) pins the folder that is its working directory.
 */
function removeScratch(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return null;
  } catch {
    return dir;
  }
}
