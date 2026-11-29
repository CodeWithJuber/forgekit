// Start a vendor's own, unmodified CLI binary so the user's own login is used. This module never
// reads, logs or returns a credential value and never opens a vendor credential file: in
// subscription mode it only REMOVES the row's key variables from the child environment, so an
// exported API key cannot silently override the subscription login.

import { spawn as nodeSpawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { PARSERS } from "./parsers.js";
import { validateRow } from "./table.js";

/** @typedef {import("./table.js").DriverRow} DriverRow */
/** @typedef {import("./parsers.js").DriverEvent} DriverEvent */
/** @typedef {{file: string, args: string[], env: Record<string, string>, cwd: string}} LaunchSpec */

const real = (p) => realpathSync.native(p);

/** True when `p` is `root` itself or anywhere under it. */
function inside(root, p) {
  const rel = relative(root, p);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/**
 * The first executable named `bin` on PATH. Refuses when it lies inside the project, so a
 * repository cannot plant its own `claude` ahead of the real one.
 * @param {string} bin
 * @param {string} pathVar
 * @param {string} projectRoot
 */
function resolveBin(bin, pathVar, projectRoot) {
  const root = real(projectRoot);
  const names = process.platform === "win32" ? [`${bin}.exe`, `${bin}.cmd`, bin] : [bin];
  for (const dir of String(pathVar ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue; // a relative PATH entry resolves against the project
    for (const name of names) {
      const candidate = join(dir, name);
      let path;
      try {
        path = real(candidate);
        if (!statSync(path).isFile()) continue;
        accessSync(path, constants.X_OK);
      } catch {
        continue;
      }
      if (inside(root, path) || inside(root, candidate))
        throw new Error(
          `Refusing ${bin}: PATH resolves it to ${candidate}, inside the project. Install the vendor CLI outside the project.`,
        );
      return path;
    }
  }
  throw new Error(`${bin} not found on PATH. Install the vendor CLI and sign in with it first.`);
}

/** The forbidden flag an argument list carries, or null. */
function forbiddenIn(args, forbidden, prompt) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const pair = `${a}=${args[i + 1] ?? ""}`;
    for (const f of forbidden) {
      if (a === f || pair === f || a.startsWith(`${f}=`)) return f;
      // A bare value (e.g. a sandbox mode) counts wherever it appears, except in the prompt text.
      if (!f.startsWith("-") && a !== prompt && a.includes(f)) return f;
    }
  }
  return null;
}

/**
 * Build the child process specification for a driver row.
 * @param {DriverRow} row
 * @param {{prompt: string, cwd: string, mode: string, env?: NodeJS.ProcessEnv,
 *   projectRoot: string, extraArgs?: string[]}} opts
 * @returns {LaunchSpec}
 */
export function buildSpec(
  row,
  { prompt, cwd, mode, env = process.env, projectRoot, extraArgs = [] },
) {
  const problems = validateRow(row);
  if (problems.length) throw new Error(`Invalid driver row: ${problems.join("; ")}`);
  if (!row.auth.includes(/** @type {any} */ (mode)))
    throw new Error(
      `Driver ${row.id} does not allow mode "${mode}". Allowed: ${row.auth.join(", ")}`,
    );
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("A prompt is required");
  // The CLI would read a leading dash as a flag, e.g. a prompt of "--dangerously-skip-permissions".
  if (prompt.startsWith("-")) throw new Error("A prompt must not start with '-'");
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("cwd must be an absolute path");
  if (typeof projectRoot !== "string" || !isAbsolute(projectRoot))
    throw new Error("projectRoot must be an absolute path");
  if (!Array.isArray(extraArgs) || extraArgs.some((a) => typeof a !== "string"))
    throw new Error("extraArgs must be a list of strings");

  const args = [...row.argv(prompt), ...extraArgs];
  const bad = forbiddenIn(args, row.forbiddenFlags, prompt);
  if (bad) throw new Error(`Refusing ${row.id}: "${bad}" bypasses the vendor's permission checks`);

  /** @type {Record<string, string>} */
  const childEnv = {};
  const drop = new Set(mode === "subscription-cli" ? row.scrub.map((k) => k.toUpperCase()) : []);
  for (const [k, v] of Object.entries(env ?? {}))
    if (typeof v === "string" && !drop.has(k.toUpperCase())) childEnv[k] = v;

  const file = resolveBin(row.bin, childEnv.PATH ?? childEnv.Path ?? "", projectRoot);
  return { file, args, env: childEnv, cwd };
}

/**
 * Spawn the spec, parse stdout line by line, call `onEvent` per event, resolve with the exit
 * code (null when a signal ended the process). Stderr is discarded: it is never logged here.
 * @param {LaunchSpec} spec
 * @param {{spawn?: typeof nodeSpawn, onEvent?: (e: DriverEvent) => void,
 *   parser: string | ((line: string, ctx: object) => DriverEvent), run?: string, driver?: string}} opts
 * @returns {Promise<number|null>}
 */
export function launch(
  spec,
  { spawn = nodeSpawn, onEvent = () => {}, parser, run, driver } = /** @type {any} */ ({}),
) {
  const parse = typeof parser === "function" ? parser : PARSERS[parser];
  if (typeof parse !== "function") return Promise.reject(new Error(`Unknown parser "${parser}"`));
  const id = driver ?? (typeof parser === "string" ? parser : undefined);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch (e) {
      reject(e);
      return;
    }
    let seq = 0;
    let code;
    let exited = false;
    let drained = false;
    const finish = () => exited && drained && resolve(code);
    const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
    lines.on("line", (line) => {
      try {
        onEvent(parse(line, { run, seq: seq++, driver: id }));
      } catch (e) {
        child.kill();
        reject(e);
      }
    });
    lines.on("close", () => {
      drained = true;
      finish();
    });
    child.on("error", reject);
    child.on("close", (c) => {
      code = c;
      exited = true;
      finish();
    });
  });
}
