// Workspace agent providers (spec FR-004): which coding-agent CLIs this machine can start, and
// how each would log in. Detection resolves the binary with the launch rules of
// src/drivers/launch.js (absolute PATH entries outside the project only) and asks it for its
// version. It never reads a credential file and never reports a credential value: an api-key
// login is reported by the variable's NAME.

import { execFile } from "node:child_process";
import { ciRefusal, versionSpec } from "../drivers/launch.js";
import { driver } from "../drivers/table.js";

/** @typedef {import("../drivers/table.js").DriverRow} DriverRow */
/**
 * @typedef {{id: string, label: string, driver: string, minVersion: string}} Provider
 *   `driver` is a row id of src/drivers/table.js; `minVersion` the oldest CLI the row's
 *   arguments work with
 * @typedef {{id: string, label: string, available: boolean, binary: string|null,
 *   version: string|null, loginMode: "subscription"|"api-key", keyVar: string|null,
 *   reason?: string}} DetectedAgent `reason` is set when `available` is false
 * @typedef {(file: string, args: string[], opts: {env: Record<string, string>, cwd: string,
 *   timeoutMs: number}) => Promise<string>|string} VersionRunner
 */

// Hand-set: `claude --version` prints and exits in well under a second; five seconds covers a
// cold start on a slow disk without stalling the dashboard on a binary that hangs.
export const VERSION_TIMEOUT_MS = 5000;

// Two features set the floor. `--permission-prompts none`, which the stream row always passes,
// needs 2.1.259 (code.claude.com/docs/en/headless). The hook settings set `onFailure: "block"`,
// which needs 2.1.295: without it a guard hook that crashes or times out lets the call run
// (code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails). Both read 2026-11-30.
export const MIN_VERSION = "2.1.295";

/** The agents the workspace can start. Later units add Codex and ACP agents. */
export const PROVIDERS = Object.freeze([
  /** @type {Provider} */ (
    Object.freeze({
      id: "claude",
      label: "Claude Code",
      driver: "claude-code-stream",
      minVersion: MIN_VERSION,
    })
  ),
]);

/**
 * The first of the row's scrub variables that is set in `env`: its NAME, never its value. With
 * one set, the vendor CLI does not use the subscription login: a key replaces it, or a routing
 * variable sends the run to a custom endpoint or a cloud provider (the stream row lists those
 * first). "", "0" and "false" count as unset, as for a switch like CLAUDE_CODE_USE_BEDROCK.
 * @param {DriverRow} row
 * @param {Record<string, string|undefined>|undefined} env
 * @returns {string|null}
 */
export function keyVarIn(row, env) {
  for (const name of row.scrub) {
    const value = env?.[name];
    if (typeof value === "string" && !["", "0", "false"].includes(value.trim().toLowerCase()))
      return name;
  }
  return null;
}

/**
 * The version number in a CLI's `--version` output (`2.1.300 (Claude Code)` → `2.1.300`), or
 * null when there is none.
 * @param {unknown} text
 * @returns {string|null}
 */
export function parseVersion(text) {
  if (typeof text !== "string") return null;
  const m = text.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return m ? m[1] : null;
}

/** Is version `a` older than `b`? Numeric major.minor.patch only; a pre-release tag is ignored. */
function older(a, b) {
  const nums = (v) => v.split(/[-+]/)[0].split(".").map(Number);
  const [x, y] = [nums(a), nums(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/** @type {VersionRunner} */
function runVersion(file, args, { env, cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env, cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024, encoding: "utf8" },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

/**
 * Detect every provider: binary, version and login mode. Never throws for a missing or broken
 * CLI: that agent is reported unavailable with the reason.
 * @param {{env?: NodeJS.ProcessEnv, projectRoot: string, run?: VersionRunner,
 *   timeoutMs?: number}} opts `run` replaces the `--version` call (tests inject it)
 * @returns {Promise<DetectedAgent[]>}
 */
export async function detectAgents({
  env = process.env,
  projectRoot,
  run = runVersion,
  timeoutMs = VERSION_TIMEOUT_MS,
}) {
  const agents = [];
  for (const p of PROVIDERS) {
    const row = driver(p.driver);
    const keyVar = row.auth.includes("api-key") ? keyVarIn(row, env) : null;
    /** @type {DetectedAgent} */
    const agent = {
      id: p.id,
      label: p.label,
      available: false,
      binary: null,
      version: null,
      loginMode: keyVar ? "api-key" : "subscription",
      keyVar,
    };
    agents.push(agent);
    let spec;
    try {
      spec = versionSpec(row, { env, projectRoot });
    } catch (e) {
      agent.reason = e instanceof Error ? e.message : String(e);
      continue;
    }
    agent.binary = spec.file;
    let output;
    try {
      output = await run(spec.file, spec.args, { env: spec.env, cwd: spec.cwd, timeoutMs });
    } catch {
      // The error text can carry the CLI's stderr; the reason names the check, not its output.
      agent.reason = `"${row.bin} ${row.versionArgv.join(" ")}" failed or timed out`;
      continue;
    }
    agent.version = parseVersion(output);
    if (agent.version && older(agent.version, p.minVersion)) {
      agent.reason = `${p.label} ${agent.version} is older than ${p.minVersion}, the oldest version the workspace supports`;
      continue;
    }
    const ci = ciRefusal(row, keyVar ? "api-key" : "subscription-cli", env);
    if (ci) {
      agent.reason = ci;
      continue;
    }
    agent.available = true;
  }
  return agents;
}
