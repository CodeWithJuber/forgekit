// forge bench — hook start-up suite. For each event in hooks/hooks.json it starts that event's
// REAL hook chain (the same `node global/guards/run.mjs …` commands the manifest names, all at
// once, as the agent does) with a fixed small payload on stdin, and times the wall clock until
// every command in the chain has exited. The floor is a bare `node -e 0`.
//
// ISOLATION: the hooks write state (ledger, metrics, session files), so every run gets its own
// temporary project folder and temporary HOME / FORGE_HOME / XDG_* / CLAUDE_CONFIG_DIR. Nothing
// is written into the repository or the real home folder (same idea as test/_setup.js).
//
// Detached work does not count: `cortex.sh stop` hands its node process to the background on
// purpose, so the Stop chain measures the launcher, not the distillation.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRUB =
  /^(_?FORGE_|CLAUDE_|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_|GOOGLE_|ENABLE_CORTEX_|XDG_)/;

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

/** The tool the fixed payload names; a matcher that does not match it is not in that chain. */
const TOOL = "Edit";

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
        !new RegExp(`^(?:${group.matcher})$`).test(event === "SessionStart" ? "startup" : TOOL)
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

/** A fresh environment whose every state location sits under `home`. */
function isolatedEnv(home) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!SCRUB.test(k)) env[k] = v;
  const dir = (...p) => {
    const d = join(home, ...p);
    mkdirSync(d, { recursive: true });
    return d;
  };
  return {
    ...env,
    HOME: home,
    FORGE_HOME: dir(".forge-home"),
    XDG_STATE_HOME: dir(".state"),
    XDG_CONFIG_HOME: dir(".config"),
    CLAUDE_CONFIG_DIR: dir(".claude"),
    CLAUDE_PLUGIN_ROOT: REPO_ROOT,
    FORGE_AUTHOR: "bench",
  };
}

/** Start one command, feed it `input`, resolve when it has exited. */
function runOne(command, args, input, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve());
    child.on("close", () => resolve());
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Wall time of `fn` in ms. */
async function timed(fn) {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

/**
 * Time every hook event's chain.
 * @param {{runs?: number, manifestPath?: string}} [opts] runs per event (default 5)
 * @returns {Promise<{floor: {p50: number, p95: number, runs: number},
 *   events: Record<string, {p50: number, p95: number, runs: number, commands: number}>}>}
 */
export async function runHookBench({ runs = 5, manifestPath } = {}) {
  const chains = hookChains(manifestPath);
  const scratch = mkdtempSync(join(tmpdir(), "forge-bench-hooks-"));
  try {
    const sandbox = (label, i) => {
      const home = join(scratch, `${label}-${i}`);
      const project = join(home, "project");
      mkdirSync(project, { recursive: true });
      return { project, env: isolatedEnv(home) };
    };
    const floorMs = [];
    for (let i = 0; i < runs; i++) {
      const { project, env } = sandbox("floor", i);
      floorMs.push(
        await timed(() => runOne(process.execPath, ["-e", "0"], "", { cwd: project, env })),
      );
    }
    const events = {};
    for (const [event, chain] of Object.entries(chains)) {
      const ms = [];
      for (let i = 0; i < runs; i++) {
        const { project, env } = sandbox(event, i);
        const input = JSON.stringify(payloadFor(event, project));
        ms.push(
          await timed(() =>
            Promise.all(chain.map((c) => runOne(c.command, c.args, input, { cwd: project, env }))),
          ),
        );
      }
      events[event] = { p50: median(ms), p95: percentile(ms, 0.95), runs, commands: chain.length };
    }
    return { floor: { p50: median(floorMs), p95: percentile(floorMs, 0.95), runs }, events };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
