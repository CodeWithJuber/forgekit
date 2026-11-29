// forge edit diagnostics — after an Edit or Write, the edited file's own lint, type and syntax
// findings, returned to the model as context (the first 40 lines), so the next step starts from
// the error instead of finding it at the end. Read-only and bounded: about 12 s in all, the type
// check 10 s of it; a tool that is not installed is skipped silently, and a clean file says
// nothing. Runs from format-on-edit.sh AFTER the formatters, so it describes the file as it now
// is. FORGE_EDIT_DIAGNOSTICS=0 turns it off.
//
// The trust rule is format-on-edit's: a hook never runs the edited project's own code. A tool is
// taken from PATH only from a directory outside the project (never `node_modules/.bin`, never a
// `.venv` the project ships), and ESLint runs only with a data config (JSON or YAML, no plugins,
// parser or shared configs) — a JavaScript config, or one that loads packages, is a program.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { secretKind } from "../global/guards/protect-paths.mjs";
import { BRAND } from "./brand.js";
import { redactSecrets } from "./secrets.js";
import { IGNORE_DIRS } from "./util.js";

/** Lines of findings the model gets, the header included. */
export const DIAG_LINES = 40;
/** The whole run's budget, every tool together. */
export const DIAG_TOTAL_MS = 12000;
/** The type check's own cap, inside the total. */
export const TSC_MS = 10000;
const TOOL_MS = 5000;
const MAX_FILE_BYTES = 512 * 1024;
const LINE_CHARS = 200;

const JS_EXTS = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"]);
const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const NODE_EXTS = new Set([".js", ".mjs", ".cjs"]);
const ESLINT_DATA = [".eslintrc.json", ".eslintrc", ".eslintrc.yaml", ".eslintrc.yml"];
const ESLINT_CODE = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc.js",
  ".eslintrc.cjs",
];

/** @param {string} root @param {string} p */
const inside = (root, p) => {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
};

/**
 * `bin` from PATH, from the first directory OUTSIDE the project that has it, or null. A PATH
 * entry inside the project (`./node_modules/.bin`, a checked-in `.venv/bin`) is the project's
 * code and is skipped, whatever the order.
 * @param {string} bin @param {NodeJS.ProcessEnv} env @param {string} root
 */
export function trustedBin(bin, env, root) {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""];
  // Real paths on both sides: on macOS the temp folder /var/... is /private/var/..., and a PATH
  // entry or a binary that is a link into the project is still the project's code.
  const base = real(root);
  for (const dir of String(env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir) || inside(base, real(dir))) continue;
    for (const ext of exts) {
      const p = join(dir, bin + ext);
      try {
        if (statSync(p).isFile() && !inside(base, real(p))) return p;
      } catch {}
    }
  }
  return null;
}

/** The real path of `p`, or `p` resolved when it does not exist. */
function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** The nearest of `names` walking up from `dir`, never above `root`. */
function nearest(dir, names, root) {
  for (let d = dir; inside(root, d); d = dirname(d)) {
    for (const n of names) if (existsSync(join(d, n))) return join(d, n);
    if (d === dirname(d)) break;
  }
  return null;
}

/** Is this ESLint config data that loads nothing — no plugins, parser, processor or overrides,
 *  and `extends` naming only ESLint's built-in sets (`eslint:recommended`)? Only a config that
 *  parses as strict JSON is read: YAML (or JSON with comments) can spell a key with escapes that
 *  a text scan cannot see (`"exte\\x6eds"` decodes to `extends`), so it is not trusted. */
function eslintDataOnly(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  const loads = /\b(plugins|parser|processor|overrides)\b/;
  try {
    const cfg = JSON.parse(text);
    if (!cfg || typeof cfg !== "object" || loads.test(Object.keys(cfg).join(" "))) return false;
    const ext = cfg.extends == null ? [] : [cfg.extends].flat();
    return ext.every((e) => typeof e === "string" && e.startsWith("eslint:"));
  } catch {
    return false;
  }
}

