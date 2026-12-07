#!/usr/bin/env node
/**
 * Child packages: standalone npm packages generated from files in this repository.
 *
 * A child is described by a tracked manifest, `children/<short>/manifest.json`. `build`
 * assembles a complete package OUTSIDE the repository: the listed files are copied
 * byte-identical to the same relative paths (so their relative imports work unmodified), and
 * `package.json`, `brand.json`, `LICENSE`, `README.md`, `.gitignore` and the GitHub workflows
 * are generated. The repository never depends on a child, and it tracks exactly one
 * `package.json` (test/boundary.test.js), so a child's `package.json` exists only in a build.
 *
 * Usage:
 *   node scripts/children.mjs list [--json]
 *   node scripts/children.mjs closure <repo-file> [--json]
 *   node scripts/children.mjs build <short>|--all --out <dir> [--version x.y.z]
 *   node scripts/children.mjs check [--json]
 *   node scripts/children.mjs check --isolated [--out <dir>]
 *   node scripts/children.mjs notes <short> --since <commit>
 *
 * Node built-ins only. Every exported function takes the repository root as its first
 * argument, so test/children.test.js can run them against a temporary fixture tree.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { jsImports, maskCode } from "../src/scope.js";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CHILDREN_DIR = "children";
export const TEMPLATE_DIR = "children/_template";
export const BUNDLES_FILE = "children/bundles.json";
/** Workflow templates copied into every child as `.github/workflows/<name>`. */
export const WORKFLOWS = Object.freeze(["ci.yml", "release.yml"]);
export const KINDS = Object.freeze(["mirror", "moved"]);
export const MANIFEST_KEYS = Object.freeze([
  "$comment",
  "name",
  "description",
  "keywords",
  "kind",
  "series",
  "brand",
  "files",
  "devFiles",
  "use",
  "exports",
  "cli",
  "leaks",
]);
const BUNDLE_KEYS = Object.freeze(["description", "files", "devFiles", "leaks"]);
const CLI_KEYS = Object.freeze(["command", "handler", "entry"]);
/** A child's folder name: it becomes the package name and its repository's name. */
const CHILD_NAME = /^[a-z][a-z0-9-]*$/;
/** `<file>#<export>`, as cli.handler and cli.entry are written. */
const FILE_EXPORT = /^[^#]+\.m?js#[A-Za-z_$][\w$]*$/;
/** Files generated for a child with a command line; a manifest or bundle never lists them. */
export const CLI_GENERATED = Object.freeze(["bin.js", "src/commands.js"]);
const CODE_EXT = /\.(?:m?js|cjs)$/;
/** Top-level test files only: fixtures may themselves be named `*.test.js`. */
const TEST_FILE = /^test\/[^/]+\.test\.m?js$/;
const SETUP_FILE = "test/_setup.js";

// ---------------------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------------------

const toPosix = (p) => p.split(sep).join("/");
const readText = (root, rel) => readFileSync(join(root, rel), "utf8");
const readJson = (root, rel) => JSON.parse(readText(root, rel));
const sortStrings = (xs) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const isStr = (x) => typeof x === "string" && x.length > 0;
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** `p` with its links resolved; a path that does not exist resolves through its nearest parent. */
function realOr(p) {
  const rest = [];
  let head = resolve(p);
  for (;;) {
    try {
      return join(realpathSync.native(head), ...rest);
    } catch {
      const up = dirname(head);
      if (up === head) return resolve(p);
      rest.unshift(basename(head));
      head = up;
    }
  }
}

/** True when `p` is `root` itself or anywhere under it. */
function inside(root, p) {
  const rel = relative(root, p);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** The source repository's identity, read from its own brand.json (never hardcoded). */
export function sourceIdentity(root) {
  const brand = readJson(root, "brand.json");
  const repo = String(brand.site?.repo ?? "");
  // Owner and name are GitHub's own characters only: they are filled into generated workflows.
  const m = repo.match(/^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)\/?$/);
  if (!m) throw new Error(`brand.json site.repo is not a GitHub URL: "${repo}"`);
  return { pkg: brand.pkg, cli: brand.cli, home: brand.home, repo, owner: m[1] };
}

// ---------------------------------------------------------------------------------------
// git. Outside a checkout (a source archive) the tracked-file check is skipped and the stamp
// commit is null; any other git failure is an error, as in test/boundary.test.js.
// ---------------------------------------------------------------------------------------

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Tracked files under `root` as a Set, or null when `root` is not inside a git checkout. */
export function trackedFiles(root) {
  try {
    return new Set(git(root, ["ls-files", "-z"]).split("\0").filter(Boolean));
  } catch (err) {
    if (/not a git repository/i.test(String(err?.stderr ?? err?.message ?? ""))) return null;
    throw err;
  }
}

/** The last commit that touched any of `files`, or null outside a git checkout. */
export function lastCommit(root, files) {
  if (!files.length) return null;
  try {
    return git(root, ["log", "-1", "--format=%H", "--", ...files]).trim() || null;
  } catch (err) {
    if (/not a git repository/i.test(String(err?.stderr ?? err?.message ?? ""))) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------
// Globs: a literal path, or a pattern with `*` (any characters within one path segment) and
// `**` as a whole segment: `a/**/b` is `a/b`, `a/x/b`, `a/x/y/b`…, and a trailing `a/**` is
// every file below `a`. A `**` inside a longer segment (`x**y`) is a plain `*`.
// ---------------------------------------------------------------------------------------

/** @param {string} glob */
export function globRegExp(glob) {
  const segs = glob.split("/");
  let re = "";
  for (const [i, seg] of segs.entries()) {
    const last = i === segs.length - 1;
    if (seg === "**") re += last ? ".*" : "(?:[^/]+/)*";
    else
      re +=
        seg
          .split(/\*+/)
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]*") + (last ? "" : "/");
  }
  return new RegExp(`^${re}$`);
}

function walkFiles(root, dir, out) {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== ".git") walkFiles(root, rel, out);
    } else if (e.isFile()) out.push(rel);
  }
}

/** Repo-relative files a glob names, sorted. A literal names itself when it is a file. */
export function expandGlob(root, glob) {
  if (!glob.includes("*")) {
    try {
      return statSync(join(root, glob)).isFile() ? [glob] : [];
    } catch {
      return [];
    }
  }
  const segs = glob.split("/");
  const fixed = [];
  for (const s of segs) {
    if (s.includes("*")) break;
    fixed.push(s);
  }
  const files = [];
  walkFiles(root, fixed.join("/"), files);
  const re = globRegExp(glob);
  return sortStrings(files.filter((f) => re.test(f)));
}

// ---------------------------------------------------------------------------------------
// Manifests and bundles.
// ---------------------------------------------------------------------------------------

