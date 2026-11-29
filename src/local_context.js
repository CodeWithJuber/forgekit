// forge local context — what a session would otherwise spend its first tool calls finding out:
// the stack (languages, package managers, the test runner and the verify command), a map of
// the working directory, and which tools are installed at which versions. LangChain's
// LocalContextMiddleware did the same at the start of each run, one of the harness changes
// behind their Terminal Bench 2.0 gain with the model held fixed. Injected at SessionStart,
// ranked below the handoff snapshot, sized to fit the SessionStart byte cap. FORGE_LOCAL_CONTEXT=0
// turns it off. Read-only: nothing here runs project code (each tool version is probed from a
// PATH directory outside the project, in a temporary directory, so no project binary, config or
// conftest is picked up).
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { sessionPath } from "./cortex_hook.js";
import { trustedBin } from "./edit_diagnostics.js";
import { IGNORE_DIRS } from "./util.js";

/** Entries the directory map lists at most (top level and one level below together). */
export const MAP_CAP = 60;
/** How long one `--version` probe may take. */
export const VERSION_TIMEOUT_MS = 2000;

// Build output, dependencies, caches and VCS state say nothing about the project's layout.
const SKIP = new Set([...IGNORE_DIRS, "venv", "env", ".tox", ".mypy_cache", ".pytest_cache"]);
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db"]);

/** Folders first, then files; hidden entries after the rest (config, not the project's shape). */
const order = (/** @type {{name: string, dir: boolean}} */ a, /** @type {typeof a} */ b) =>
  Number(b.dir) - Number(a.dir) ||
  Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")) ||
  a.name.localeCompare(b.name);

/** @param {string} dir @returns {{name: string, dir: boolean}[]} */
function entries(dir) {
  try {
    // Skipped by name whatever the entry is: in a git worktree `.git` is a file, and a
    // `node_modules` may be a symlink.
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => !SKIP_FILES.has(d.name) && !SKIP.has(d.name))
      .map((d) => ({ name: d.name, dir: d.isDirectory() }))
      .sort(order);
  } catch {
    return [];
  }
}

/** Top-level files listed before the rest are counted: the child names say more. */
const TOP_FILES = 12;

/**
 * The working directory's top-level entries and one level below, as markdown rows, at most
 * `cap` names in all. Every top-level folder is listed with its child count; up to 12
 * top-level files; the rest of the cap goes to child names, shared evenly across folders.
 * Whatever does not fit is counted ("+N more"), never silently dropped. Build, dependency
 * and VCS entries are skipped.
 * @param {string} root @param {{cap?: number}} [opts] @returns {string[]}
 */
export function directoryMap(root, { cap = MAP_CAP } = {}) {
  const top = entries(root);
  if (!top.length) return [];
  const dirs = top.filter((e) => e.dir).slice(0, cap);
  const allFiles = top.filter((e) => !e.dir);
  const files = allFiles.slice(0, Math.max(0, Math.min(TOP_FILES, cap - dirs.length)));
  let room = Math.max(0, cap - dirs.length - files.length);
  const rows = [];
  dirs.forEach((d, i) => {
    const kids = entries(join(root, d.name));
    // An even share of what is left, recomputed per folder so a small one passes its share on.
    const share = Math.floor(room / (dirs.length - i));
    const names = kids.slice(0, share).map((k) => (k.dir ? `${k.name}/` : k.name));
    room -= names.length;
    const more = kids.length - names.length;
    const list = names.length ? `: ${names.join(", ")}${more > 0 ? `, +${more} more` : ""}` : "";
    rows.push(`- ${d.name}/ (${kids.length})${list}`);
  });
  const moreFiles = allFiles.length - files.length;
  if (files.length)
    rows.push(
      `- ${files.map((f) => f.name).join(", ")}${moreFiles > 0 ? `, +${moreFiles} more files` : ""}`,
    );
  const moreDirs = top.filter((e) => e.dir).length - dirs.length;
  if (moreDirs > 0) rows.push(`- (+${moreDirs} more folders)`);
  return rows;
}

/** @param {string} bin @param {string[]} args @param {{timeout: number}} opts */
function runVersion(bin, args, opts) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS; // a project's loader must not run inside a version probe
    try {
      execFile(
        bin,
        args,
        { ...opts, cwd: tmpdir(), env, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, stdout, stderr) => {
          // python2 and a few others print their version on stderr.
          const text = `${stdout || ""}\n${stderr || ""}`.trim();
          resolve(err && !text ? "" : text);
        },
      );
    } catch {
      resolve("");
    }
  });
}

/**
 * `<bin> --version` for each tool (`go version` for Go), the first line, 2 s each, all at once —
 * cached per session so a resume, a clear or a compaction never probes again. "" = not found.
 * A tool is resolved the way the post-edit diagnostics resolve theirs (trustedBin): from a PATH
 * directory OUTSIDE the project only. `npm run`, `npx` and an activated `.venv` put the project's
 * own `node_modules/.bin` or `.venv/bin` first on PATH, and a session start must not run those.
 * A tool found only there is reported as not found.
 * @param {string} root @param {string} sid @param {string[]} bins
 * @param {{run?: (bin: string, args: string[], opts: {timeout: number}) => Promise<string>,
 *   env?: NodeJS.ProcessEnv, resolve?: (bin: string) => string|null}} [o]
 * @returns {Promise<Record<string, string>>}
 */