/** The module system Node will parse `file` with: .mjs/.cjs say so, .js asks package.json. */
function inputType(file, root) {
  const ext = extname(file);
  if (ext === ".mjs") return "module";
  if (ext === ".cjs") return "commonjs";
  const pkg = nearest(dirname(file), ["package.json"], root);
  try {
    return pkg && JSON.parse(readFileSync(pkg, "utf8"))?.type === "module" ? "module" : "commonjs";
  } catch {
    return "commonjs";
  }
}

/**
 * Which checks apply to `file`, in order. Pure apart from config lookups. Each step names its
 * label, the command, where it runs, its cap, and how to read its output.
 * @param {string} root @param {string} file absolute @param {NodeJS.ProcessEnv} env
 */
export function planDiagnostics(root, file, env) {
  const ext = extname(file).toLowerCase();
  const dir = dirname(file);
  /** @type {{label: string, bin: string, args: string[], cwd: string, ms: number, input?: string, keep?: (line: string) => boolean, ok?: (code: number|null) => boolean, rename?: string, env?: Record<string, string>}[]} */
  const steps = [];
  if (ext === ".py") {
    const ruff = trustedBin("ruff", env, root);
    const conf = nearest(dir, ["pyproject.toml", "ruff.toml", ".ruff.toml"], root);
    if (ruff)
      steps.push({
        label: "ruff check",
        bin: ruff,
        args: [
          "check",
          "--no-fix",
          "--no-cache",
          "--output-format",
          "concise",
          ...(conf ? ["--config", conf] : []),
          file,
        ],
        cwd: dir,
        ms: TOOL_MS,
        ok: (code) => code === 1, // 0 clean, 2 a ruff error (an old ruff, a bad config): say nothing
      });
  }
  if (JS_EXTS.has(ext)) {
    const biome = trustedBin("biome", env, root);
    const bconf = nearest(dir, ["biome.json", "biome.jsonc"], root);
    if (bconf && biome)
      steps.push({
        label: "biome lint",
        bin: biome,
        args: ["lint", "--config-path", bconf, "--colors=off", "--max-diagnostics=20", file],
        cwd: dirname(bconf),
        ms: TOOL_MS,
        ok: (code) => code !== 0,
      });
    else if (!bconf) {
      const any = nearest(dir, [...ESLINT_CODE, ...ESLINT_DATA], root);
      const eslint = trustedBin("eslint", env, root);
      const data = any && ESLINT_DATA.includes(any.split(/[\\/]/).pop() ?? "");
      const besideCode = any && ESLINT_CODE.some((n) => existsSync(join(dirname(any), n)));
      if (eslint && data && !besideCode && eslintDataOnly(any))
        steps.push({
          label: "eslint",
          bin: eslint,
          args: ["--no-eslintrc", "--config", any, "--format", "unix", file],
          cwd: dirname(any),
          ms: TOOL_MS,
          ok: (code) => code === 1,
          env: { ESLINT_USE_FLAT_CONFIG: "false" },
        });
    }
  }
  if (TS_EXTS.has(ext)) {
    const tsc = trustedBin("tsc", env, root);
    const tsconfig = nearest(dir, ["tsconfig.json"], root);
    if (tsc && tsconfig) {
      const base = dirname(tsconfig);
      const rel = relative(base, file).split(sep).join("/");
      let current = false;
      steps.push({
        label: "tsc --noEmit",
        bin: tsc,
        args: ["--noEmit", "-p", tsconfig, "--pretty", "false"],
        cwd: base,
        ms: TSC_MS,
        ok: (code) => code !== 0,
        // tsc checks the whole project: keep this file's errors and their continuation lines.
        keep: (line) => {
          if (/^\S/.test(line)) current = line.startsWith(`${rel}(`) || line.startsWith(`${file}(`);
          return current;
        },
      });
    }
  }
  if (NODE_EXTS.has(ext)) {
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {}
    if (text && !text.includes("\0"))
      steps.push({
        label: "node --check",
        bin: process.execPath,
        args: ["--check", `--input-type=${inputType(file, root)}`, "-"],
        cwd: dir,
        ms: 2000,
        input: text,
        ok: (code) => code !== 0,
        // Node's own stack frames and version banner say nothing about the file.
        keep: (line) => !/^\s+at .*\bnode:|^\s+at node:|^Node\.js v\d/.test(line),
        rename: relative(root, file).split(sep).join("/"),
      });
  }
  return steps;
}