/** Every child directory name under children/ (not `_template`), sorted. */
export function childNames(root) {
  let entries;
  try {
    entries = readdirSync(join(root, CHILDREN_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
  return sortStrings(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
      .filter((e) => existsSync(join(root, CHILDREN_DIR, e.name, "manifest.json")))
      .map((e) => e.name),
  );
}

export function loadBundles(root) {
  return existsSync(join(root, BUNDLES_FILE)) ? readJson(root, BUNDLES_FILE) : {};
}

export function loadManifest(root, short) {
  return readJson(root, `${CHILDREN_DIR}/${short}/manifest.json`);
}

function validateLeaks(leaks, where, problems) {
  if (leaks === undefined) return;
  if (!Array.isArray(leaks)) {
    problems.push(`${where}leaks must be a list of {file, pattern?, hits, reason}`);
    return;
  }
  const seen = new Set();
  for (const [i, l] of leaks.entries()) {
    const at = `${where}leaks[${i}]`;
    if (!isObj(l)) {
      problems.push(`${at} must be an object`);
      continue;
    }
    for (const k of Object.keys(l))
      if (!["file", "pattern", "hits", "reason"].includes(k))
        problems.push(`${at} has unknown key "${k}"`);
    if (!isStr(l.file)) problems.push(`${at}.file must be a repo-relative path`);
    if (l.pattern !== undefined && !isStr(l.pattern))
      problems.push(`${at}.pattern must be the exact text of the hit`);
    if (!Number.isInteger(l.hits) || l.hits < 1)
      problems.push(`${at}.hits must be an integer >= 1`);
    if (!isStr(l.reason) || !l.reason.trim())
      problems.push(`${at}.reason must say why the name stays`);
    const key = `${l.file}\0${l.pattern ?? ""}`;
    if (seen.has(key))
      problems.push(`${at} repeats ${l.file}${l.pattern ? ` "${l.pattern}"` : ""}`);
    seen.add(key);
  }
}

function validatePaths(list, at, problems, { required }) {
  if (list === undefined && !required) return;
  if (!Array.isArray(list) || (required && list.length === 0) || !list.every(isStr)) {
    problems.push(`${at} must be a ${required ? "non-empty " : ""}list of repo-relative paths`);
    return;
  }
  for (const p of list)
    if (p.startsWith("/") || p.startsWith("./") || p.split("/").includes("..") || p.includes("\\"))
      problems.push(`${at}: "${p}" must be a plain repo-relative POSIX path`);
  if (new Set(list).size !== list.length) problems.push(`${at} lists a path twice`);
}

/** Problems with bundles.json; an empty list means it is valid. */
export function validateBundles(bundles) {
  const problems = [];
  if (!isObj(bundles)) return [`${BUNDLES_FILE} must be an object of named bundles`];
  for (const [name, b] of Object.entries(bundles)) {
    const at = `${BUNDLES_FILE}: bundle "${name}"`;
    if (name === "$comment") continue;
    if (!/^[a-z][a-z0-9-]*$/.test(name)) problems.push(`${at}: name must be lower-case kebab`);
    if (!isObj(b)) {
      problems.push(`${at} must be an object {description, files, devFiles?, leaks?}`);
      continue;
    }
    for (const k of Object.keys(b))
      if (!BUNDLE_KEYS.includes(k)) problems.push(`${at} has unknown key "${k}"`);
    if (!isStr(b.description)) problems.push(`${at}.description is required`);
    validatePaths(b.files, `${at}.files`, problems, { required: true });
    validatePaths(b.devFiles, `${at}.devFiles`, problems, { required: false });
    validateLeaks(b.leaks, `${at}.`, problems);
  }
  return problems;
}

/**
 * Problems with one manifest (shape only; file existence is checked by `checkChild`).
 * @param {any} m the parsed manifest
 * @param {{short: string, scope: string, bundles: object}} ctx
 * @returns {string[]}
 */
export function validateManifest(m, { short, scope, bundles }) {
  const at = `${CHILDREN_DIR}/${short}/manifest.json`;
  const problems = [];
  const p = (msg) => problems.push(`${at}: ${msg}`);
  // The folder name becomes the package name, the repository name and text in the generated
  // workflows (release.yml has id-token: write), so it is checked before anything else.
  if (typeof short !== "string" || !CHILD_NAME.test(short) || short.length > 64)
    return [
      `${at}: the folder name ${JSON.stringify(short)} is not a valid child name. Fix: rename the folder to lower-case letters, digits and hyphens, starting with a letter, at most 64 characters (e.g. ${CHILDREN_DIR}/my-pkg).`,
    ];
  if (!isObj(m)) return [`${at}: must be a JSON object`];
  for (const k of Object.keys(m))
    if (!MANIFEST_KEYS.includes(k)) p(`unknown key "${k}" (allowed: ${MANIFEST_KEYS.join(", ")})`);
  if (m.name !== `${scope}/${short}`) p(`name must be "${scope}/${short}" (the folder name)`);
  if (!isStr(m.description)) p("description is required");
  if (!Array.isArray(m.keywords) || !m.keywords.every(isStr))
    p("keywords must be a list of strings");
  if (!KINDS.includes(m.kind)) p(`kind must be one of ${KINDS.join(", ")}`);
  if (typeof m.series !== "string" || !/^\d+\.\d+$/.test(m.series))
    p('series must be "<major>.<minor>", e.g. "0.1"');
  validatePaths(m.files, "files", problems, { required: true });
  validatePaths(m.devFiles, "devFiles", problems, { required: false });
  if (m.use !== undefined) {
    if (!Array.isArray(m.use) || !m.use.every(isStr)) p("use must be a list of bundle names");
    else
      for (const u of m.use)
        if (!Object.hasOwn(bundles, u) || u === "$comment")
          p(`use names "${u}", which is not a bundle in ${BUNDLES_FILE}`);
  }
  if (m.brand !== undefined) {
    if (!isObj(m.brand)) p("brand must be an object {brand, cli, pkg, home}");
    else
      for (const k of ["brand", "cli", "pkg", "home"])
        if (!isStr(m.brand[k])) p(`brand.${k} is required`);
  }
  if (!isObj(m.exports) || Object.keys(m.exports).length === 0)
    p('exports must be a non-empty map such as {"./table": "./src/x.js"}');
  else
    for (const [k, v] of Object.entries(m.exports)) {
      if (!(k === "." || k.startsWith("./")) || k.includes("*"))
        p(`exports key "${k}" must be "." or start with "./" (no patterns)`);
      if (typeof v !== "string" || !v.startsWith("./") || v.includes("*"))
        p(`exports["${k}"] must be a "./path" string (no conditions or patterns)`);
    }
  if (m.cli !== undefined) {
    if (!isObj(m.cli)) p("cli must be an object {command, handler, entry}");
    else {
      for (const k of Object.keys(m.cli))
        if (!CLI_KEYS.includes(k)) p(`cli has unknown key "${k}"`);
      if (typeof m.cli.command !== "string" || !/^[a-z][a-z0-9-]*$/.test(m.cli.command))
        p("cli.command must be a lower-case kebab command name");
      if (typeof m.cli.handler !== "string" || !FILE_EXPORT.test(m.cli.handler))
        p('cli.handler must be "<published file>#<export>", e.g. "src/cli/x.js#run"');
      if (typeof m.cli.entry !== "string" || !FILE_EXPORT.test(m.cli.entry))
        p(
          'cli.entry must be "<published file>#<export>" naming the command\'s registry entry, e.g. "src/commands_x.js#X_COMMAND"',
        );
      if (!isObj(m.brand))
        p('cli needs "brand": the command line prints the package\'s own name from brand.json');
      else if (isStr(m.cli.command) && m.brand.cli !== m.cli.command)
        p(
          `brand.cli must equal cli.command ("${m.cli.command}"): the package's executable is the command`,
        );
    }
  }
  validateLeaks(m.leaks, "", problems);
  return problems.map((s) => (s.startsWith(at) ? s : `${at}: ${s}`));
}

// ---------------------------------------------------------------------------------------
// Import scanning (reuses the code-graph scanner in src/scope.js).
// ---------------------------------------------------------------------------------------

/**
 * Every literal module specifier in a JS file: static imports, re-exports, bare
 * `import "./x"`, dynamic `import("./x")` and `require()`. Comments and strings are masked
 * first, so an import written inside a comment or a string does not count.
 * `names` lists the bindings a static import or re-export takes (`default` for a default
 * import; a namespace import takes none by name).
 * @returns {{spec: string, line: number, form: string, names: {imported: string, local: string}[]}[]}
 */
export function scanImports(text, ext = ".js") {
  const code = maskCode(text, ext);
  return jsImports(code, text).map((i) => ({
    spec: i.spec,
    form: i.form,
    names: i.names,
    line: text.slice(0, i.index).split("\n").length,
  }));
}

/**
 * The names a module exports, read from its text with comments and strings masked:
 * `export function|async function|function*|class|const|let|var <name>`, the names in
 * `export { a, b as c }` lists (with or without `from`), destructured `export const { a, b: c }`
 * and `default`. `star` is true when the module also has `export * from`, whose names are not
 * known without reading the other file. Only the first name of `export const a = 1, b = 2` is seen.
 * @param {string} text
 * @param {string} [ext]
 * @returns {{names: Set<string>, star: boolean}}
 */
export function exportedNames(text, ext = ".js") {
  const code = maskCode(text, ext);
  const names = new Set();
  const decl =
    /(?<![\w$.])export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s*([A-Za-z_$][\w$]*|\{[^}]*\}|\[[^\]]*\])/g;
  for (const m of code.matchAll(decl)) {
    const target = m[1];
    if (!/^[{[]/.test(target)) names.add(target);
    else
      for (const part of target.slice(1, -1).split(",")) {
        const id = part
          .replace(/=.*$/s, "")
          .replace(/^\s*\.\.\./, "")
          .split(":")
          .pop()
          ?.trim();
        if (id && /^[A-Za-z_$][\w$]*$/.test(id)) names.add(id);
      }
  }
  for (const m of code.matchAll(/(?<![\w$.])export\s*(?:type\s+)?\{([^}]*)\}/g))
    for (const part of m[1].split(",")) {
      const p = part
        .trim()
        .replace(/^type\s+/, "")
        .match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
      if (p) names.add(p[2] ?? p[1]);
    }
  if (/(?<![\w$.])export\s+default\b/.test(code)) names.add("default");
  for (const m of code.matchAll(/(?<![\w$.])export\s*\*\s*as\s+([\w$]+)\s*from\b/g))
    names.add(m[1]);
  const star = /(?<![\w$.])export\s*\*\s*from\b/.test(code);
  return { names, star };
}

/**
 * Literal `new URL("<rel>", import.meta.url)` references (files a module or test reads next
 * to itself). A template literal counts up to its first `${`, as a path prefix.
 * @returns {{spec: string, line: number, prefix: boolean}[]}
 */
export function scanAssetRefs(text, ext = ".js") {
  const code = maskCode(text, ext);
  const out = [];
  for (const m of code.matchAll(/new\s+URL\(\s*(["'`])/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const quote = m[1];
    let end = open + 1;
    while (end < text.length && text[end] !== quote && text[end] !== "\n") {
      if (quote === "`" && text[end] === "$" && text[end + 1] === "{") break;
      end++;
    }
    const after = text.slice(end, end + 80);
    const prefix = quote === "`" && text[end] === "$";
    if (
      !prefix &&
      !new RegExp(`^${quote === "`" ? "`" : quote}\\s*,\\s*import\\.meta\\.url`).test(after)
    )
      continue;
    if (prefix && !/import\.meta\.url/.test(text.slice(end, end + 200))) continue;
    const spec = text.slice(open + 1, end);
    if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
    out.push({ spec, line: text.slice(0, open).split("\n").length, prefix });
  }
  return out;
}

/**
 * Package-root paths a module builds from string literals: `join(BRAND.root, "data", "x.json")`
 * and `resolve(BRAND.root, …)` (also as `path.join`/`posix.join`), when every argument after
 * BRAND.root is a plain single- or double-quoted string. A call with any other argument (a
 * variable, a template literal, a string with an escape) is skipped.
 * @returns {{path: string, line: number}[]} `path` is POSIX, normalized, without a trailing `/`
 */
export function scanRootReads(text, ext = ".js") {
  const code = maskCode(text, ext);
  const out = [];
  const space = (i) => {
    while (/\s/.test(code[i] ?? "")) i++;
    return i;
  };
  for (const m of code.matchAll(/(?<![\w$])(?:join|resolve)\s*\(\s*BRAND\.root\s*,/g)) {
    let i = (m.index ?? 0) + m[0].length;
    const parts = [];
    let closed = false;
    for (;;) {
      i = space(i);
      if (code[i] === ")" && parts.length) {
        closed = true;
        break;
      }
      const q = code[i];
      if (q !== '"' && q !== "'") break;
      const end = code.indexOf(q, i + 1);
      const s = end < 0 ? "" : text.slice(i + 1, end);
      if (end < 0 || s.includes("\\") || s.includes("\n")) break;
      parts.push(s);
      i = space(end + 1);
      if (code[i] === ",") i++;
      else {
        closed = code[i] === ")";
        break;
      }
    }
    if (!closed) continue;
    const path = posix.normalize(posix.join(...parts)).replace(/\/+$/, "");
    out.push({ path, line: text.slice(0, m.index).split("\n").length });
  }
  return out;
}

/** `spec` resolved against the importing file, as a repo-relative POSIX path (may start with ..). */
const resolveRel = (from, spec) => posix.normalize(posix.join(posix.dirname(from), spec));
const isRelative = (spec) => spec.startsWith("./") || spec.startsWith("../");

/**
 * The transitive relative-import closure of one repo file (authoring aid for manifests).
 * @returns {{files: string[], missing: {from: string, spec: string}[], bare: string[]}}
 */
export function closure(root, entry) {
  const start = toPosix(entry).replace(/^\.\//, "");
  const seen = new Set();
  const missing = [];
  const bare = new Set();
  const queue = [start];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    let text;
    try {
      text = readText(root, f);
    } catch {
      continue;
    }
    seen.add(f);
    if (!CODE_EXT.test(f)) continue;
    for (const { spec } of scanImports(text, posix.extname(f))) {
      if (!isRelative(spec)) {
        if (!spec.startsWith("node:")) bare.add(spec);
        continue;
      }
      const t = resolveRel(f, spec);
      if (existsSync(join(root, t)) && statSync(join(root, t)).isFile()) queue.push(t);
      else missing.push({ from: f, spec });
    }
  }
  return { files: sortStrings(seen), missing, bare: sortStrings(bare) };
}

// ---------------------------------------------------------------------------------------
// Leak scan: the source repository's own naming left in a copied file.
// ---------------------------------------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The leak patterns, built from the source brand, all case-insensitive (`forge` below stands
 * for the source CLI word, `.forge` for its home folder, `forgekit` for its package name):
 *   1. the CLI word followed by `_` and more word characters, as an env name or identifier:
 *      `FORGE_HOME`, `forge_state`, `Forge_Token`, the `forge_cache` of `.forge_cache`;
 *   2. the home folder as a path segment: `.forge` not preceded by a word character, `.` or
 *      `-`, and not followed by a word character or `-` (`~/.forge/x`, `".forge"`);
 *   3. the package name as a word (`forgekit`, `ForgeKit`);
 *   4. the bare CLI word, not touching a letter, digit or `_` on either side; a `.` before it
 *      does not stop it, so `x.forge` and `api.forge.dev` count.
 * At each position the first alternative that matches wins and the scan resumes after it, so
 * a hit counts once: a standalone `.forge` is one hit (2), never also a hit of 4.
 */
export function leakPatterns(identity) {
  const cli = escapeRe(identity.cli);
  const dir = escapeRe(posix.basename(String(identity.home).replace(/^~\//, "")));
  const pkg = escapeRe(identity.pkg);
  return new RegExp(
    [
      `(?<![A-Za-z0-9])${cli.toUpperCase()}_[A-Z0-9_]+`,
      `(?<![\\w.-])${dir}(?![\\w-])`,
      `(?<![A-Za-z0-9])${pkg}(?![A-Za-z0-9])`,
      `(?<![A-Za-z0-9_])${cli}(?![A-Za-z0-9_])`,
    ].join("|"),
    "gi",
  );
}

/** Every leak hit in `text` (see leakPatterns for what matches): the exact text and its line. */
export function leakHits(text, identity) {
  const out = [];
  for (const m of text.matchAll(leakPatterns(identity)))
    out.push({ text: m[0], line: text.slice(0, m.index).split("\n").length });
  return out;
}

/**
 * Compare the hits in each file with the allow-list. Returns problems, each naming the file,
 * the hit and the fix.
 * @param {Map<string, {text: string, line: number}[]>} hitsByFile
 * @param {{file: string, pattern?: string, hits: number, reason: string}[]} leaks
 * @param {string} who e.g. `children/agent-drivers`
 */
export function compareLeaks(hitsByFile, leaks, who) {
  const problems = [];
  const where = `${who}/manifest.json`;
  for (const l of leaks)
    if (!hitsByFile.has(l.file))
      problems.push(
        `${who}: leaks lists ${l.file}, which is not a copied file of this child. Fix: remove the entry from ${where}.`,
      );
  for (const [file, hits] of hitsByFile) {
    const entries = leaks.filter((l) => l.file === file);
    const named = entries.filter((l) => l.pattern !== undefined);
    const rest = entries.filter((l) => l.pattern === undefined);
    let left = hits;
    for (const l of named) {
      const n = hits.filter((h) => h.text === l.pattern).length;
      if (n !== l.hits)
        problems.push(
          `${who}: ${file}: leaks entry "${l.pattern}" says ${l.hits} hit(s), found ${n}. Fix: set hits to ${n} in ${where}${n === 0 ? " (or remove the entry)" : ""}.`,
        );
      left = left.filter((h) => h.text !== l.pattern);
    }
    if (rest.length) {
      if (rest[0].hits !== left.length)
        problems.push(
          `${who}: ${file}: leaks entry says ${rest[0].hits} hit(s), found ${left.length}${left.length ? ` (${left.map((h) => `"${h.text}" line ${h.line}`).join(", ")})` : ""}. Fix: set hits to ${left.length} in ${where}${left.length === 0 ? " (or remove the entry)" : ""}.`,
        );
    } else
      for (const h of left)
        problems.push(
          `${who}: ${file}:${h.line}: "${h.text}" is source-repository naming in a copied file. Fix: use a brand token (fill("{cli}") / BRAND) or a neutral name, or allow-list it in ${where} leaks with a reason.`,
        );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------
// The plan: every file of a child, in memory. `build` writes it; `check` inspects it.
// ---------------------------------------------------------------------------------------

/**
 * Resolve a child's file sets: manifest entries and bundles, globs expanded.
 * @returns {{published: string[], dev: string[], origin: Map<string, string>, leaks: object[],
 *   unmatched: string[], duplicates: string[]}}
 */
export function childFiles(root, manifest, bundles) {
  const origin = new Map();
  const published = new Set();
  const dev = new Set();
  const unmatched = [];
  const duplicates = [];
  const leaks = [];
  const add = (globs, set, from) => {
    for (const g of globs ?? []) {
      const files = expandGlob(root, g);
      if (!files.length) unmatched.push(`${g} (${from})`);
      for (const f of files) {
        if (origin.has(f)) {
          if (origin.get(f) !== from) duplicates.push(`${f} (${origin.get(f)} and ${from})`);
          continue;
        }
        origin.set(f, from);
        set.add(f);
      }
    }
  };
  for (const u of manifest.use ?? []) {
    const b = bundles[u];
    if (!isObj(b)) continue;
    add(b.files, published, `bundle ${u}`);
    add(b.devFiles, dev, `bundle ${u}`);
    leaks.push(...(b.leaks ?? []));
  }
  add(manifest.files, published, "files");
  add(manifest.devFiles, dev, "devFiles");
  leaks.push(...(manifest.leaks ?? []));
  return {
    published: sortStrings(published),
    dev: sortStrings(dev),
    origin,
    leaks,
    unmatched,
    duplicates,
  };
}

const json = (x) => `${JSON.stringify(x, null, 2)}\n`;

/** Fill `@@NAME@@`-style placeholders in a template (GitHub's own `${{ }}` stays as is). */
export function fillTemplate(text, vars) {
  return text.replace(/@@([A-Z_]+)@@/g, (whole, key) =>
    Object.hasOwn(vars, key) ? vars[key] : whole,
  );
}

/** `./x` from `from`'s folder to `to`, both repo-relative POSIX paths. */
const relImport = (from, to) => {
  const r = posix.relative(posix.dirname(from), to);
  return r.startsWith(".") ? r : `./${r}`;
};

/**
 * The files generated for a child whose manifest sets `cli` ({command, handler, entry}), or
 * null without one. The package's whole command line is that one command:
 *   - `src/commands.js`, a registry with the one entry, in place of the full CLI's registry
 *     (src/cli/args.js and the help renderer read the entry through it);
 *   - `bin.js`, the executable: `--help`/`-h` before `--` prints the help, `--version` the
 *     version, anything else is checked against the entry's flags and passed to the handler
 *     with the command at argv[0], as the full CLI does.
 * brand.json gains `"solo": "<command>"` (planChild), so src/brand.js commandLine() prints the
 * command as `<command>` rather than `<cli> <command>`. Neither file names the source
 * repository, so both pass the leak scan like a copied file.
 * @param {any} manifest a validated manifest
 * @returns {Map<string, Buffer> | null}
 */
export function cliFiles(manifest) {
  if (!manifest.cli) return null;
  const { command } = manifest.cli;
  const [handlerFile, handlerName] = manifest.cli.handler.split("#");
  const [entryFile, entryName] = manifest.cli.entry.split("#");
  const name = JSON.stringify(command);
  const notice = [
    "// Generated by scripts/children.mjs in the repository this package is built from (see",
    "// README.md). Do not edit: the next build overwrites it.",
  ];
  const commands = [
    ...notice,
    "// This package has one command, so its registry has one entry.",
    'import { helpOf } from "./command_help.js";',
    `import { ${entryName} as entry } from ${JSON.stringify(relImport("src/commands.js", entryFile))};`,
    "",
    `export const COMMANDS = { ${name}: entry };`,
    "/** @param {string} name */",
    "export const commandHelp = (name) =>",
    "  Object.hasOwn(COMMANDS, name) ? helpOf(COMMANDS[name]) : null;",
    "",
  ];
  const bin = [
    "#!/usr/bin/env node",
    ...notice,
    `// The ${command} command line. Handlers take argv with the command at index 0.`,
    'import { BRAND } from "./src/brand.js";',
    'import { guardArgs } from "./src/cli/args.js";',
    'import { renderCommandHelp } from "./src/cli/help_render.js";',
    `import { ${handlerName} as handler } from ${JSON.stringify(relImport("bin.js", handlerFile))};`,
    'import { commandHelp } from "./src/commands.js";',
    "",
    `const command = ${name};`,
    "const argv = [command, ...process.argv.slice(2)];",
    "// Only flags before `--` are this command's own, as in the full CLI.",
    'const end = argv.indexOf("--");',
    "const ours = end < 0 ? argv.slice(1) : argv.slice(1, end);",
    'if (ours.some((a) => a === "--help" || a === "-h"))',
    "  console.log(renderCommandHelp(command, commandHelp(command)));",
    'else if (argv[1] === "--version") console.log(BRAND.version);',
    "else if (guardArgs(command, argv)) await handler(argv);",
    "",
  ];
  return new Map([
    ["bin.js", Buffer.from(bin.join("\n"))],
    ["src/commands.js", Buffer.from(commands.join("\n"))],
  ]);
}

/**
 * Problems with a `cli` child's file sets: the handler and the entry must be published files,
 * and the generated files must not also be listed.
 * @param {any} manifest
 * @param {{published: string[], dev: string[]}} sets
 * @param {string} who e.g. `children/mail-audit`
 * @returns {string[]}
 */
export function cliProblems(manifest, sets, who) {
  if (!manifest.cli) return [];
  const where = `${who}/manifest.json`;
  const problems = [];
  for (const key of ["handler", "entry"]) {
    const file = manifest.cli[key].split("#")[0];
    if (!sets.published.includes(file))
      problems.push(
        `${who}: cli.${key} names ${file}, which is not a published file. Fix: add it to files in ${where}.`,
      );
  }
  for (const g of CLI_GENERATED)
    if (sets.published.includes(g) || sets.dev.includes(g))
      problems.push(
        `${who}: ${g} is listed, but it is generated for a child with a command line. Fix: remove it from files/devFiles in ${where} (or from the bundle that brings it in).`,
      );
  return problems;
}

/**
 * Problems with the names a `cli` child relies on: cli.handler and cli.entry must name an
 * export of their file, and a copied file that imports named bindings from a generated file
 * (src/commands.js) may import only what the generated text exports.
 * @param {any} manifest a validated manifest
 * @param {{published: string[], dev: string[]}} sets
 * @param {(file: string) => string | null} read a copied file's text, or null when unreadable
 * @param {string} who e.g. `children/mail-audit`
 * @returns {string[]}
 */
export function exportProblems(manifest, sets, read, who) {
  const generated = cliFiles(manifest);
  if (!generated) return [];
  const where = `${who}/manifest.json`;
  const problems = [];
  for (const key of ["handler", "entry"]) {
    const [file, name] = manifest.cli[key].split("#");
    if (!sets.published.includes(file)) continue; // cliProblems reports it
    const text = read(file);
    if (text === null) continue;
    const ex = exportedNames(text, posix.extname(file));
    if (!ex.names.has(name) && !ex.star)
      problems.push(
        `${who}: cli.${key} names ${name} in ${file}, but ${file} does not export ${name}. Fix: export ${name} from ${file}, or correct cli.${key} in ${where}.`,
      );
  }
  const offered = new Map(
    [...generated].map(([g, b]) => [g, exportedNames(b.toString(), posix.extname(g))]),
  );
  for (const f of [...sets.published, ...sets.dev]) {
    if (!CODE_EXT.test(f)) continue;
    const text = read(f);
    if (text === null) continue;
    for (const { spec, line, names } of scanImports(text, posix.extname(f))) {
      if (!isRelative(spec)) continue;
      const t = resolveRel(f, spec);
      const ex = offered.get(t);
      if (!ex || ex.star) continue;
      for (const { imported } of names)
        if (!ex.names.has(imported))
          problems.push(
            `${who}: ${f}:${line} imports ${imported} from "${spec}", but ${t} is generated for this child and exports only ${sortStrings(ex.names).join(", ") || "nothing"}. Fix: import only those names in ${f}, or generate ${imported} in scripts/children.mjs cliFiles.`,
          );
    }
  }
  return problems;
}

/** The problem for a copied file git does not track (build refuses it; check reports it). */
function untrackedProblem(who, f) {
  return `${who}: ${f} is not tracked by git, so a build from a clean checkout would not have it. Fix: if it belongs in the package, commit it; if a glob in ${who}/manifest.json (or a bundle) matched it by accident, narrow the glob or remove the entry.`;
}

/** sha256 over the sorted (path, bytes) pairs. */
export function treeHash(files) {
  const h = createHash("sha256");
  for (const p of sortStrings(files.keys())) {
    const bytes = files.get(p);
    h.update(`${p}\0${bytes.length}\0`);
    h.update(bytes);
  }
  return h.digest("hex");
}

/**
 * Every file of the built child, in memory.
 * @param {string} root
 * @param {string} short the child's folder name
 * @param {{version?: string, manifest?: object, bundles?: object, tracked?: Set<string>|null}} [opts]
 *   `tracked` defaults to the git checkout's tracked files (null outside a checkout); a copied
 *   file that is not tracked makes the plan throw.
 * @returns {{short: string, manifest: any, version: string, published: string[], dev: string[],
 *   generated: string[], executable: string[], packed: string[], files: Map<string, Buffer>, pkg: any,
 *   sets: ReturnType<typeof childFiles>}}
 */
export function planChild(root, short, opts = {}) {
  const id = sourceIdentity(root);
  const bundles = opts.bundles ?? loadBundles(root);
  const manifest = opts.manifest ?? loadManifest(root, short);
  const scope = `@${id.owner.toLowerCase()}`;
  const problems = [
    ...validateBundles(bundles),
    ...validateManifest(manifest, { short, scope, bundles }),
  ];
  if (problems.length) throw new Error(problems.join("\n"));
  const version = opts.version ?? `${manifest.series}.0`;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !version.startsWith(`${manifest.series}.`))
    throw new Error(
      `${manifest.name}: version "${version}" must be x.y.z in series ${manifest.series}`,
    );
  const sets = childFiles(root, manifest, bundles);
  if (sets.unmatched.length)
    throw new Error(`${manifest.name}: no file matches ${sets.unmatched.join(", ")}`);
  const who = `${CHILDREN_DIR}/${short}`;
  const cliIssues = cliProblems(manifest, sets, who);
  if (cliIssues.length) throw new Error(cliIssues.join("\n"));
  // In a git checkout, only committed files may be copied: a glob must not pick up a local,
  // untracked or git-ignored file and ship it.
  const tracked = opts.tracked === undefined ? trackedFiles(root) : opts.tracked;
  if (tracked) {
    const untracked = [...sets.published, ...sets.dev].filter((f) => !tracked.has(f));
    if (untracked.length)
      throw new Error(untracked.map((f) => untrackedProblem(who, f)).join("\n"));
  }

  const files = new Map();
  for (const f of [...sets.published, ...sets.dev]) files.set(f, readFileSync(join(root, f)));
  const exportIssues = exportProblems(manifest, sets, (f) => files.get(f)?.toString() ?? null, who);
  if (exportIssues.length) throw new Error(exportIssues.join("\n"));

  const generated = new Map();
  const includesBrand = sets.published.includes("src/brand.js");
  if (includesBrand) {
    if (!manifest.brand)
      throw new Error(`${manifest.name}: src/brand.js is included, so "brand" is required`);
    const solo = manifest.cli ? { solo: manifest.cli.command } : {};
    generated.set("brand.json", Buffer.from(json({ ...manifest.brand, ...solo })));
  }
  const cli = cliFiles(manifest);
  if (cli) for (const [p, b] of cli) generated.set(p, b);
  generated.set("LICENSE", readFileSync(join(root, "LICENSE")));
  generated.set("README.md", readFileSync(join(root, CHILDREN_DIR, short, "README.md")));
  generated.set(".gitignore", Buffer.from("node_modules/\n*.tgz\n"));
  const vars = { NAME: manifest.name, SHORT: short, OWNER: id.owner, SOURCE_REPO: id.repo };
  for (const w of WORKFLOWS)
    generated.set(
      `.github/workflows/${w}`,
      Buffer.from(fillTemplate(readText(root, `${TEMPLATE_DIR}/${w}`), vars)),
    );

  const publishedGenerated = sortStrings(
    [...generated.keys()].filter((p) => p === "brand.json" || CLI_GENERATED.includes(p)),
  );
  const pkgFiles = sortStrings([...sets.published, ...publishedGenerated]);
  const tests = sets.dev.filter((f) => TEST_FILE.test(f));
  const setup = sets.dev.includes(SETUP_FILE) ? ` --import ./${SETUP_FILE}` : "";
  const repoUrl = `https://github.com/${id.owner}/${short}`;
  const pkg = {
    name: manifest.name,
    version,
    description: manifest.description,
    keywords: manifest.keywords,
    type: "module",
    exports: manifest.exports,
    ...(manifest.cli ? { bin: { [manifest.cli.command]: "bin.js" } } : {}),
    files: pkgFiles,
    engines: { node: ">=22" },
    scripts: { test: tests.length ? `node --test${setup} ${tests.join(" ")}` : "node --test" },
    author: id.owner,
    license: "MIT",
    repository: { type: "git", url: `git+${repoUrl}.git` },
    bugs: { url: `${repoUrl}/issues` },
    homepage: `${repoUrl}#readme`,
    publishConfig: { access: "public", provenance: true },
  };
  // The hash covers everything but the version and the stamp itself, so an unchanged hash
  // means "nothing to release".
  const forHash = new Map([...files, ...generated]);
  forHash.set("package.json", Buffer.from(json({ ...pkg, version: undefined })));
  const stamp = {
    commit: lastCommit(root, [...sets.published, ...sets.dev]),
    treeHash: treeHash(forHash),
  };
  const fullPkg = { ...pkg, [id.pkg]: stamp };
  generated.set("package.json", Buffer.from(json(fullPkg)));
  for (const [p, b] of generated) files.set(p, b);
  const packed = sortStrings([...pkgFiles, "package.json", "README.md", "LICENSE"]);
  return {
    short,
    manifest,
    version,
    published: sets.published,
    dev: sets.dev,
    generated: sortStrings(generated.keys()),
    executable: cli ? ["bin.js"] : [],
    packed,
    files,
    pkg: fullPkg,
    sets,
  };
}

// ---------------------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------------------

/** Throws unless `out` lies outside the repository (a child's package.json must never land in it). */
export function assertOutsideRepo(root, out) {
  const r = realOr(root);
  const o = realOr(out);
  if (inside(r, o) || inside(resolve(root), resolve(out)))
    throw new Error(
      `Refusing --out ${out}: it is inside the repository (${root}). The repository tracks exactly one package.json; build children outside it, e.g. --out "$(mktemp -d)".`,
    );
}

/**
 * Write a planned child to `<out>/<short>/`. An existing target is replaced only when it holds
 * an earlier build (a package.json carrying the stamp); its `.git` is kept, so the target can
 * be a checkout of the child's own repository.
 * @returns {string} the child directory
 */
export function writeChild(root, plan, out) {
  assertOutsideRepo(root, out);
  const id = sourceIdentity(root);
  const dir = join(resolve(out), plan.short);
  // `out` is outside the repository, but `<out>/<short>` itself could link back into it.
  let link = null;
  try {
    if (lstatSync(dir).isSymbolicLink()) link = readlinkSync(dir);
  } catch {}
  if (link !== null)
    throw new Error(
      `Refusing to write ${plan.manifest.name} to ${dir}: it is a symbolic link (to ${link}). Fix: remove the link, or build into another --out.`,
    );
  assertOutsideRepo(root, dir);
  if (existsSync(dir)) {
    const entries = readdirSync(dir).filter((e) => e !== ".git");
    if (entries.length) {
      let previous = null;
      try {
        previous = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      } catch {}
      if (!previous?.[id.pkg] || previous.name !== plan.manifest.name)
        throw new Error(
          `Refusing to overwrite ${dir}: it is not an earlier build of ${plan.manifest.name}`,
        );
      for (const e of entries) rmSync(join(dir, e), { recursive: true, force: true });
    }
  }
  for (const p of sortStrings(plan.files.keys())) {
    const target = join(dir, ...p.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, plan.files.get(p));
    if (plan.executable?.includes(p)) chmodSync(target, 0o755);
  }
  return dir;
}

/** Plan and write one child. */
export function buildChild(root, short, { out, version } = /** @type {any} */ ({})) {
  if (!out) throw new Error("build needs --out <dir> (outside the repository)");
  assertOutsideRepo(root, out);
  const plan = planChild(root, short, { version });
  return { plan, dir: writeChild(root, plan, out) };
}

// ---------------------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------------------

/**
 * Every problem with one child, offline and without running anything. Each problem names the
 * child, the file, the offending import or hit, and the fix.
 * @param {string} root
 * @param {string} short
 * @param {{tracked?: Set<string>|null, bundles?: object, manifest?: object}} [opts]
 * @returns {string[]}
 */
export function checkChild(root, short, opts = {}) {
  const who = `${CHILDREN_DIR}/${short}`;
  const where = `${who}/manifest.json`;
  const id = sourceIdentity(root);
  const bundles = opts.bundles ?? loadBundles(root);
  let manifest;
  try {
    manifest = opts.manifest ?? loadManifest(root, short);
  } catch (e) {
    return [`${where}: cannot be read: ${e.message}`];
  }
  const scope = `@${id.owner.toLowerCase()}`;
  const schema = validateManifest(manifest, { short, scope, bundles });
  if (schema.length) return schema;
  const problems = [];
  if (!existsSync(join(root, who, "README.md")))
    problems.push(
      `${who}: README.md is missing. Fix: write ${who}/README.md (it becomes the package README).`,
    );
  for (const w of WORKFLOWS)
    if (!existsSync(join(root, TEMPLATE_DIR, w)))
      problems.push(`${TEMPLATE_DIR}/${w} is missing. Fix: restore the workflow template.`);

  const sets = childFiles(root, manifest, bundles);
  for (const u of sets.unmatched)
    problems.push(
      `${who}: ${u} matches no file. Fix: correct the path in ${where} or restore the file.`,
    );
  for (const d of sets.duplicates)
    problems.push(
      `${who}: ${d} lists the same file twice. Fix: keep one entry in ${where}; a file that comes through a bundle is not listed again.`,
    );

  const tracked = opts.tracked === undefined ? trackedFiles(root) : opts.tracked;
  const copied = [...sets.published, ...sets.dev];
  if (tracked) for (const f of copied) if (!tracked.has(f)) problems.push(untrackedProblem(who, f));

  if (sets.published.includes("src/brand.js") && !manifest.brand)
    problems.push(
      `${who}: src/brand.js is included, so "brand" is required (it becomes brand.json). Fix: add brand {brand, cli, pkg, home} to ${where}.`,
    );

  // What exists in the built child: copied files plus generated ones.
  const generated = new Set(["package.json", "README.md", "LICENSE", ".gitignore"]);
  if (sets.published.includes("src/brand.js")) generated.add("brand.json");
  const cliGenerated = cliFiles(manifest) ?? new Map();
  for (const g of cliGenerated.keys()) generated.add(g);
  const publishedSet = new Set([
    ...sets.published,
    ...[...generated].filter((g) => g !== ".gitignore"),
  ]);
  const all = new Set([...copied, ...generated]);
  const devSet = new Set(sets.dev);

  // Copied code is read from the repository; generated code (bin.js, src/commands.js of a
  // child with a command line) is checked the same way, from the generator's own output.
  /** @type {[string, string | null][]} */
  const code = [
    ...copied.map((f) => /** @type {[string, null]} */ ([f, null])),
    ...[...cliGenerated].map(([f, b]) => /** @type {[string, string]} */ ([f, b.toString()])),
  ];
  for (const [f, own] of code) {
    if (!CODE_EXT.test(f)) continue;
    let text = own;
    if (text === null)
      try {
        text = readText(root, f);
      } catch {
        continue; // reported above as unmatched
      }
    const isPublished = !devSet.has(f);
    for (const { spec, line } of scanImports(text, posix.extname(f))) {
      if (isRelative(spec)) {
        const t = resolveRel(f, spec);
        if (t.startsWith("../") || !all.has(t))
          problems.push(
            `${who}: ${f}:${line} imports "${spec}" (${t}), which is not in the child. Fix: add ${t} to ${isPublished ? "files" : "devFiles"} in ${where}, or remove the import.`,
          );
        else if (isPublished && devSet.has(t))
          problems.push(
            `${who}: ${f}:${line} is published but imports the dev file ${t}. Fix: move ${t} to files in ${where}, or remove the import.`,
          );
      } else if (!spec.startsWith("node:") || !isBuiltin(spec))
        problems.push(
          `${who}: ${f}:${line} imports "${spec}", which is not a node: built-in. Fix: children have no dependencies; use a node: built-in (with the "node:" prefix) or remove the import.`,
        );
    }
    for (const { spec, line, prefix } of scanAssetRefs(text, posix.extname(f))) {
      const t = resolveRel(f, spec);
      const dirLike = prefix || spec.endsWith("/");
      const found = dirLike
        ? [...all].some((p) => p.startsWith(t.endsWith("/") || prefix ? t : `${t}/`))
        : all.has(t) || [...all].some((p) => p.startsWith(`${t}/`));
      if (!found)
        problems.push(
          `${who}: ${f}:${line} reads "${spec}" (${t}) next to itself, which is not in the child. Fix: add it to ${isPublished ? "files" : "devFiles"} in ${where}, or remove the reference.`,
        );
    }
    // Package-root reads of published copied code only: tests run in the repository too (a
    // test helper may name a file that exists only there), and the isolated run covers them.
    if (own === null && isPublished)
      for (const { path, line } of scanRootReads(text, posix.extname(f)))
        if (!publishedSet.has(path) && ![...publishedSet].some((p) => p.startsWith(`${path}/`)))
          problems.push(
            `${who}: ${f}:${line} reads ${path} from the package root (BRAND.root), which is not a published file of the child. Fix: add ${path} to files in ${where}, or remove the read.`,
          );
  }
  problems.push(
    ...exportProblems(
      manifest,
      sets,
      (f) => {
        try {
          return readText(root, f);
        } catch {
          return null;
        }
      },
      who,
    ),
  );

  for (const [k, v] of Object.entries(manifest.exports)) {
    const t = v.replace(/^\.\//, "");
    if (!publishedSet.has(t))
      problems.push(
        `${who}: exports["${k}"] points at ${t}, which is not a published file. Fix: add ${t} to files in ${where}, or correct the export.`,
      );
  }

  problems.push(...cliProblems(manifest, sets, who));

  const hitsByFile = new Map();
  for (const f of copied) {
    let text;
    try {
      text = readText(root, f);
    } catch {
      continue;
    }
    hitsByFile.set(f, leakHits(text, id));
  }
  problems.push(...compareLeaks(hitsByFile, sets.leaks, who));
  // Generated files cannot be allow-listed: a hit there is the generator's to fix.
  for (const [f, b] of cliGenerated)
    for (const h of leakHits(b.toString(), id))
      problems.push(
        `${who}: generated ${f}:${h.line}: "${h.text}" is source-repository naming. Fix: the template in scripts/children.mjs cliFiles.`,
      );
  return problems;
}

/** Problems across all children: each child, the bundles, and files shared outside a bundle. */
export function checkAll(root, { tracked } = /** @type {any} */ ({})) {
  const bundles = loadBundles(root);
  const problems = validateBundles(bundles);
  const t = tracked === undefined ? trackedFiles(root) : tracked;
  const owners = new Map();
  for (const short of childNames(root)) {
    problems.push(...checkChild(root, short, { tracked: t, bundles }));
    let m;
    try {
      m = loadManifest(root, short);
    } catch {
      continue;
    }
    for (const g of [
      ...(Array.isArray(m.files) ? m.files : []),
      ...(Array.isArray(m.devFiles) ? m.devFiles : []),
    ])
      for (const f of typeof g === "string" ? expandGlob(root, g) : []) {
        if (!owners.has(f)) owners.set(f, []);
        owners.get(f).push(short);
      }
  }
  for (const [f, names] of owners)
    if (names.length > 1)
      problems.push(
        `${f} is listed by ${names.map((n) => `${CHILDREN_DIR}/${n}`).join(" and ")}. Fix: a file shared by children goes in a bundle in ${BUNDLES_FILE}, which each manifest names under "use".`,
      );
  for (const [name, b] of Object.entries(bundles)) {
    if (!isObj(b)) continue;
    for (const g of [...(b.files ?? []), ...(b.devFiles ?? [])])
      for (const f of expandGlob(root, g))
        for (const short of owners.get(f) ?? [])
          problems.push(
            `${CHILDREN_DIR}/${short}: ${f} belongs to bundle "${name}". Fix: remove it from files/devFiles in ${CHILDREN_DIR}/${short}/manifest.json and add "${name}" to "use".`,
          );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------
// check --isolated: build, test, pack and install each child outside the repository.
// ---------------------------------------------------------------------------------------

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

// Windows only (shell: true splits unquoted paths): quote what holds whitespace; untested here.
/**
 * @param {string} cmd
 * @param {string[]} args
 * @returns {[string, string[]]}
 */
export function shellSafe(cmd, args, platform = process.platform) {
  if (platform !== "win32") return [cmd, args];
  const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
  return [q(cmd), args.map(q)];
}

function run(cmd, args, cwd) {
  const r = spawnSync(...shellSafe(cmd, args), {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: r.status === 0,
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    error: r.error,
  };
}

/** The JSON array npm prints, even when npm logs other lines around it. */
function npmJson(stdout) {
  const start = stdout.indexOf("[");
  return JSON.parse(stdout.slice(start));
}

/**
 * Build one child in `out`, run its own tests, compare the packed file list, install the
 * tarball into a scratch project and import every export.
 * @param {string} root
 * @param {string} short
 * @param {string} out
 * @param {(line: string) => void} [log]
 * @returns {string[]} problems
 */
export function isolatedChild(root, short, out, log = () => {}) {
  const who = `${CHILDREN_DIR}/${short}`;
  const { plan, dir } = buildChild(root, short, { out });
  log(`${short}: built in ${dir}`);
  const tail = (r) => `${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-30).join("\n");

  const test = run(NPM, ["test"], dir);
  if (!test.ok) return [`${who}: npm test failed in ${dir}:\n${tail(test)}`];
  const counts = (test.stdout.match(/^# (?:tests|pass|fail|skipped) \d+$/gm) ?? []).join(", ");
  log(`${short}: npm test passed (${counts.replaceAll("# ", "") || "no TAP summary"})`);

  const dry = run(NPM, ["pack", "--dry-run", "--json", "--ignore-scripts"], dir);
  if (!dry.ok) return [`${who}: npm pack --dry-run failed:\n${tail(dry)}`];
  const packedNow = sortStrings(npmJson(dry.stdout)[0].files.map((f) => f.path));
  if (JSON.stringify(packedNow) !== JSON.stringify(plan.packed)) {
    const extra = packedNow.filter((p) => !plan.packed.includes(p));
    const lost = plan.packed.filter((p) => !packedNow.includes(p));
    return [
      `${who}: npm would pack a different file list. Unexpected: ${extra.join(", ") || "none"}. Missing: ${lost.join(", ") || "none"}.`,
    ];
  }
  log(`${short}: npm pack --dry-run lists exactly the ${plan.packed.length} expected files`);

  const dest = mkdtempSync(join(realOr(out), `${short}-pack-`));
  const pack = run(NPM, ["pack", "--json", "--ignore-scripts", "--pack-destination", dest], dir);
  if (!pack.ok) return [`${who}: npm pack failed:\n${tail(pack)}`];
  const tgz = join(dest, npmJson(pack.stdout)[0].filename);

  const scratch = mkdtempSync(join(realOr(out), `${short}-install-`));
  writeFileSync(
    join(scratch, "package.json"),
    json({ name: "scratch", private: true, type: "module" }),
  );
  const install = run(
    NPM,
    [
      "install",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--no-package-lock",
      tgz,
    ],
    scratch,
  );
  if (!install.ok) return [`${who}: npm install of ${tgz} failed:\n${tail(install)}`];

  const probe = [
    `const specs = ${JSON.stringify(
      Object.entries(plan.manifest.exports).map(([k, v]) => [
        k === "." ? plan.manifest.name : `${plan.manifest.name}${k.slice(1)}`,
        v.endsWith(".json"),
      ]),
    )};`,
    "for (const [s, isJson] of specs) {",
    '  const m = isJson ? await import(s, { with: { type: "json" } }) : await import(s);',
    '  if (!Object.keys(m).length) throw new Error(s + " exports nothing");',
    '  console.log("ok " + s + " (" + Object.keys(m).length + " export(s))");',
    "}",
    "",
  ].join("\n");
  writeFileSync(join(scratch, "probe.mjs"), probe);
  const imp = run(process.execPath, ["probe.mjs"], scratch);
  if (!imp.ok) return [`${who}: importing the installed exports failed:\n${tail(imp)}`];
  log(imp.stdout.trim().replace(/^/gm, `${short}: `));
  log(`${short}: installed from ${basename(tgz)} offline and imported every export`);
  if (!plan.manifest.cli) return [];
  const problems = binProbes(plan, scratch, sourceIdentity(root), log);
  return problems.map((p) => `${who}: ${p}`);
}

/**
 * Run the installed executable of a child with a command line, offline: each probe is input
 * the command answers or refuses before any network use. Returns problems.
 * @param {ReturnType<typeof planChild>} plan
 * @param {string} scratch the project the tarball was installed into
 * @param {{cli: string}} source the source repository's identity
 * @param {(line: string) => void} log
 */
function binProbes(plan, scratch, source, log) {
  const { command } = plan.manifest.cli;
  const exe = join(
    scratch,
    "node_modules",
    ".bin",
    process.platform === "win32" ? `${command}.cmd` : command,
  );
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  const call = (args) => {
    const r = spawnSync(...shellSafe(exe, args), {
      cwd: scratch,
      encoding: "utf8",
      env,
      shell: process.platform === "win32",
      timeout: 30_000,
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
  };
  const theirs = `${source.cli} ${command}`;
  const problems = [];
  const probe = (label, args, judge) => {
    const r = call(args);
    const why = r.error
      ? `could not run: ${r.error.message}`
      : `${r.stdout}${r.stderr}`.includes(theirs)
        ? `prints "${theirs}", the source repository's command line`
        : judge(r);
    if (why)
      problems.push(
        `\`${command} ${args.join(" ")}\` ${why} (exit ${r.status}; stdout: ${JSON.stringify(r.stdout.slice(0, 300))}; stderr: ${JSON.stringify(r.stderr.slice(0, 300))})`,
      );
    else log(`${plan.short}: ok ${label}${r.stderr ? ` (${r.stderr.split("\n")[0]})` : ""}`);
  };
  probe(
    `\`${command} --help\` exits 0 and prints the usage line \`${command} …\``,
    ["--help"],
    (r) =>
      r.status !== 0
        ? "did not exit 0"
        : !r.stdout.split("\n").some((l) => l.trim().startsWith(`${command} `))
          ? `printed no usage line starting with "${command} "`
          : null,
  );
  probe(`\`${command} --version\` prints ${plan.version}`, ["--version"], (r) =>
    r.status !== 0 || r.stdout !== `${plan.version}\n`
      ? `did not print exactly ${plan.version}`
      : null,
  );
  probe(`an unknown flag exits 1 with "unknown flag"`, ["--no-such-flag"], (r) =>
    r.status !== 1 || !r.stderr.startsWith(`${command}: unknown flag`)
      ? `did not exit 1 with "${command}: unknown flag"`
      : null,
  );
  probe(`no arguments exits 1 with a message prefixed "${command}:"`, [], (r) =>
    r.status !== 1 || !r.stderr.startsWith(`${command}: `)
      ? `did not exit 1 with a message starting "${command}: "`
      : null,
  );
  return problems;
}

// ---------------------------------------------------------------------------------------
// notes
// ---------------------------------------------------------------------------------------

/** Markdown bullets from the subjects of commits since `since` that touched the child's files. */
export function notes(root, short, since) {
  // `since` reaches git, so it must not be read as an option (`--output=<file>` writes a file).
  if (typeof since !== "string" || !since || since.startsWith("-"))
    throw new Error(
      `notes --since ${JSON.stringify(since)} is not a commit. Fix: pass a commit hash or tag, e.g. --since v1.2.0.`,
    );
  let base = "";
  try {
    base = git(root, ["rev-parse", "--verify", "--quiet", `${since}^{commit}`]).trim();
  } catch {}
  if (!/^[0-9a-f]{40,64}$/.test(base))
    throw new Error(
      `notes --since ${JSON.stringify(since)} does not name a commit in ${root}. Fix: pass a commit hash or tag that exists (git log --oneline lists them).`,
    );
  const plan = planChild(root, short);
  const files = [...plan.published, ...plan.dev];
  const out = git(root, ["log", "--format=%s", `${base}..HEAD`, "--", ...files]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((s) => `- ${s}`)
    .join("\n");
}

// ---------------------------------------------------------------------------------------
// MOVED table: the lifecycle of a command that left for a child.
// ---------------------------------------------------------------------------------------

/**
 * Problems between a moved-commands table (`{ [command]: {pkg, bin, removed, …} }`, as
 * src/commands_moved.js MOVED; passed in, never imported) and the parsed manifests. While
 * `removed` is null the command's code is still here, so a manifest of kind "moved" named `pkg`
 * must exist with cli.command equal to `bin`. Once `removed` is set, forgekit has deleted the
 * command and the child's folder (the child's own repository is the source from then on), so a
 * manifest named `pkg` must be gone; the entry stays for the pointer. Every manifest of kind
 * "moved" needs an entry.
 * @param {Record<string, {pkg: string, bin: string, removed: string | null}>} table
 * @param {any[]} manifests
 * @returns {string[]}
 */
export function movedProblems(table, manifests) {
  const problems = [];
  const at = (m) => `${CHILDREN_DIR}/${String(m.name).split("/").pop()}/manifest.json`;
  for (const [cmd, e] of Object.entries(table)) {
    const same = manifests.filter((m) => m?.name === e.pkg);
    if (e.removed) {
      for (const m of same)
        problems.push(
          `MOVED["${cmd}"] says the command was removed in ${e.removed}, but ${at(m)} (${e.pkg}) still exists. Fix: delete the ${CHILDREN_DIR}/ folder of ${e.pkg} (its own repository is the source now), or set removed back to null.`,
        );
      continue;
    }
    const m = same.find((x) => x.kind === "moved");
    if (!m)
      problems.push(
        `MOVED["${cmd}"] names ${e.pkg}, which has no manifest of kind "moved" while the command is still here (removed is null). Fix: add ${CHILDREN_DIR}/<name>/manifest.json for ${e.pkg} with kind "moved", or remove the entry.`,
      );
    else if (m.cli?.command !== e.bin)
      problems.push(
        `MOVED["${cmd}"].bin is "${e.bin}", but ${at(m)} has cli.command ${JSON.stringify(m.cli?.command ?? null)}. Fix: make them the same command name.`,
      );
  }
  for (const m of manifests)
    if (m?.kind === "moved" && !Object.values(table).some((e) => e.pkg === m.name))
      problems.push(
        `${at(m)} is of kind "moved" but ${m.name} has no entry in the MOVED table (src/commands_moved.js). Fix: add an entry for its command, or change kind to "mirror".`,
      );
  return problems;
}

// ---------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------

/**
 * `check` as the command line runs it. Returns the exit status. With `json`, stdout gets
 * exactly one JSON object: `{ok, problems}`, plus `isolated: {out, children, failures, log}`
 * with `isolated` (null there when the offline check failed first, so nothing was built).
 * @param {string} root
 * @param {{isolated?: boolean, out?: string, json?: boolean}} opts
 * @param {{print?: (s: string) => void, warn?: (s: string) => void,
 *   runChild?: (root: string, short: string, out: string, log: (line: string) => void) => string[]}} [io]
 *   output and the per-child isolated run, replaceable by tests (the real one shells out to npm)
 * @returns {number}
 */
export function runCheck(root, opts, io = {}) {
  const print = io.print ?? ((s) => process.stdout.write(`${s}\n`));
  const warn = io.warn ?? ((s) => process.stderr.write(`${s}\n`));
  const runChild = io.runChild ?? isolatedChild;
  const { isolated = false, json: asJson = false } = opts;
  const emit = (x) => print(JSON.stringify(x, null, 2));
  const problems = checkAll(root);
  if (problems.length) {
    if (asJson) emit({ ok: false, problems, ...(isolated ? { isolated: null } : {}) });
    else for (const p of problems) warn(`✗ ${p}`);
    warn(`children check: ${problems.length} problem(s)`);
    return 1;
  }
  const names = childNames(root);
  if (!isolated) {
    if (asJson) emit({ ok: true, problems });
    else print(`children check: ${names.length} child(ren) ok`);
    return 0;
  }
  if (!asJson) print(`children check: ${names.length} child(ren) ok`);
  const out = opts.out ?? mkdtempSync(join(tmpdir(), "children-"));
  assertOutsideRepo(root, out);
  mkdirSync(out, { recursive: true });
  /** @type {string[]} */
  const log = [];
  const say = asJson ? (s) => log.push(...String(s).split("\n")) : print;
  const failures = [];
  for (const short of names)
    try {
      failures.push(...runChild(root, short, out, say));
    } catch (e) {
      failures.push(`${CHILDREN_DIR}/${short}: ${e?.message ?? e}`);
    }
  if (asJson)
    emit({ ok: !failures.length, problems, isolated: { out, children: names, failures, log } });
  else if (failures.length) for (const p of failures) warn(`✗ ${p}`);
  else print(`children check --isolated: ${names.length} child(ren) ok (in ${out})`);
  return failures.length ? 1 : 0;
}

const USAGE = `Usage:
  node scripts/children.mjs list [--json]
  node scripts/children.mjs closure <repo-file> [--json]
  node scripts/children.mjs build <name>|--all --out <dir> [--version x.y.z]
  node scripts/children.mjs check [--isolated] [--out <dir>] [--json]
  node scripts/children.mjs notes <name> --since <commit>`;

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      all: { type: "boolean" },
      out: { type: "string" },
      version: { type: "string" },
      isolated: { type: "boolean" },
      json: { type: "boolean" },
      since: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, arg] = positionals;
  const root = REPO_ROOT;
  const print = (s) => process.stdout.write(`${s}\n`);
  if (values.help || !cmd) {
    print(USAGE);
    return cmd || values.help ? 0 : 2;
  }

  if (cmd === "list") {
    const rows = childNames(root).map((short) => {
      const m = loadManifest(root, short);
      return { short, name: m.name, kind: m.kind, series: m.series };
    });
    if (values.json) print(JSON.stringify(rows, null, 2));
    else for (const r of rows) print(`${r.short}\t${r.kind}\t${r.series}\t${r.name}`);
    return 0;
  }

  if (cmd === "closure") {
    if (!arg) throw new Error(`closure needs a repo file\n${USAGE}`);
    const rel = toPosix(relative(root, resolve(process.cwd(), arg)));
    const c = closure(root, rel);
    if (!c.files.length) throw new Error(`${rel} does not exist`);
    if (values.json) print(JSON.stringify(c, null, 2));
    else {
      for (const f of c.files) print(f);
      for (const b of c.bare) print(`! bare import (not a node: built-in): ${b}`);
      for (const m of c.missing) print(`! unresolved: ${m.from} imports "${m.spec}"`);
    }
    return 0;
  }

  if (cmd === "build") {
    const names = values.all ? childNames(root) : arg ? [arg] : [];
    if (!names.length) throw new Error(`build needs a child name or --all\n${USAGE}`);
    if (!values.out) throw new Error("build needs --out <dir> (outside the repository)");
    assertOutsideRepo(root, values.out);
    if (values.all && values.version) throw new Error("--version applies to one child, not --all");
    for (const short of names) {
      if (!childNames(root).includes(short))
        throw new Error(`No child "${short}". Known: ${childNames(root).join(", ")}`);
      const { plan, dir } = buildChild(root, short, { out: values.out, version: values.version });
      print(
        `${plan.manifest.name}@${plan.version} -> ${dir} (${plan.files.size} files, ${plan.packed.length} packed)`,
      );
    }
    return 0;
  }

  if (cmd === "check")
    return runCheck(root, { isolated: values.isolated, out: values.out, json: values.json });

  if (cmd === "notes") {
    if (!arg || !values.since) throw new Error(`notes needs <name> --since <commit>\n${USAGE}`);
    print(notes(root, arg, values.since));
    return 0;
  }

  throw new Error(`Unknown command "${cmd}"\n${USAGE}`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`children: ${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}