export async function toolVersions(
  root,
  sid,
  bins,
  { run = runVersion, env = process.env, resolve = (bin) => trustedBin(bin, env, root) } = {},
) {
  const cache = sessionPath(root, sid, "tools");
  try {
    const cached = JSON.parse(readFileSync(cache, "utf8"));
    if (cached && bins.every((b) => typeof cached[b] === "string")) return pickBins(cached, bins);
  } catch {}
  const probed = await Promise.all(
    bins.map((bin) => {
      if (bin === "node") return Promise.resolve(process.version);
      const path = resolve(bin);
      return path
        ? run(path, bin === "go" ? ["version"] : ["--version"], { timeout: VERSION_TIMEOUT_MS })
        : Promise.resolve("");
    }),
  );
  const out = Object.fromEntries(
    bins.map((b, i) => [
      b,
      String(probed[i] ?? "")
        .split("\n")[0]
        .trim()
        .slice(0, 80),
    ]),
  );
  try {
    mkdirSync(join(root, ".forge", "sessions"), { recursive: true });
    writeFileSync(cache, JSON.stringify(out));
  } catch {}
  return out;
}

/** @param {Record<string, string>} all @param {string[]} bins */
const pickBins = (all, bins) => Object.fromEntries(bins.map((b) => [b, all[b]]));

/** The tools worth probing: node, python3, git and the detected test runner's binary. */
export function probeList(stack) {
  const runner = stack?.testRunners?.find((r) => typeof r?.bin === "string")?.bin;
  const bins = ["node", "python3", "git"];
  if (runner && /^[\w.+-]+$/.test(runner) && !bins.includes(runner)) bins.push(runner);
  return bins;
}

/**
 * The block, pure. Empty arrays and unknown versions are said plainly ("(not found)"), so the
 * model never guesses that a tool exists.
 * @param {{stack?: any, map?: string[], versions?: Record<string, string>, cwd?: string}} o
 */
export function localContextBlock({ stack = {}, map = [], versions = {}, cwd = "" }) {
  const list = (/** @type {string[]|undefined} */ v) => (v?.length ? v.join(", ") : "");
  const facts = [
    ["languages", list(stack.languages)],
    ["frameworks", list(stack.frameworks)],
    ["package managers", list(stack.packageManagers)],
    ["tests", list(stack.testCommands)],
    ["workspaces", list(stack.workspaces)],
  ].filter(([, v]) => v);
  const verify = `verify: \`${BRAND.cli} verify\` (runs the tests and records the result the Stop gate reads)`;
  const tools = Object.entries(versions).map(([bin, v]) => `${bin} ${v || "(not found)"}`);
  return [
    `## Local context (${BRAND.brand})`,
    ...(facts.length
      ? [`Stack — ${[...facts.map(([k, v]) => `${k}: ${v}`), verify].join(" · ")}`]
      : []),
    ...(tools.length ? [`Tools — ${tools.join(" · ")}`] : []),
    ...(map.length ? [`Directory map${cwd ? ` (${cwd})` : ""}:`, ...map] : []),
    "",
  ].join("\n");
}

/**
 * The SessionStart block for `root`, within `room` bytes of serialized hook output, or "" when
 * it is off, on a resume (the transcript already holds it), in an empty directory, or when
 * not even a short version fits.
 * @param {string} root @param {string} sid
 * @param {{source?: string, env?: NodeJS.ProcessEnv, room?: number}} [o]
 */
export async function localContext(root, sid, { source, env = process.env, room = 4000 } = {}) {
  if (/^(0|false|off|no)$/i.test(String(env.FORGE_LOCAL_CONTEXT ?? "").trim())) return "";
  if (source === "resume") return "";
  let stack = {};
  try {
    const { detectStack } = await import("./stack.js");
    stack = detectStack(root);
  } catch {}
  let map = directoryMap(root);
  const known = ["languages", "packageManagers", "testCommands"].some((k) => stack?.[k]?.length);
  if (!map.length && !known) return "";
  const versions = await toolVersions(root, sid, probeList(stack));
  const size = (/** @type {string[]} */ m) =>
    Buffer.byteLength(JSON.stringify(localContextBlock({ stack, map: m, versions, cwd: root })));
  // Shrink the map before giving up the block: the stack and the tools are the dense part. A
  // cut is said, never silent.
  let cut = 0;
  const withNote = () =>
    cut ? [...map, `- (+${cut} more map rows not shown: over the session-start budget)`] : map;
  while (map.length && size(withNote()) > room) {
    map = map.slice(0, -1);
    cut += 1;
  }
  return size(withNote()) <= room
    ? localContextBlock({ stack, map: withNote(), versions, cwd: root })
    : "";
}