/** Run one step within `ms`: its combined output and exit code (null when it was cut off). A
 *  tool past its time is killed with its whole process group and the answer comes at once: a
 *  grandchild still holding the pipe must not keep the hook waiting. */
function runStep(step, env, ms) {
  return new Promise((resolve) => {
    const childEnv = { ...env, ...(step.env ?? {}), NO_COLOR: "1", FORCE_COLOR: "0" };
    delete childEnv.NODE_OPTIONS; // a project's loader must not run inside a check
    const posix = process.platform !== "win32";
    let out = "";
    let done = false;
    /** @param {{out: string, code: number|null}} r */
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    /** @type {import("node:child_process").ChildProcess} */
    let child;
    try {
      child = spawn(step.bin, step.args, {
        cwd: step.cwd,
        env: childEnv,
        windowsHide: true,
        detached: posix,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      return resolve({ out: "", code: null });
    }
    const timer = setTimeout(() => {
      try {
        if (posix && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ out: "", code: null });
    }, ms);
    const take = (/** @type {Buffer} */ d) => {
      if (out.length < 256 * 1024) out += d;
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", () => finish({ out: "", code: null }));
    child.on("close", (code, signal) => finish({ out, code: signal ? null : code }));
    child.stdin?.on("error", () => {});
    child.stdin?.end(step.input ?? "");
  });
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI escapes from tool output
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * The diagnostics block for one PostToolUse edit payload, or "" (off, not an edit of a regular
 * project file, no tool installed, or nothing found).
 * @param {string} root @param {any} hook
 * @param {{env?: NodeJS.ProcessEnv, totalMs?: number}} [o]
 * @returns {Promise<string>}
 */
export async function editDiagnostics(
  root,
  hook,
  { env = process.env, totalMs = DIAG_TOTAL_MS } = {},
) {
  if (/^(0|false|off|no)$/i.test(String(env.FORGE_EDIT_DIAGNOSTICS ?? "").trim())) return "";
  const raw = hook?.tool_input?.file_path;
  if (typeof raw !== "string" || !raw || raw.length > 4096) return "";
  let base;
  let file;
  try {
    base = realpathSync(root);
    file = realpathSync(resolve(root, raw));
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return "";
  } catch {
    return "";
  }
  const rel = relative(base, file);
  if (!inside(base, file) || rel.split(sep).some((p) => IGNORE_DIRS.has(p)) || secretKind(rel))
    return "";
  const deadline = Date.now() + totalMs;
  const found = [];
  for (const step of planDiagnostics(base, file, env)) {
    const left = deadline - Date.now();
    if (left < 200) break;
    const { out, code } = await runStep(step, env, Math.min(step.ms, left));
    if (code === null || !step.ok?.(code)) continue;
    let lines = out.replace(ANSI, "").replace(/\r/g, "").split("\n");
    if (step.keep) lines = lines.filter((l) => step.keep?.(l));
    if (step.rename) lines = lines.map((l) => l.replaceAll("[stdin]", step.rename ?? ""));
    lines = lines.filter((l) => l.trim());
    if (lines.length) found.push({ label: step.label, lines });
  }
  if (!found.length) return "";
  const shown = rel.split(sep).join("/");
  const all = found.flatMap((f) => [`[${f.label}]`, ...f.lines]);
  const room = DIAG_LINES - 1;
  const cut = all.length > room ? all.length - (room - 1) : 0;
  const body = (cut ? all.slice(0, room - 1) : all).map((l) =>
    redactSecrets(l.length > LINE_CHARS ? `${l.slice(0, LINE_CHARS - 1)}…` : l),
  );
  return [
    `${BRAND.brand} diagnostics for ${shown} (${found.map((f) => f.label).join(", ")}) — fix these before moving on:`,
    ...body,
    ...(cut ? [`(+${cut} more lines — run the tool for the full report)`] : []),
  ].join("\n");
}
