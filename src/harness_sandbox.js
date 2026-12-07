// The confined Node.js process that approved skills (src/harness_skills.js) and Code Mode
// scripts (src/harness_codemode.js) run in: the permission model with reads limited to one
// folder (or none), no writes, child processes, workers, addons or WASI, a heap cap and an
// empty environment. Moved verbatim from src/harness_skills.js, so the loop's Code Mode no
// longer loads the skill store. This is a security boundary: change it only with its tests.
import { spawn } from "node:child_process";

/** The permission-model flag of this Node.js, or null: then nothing may run sandboxed. */
export function sandboxPermissionFlag() {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

// A runner clears the environment before any confined code loads: on Windows, libuv injects
// required system variables (PATH, TEMP, USERNAME, USERPROFILE, …) into every child even when it
// is given an empty env. SystemRoot stays, since Windows system calls rely on it.
export const SANDBOX_ENV_PRELUDE =
  "for(const k of Object.keys(process.env))if(k.toLowerCase()!=='systemroot')delete process.env[k];";

/**
 * Start a confined Node.js process running `runner` (an ES module source) under the permission
 * model: file reads only inside `readDir` (none at all when it is null), no writes, no child
 * processes, workers, addons or WASI, a heap cap and an empty environment. Skills and Code Mode
 * scripts share it. Throws when this Node.js has no permission model (fail closed).
 * @param {string} runner
 * @param {{readDir?: string|null, memoryMb: number, flags?: string[], argv?: string[]}} options
 */
export function spawnSandboxedNode(runner, { readDir = null, memoryMb, flags = [], argv = [] }) {
  const flag = sandboxPermissionFlag();
  if (!flag) throw new Error("This Node.js has no permission model: nothing can run sandboxed");
  return spawn(
    process.execPath,
    [
      flag,
      ...(readDir ? [`--allow-fs-read=${readDir}`] : []),
      `--max-old-space-size=${memoryMb}`,
      ...flags,
      "--input-type=module",
      "-e",
      runner,
      ...argv,
    ],
    {
      ...(readDir ? { cwd: readDir } : {}),
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "" } : {},
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
}
