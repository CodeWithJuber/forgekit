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
  // lean: a resolved `.cmd` cannot be spawned without a shell on Windows; not handled this wave.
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

/**
 * PATH for the child: only absolute entries that exist outside the project. The binary is
 * checked, but an npm-installed CLI starts with `#!/usr/bin/env node`, so an in-project or
 * relative entry would still let the repository supply the interpreter.
 */
function safePath(pathVar, projectRoot) {
  const root = real(projectRoot);
  const keep = [];
  for (const dir of String(pathVar ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir) || inside(root, dir)) continue;
    let resolved;
    try {
      resolved = real(dir);
    } catch {
      continue; // a missing entry finds nothing; dropping it changes no lookup
    }
    if (!inside(root, resolved) && !keep.includes(dir)) keep.push(dir);
  }
  return keep.join(delimiter);
}

/**
 * Check caller-supplied arguments against the row's allow-list, by position. Every argument
 * must be a listed flag (`--flag value` or `--flag=value`) or the value it takes.
 * @param {DriverRow} row
 * @param {string[]} extraArgs
 */
function checkExtra(row, extraArgs) {
  const refuse = (why) => {
    throw new Error(`Refusing ${row.id}: ${why}`);
  };
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i];
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    if (!Object.hasOwn(row.extraFlags, flag)) refuse(`"${arg}" is not an allowed extra argument`);
    const rule = row.extraFlags[flag];
    if (rule === false) {
      if (eq > 0) refuse(`"${flag}" takes no value`);
      continue;
    }
    let value;
    if (eq > 0) value = arg.slice(eq + 1);
    else value = extraArgs[++i];
    if (typeof value !== "string" || !value || value.startsWith("-"))
      refuse(`"${flag}" needs a value`);
    if (Array.isArray(rule) && !rule.includes(value))
      refuse(`"${flag}" allows only: ${rule.join(", ")}`);
  }
}

/** The forbidden flag the final argument list carries, or null. The prompt's index is skipped. */
function forbiddenIn(args, forbidden, promptIndex) {
  for (let i = 0; i < args.length; i++) {
    if (i === promptIndex) continue;
    const a = args[i];
    const pair = `${a}=${i + 1 === promptIndex ? "" : (args[i + 1] ?? "")}`;
    for (const f of forbidden) {
      if (a === f || pair === f || a.startsWith(`${f}=`)) return f;
      // A bare value (e.g. a sandbox mode) counts wherever it appears.
      if (!f.startsWith("-") && a.includes(f)) return f;
    }
  }
  return null;
}

/**
 * Build the child process specification for a driver row. The returned `env` holds real
 * environment values, credentials included in api-key mode, so a caller must never log or
 * store the spec.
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
  if (row.refuse) throw new Error(`Driver ${row.id} is not launchable: ${row.refuse}`);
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

  checkExtra(row, extraArgs);
  // Only the row's argv() places the prompt; a sentinel finds its index so the prompt is never
  // read as a flag, whatever its text.
  const SLOT = "\u0000prompt\u0000";
  const shape = row.argv(SLOT);
  const promptIndex = shape.indexOf(SLOT);
  if (promptIndex < 0 || shape.lastIndexOf(SLOT) !== promptIndex)
    throw new Error(`Driver ${row.id}: argv() must place the prompt exactly once`);
  const args = [...shape, ...extraArgs];
  args[promptIndex] = prompt;
  const bad = forbiddenIn(args, row.forbiddenFlags, promptIndex);
  if (bad) throw new Error(`Refusing ${row.id}: "${bad}" bypasses the vendor's permission checks`);

  /** @type {Record<string, string>} */
  const childEnv = {};
  const drop = new Set(mode === "subscription-cli" ? row.scrub.map((k) => k.toUpperCase()) : []);
  for (const [k, v] of Object.entries(env ?? {}))
    if (typeof v === "string" && !drop.has(k.toUpperCase())) childEnv[k] = v;

  // Windows spells it `Path`; keep whichever key the parent used. If an environment carries
  // more than one spelling, every copy is replaced by the same cleaned value, so the binary and
  // its interpreter are always looked up on the same, filtered list.
  const pathKeys = Object.keys(childEnv).filter((k) => k.toUpperCase() === "PATH");
  const pathKey = pathKeys[0] ?? "PATH";
  const file = resolveBin(row.bin, childEnv[pathKey] ?? "", projectRoot);
  const cleaned = safePath(childEnv[pathKey], projectRoot);
  // An empty PATH is not "no lookup": some libc versions treat it as the current directory.
  if (!cleaned)
    throw new Error(`Refusing ${row.id}: no PATH entry outside the project is left for the child`);
  for (const k of pathKeys.length ? pathKeys : [pathKey]) childEnv[k] = cleaned;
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
