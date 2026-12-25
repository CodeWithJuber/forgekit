#!/usr/bin/env node
/**
 * Child packages: standalone npm packages and Claude Code plugins generated from files in this
 * repository.
 *
 * A child is described by a tracked manifest, `children/<short>/manifest.json`. `build`
 * assembles a complete tree OUTSIDE the repository: the listed files are copied byte-identical
 * to the same relative paths (so their relative imports work unmodified), and `package.json`,
 * `brand.json`, `LICENSE`, `README.md`, `.gitignore` and the GitHub workflows are generated.
 * The repository never depends on a child, and it tracks exactly one `package.json`
 * (test/boundary.test.js), so a child's `package.json` exists only in a build.
 *
 * Kinds: "mirror" and "moved" are npm packages; a package manifest with "plugin" is also a
 * Claude Code plugin (`.claude-plugin/plugin.json`, its own skills/agents/hooks, and `bin/` for
 * its command line). Kind "plugin" is a plugin with no npm package: skills and agents copied
 * from this repository, support files, and a generated layout validator. `marketplace` builds
 * one Claude Code marketplace listing every plugin child, from `children/marketplace.json`.
 *
 * Usage:
 *   node scripts/children.mjs list [--json]
 *   node scripts/children.mjs closure <repo-file> [--json]
 *   node scripts/children.mjs build <short>|--all --out <dir> [--version x.y.z]
 *   node scripts/children.mjs check [--json]
 *   node scripts/children.mjs check --isolated [--out <dir>]
 *   node scripts/children.mjs marketplace --out <dir>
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
/** The tracked settings of the Claude Code marketplace that lists every plugin child. */
export const MARKETPLACE_FILE = "children/marketplace.json";
/** Workflow templates copied into every package child as `.github/workflows/<name>`. */
export const WORKFLOWS = Object.freeze(["ci.yml", "release.yml"]);
/** The workflow template of a plugin child (kind "plugin"), copied as `.github/workflows/ci.yml`. */
export const PLUGIN_WORKFLOW = "plugin-ci.yml";
/**
 * What a child whose manifest sets `"selfHosted": true` gets besides its workflows, for a
 * repository that must stay private: its jobs run on the owner's own runner, since GitHub
 * bills its runners there.
 */
export const SELF_HOSTED_DIR = `${TEMPLATE_DIR}/self-hosted`;
export const BILLING_GUARD = "scripts/ci/no-github-billing.sh";
/** The layout validator generated into a plugin child; its CI and `check --isolated` run it. */
export const PLUGIN_VALIDATOR = "scripts/validate-plugin.mjs";
export const PLUGIN_MANIFEST = ".claude-plugin/plugin.json";
export const KINDS = Object.freeze(["mirror", "moved", "plugin"]);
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
  "devUse",
  "exports",
  "cli",
  "plugin",
  "skills",
  "agents",
  "requires",
  "leaks",
  "selfHosted",
]);
/** Keys of an npm package child only; a plugin child (kind "plugin") has no npm package. */
const PACKAGE_ONLY_KEYS = Object.freeze(["brand", "exports", "cli"]);
/** Keys of a plugin child (kind "plugin") only. */
const PLUGIN_KIND_KEYS = Object.freeze(["skills", "agents", "requires"]);
const PLUGIN_KEYS = Object.freeze(["bin", "dependencies", "keywords"]);
const BUNDLE_KEYS = Object.freeze(["description", "files", "devFiles", "leaks"]);
const CLI_KEYS = Object.freeze(["command", "handler", "entry", "bin"]);
const CLI_MULTI_KEYS = Object.freeze(["bin", "commands"]);
const CLI_COMMAND_KEYS = Object.freeze(["command", "handler", "entry"]);
/** A child's folder name: it becomes the package name and its repository's name. */
const CHILD_NAME = /^[a-z][a-z0-9-]*$/;
const KEBAB = /^[a-z][a-z0-9-]*$/;
/** A package child's brand.home: a dot folder directly in the home folder (BRAND.dir is its last part). */
const BRAND_HOME = /^~\/\.[a-z0-9][a-z0-9-]*$/;
/** A plugin or marketplace name as Claude Code accepts it in an id `plugin@marketplace`. */
const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** `<file>#<export>`, as cli.handler and cli.entry are written. */
const FILE_EXPORT = /^[^#]+\.m?js#[A-Za-z_$][\w$]*$/;
/** Files generated for a child with a command line; a manifest or bundle never lists them. */
export const CLI_GENERATED = Object.freeze(["bin.js", "src/commands.js"]);
/** What a child folder may hold for a plugin, besides manifest.json and README.md. */
const OWN_PLUGIN_DIRS = Object.freeze(["skills", "agents", "hooks"]);
const OWN_PLUGIN_KIND_DIRS = Object.freeze(["skills", "agents", "hooks", "bin"]);
/** What `"requires"` exempts from the leak scan, as messages say it (pluginLayout's skillSources). */
const REQUIRES_EXEMPTS =
  "every file of a copied skill folder (SKILL.md, references and scripts alike), every copied agent file, and every file in the child's own skills/ and agents/ (files in files, devFiles, hooks/, bin/ and .mcp.json are still scanned)";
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

/**
 * Files under `dir` into `out`; symbolic links (to a file or a folder) into `links`, never
 * followed. A walk that starts at a link, or below one, reads nothing.
 * @param {string} root
 * @param {string} dir
 * @param {string[]} out
 * @param {string[]} [links] defaults to `out`, so a link is listed where its file would be
 */
function walkFiles(root, dir, out, links = out) {
  if (dir && linkAt(root, dir)) return;
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(join(root, d), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.isSymbolicLink()) links.push(rel);
      else if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== ".git") walk(rel);
      } else if (e.isFile()) out.push(rel);
    }
  };
  walk(dir);
}

/**
 * The first part of the repo-relative path `rel` (the path itself or a folder above it) that is
 * a symbolic link, or null. Git tracks a link as a link, not as the file it points to, which may
 * lie outside the repository, so a build never reads through one.
 * @param {string} root
 * @param {string} rel
 */
export function linkAt(root, rel) {
  let at = "";
  for (const seg of rel.split("/")) {
    if (!seg) continue;
    at = at ? `${at}/${seg}` : seg;
    try {
      if (lstatSync(join(root, at)).isSymbolicLink()) return at;
    } catch {
      return null;
    }
  }
  return null;
}

/** The problem for a source path that is, or lies under, a symbolic link. */
function linkProblem(who, f, link) {
  const what = link === f ? "is a symbolic link" : `lies under ${link}, a symbolic link`;
  return `${who}: ${f} ${what}; the build never follows a link (git tracks the link, not the file it names, which may lie outside the repository). Fix: replace the link with the file, or list the target itself.`;
}

/** The templates a self-hosted child is built from besides the workflows. */
const selfHostedTemplates = (manifest) =>
  [
    "AGENTS.md",
    posix.basename(BILLING_GUARD),
    ...(manifest.kind === "plugin" ? ["Makefile"] : []),
  ].map((f) => `${SELF_HOSTED_DIR}/${f}`);

/** The repository files every build of `manifest` copies besides its own: LICENSE, workflows. */
const repoInputs = (manifest) => [
  "LICENSE",
  ...(manifest.kind === "plugin" ? [PLUGIN_WORKFLOW] : WORKFLOWS).map(
    (w) => `${TEMPLATE_DIR}/${w}`,
  ),
  ...(manifest.selfHosted ? selfHostedTemplates(manifest) : []),
];

/** Every source path of `paths` that is, or lies under, a symbolic link, as problems. */
function linkProblems(root, who, paths) {
  const out = [];
  for (const f of paths) {
    const link = linkAt(root, f);
    if (link) out.push(linkProblem(who, f, link));
  }
  return out;
}

/**
 * True when `glob` could match a path below the folder `dir`: some leading part of the glob
 * matches `dir` itself. Used for links met while expanding a glob, which are never entered.
 */
function globCouldEnter(glob, dir) {
  const segs = glob.split("/");
  for (let k = 1; k < segs.length; k++)
    if (globRegExp(segs.slice(0, k).join("/")).test(dir)) return true;
  return false;
}

/**
 * Repo-relative files a glob names, sorted. A literal names itself when it is a file. A
 * symbolic link is never followed but is listed when the glob names it or could reach into it
 * (a literal through a linked folder lists the literal), so `check` and `build` refuse it
 * (linkProblems) instead of copying what it points to or silently leaving it out.
 */
export function expandGlob(root, glob) {
  if (!glob.includes("*")) {
    if (linkAt(root, glob)) return [glob];
    try {
      return lstatSync(join(root, glob)).isFile() ? [glob] : [];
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
  const base = fixed.join("/");
  const atBase = base ? linkAt(root, base) : null;
  if (atBase) return [atBase];
  const files = [];
  const links = [];
  walkFiles(root, base, files, links);
  const re = globRegExp(glob);
  return sortStrings([
    ...files.filter((f) => re.test(f)),
    ...links.filter((l) => re.test(l) || globCouldEnter(glob, l)),
  ]);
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
 * Why Claude Code refuses `name` as a plugin name, or null. Its validator refuses a name that
 * starts with `claude-`, `anthropic-`, `anthropics-` or `cc-plugin-`, is `claude`, `anthropic`,
 * `claude-code` and the like, or puts `official` beside them, and warns about `claude`,
 * `anthropic` or `anthropics` as a whole word anywhere; this refuses the warning cases too, so a
 * published name never reads as one of Anthropic's own. Case and separators are ignored.
 * @param {string} name
 */
export function pluginNameProblem(name) {
  const words = String(name)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.some((w) => w === "claude" || w === "anthropic" || w === "anthropics"))
    return `plugin name "${name}" reads as one of Anthropic's own (it has claude, anthropic or anthropics as a word), which Claude Code's plugin validator reserves`;
  if (words.join("-").startsWith("cc-plugin-"))
    return `plugin name "${name}" starts with cc-plugin-, which Claude Code's plugin validator reserves`;
  return null;
}

/** Marketplace names Claude Code reserves (marketplace reference, "Reserved names"). */
const RESERVED_MARKETPLACES = new Set([
  "claude-code-marketplace",
  "claude-code-plugins",
  "claude-plugins-official",
  "anthropic-marketplace",
  "anthropic-plugins",
  "agent-skills",
  "anthropic-agent-skills",
  "life-sciences",
  "knowledge-work-plugins",
  "claude-for-legal",
  "claude-for-financial-services",
  "financial-services-plugins",
  "first-party-plugins",
  "claude-tag-plugins",
  "claude-community",
  "claude-plugins-community",
  "healthcare",
  "anthropic-plugin-directory",
  "claude-plugin-directory",
  "inline",
  "builtin",
  "skills-dir",
  "synced",
  "claude-plugin-test",
  "constructor",
  // Claude Desktop rejects these three.
  "org",
  "org-provisioned",
  "unknown",
]);

/**
 * Why `name` cannot be this marketplace's name, or null. It is also the GitHub repository's
 * name and the folder `marketplace --out` writes, so it is lower-case kebab; Claude Code's
 * reserved names, `claudeai-` and any name with `claude` or `anthropic` as a word (which reads as
 * an official marketplace) are refused.
 * @param {unknown} name
 */
export function marketplaceNameProblem(name) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > 64)
    return "must be lower-case letters, digits and hyphens, starting with a letter or digit, at most 64 characters";
  if (RESERVED_MARKETPLACES.has(name))
    return `"${name}" is a marketplace name Claude Code reserves`;
  if (name.startsWith("claudeai-"))
    return `"${name}" starts with claudeai-, which Claude Code reserves for marketplaces hosted on claude.ai`;
  if (/(?:^|-)(?:claude|anthropic|anthropics)(?:-|$)/.test(name))
    return `"${name}" reads as an official Anthropic or Claude marketplace, which Claude Code refuses`;
  return null;
}

/**
 * The dependencies a plugin manifest names, as `{name, marketplace}` (marketplace null for a
 * bare name, which resolves in the plugin's own marketplace).
 * @param {any} manifest
 * @returns {{name: string, marketplace: string | null}[]}
 */
export function pluginDependencies(manifest) {
  const deps = manifest?.plugin?.dependencies;
  if (!Array.isArray(deps)) return [];
  return deps.flatMap((d) => {
    if (typeof d === "string") {
      const [name, marketplace = null] = d.split("@");
      return [{ name, marketplace }];
    }
    return isObj(d) && isStr(d.name) ? [{ name: d.name, marketplace: d.marketplace ?? null }] : [];
  });
}

/** True for a manifest that builds a Claude Code plugin: kind "plugin", or a package with "plugin". */
export const isPluginChild = (m) => isObj(m) && (m.kind === "plugin" || m.plugin !== undefined);

/**
 * The command line a manifest's `cli` describes, normalized, or null without one. One command:
 * `{command, handler, entry, bin?}`, whose executable is `bin` (default: the command) and whose
 * brand.json gets `"solo": command`. Several: `{bin, commands: [{command, handler, entry}, …]}`,
 * typed `<bin> <command> …`, with no `solo`.
 * @param {any} manifest a validated manifest
 * @returns {{bin: string, solo: string | null, multi: boolean,
 *   commands: {command: string, handler: string, entry: string}[]} | null}
 */
export function cliSpec(manifest) {
  const cli = manifest?.cli;
  if (!isObj(cli)) return null;
  if (cli.commands !== undefined)
    return { bin: cli.bin, solo: null, multi: true, commands: cli.commands };
  const { command, handler, entry } = cli;
  return {
    bin: cli.bin ?? command,
    solo: command,
    multi: false,
    commands: [{ command, handler, entry }],
  };
}

/** `cli.handler`, or `cli.commands[1].handler` for the second of several commands. */
const cliKey = (spec, i, key) => (spec.multi ? `cli.commands[${i}].${key}` : `cli.${key}`);

/** Problems with one `{command, handler, entry}`, written at `at` (`cli` or `cli.commands[i]`). */
function validateCommand(c, at, p) {
  if (typeof c.command !== "string" || !KEBAB.test(c.command))
    p(`${at}.command must be a lower-case kebab command name`);
  if (typeof c.handler !== "string" || !FILE_EXPORT.test(c.handler))
    p(`${at}.handler must be "<published file>#<export>", e.g. "src/cli/x.js#run"`);
  if (typeof c.entry !== "string" || !FILE_EXPORT.test(c.entry))
    p(
      `${at}.entry must be "<published file>#<export>" naming the command's registry entry, e.g. "src/commands_x.js#X_COMMAND"`,
    );
}

/** Problems with a manifest's `cli` (package children only). */
function validateCli(m, p) {
  if (!isObj(m.cli)) {
    p(
      "cli must be an object: {command, handler, entry, bin?} for one command, or {bin, commands: [{command, handler, entry}, …]} for several",
    );
    return;
  }
  const multi = m.cli.commands !== undefined;
  for (const k of Object.keys(m.cli))
    if (!(multi ? CLI_MULTI_KEYS : CLI_KEYS).includes(k))
      p(
        `cli has unknown key "${k}"${multi && CLI_KEYS.includes(k) ? " (with cli.commands, each command sets its own command, handler and entry)" : ""}`,
      );
  if (multi) {
    if (typeof m.cli.bin !== "string" || !KEBAB.test(m.cli.bin))
      p(
        "cli.bin must be a lower-case kebab executable name: with cli.commands it is required, and every command is typed `<bin> <command>`",
      );
    if (!Array.isArray(m.cli.commands) || m.cli.commands.length < 2)
      p(
        "cli.commands must list at least two {command, handler, entry}; for one command write cli as {command, handler, entry, bin?}",
      );
    else {
      const seen = new Set();
      for (const [i, c] of m.cli.commands.entries()) {
        const at = `cli.commands[${i}]`;
        if (!isObj(c)) {
          p(`${at} must be an object {command, handler, entry}`);
          continue;
        }
        for (const k of Object.keys(c))
          if (!CLI_COMMAND_KEYS.includes(k)) p(`${at} has unknown key "${k}"`);
        validateCommand(c, at, p);
        if (typeof c.command === "string") {
          if (seen.has(c.command))
            p(`${at}.command "${c.command}" is listed twice; each command appears once`);
          seen.add(c.command);
        }
      }
    }
  } else {
    validateCommand(m.cli, "cli", p);
    if (m.cli.bin !== undefined && (typeof m.cli.bin !== "string" || !KEBAB.test(m.cli.bin)))
      p("cli.bin must be a lower-case kebab executable name (it defaults to cli.command)");
  }
  const exe = multi ? m.cli.bin : (m.cli.bin ?? m.cli.command);
  if (!isObj(m.brand))
    p('cli needs "brand": the command line prints the package\'s own name from brand.json');
  else if (isStr(exe) && m.brand.cli !== exe)
    p(
      multi || m.cli.bin !== undefined
        ? `brand.cli must equal cli.bin ("${exe}"): the package's executable is cli.bin`
        : `brand.cli must equal cli.command ("${exe}"): the package's executable is the command`,
    );
}

/**
 * Problems with a manifest's `plugin` object: `{bin?, dependencies?, keywords?}`. `bin: true`
 * (package children with a command line only) adds `bin/<bin>`, which Claude Code puts on PATH.
 * claude.ai and Cowork refuse to install a plugin with a top-level bin/, so it is off by default
 * and a plugin skill runs the command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js"` instead.
 */
function validatePluginKey(m, short, p) {
  if (!isObj(m.plugin)) {
    p(
      'plugin must be an object {dependencies?, keywords?} (it may be empty: "plugin": {} ships the child as a Claude Code plugin too)',
    );
    return;
  }
  for (const k of Object.keys(m.plugin))
    if (!PLUGIN_KEYS.includes(k))
      p(`plugin has unknown key "${k}" (allowed: ${PLUGIN_KEYS.join(", ")})`);
  if (m.plugin.keywords !== undefined) {
    if (m.kind === "plugin")
      p(
        'plugin.keywords is for a package child whose plugin needs other keywords than npm\'s; a plugin child (kind "plugin") uses its top-level keywords. Fix: move them to "keywords"',
      );
    else if (!Array.isArray(m.plugin.keywords) || !m.plugin.keywords.every(isStr))
      p("plugin.keywords must be a list of strings");
  }
  if (m.plugin.bin !== undefined) {
    if (m.kind === "plugin")
      p(
        'plugin.bin is for a package child with a command line; a plugin child (kind "plugin") ships its own executables in its folder\'s bin/. Fix: remove plugin.bin',
      );
    else if (typeof m.plugin.bin !== "boolean") p("plugin.bin must be true or false");
    else if (m.plugin.bin && m.cli === undefined)
      p(
        'plugin.bin needs a command line ("cli"): it puts that command on PATH. Fix: remove plugin.bin',
      );
  }
  const deps = m.plugin.dependencies;
  if (deps === undefined) return;
  if (!Array.isArray(deps)) {
    p(
      'plugin.dependencies must be a list of "name", "name@marketplace" or {name, marketplace?, version?}',
    );
    return;
  }
  const seen = new Set();
  for (const [i, d] of deps.entries()) {
    const at = `plugin.dependencies[${i}]`;
    let name = null;
    if (typeof d === "string") {
      const parts = d.split("@");
      if (parts.length > 2 || !parts.every((s) => PLUGIN_ID.test(s)))
        p(
          `${at} "${d}" must be "name" or "name@marketplace" (letters, digits, ".", "_" and "-", starting with a letter or digit)`,
        );
      else name = parts[0];
    } else if (isObj(d)) {
      for (const k of Object.keys(d))
        if (!["name", "marketplace", "version"].includes(k)) p(`${at} has unknown key "${k}"`);
      if (typeof d.name !== "string" || !PLUGIN_ID.test(d.name))
        p(`${at}.name must be a plugin name`);
      else name = d.name;
      if (
        d.marketplace !== undefined &&
        (typeof d.marketplace !== "string" || !PLUGIN_ID.test(d.marketplace))
      )
        p(`${at}.marketplace must be a marketplace name`);
      if (d.version !== undefined && !isStr(d.version))
        p(`${at}.version must be a version or a range`);
    } else p(`${at} must be "name", "name@marketplace" or {name, marketplace?, version?}`);
    if (name === null) continue;
    if (name === short) p(`${at} names this plugin itself`);
    if (seen.has(name)) p(`${at} names ${name} twice`);
    seen.add(name);
  }
}

/** Problems with `use` or `devUse`: a list of bundle names from bundles.json. */
function validateUse(list, key, bundles, p) {
  if (list === undefined) return;
  if (!Array.isArray(list) || !list.every(isStr)) {
    p(`${key} must be a list of bundle names`);
    return;
  }
  for (const u of list)
    if (!Object.hasOwn(bundles, u) || u === "$comment")
      p(`${key} names "${u}", which is not a bundle in ${BUNDLES_FILE}`);
}

/**
 * Problems with one manifest (shape only; file existence is checked by `checkChild`).
 * @param {any} m the parsed manifest
 * @param {{short: string, scope: string, bundles: object, cli?: string}} ctx `cli` is the
 *   source repository's CLI word, the only value `requires` takes (any word when omitted)
 * @returns {string[]}
 */
export function validateManifest(m, { short, scope, bundles, cli }) {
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
  const pluginKind = m.kind === "plugin";
  if (pluginKind) {
    if (m.name !== short)
      p(`name must be "${short}" (the folder name; a plugin child has no npm scope)`);
    for (const k of PACKAGE_ONLY_KEYS)
      if (m[k] !== undefined)
        p(
          `${k} is for package children (kind mirror or moved); a plugin child (kind "plugin") has no npm package. Fix: remove "${k}"`,
        );
  } else {
    if (m.name !== `${scope}/${short}`) p(`name must be "${scope}/${short}" (the folder name)`);
    for (const k of PLUGIN_KIND_KEYS.filter((x) => x !== "requires"))
      if (m[k] !== undefined)
        p(
          `${k} is for kind "plugin" only. A package child that is also a plugin ships its own ${k} from ${CHILDREN_DIR}/${short}/${k}/ with "plugin": {}`,
        );
    if (m.requires !== undefined)
      p(
        `requires is refused for a package child: "requires": "${cli ?? "<cli>"}" is for kind "plugin" only, where it says the plugin's skills and agents call the ${cli ?? "source"} command line and skips the leak scan for skill and agent files: ${REQUIRES_EXEMPTS}. A package must stand alone: allow-list each hit in "leaks" with a reason instead.`,
      );
  }
  if (!isStr(m.description)) p("description is required");
  if (!Array.isArray(m.keywords) || !m.keywords.every(isStr))
    p("keywords must be a list of strings");
  if (!KINDS.includes(m.kind)) p(`kind must be one of ${KINDS.join(", ")}`);
  if (m.selfHosted !== undefined && typeof m.selfHosted !== "boolean")
    p("selfHosted must be true or false");
  if (typeof m.series !== "string" || !/^\d+\.\d+$/.test(m.series))
    p('series must be "<major>.<minor>", e.g. "0.1"');
  validatePaths(m.files, "files", problems, { required: !pluginKind });
  validatePaths(m.devFiles, "devFiles", problems, { required: false });
  validateUse(m.use, "use", bundles, p);
  validateUse(m.devUse, "devUse", bundles, p);
  if (Array.isArray(m.use) && Array.isArray(m.devUse))
    for (const u of m.devUse.filter((x) => m.use.includes(x)))
      p(
        `bundle "${u}" is in both use and devUse. Fix: keep it in use (published) or in devUse (copied for the child's tests only), not both`,
      );
  if (pluginKind) {
    validatePaths(m.skills, "skills", problems, { required: false });
    validatePaths(m.agents, "agents", problems, { required: false });
    if (
      m.requires !== undefined &&
      (typeof m.requires !== "string" || (cli ? m.requires !== cli : !KEBAB.test(m.requires)))
    )
      p(
        `requires must be "${cli ?? "<the source CLI word>"}": the switch says the plugin's skills and agents call that command line, and skips the leak scan for skill and agent files: ${REQUIRES_EXEMPTS}`,
      );
  } else {
    if (m.brand !== undefined) {
      if (!isObj(m.brand)) p("brand must be an object {brand, cli, pkg, home}");
      else {
        for (const k of ["brand", "cli", "pkg", "home"])
          if (!isStr(m.brand[k])) p(`brand.${k} is required`);
        // BRAND.dir is basename(home), and it names the package's state folder in each project
        // (atlas.json, ui/ screenshots…). The file walkers skip dot folders, so it needs the dot.
        if (isStr(m.brand.home) && !BRAND_HOME.test(m.brand.home))
          p(
            `brand.home "${m.brand.home}" must be "~/." followed by a lower-case kebab name: its last part (BRAND.dir) also names the package's state folder in each project, and without the leading dot the file walkers, which skip dot folders, would scan that state as project files. Fix: set brand.home to "~/.${short}"`,
          );
      }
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
    if (m.cli !== undefined) validateCli(m, p);
  }
  if (m.plugin !== undefined) validatePluginKey(m, short, p);
  if (pluginKind || m.plugin !== undefined) {
    const reserved = pluginNameProblem(short);
    if (reserved) p(`${reserved}. Fix: rename the folder`);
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
 * Resolve a child's file sets: manifest entries and bundles, globs expanded. A bundle named in
 * `use` is published; one named in `devUse` is copied for the child's own tests only, its
 * `files` and `devFiles` alike.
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
  for (const u of manifest.devUse ?? []) {
    const b = bundles[u];
    if (!isObj(b) || (manifest.use ?? []).includes(u)) continue;
    add(b.files, dev, `bundle ${u}`);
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

/**
 * A filled workflow template moved to the runner labelled `label`. A CI workflow also runs
 * the billing guard after the checkout; the release workflow says why publishing fails there.
 * Throws when the template no longer has the lines this replaces, so a changed template can
 * never leave a private child on a billed runner unnoticed. A checkout with CRLF line endings
 * (Windows) is read as LF.
 */
export function selfHostWorkflow(source, label, template) {
  const text = source.replace(/\r\n/g, "\n");
  const hosted = "    runs-on: ubuntu-latest\n";
  const anchor = template === "release.yml" ? /^jobs:\n/m : /^ {6}- uses: actions\/checkout@.*\n/m;
  if (text.split(hosted).length !== 2 || !anchor.test(text))
    throw new Error(
      `${TEMPLATE_DIR}/${template}: "selfHosted" needs exactly one "${hosted.trim()}" line and ${template === "release.yml" ? 'a "jobs:" line' : "an actions/checkout step"}. Fix: restore them, or update selfHostWorkflow in scripts/children.mjs.`,
    );
  const out = text.replace(hosted, `    runs-on: [self-hosted, linux, x64, ${label}]\n`);
  if (template === "release.yml")
    return out.replace(
      anchor,
      "# While this repository is private the job runs on our own runner, where the publish step\n" +
        "# fails: npm trusted publishing and --provenance need a GitHub-hosted runner and a public\n" +
        "# repository. Make the repository public and use GitHub's runner to publish.\n" +
        "jobs:\n",
    );
  return out.replace(
    anchor,
    (step) =>
      `${step}      - name: Workflows use nothing GitHub bills for\n        run: bash ${BILLING_GUARD}\n`,
  );
}

/** `./x` from `from`'s folder to `to`, both repo-relative POSIX paths. */
const relImport = (from, to) => {
  const r = posix.relative(posix.dirname(from), to);
  return r.startsWith(".") ? r : `./${r}`;
};

/**
 * The files generated for a child whose manifest sets `cli`, or null without one.
 *
 * One command (`{command, handler, entry, bin?}`): the package's whole command line is that
 * command, run as `<bin>` (default: the command's own name):
 *   - `src/commands.js`, a registry with the one entry, in place of the full CLI's registry
 *     (src/cli/args.js and the help renderer read the entry through it);
 *   - `bin.js`, the executable: `--help`/`-h` before `--` prints the help, `--version` the
 *     version, anything else is checked against the entry's flags and passed to the handler
 *     with the command at argv[0], as the full CLI does.
 * brand.json gains `"solo": "<command>"` (planChild) and its `cli` is the executable, so
 * src/brand.js commandLine("<command>") prints `<bin>` rather than `<cli> <command>`.
 *
 * Several commands (`{bin, commands: [...]}`): `src/commands.js` holds every entry, and `bin.js`
 * dispatches `<bin> <command> …`: no argument or `--help`/`-h` lists the commands with their
 * summaries, `--version` prints the version, `<command> --help` the command's help, an unknown
 * command exits 1 with the list on stderr, and a known one is checked against its flags and
 * passed to its handler with argv `[command, ...rest]`, as the full CLI does. No `solo`, so
 * commandLine("<command>") prints `<bin> <command>`.
 *
 * Neither file names the source repository, so both pass the leak scan like a copied file.
 * @param {any} manifest a validated manifest
 * @returns {Map<string, Buffer> | null}
 */
export function cliFiles(manifest) {
  const spec = cliSpec(manifest);
  if (!spec) return null;
  if (spec.multi) return multiCliFiles(spec);
  const { command } = spec.commands[0];
  const [handlerFile, handlerName] = spec.commands[0].handler.split("#");
  const [entryFile, entryName] = spec.commands[0].entry.split("#");
  const name = JSON.stringify(command);
  const notice = GENERATED_NOTICE;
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
    "else if (guardArgs(command, argv)) {",
    "  try {",
    "    await handler(argv);",
    "  } catch (err) {",
    "    // As the full CLI does: the message, not a stack trace.",
    "    console.error(err instanceof Error ? err.message : String(err));",
    "    process.exitCode = 1;",
    "  }",
    "}",
    "",
  ];
  return new Map([
    ["bin.js", Buffer.from(bin.join("\n"))],
    ["src/commands.js", Buffer.from(commands.join("\n"))],
  ]);
}

const GENERATED_NOTICE = Object.freeze([
  "// Generated by scripts/children.mjs in the repository this package is built from (see",
  "// README.md). Do not edit: the next build overwrites it.",
]);

/** The fixed part of a multi-command bin.js: the command list and the dispatch. */
const MULTI_DISPATCH = `/** One line per command with its registry summary. */
function commandList() {
  const names = Object.keys(COMMANDS);
  const width = Math.max(...names.map((n) => n.length));
  return [
    \`Usage: \${BRAND.cli} <command> [flags]\`,
    "",
    "Commands:",
    ...names.map((n) => \`  \${n.padEnd(width)}  \${commandHelp(n)?.summary ?? ""}\`),
    "",
    \`Run \\\`\${BRAND.cli} <command> --help\\\` for a command's flags.\`,
  ].join("\\n");
}

const [command, ...rest] = process.argv.slice(2);
if (command === undefined || command === "--help" || command === "-h")
  console.log(commandList());
else if (command === "--version") console.log(BRAND.version);
else if (!Object.hasOwn(HANDLERS, command)) {
  process.stderr.write(\`\${BRAND.cli}: unknown command \${command}\\n\${commandList()}\\n\`);
  process.exitCode = 1;
} else {
  const argv = [command, ...rest];
  // Only flags before \`--\` are this command's own, as in the full CLI.
  const end = argv.indexOf("--");
  const ours = end < 0 ? argv.slice(1) : argv.slice(1, end);
  if (ours.some((a) => a === "--help" || a === "-h"))
    console.log(renderCommandHelp(command, commandHelp(command)));
  else if (guardArgs(command, argv)) {
    try {
      await HANDLERS[command](argv);
    } catch (err) {
      // As the full CLI does: the message, not a stack trace.
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  }
}`;

/** cliFiles for several commands (see there). */
function multiCliFiles(spec) {
  const at = (from, file) => JSON.stringify(relImport(from, file));
  const names = spec.commands.map((c) => JSON.stringify(c.command));
  const commands = [
    ...GENERATED_NOTICE,
    `// This package has ${spec.commands.length} commands, so its registry has one entry for each.`,
    'import { helpOf } from "./command_help.js";',
    ...spec.commands.map((c, i) => {
      const [file, name] = c.entry.split("#");
      return `import { ${name} as entry${i} } from ${at("src/commands.js", file)};`;
    }),
    "",
    "export const COMMANDS = {",
    ...names.map((n, i) => `  ${n}: entry${i},`),
    "};",
    "/** @param {string} name */",
    "export const commandHelp = (name) =>",
    "  Object.hasOwn(COMMANDS, name) ? helpOf(COMMANDS[name]) : null;",
    "",
  ];
  const bin = [
    "#!/usr/bin/env node",
    ...GENERATED_NOTICE,
    `// The ${spec.bin} command line: \`${spec.bin} <command> …\`. Handlers take argv with the`,
    "// command at index 0, as in the full CLI.",
    'import { BRAND } from "./src/brand.js";',
    'import { guardArgs } from "./src/cli/args.js";',
    'import { renderCommandHelp } from "./src/cli/help_render.js";',
    ...spec.commands.map((c, i) => {
      const [file, name] = c.handler.split("#");
      return `import { ${name} as handler${i} } from ${at("bin.js", file)};`;
    }),
    'import { COMMANDS, commandHelp } from "./src/commands.js";',
    "",
    "const HANDLERS = {",
    ...names.map((n, i) => `  ${n}: handler${i},`),
    "};",
    "",
    MULTI_DISPATCH,
    "",
  ];
  return new Map([
    ["bin.js", Buffer.from(bin.join("\n"))],
    ["src/commands.js", Buffer.from(commands.join("\n"))],
  ]);
}

/**
 * Problems with a `cli` child's file sets: each handler and entry must be a published file,
 * and the generated files must not also be listed.
 * @param {any} manifest
 * @param {{published: string[], dev: string[]}} sets
 * @param {string} who e.g. `children/mail-audit`
 * @returns {string[]}
 */
export function cliProblems(manifest, sets, who) {
  const spec = cliSpec(manifest);
  if (!spec) return [];
  const where = `${who}/manifest.json`;
  const problems = [];
  for (const [i, c] of spec.commands.entries())
    for (const key of ["handler", "entry"]) {
      const file = c[key].split("#")[0];
      if (!sets.published.includes(file))
        problems.push(
          `${who}: ${cliKey(spec, i, key)} names ${file}, which is not a published file. Fix: add it to files in ${where}.`,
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
  const spec = cliSpec(manifest);
  if (!generated || !spec) return [];
  const where = `${who}/manifest.json`;
  const problems = [];
  for (const [i, c] of spec.commands.entries())
    for (const key of ["handler", "entry"]) {
      const [file, name] = c[key].split("#");
      if (!sets.published.includes(file)) continue; // cliProblems reports it
      const text = read(file);
      if (text === null) continue;
      const ex = exportedNames(text, posix.extname(file));
      const label = cliKey(spec, i, key);
      if (!ex.names.has(name) && !ex.star)
        problems.push(
          `${who}: ${label} names ${name} in ${file}, but ${file} does not export ${name}. Fix: export ${name} from ${file}, or correct ${label} in ${where}.`,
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

/** True when the repository file has an executable bit (a hook script, a skill's helper). */
function isExecutable(root, rel) {
  try {
    return (statSync(join(root, rel)).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------
// Claude Code plugins: a package child with "plugin", or a child of kind "plugin".
// ---------------------------------------------------------------------------------------

/**
 * Problems with a Claude Code plugin's layout, read from its files alone:
 *   - `.claude-plugin/plugin.json` parses, has a kebab-case `name`, string metadata, and every
 *     component path it sets starts with `./`, stays inside the plugin and exists; nothing
 *     else sits in `.claude-plugin/`;
 *   - every folder in `skills/` holds a `SKILL.md` whose YAML frontmatter has `name` equal to
 *     the folder name and a `description`;
 *   - every file in `agents/` is a `.md` file with frontmatter and a `description`;
 *   - `hooks/hooks.json` parses and wraps its event map in a top-level `hooks` object (and
 *     exists when `hooks/` has files); `.mcp.json` parses and holds an `mcpServers` object;
 *   - every `${CLAUDE_PLUGIN_ROOT}/<path>` in hooks, MCP servers, SKILL.md and agent files
 *     stays inside the plugin and names a file or folder in it;
 *   - every relative Markdown link (`](path)`) in a `.md` file under `skills/` or `agents/`
 *     stays inside the plugin and names a file or folder in it, so a skill never links into a
 *     skill that ships in another plugin;
 *   - every file directly in `bin/` is executable.
 * The function is self-contained (it uses no name from outside its body): the build embeds
 * its source text in the scripts/validate-plugin.mjs of a plugin child, so the plugin's own CI
 * runs these same rules.
 * @param {Map<string, string>} files every file under the plugin root: POSIX path → text
 * @param {Set<string> | null} executable the files with an executable bit, or null to skip
 *   that check
 * @returns {string[]} each problem starts with the path it is about
 */
export function pluginTreeProblems(files, executable) {
  const problems = [];
  const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const paths = [...files.keys()].sort();
  const has = (p) => files.has(p) || paths.some((f) => f.startsWith(`${p}/`));
  const parse = (p) => {
    try {
      return { value: JSON.parse(files.get(p) ?? "") };
    } catch (e) {
      problems.push(`${p}: is not valid JSON (${e.message})`);
      return null;
    }
  };
  // The YAML frontmatter Claude Code reads: `---` as the first line, top-level `key: value`
  // lines (a quoted value, or a block or folded value on the indented lines below), `---`.
  const frontmatter = (text) => {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/);
    if (lines[0].trimEnd() !== "---") return null;
    const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
    if (end < 0) return null;
    const out = {};
    for (let i = 1; i < end; i++) {
      const m = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(lines[i]);
      if (!m) continue;
      let value = (m[2] ?? "").trim();
      if (value === "" || /^[|>][+-]?\d*$/.test(value)) {
        const more = [];
        while (i + 1 < end && (/^[ \t]/.test(lines[i + 1]) || !lines[i + 1].trim()))
          more.push(lines[++i].trim());
        value = more.filter(Boolean).join(" ");
      } else if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
      out[m[1]] = value;
    }
    return out;
  };
  // Every ${CLAUDE_PLUGIN_ROOT}/<path> a component names must stay inside the plugin and exist.
  const refs = (p, text) => {
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}["']?\/([^\s"'`;|&<>(){}$\\]*)/g)) {
      const segs = m[1]
        .replace(/[.,:;]+$/, "")
        .split("/")
        .filter((s) => s && s !== ".");
      const ref = segs.join("/");
      if (!ref) continue;
      if (segs.includes(".."))
        problems.push(`${p}: names \${CLAUDE_PLUGIN_ROOT}/${ref}, which leaves the plugin folder`);
      else if (!has(ref))
        problems.push(`${p}: names \${CLAUDE_PLUGIN_ROOT}/${ref}, which is not in the plugin`);
    }
  };
  const strings = (v, out = []) => {
    if (typeof v === "string") out.push(v);
    else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
    return out;
  };
  // Every relative Markdown link `](path)` must name a file or folder in the plugin: a skill
  // that links into another skill only works when both ship in the same plugin. URLs (any
  // `scheme:`), `#anchor` links, absolute paths and `${…}` forms are skipped, `#fragment` and
  // `?query` are dropped, and links inside fenced code blocks and inline code are examples.
  const mdLinks = (p, text) => {
    let fence = "";
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = "";
        continue;
      }
      if (fence) continue;
      const prose = line.replace(/(`+)[\s\S]*?\1/g, "");
      for (const m of prose.matchAll(/\]\(\s*(<[^>\n]*>|[^\s)]+)/g)) {
        const link = m[1].replace(/^<([\s\S]*)>$/, "$1");
        if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(link) || /^[#/]/.test(link) || link.includes("${"))
          continue;
        let target = link.replace(/[#?][\s\S]*$/, "");
        try {
          target = decodeURIComponent(target);
        } catch {}
        if (!target) continue;
        const segs = p.split("/").slice(0, -1);
        let outside = false;
        for (const s of target.split("/")) {
          if (s === "" || s === ".") continue;
          if (s !== "..") segs.push(s);
          else if (segs.length) segs.pop();
          else outside = true;
        }
        const ref = segs.join("/");
        if (outside)
          problems.push(
            `${p}:${i + 1}: links to "${link}", which leaves the plugin folder. Fix: link to a file in the plugin, or remove the link.`,
          );
        else if (ref && !has(ref))
          problems.push(
            `${p}:${i + 1}: links to "${link}" (${ref}), which is not in the plugin. Fix: ship that file in this plugin (for a link into another skill, put that skill in the same plugin), or correct the link.`,
          );
      }
    }
  };

  const manifestPath = ".claude-plugin/plugin.json";
  const parsedManifest = files.has(manifestPath) ? parse(manifestPath) : null;
  if (!files.has(manifestPath)) problems.push(`${manifestPath}: is missing`);
  else if (parsedManifest && !isObject(parsedManifest.value))
    problems.push(`${manifestPath}: must be a JSON object`);
  else if (parsedManifest) {
    const m = parsedManifest.value;
    if (typeof m.name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(m.name))
      problems.push(`${manifestPath}: name must be a kebab-case plugin name`);
    for (const k of ["version", "description", "license", "homepage", "repository"])
      if (m[k] !== undefined && typeof m[k] !== "string")
        problems.push(`${manifestPath}: ${k} must be a string`);
    if (m.author !== undefined && !(isObject(m.author) && typeof m.author.name === "string"))
      problems.push(`${manifestPath}: author must be an object with a name`);
    for (const k of ["skills", "agents", "commands", "hooks", "mcpServers", "outputStyles"])
      for (const v of [m[k]].flat()) {
        if (typeof v !== "string") continue; // absent, or an inline configuration
        if (k === "skills" && (v === "." || v === "./")) continue;
        if (k === "mcpServers" && v.startsWith("https://")) continue;
        const segs = v.replace(/^\.\//, "").split("/").filter(Boolean);
        if (!v.startsWith("./"))
          problems.push(`${manifestPath}: ${k} path "${v}" must start with "./"`);
        else if (segs.includes(".."))
          problems.push(`${manifestPath}: ${k} path "${v}" leaves the plugin folder`);
        else if (!has(segs.join("/")))
          problems.push(`${manifestPath}: ${k} path "${v}" is not in the plugin`);
      }
  }
  for (const p of paths)
    if (p.startsWith(".claude-plugin/") && p !== manifestPath)
      problems.push(
        `${p}: only plugin.json belongs in .claude-plugin/; the plugin's other files go at its root`,
      );

  const skillDirs = new Set();
  for (const p of paths.filter((x) => x.startsWith("skills/"))) {
    const parts = p.split("/");
    if (parts.length < 3)
      problems.push(`${p}: a skill is a folder skills/<name>/ holding SKILL.md, not a loose file`);
    else skillDirs.add(parts[1]);
  }
  for (const d of skillDirs) {
    const p = `skills/${d}/SKILL.md`;
    if (!files.has(p)) {
      problems.push(`${p}: is missing; every folder in skills/ is one skill with a SKILL.md`);
      continue;
    }
    const text = files.get(p) ?? "";
    const fm = frontmatter(text);
    if (!fm)
      problems.push(
        `${p}: has no YAML frontmatter; the first line must be ---, then name and description, then ---`,
      );
    else {
      if (!fm.name) problems.push(`${p}: frontmatter has no name; set name: ${d} (the folder)`);
      else if (fm.name !== d)
        problems.push(`${p}: frontmatter name is "${fm.name}", but the folder is "${d}"`);
      if (!fm.description)
        problems.push(
          `${p}: frontmatter has no description, which Claude reads to decide when to use the skill`,
        );
    }
    refs(p, text);
  }

  for (const p of paths.filter((x) => x.startsWith("agents/"))) {
    if (!p.endsWith(".md")) {
      problems.push(`${p}: is not a .md file; agents/ holds one Markdown file per agent`);
      continue;
    }
    const text = files.get(p) ?? "";
    const fm = frontmatter(text);
    if (!fm)
      problems.push(
        `${p}: has no YAML frontmatter (---, name and description, ---), so the agent would load with every field ignored`,
      );
    else if (!fm.description)
      problems.push(
        `${p}: frontmatter has no description, which Claude reads to decide when to delegate`,
      );
    refs(p, text);
  }

  for (const p of paths) if (/^(?:skills|agents)\/.+\.md$/i.test(p)) mdLinks(p, files.get(p) ?? "");

  const hooksPath = "hooks/hooks.json";
  if (!files.has(hooksPath) && paths.some((x) => x.startsWith("hooks/")))
    problems.push(`${hooksPath}: is missing, so nothing in hooks/ runs`);
  const hooks = files.has(hooksPath) ? parse(hooksPath) : null;
  if (hooks && !(isObject(hooks.value) && isObject(hooks.value.hooks)))
    problems.push(
      `${hooksPath}: must wrap the event map in a top-level "hooks" object ({"hooks": {"PreToolUse": [...]}}); a bare event map fails to load`,
    );
  else if (hooks) for (const s of strings(hooks.value)) refs(hooksPath, s);

  const mcpPath = ".mcp.json";
  const mcp = files.has(mcpPath) ? parse(mcpPath) : null;
  if (mcp && !(isObject(mcp.value) && isObject(mcp.value.mcpServers)))
    problems.push(`${mcpPath}: must hold a top-level "mcpServers" object`);
  else if (mcp) for (const s of strings(mcp.value)) refs(mcpPath, s);

  if (executable)
    for (const p of paths)
      if (/^bin\/[^/]+$/.test(p) && !executable.has(p))
        problems.push(`${p}: is not executable; files in bin/ are run by name (chmod +x)`);
  return [...new Set(problems)];
}

/** The part of scripts/validate-plugin.mjs that reads the plugin from disk and reports. */
const VALIDATOR_WALK = `const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** @type {Map<string, string>} */
const files = new Map();
const executable = new Set();
const links = [];
/** @param {string} dir */
function walk(dir) {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = dir ? \`\${dir}/\${e.name}\` : e.name;
    if (e.name === ".git" || e.name === "node_modules") continue;
    if (e.isSymbolicLink()) links.push(p);
    else if (e.isDirectory()) walk(p);
    else if (e.isFile()) {
      files.set(p, readFileSync(join(root, p), "utf8"));
      if (statSync(join(root, p)).mode & 0o111) executable.add(p);
    }
  }
}
walk("");
const problems = [
  ...links.map((p) => \`\${p}: is a symbolic link; ship the file itself\`),
  ...pluginTreeProblems(files, process.platform === "win32" ? null : executable),
];
if (problems.length) {
  for (const p of problems) console.error(\`✗ \${p}\`);
  console.error(\`\${problems.length} problem(s) in the plugin layout\`);
  process.exitCode = 1;
} else console.log(\`plugin layout ok (\${files.size} files)\`);`;

/** The text of scripts/validate-plugin.mjs: the walker below plus pluginTreeProblems. */
function validatorText() {
  return [
    "#!/usr/bin/env node",
    ...GENERATED_NOTICE,
    "// Checks this plugin's layout with Node built-ins only, by the rules its build checked:",
    "// `node scripts/validate-plugin.mjs`. Exit status 1 lists every problem.",
    'import { readdirSync, readFileSync, statSync } from "node:fs";',
    'import { dirname, join } from "node:path";',
    'import { fileURLToPath } from "node:url";',
    "",
    pluginTreeProblems.toString(),
    "",
    VALIDATOR_WALK,
    "",
  ].join("\n");
}

/** `bin/<bin>` of a package child that is also a plugin: the package's command line by name. */
function binShim(bin) {
  return Buffer.from(
    [
      "#!/usr/bin/env node",
      ...GENERATED_NOTICE,
      "// While the plugin is enabled, Claude Code puts bin/ on the Bash tool's PATH, so a skill",
      `// can run \`${bin}\` by name. This runs the package's own command line, bin.js.`,
      'import "../bin.js";',
      "",
    ].join("\n"),
  );
}

/**
 * The generated `.claude-plugin/plugin.json` (without a build stamp). `skills` and `agents` are
 * not set, so Claude Code scans the default folders; `hooks/hooks.json` loads by itself.
 * @param {any} manifest
 * @param {string} short
 * @param {{owner: string}} id
 * @param {string} version
 */
function pluginManifestJson(manifest, short, id, version) {
  const repoUrl = `https://github.com/${id.owner}/${short}`;
  const deps = manifest.plugin?.dependencies;
  return {
    name: short,
    version,
    description: manifest.description,
    author: { name: id.owner },
    license: "MIT",
    repository: repoUrl,
    homepage: `${repoUrl}#readme`,
    keywords: manifest.plugin?.keywords ?? manifest.keywords,
    ...(Array.isArray(deps) && deps.length ? { dependencies: deps } : {}),
  };
}

/**
 * Generated code in a child's tree: the command line (cliFiles), the `bin/<bin>` of a package
 * child that is also a plugin, and the layout validator of a plugin child.
 * @param {any} manifest a validated manifest
 * @returns {Map<string, Buffer>}
 */
function generatedCode(manifest) {
  const out = new Map(cliFiles(manifest) ?? []);
  const spec = cliSpec(manifest);
  if (manifest.kind === "plugin") out.set(PLUGIN_VALIDATOR, Buffer.from(validatorText()));
  else if (manifest.plugin?.bin === true && spec) out.set(`bin/${spec.bin}`, binShim(spec.bin));
  return out;
}

/** Every path the build generates for a child (contents aside). */
function generatedPaths(manifest, sets) {
  if (manifest.kind === "plugin")
    return new Set([
      "README.md",
      "LICENSE",
      ".gitignore",
      ".github/workflows/ci.yml",
      PLUGIN_MANIFEST,
      PLUGIN_VALIDATOR,
    ]);
  const out = new Set(["package.json", "README.md", "LICENSE", ".gitignore"]);
  for (const w of WORKFLOWS) out.add(`.github/workflows/${w}`);
  if (sets.published.includes("src/brand.js")) out.add("brand.json");
  for (const p of generatedCode(manifest).keys()) out.add(p);
  if (manifest.plugin !== undefined) out.add(PLUGIN_MANIFEST);
  return out;
}

/**
 * Repository folders a `skills` entry names: a literal folder that holds a SKILL.md, or every
 * folder holding one that a glob matches (`global/tools/*`).
 * @param {string} root
 * @param {string} glob
 * @returns {string[]}
 */
export function expandSkillDirs(root, glob) {
  const g = glob.replace(/\/+$/, "");
  if (!g.includes("*")) {
    // A linked folder, or a linked SKILL.md, is named so pluginLayout reports it; never read.
    if (linkAt(root, `${g}/SKILL.md`)) return [g];
    try {
      return lstatSync(join(root, g, "SKILL.md")).isFile() ? [g] : [];
    } catch {
      return [];
    }
  }
  const fixed = [];
  for (const s of g.split("/")) {
    if (s.includes("*")) break;
    fixed.push(s);
  }
  const base = fixed.join("/");
  const atBase = base ? linkAt(root, base) : null;
  if (atBase) return [atBase];
  const files = [];
  const links = [];
  walkFiles(root, base, files, links);
  const re = globRegExp(g);
  const dirs = files.filter((f) => posix.basename(f) === "SKILL.md").map((f) => posix.dirname(f));
  // Links are not followed: a linked SKILL.md names its folder, and a linked folder the glob
  // matches (or could reach into) names itself, so pluginLayout reports each one.
  for (const l of links)
    if (posix.basename(l) === "SKILL.md" && re.test(posix.dirname(l))) dirs.push(posix.dirname(l));
    else if (re.test(l) || globCouldEnter(g, l)) dirs.push(l);
  return sortStrings(new Set(dirs.filter((d) => re.test(d) || linkAt(root, d))));
}

/**
 * A child's plugin files besides its copied files, and the problems with them. A package child
 * with "plugin" ships its own `children/<short>/{skills,agents,hooks}/**`; a plugin child (kind
 * "plugin") also its own `bin/**` and `.mcp.json`, plus the skill folders (`skills`, landing at
 * `skills/<folder name>/`, every file) and agent files (`agents`, landing at
 * `agents/<file name>`) its manifest names in the repository. Any other file in the child
 * folder besides manifest.json and README.md is a problem, so a misspelt folder is never
 * silently left out.
 * @param {string} root
 * @param {string} short
 * @param {any} manifest a validated manifest
 * @param {{published: string[], dev: string[]}} sets
 * @returns {{extra: Map<string, string>, skillSources: Set<string>, problems: string[]}}
 *   `extra` maps a path in the built tree to the repository file copied there; `skillSources`
 *   holds the repository files that land in skills/ or agents/: every file of a copied skill
 *   folder (scripts included), every copied agent file and every file in the child's own
 *   skills/ and agents/. "requires" exempts exactly these from the leak scan.
 */
export function pluginLayout(root, short, manifest, sets) {
  const who = `${CHILDREN_DIR}/${short}`;
  const where = `${who}/manifest.json`;
  const pluginKind = manifest.kind === "plugin";
  const isPlugin = isPluginChild(manifest);
  /** @type {Map<string, string>} */
  const extra = new Map();
  const skillSources = new Set();
  const problems = [];
  const place = (dest, src) => {
    if (extra.get(dest) === src) return;
    if (extra.has(dest))
      problems.push(
        `${who}: ${dest} would be copied from both ${extra.get(dest)} and ${src}. Fix: rename one, or keep only one in ${where} and ${who}/.`,
      );
    else extra.set(dest, src);
  };

  const dirs = !isPlugin ? [] : pluginKind ? OWN_PLUGIN_KIND_DIRS : OWN_PLUGIN_DIRS;
  const allowed = [
    "manifest.json",
    "README.md",
    ...dirs.map((d) => `${d}/`),
    ...(pluginKind ? [".mcp.json"] : []),
  ].join(", ");
  const own = [];
  const ownLinks = [];
  walkFiles(root, who, own, ownLinks);
  for (const l of sortStrings(ownLinks)) problems.push(linkProblem(who, l, l));
  for (const f of sortStrings(own)) {
    const rel = f.slice(who.length + 1);
    if (rel === "manifest.json" || rel === "README.md") continue;
    const top = rel.split("/")[0];
    if ((rel.includes("/") && dirs.includes(top)) || (pluginKind && rel === ".mcp.json")) {
      place(rel, f);
      if (top === "skills" || top === "agents") skillSources.add(f);
      continue;
    }
    problems.push(
      `${who}: ${rel} is not used by the build. Fix: ${
        !isPlugin && OWN_PLUGIN_DIRS.includes(top)
          ? `add "plugin": {} to ${where} to ship the child as a Claude Code plugin too, or remove it`
          : `this child's folder holds only ${allowed}; move or remove it`
      }.`,
    );
  }

  if (pluginKind) {
    for (const g of manifest.skills ?? []) {
      const found = expandSkillDirs(root, g);
      if (!found.length)
        problems.push(
          `${who}: skills entry "${g}" names no folder holding a SKILL.md. Fix: correct the path in ${where}, or restore the skill.`,
        );
      for (const d of found) {
        const link = linkAt(root, d);
        if (link) {
          problems.push(linkProblem(who, d, link));
          continue;
        }
        const inDir = [];
        const inLinks = [];
        walkFiles(root, d, inDir, inLinks);
        for (const l of sortStrings(inLinks)) problems.push(linkProblem(who, l, l));
        for (const f of sortStrings(inDir)) {
          place(`skills/${posix.basename(d)}/${f.slice(d.length + 1)}`, f);
          skillSources.add(f);
        }
      }
    }
    for (const g of manifest.agents ?? []) {
      const found = expandGlob(root, g);
      if (!found.length)
        problems.push(
          `${who}: agents entry "${g}" matches no file. Fix: correct the path in ${where}, or restore the agent.`,
        );
      for (const f of found) {
        const link = linkAt(root, f);
        if (link) {
          problems.push(linkProblem(who, f, link));
          continue;
        }
        if (!f.endsWith(".md")) {
          problems.push(
            `${who}: agents entry "${g}" names ${f}, which is not a .md agent file. Fix: list only agent Markdown files in ${where}.`,
          );
          continue;
        }
        place(`agents/${posix.basename(f)}`, f);
        skillSources.add(f);
      }
    }
  }

  const copied = [...sets.published, ...sets.dev];
  for (const f of copied)
    if (extra.has(f))
      problems.push(
        `${who}: ${f} is a copied file and also where ${extra.get(f)} lands in the plugin. Fix: keep one of them.`,
      );
  const generated = generatedPaths(manifest, sets);
  for (const f of [...copied, ...extra.keys()])
    if (generated.has(f) && !CLI_GENERATED.includes(f))
      problems.push(
        `${who}: ${f} is generated for this child, so ${extra.get(f) ?? f} cannot be copied there. Fix: remove it from ${extra.has(f) ? `${who}/ or ${where}` : `files/devFiles in ${where} (or from the bundle that brings it in)`}.`,
      );
  if (isPlugin) {
    const in_ = (d) => [...extra.keys()].some((p) => p === d || p.startsWith(`${d}/`));
    const any =
      ["skills", "agents", "hooks", "bin", ".mcp.json"].some(in_) ||
      (!pluginKind && cliSpec(manifest) !== null);
    if (!any)
      problems.push(
        pluginKind
          ? `${who}: the plugin has no component (no skill, agent, hook, bin/ executable or MCP server). Fix: add skills or agents to ${where}, or files under ${who}/hooks, ${who}/bin or ${who}/.mcp.json.`
          : `${who}: the plugin has no component (no skill, agent, hook or command line). Fix: add files under ${who}/skills, ${who}/agents or ${who}/hooks, or a cli; or remove "plugin" from ${where}.`,
      );
  }
  if (pluginKind && copied.includes("src/brand.js"))
    problems.push(
      `${who}: src/brand.js reads brand.json and package.json from the package root, and a plugin child (kind "plugin") has neither. Fix: drop src/brand.js and what imports it from ${where}, or make the child a package.`,
    );
  return { extra, skillSources, problems };
}

// ---------------------------------------------------------------------------------------
// planChild: every file of one child, in memory.
// ---------------------------------------------------------------------------------------

/**
 * Every file of the built child, in memory.
 * @param {string} root
 * @param {string} short the child's folder name
 * @param {{version?: string, manifest?: object, bundles?: object, tracked?: Set<string>|null}} [opts]
 *   `tracked` defaults to the git checkout's tracked files (null outside a checkout); a copied
 *   file that is not tracked makes the plan throw.
 * @returns {ReturnType<typeof assembleChild>} `pkg` is null and `packed` empty for a plugin
 *   child (kind "plugin"), which has no npm package
 */
export function planChild(root, short, opts = {}) {
  const plan = assembleChild(root, short, opts);
  if (plan.pluginIssues.length) throw new Error(plan.pluginIssues.join("\n"));
  return plan;
}

/**
 * planChild, except that problems with the plugin layout (pluginTreeProblems) are returned in
 * `pluginIssues` rather than thrown, so `check` can report them next to its own.
 * @param {string} root
 * @param {string} short
 * @param {{version?: string, manifest?: object, bundles?: object, tracked?: Set<string>|null}} [opts]
 */
function assembleChild(root, short, opts = {}) {
  const id = sourceIdentity(root);
  const bundles = opts.bundles ?? loadBundles(root);
  const manifest = opts.manifest ?? loadManifest(root, short);
  const scope = `@${id.owner.toLowerCase()}`;
  const problems = [
    ...validateBundles(bundles),
    ...validateManifest(manifest, { short, scope, bundles, cli: id.cli }),
  ];
  if (problems.length) throw new Error(problems.join("\n"));
  const pluginKind = manifest.kind === "plugin";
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
  const layout = pluginLayout(root, short, manifest, sets);
  if (layout.problems.length) throw new Error(layout.problems.join("\n"));
  const copied = [...sets.published, ...sets.dev];
  const sources = [...new Set([...copied, ...layout.extra.values()])];
  // Nothing is read through a symbolic link: it could name any file on the machine. LICENSE
  // and the workflow templates are copied into the child too.
  const linkIssues = linkProblems(root, who, [...sources, ...repoInputs(manifest)]);
  if (linkIssues.length) throw new Error(linkIssues.join("\n"));
  // In a git checkout, only committed files may be copied: a glob must not pick up a local,
  // untracked or git-ignored file and ship it.
  const tracked = opts.tracked === undefined ? trackedFiles(root) : opts.tracked;
  if (tracked) {
    const untracked = sources.filter((f) => !tracked.has(f));
    if (untracked.length)
      throw new Error(untracked.map((f) => untrackedProblem(who, f)).join("\n"));
  }

  const files = new Map();
  const executable = new Set();
  for (const f of copied) {
    files.set(f, readFileSync(join(root, f)));
    if (isExecutable(root, f)) executable.add(f);
  }
  for (const [dest, src] of layout.extra) {
    files.set(dest, readFileSync(join(root, src)));
    // bin/ is run by name, so its files are always executable.
    if (isExecutable(root, src) || /^bin\/[^/]+$/.test(dest)) executable.add(dest);
  }
  const exportIssues = exportProblems(manifest, sets, (f) => files.get(f)?.toString() ?? null, who);
  if (exportIssues.length) throw new Error(exportIssues.join("\n"));

  const spec = cliSpec(manifest);
  const generated = new Map();
  const vars = { NAME: manifest.name, SHORT: short, OWNER: id.owner, SOURCE_REPO: id.repo };
  /** A workflow template filled for this child. */
  const workflow = (template) => {
    const text = fillTemplate(readText(root, `${TEMPLATE_DIR}/${template}`), vars);
    return Buffer.from(manifest.selfHosted ? selfHostWorkflow(text, short, template) : text);
  };
  /** The files only a self-hosted child has, besides its Makefile or package.json script. */
  const selfHosted = new Map();
  if (manifest.selfHosted) {
    const template = (name) => readText(root, `${SELF_HOSTED_DIR}/${name}`);
    selfHosted.set("AGENTS.md", Buffer.from(fillTemplate(template("AGENTS.md"), vars)));
    selfHosted.set(BILLING_GUARD, Buffer.from(template(posix.basename(BILLING_GUARD))));
    executable.add(BILLING_GUARD);
  }
  const commit = lastCommit(root, sources);
  const pluginJson = isPluginChild(manifest)
    ? pluginManifestJson(manifest, short, id, version)
    : null;
  let pkg = null;
  let packed = [];
  if (pluginKind) {
    for (const [p, b] of generatedCode(manifest)) generated.set(p, b);
    generated.set("LICENSE", readFileSync(join(root, "LICENSE")));
    generated.set("README.md", readFileSync(join(root, CHILDREN_DIR, short, "README.md")));
    generated.set(".gitignore", Buffer.from("node_modules/\n"));
    generated.set(".github/workflows/ci.yml", workflow(PLUGIN_WORKFLOW));
    for (const [p, b] of selfHosted) generated.set(p, b);
    if (manifest.selfHosted)
      generated.set("Makefile", Buffer.from(readText(root, `${SELF_HOSTED_DIR}/Makefile`)));
    // The hash covers everything but the version and the stamp itself, as for a package. A
    // plugin has no package.json, so the stamp goes in plugin.json `metadata`, which Claude
    // Code does not read.
    const forHash = new Map([...files, ...generated]);
    forHash.set(PLUGIN_MANIFEST, Buffer.from(json({ ...pluginJson, version: undefined })));
    const stamp = { commit, treeHash: treeHash(forHash) };
    generated.set(
      PLUGIN_MANIFEST,
      Buffer.from(json({ ...pluginJson, metadata: { [id.pkg]: stamp } })),
    );
  } else {
    const includesBrand = sets.published.includes("src/brand.js");
    if (includesBrand) {
      if (!manifest.brand)
        throw new Error(`${manifest.name}: src/brand.js is included, so "brand" is required`);
      const solo = spec?.solo ? { solo: spec.solo } : {};
      generated.set("brand.json", Buffer.from(json({ ...manifest.brand, ...solo })));
    }
    for (const [p, b] of generatedCode(manifest)) generated.set(p, b);
    if (spec) executable.add("bin.js");
    const shim = spec && pluginJson && manifest.plugin?.bin === true ? `bin/${spec.bin}` : null;
    if (shim) executable.add(shim);
    if (pluginJson) generated.set(PLUGIN_MANIFEST, Buffer.from(json(pluginJson)));
    generated.set("LICENSE", readFileSync(join(root, "LICENSE")));
    generated.set("README.md", readFileSync(join(root, CHILDREN_DIR, short, "README.md")));
    generated.set(".gitignore", Buffer.from("node_modules/\n*.tgz\n"));
    for (const w of WORKFLOWS) generated.set(`.github/workflows/${w}`, workflow(w));
    for (const [p, b] of selfHosted) generated.set(p, b);

    const publishedGenerated = sortStrings(
      [...generated.keys()].filter((p) => p === "brand.json" || CLI_GENERATED.includes(p)),
    );
    // A package that is also a plugin publishes its plugin files, so the plugin can be
    // installed from the npm package too.
    const pluginPublished = pluginJson
      ? [...layout.extra.keys(), PLUGIN_MANIFEST, ...(shim ? [shim] : [])]
      : [];
    const pkgFiles = sortStrings([...sets.published, ...publishedGenerated, ...pluginPublished]);
    const tests = sets.dev.filter((f) => TEST_FILE.test(f));
    const setup = sets.dev.includes(SETUP_FILE) ? ` --import ./${SETUP_FILE}` : "";
    const repoUrl = `https://github.com/${id.owner}/${short}`;
    pkg = {
      name: manifest.name,
      version,
      description: manifest.description,
      keywords: manifest.keywords,
      type: "module",
      exports: manifest.exports,
      ...(spec ? { bin: { [spec.bin]: "bin.js" } } : {}),
      files: pkgFiles,
      engines: { node: ">=22" },
      scripts: {
        ...(manifest.selfHosted ? { "check:workflows": `bash ${BILLING_GUARD}` } : {}),
        test: tests.length ? `node --test${setup} ${tests.join(" ")}` : "node --test",
      },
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
    if (pluginJson)
      forHash.set(PLUGIN_MANIFEST, Buffer.from(json({ ...pluginJson, version: undefined })));
    const stamp = { commit, treeHash: treeHash(forHash) };
    pkg = { ...pkg, [id.pkg]: stamp };
    generated.set("package.json", Buffer.from(json(pkg)));
    packed = sortStrings([...pkgFiles, "package.json", "README.md", "LICENSE"]);
  }
  for (const [p, b] of generated) files.set(p, b);

  const pluginIssues = pluginJson
    ? pluginTreeProblems(new Map([...files].map(([p, b]) => [p, b.toString()])), executable).map(
        (s) => {
          const src = layout.extra.get(s.split(":")[0]);
          return `${who}: ${s}${src ? ` (copied from ${src})` : ""}`;
        },
      )
    : [];
  return {
    short,
    manifest,
    version,
    published: sets.published,
    dev: sets.dev,
    generated: sortStrings(generated.keys()),
    executable: sortStrings(executable),
    packed,
    files,
    pkg,
    sets,
    /** Plugin files copied besides `published` and `dev`: tree path → repository file. */
    extra: layout.extra,
    /** Every repository file the build copies (for the stamp and release notes). */
    sources,
    pluginIssues,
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
 * `<out>/<sub>`, ready to be written: outside the repository, not a symbolic link, and empty
 * apart from `.git` (an earlier build is cleared; anything else is refused).
 * @param {string} root
 * @param {string} out
 * @param {string} sub
 * @param {string} label what is built, for messages
 * @param {(dir: string) => boolean} isEarlier whether `dir` holds an earlier build of it
 */
function prepareTarget(root, out, sub, label, isEarlier) {
  assertOutsideRepo(root, out);
  const dir = join(resolve(out), sub);
  // `out` is outside the repository, but `<out>/<sub>` itself could link back into it.
  let link = null;
  try {
    if (lstatSync(dir).isSymbolicLink()) link = readlinkSync(dir);
  } catch {}
  if (link !== null)
    throw new Error(
      `Refusing to write ${label} to ${dir}: it is a symbolic link (to ${link}). Fix: remove the link, or build into another --out.`,
    );
  assertOutsideRepo(root, dir);
  if (existsSync(dir)) {
    const entries = readdirSync(dir).filter((e) => e !== ".git");
    if (entries.length) {
      if (!isEarlier(dir))
        throw new Error(`Refusing to overwrite ${dir}: it is not an earlier build of ${label}`);
      for (const e of entries) rmSync(join(dir, e), { recursive: true, force: true });
    }
  }
  return dir;
}

/** Write every file of a tree under `dir`; `executable` paths get mode 0755. */
function writeTree(dir, files, executable = []) {
  for (const p of sortStrings(files.keys())) {
    const target = join(dir, ...p.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, files.get(p));
    if (executable.includes(p)) chmodSync(target, 0o755);
  }
}

/** The name an earlier build in `dir` was made for (its stamp says so), or null. */
function earlierBuildName(dir, id) {
  const read = (rel) => {
    try {
      return JSON.parse(readFileSync(join(dir, ...rel.split("/")), "utf8"));
    } catch {
      return null;
    }
  };
  const pkg = read("package.json");
  if (pkg?.[id.pkg]) return pkg.name;
  const plugin = read(PLUGIN_MANIFEST);
  return plugin?.metadata?.[id.pkg] ? plugin.name : null;
}

/**
 * Write a planned child to `<out>/<short>/`. An existing target is replaced only when it holds
 * an earlier build (a package.json, or for a plugin child a plugin.json, carrying the stamp);
 * its `.git` is kept, so the target can be a checkout of the child's own repository.
 * @returns {string} the child directory
 */
export function writeChild(root, plan, out) {
  const id = sourceIdentity(root);
  const name = plan.manifest.name;
  const dir = prepareTarget(root, out, plan.short, name, (d) => earlierBuildName(d, id) === name);
  writeTree(dir, plan.files, plan.executable);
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
  const schema = validateManifest(manifest, { short, scope, bundles, cli: id.cli });
  if (schema.length) return schema;
  const pluginKind = manifest.kind === "plugin";
  const problems = [];
  if (!existsSync(join(root, who, "README.md")))
    problems.push(
      `${who}: README.md is missing. Fix: write ${who}/README.md (it becomes the ${pluginKind ? "plugin" : "package"} README).`,
    );
  for (const w of pluginKind ? [PLUGIN_WORKFLOW] : WORKFLOWS)
    if (!existsSync(join(root, TEMPLATE_DIR, w)))
      problems.push(`${TEMPLATE_DIR}/${w} is missing. Fix: restore the workflow template.`);
  for (const f of manifest.selfHosted ? selfHostedTemplates(manifest) : [])
    if (!existsSync(join(root, f)))
      problems.push(`${f} is missing. Fix: restore the self-hosted template.`);

  const sets = childFiles(root, manifest, bundles);
  for (const u of sets.unmatched)
    problems.push(
      `${who}: ${u} matches no file. Fix: correct the path in ${where} or restore the file.`,
    );
  for (const d of sets.duplicates)
    problems.push(
      `${who}: ${d} lists the same file twice. Fix: keep one entry in ${where}; a file that comes through a bundle is not listed again.`,
    );
  const layout = pluginLayout(root, short, manifest, sets);
  problems.push(...layout.problems);

  const tracked = opts.tracked === undefined ? trackedFiles(root) : opts.tracked;
  const copied = [...sets.published, ...sets.dev];
  const sources = [...new Set([...copied, ...layout.extra.values()])];
  // A source that is, or lies under, a symbolic link is reported and never read below.
  const linked = new Set(sources.filter((f) => linkAt(root, f)));
  problems.push(...linkProblems(root, who, [...linked, ...repoInputs(manifest)]));
  if (tracked)
    for (const f of sources) if (!tracked.has(f)) problems.push(untrackedProblem(who, f));

  if (!pluginKind && sets.published.includes("src/brand.js") && !manifest.brand)
    problems.push(
      `${who}: src/brand.js is included, so "brand" is required (it becomes brand.json). Fix: add brand {brand, cli, pkg, home} to ${where}.`,
    );

  // What exists in the built child: copied files, plugin files and generated ones.
  const generated = generatedPaths(manifest, sets);
  const genCode = generatedCode(manifest);
  const publishedSet = new Set([
    ...sets.published,
    ...layout.extra.keys(),
    ...[...generated].filter((g) => g !== ".gitignore" && !g.startsWith(".github/")),
  ]);
  const all = new Set([...copied, ...layout.extra.keys(), ...generated]);
  const devSet = new Set(sets.dev);

  // Copied code is read from the repository, at the path it lands on in the child (a skill's
  // script moves to skills/<name>/); generated code (bin.js, src/commands.js, bin/<bin>, the
  // plugin validator) is checked the same way, from the generator's own output.
  /** @type {[string, string | null, string | null][]} */
  const code = [
    ...copied.map((f) => /** @type {[string, string, null]} */ ([f, f, null])),
    ...[...layout.extra].map(([t, s]) => /** @type {[string, string, null]} */ ([t, s, null])),
    ...[...genCode].map(
      ([f, b]) => /** @type {[string, null, string]} */ ([f, null, b.toString()]),
    ),
  ];
  for (const [f, src, own] of code) {
    if (!CODE_EXT.test(f)) continue;
    let text = own;
    if (text === null)
      try {
        if (src === null || linked.has(src)) continue; // a link is reported above, never read
        text = readText(root, src);
      } catch {
        continue; // reported above as unmatched
      }
    const loc = (line) => (src && src !== f ? `${src}:${line} (copied to ${f})` : `${f}:${line}`);
    const isPublished = !devSet.has(f);
    for (const { spec, line } of scanImports(text, posix.extname(f))) {
      if (isRelative(spec)) {
        const t = resolveRel(f, spec);
        if (t.startsWith("../") || !all.has(t))
          problems.push(
            `${who}: ${loc(line)} imports "${spec}" (${t}), which is not in the child. Fix: add ${t} to ${isPublished ? "files" : "devFiles"} in ${where}, or remove the import.`,
          );
        else if (isPublished && devSet.has(t))
          problems.push(
            `${who}: ${loc(line)} is published but imports the dev file ${t}. Fix: move ${t} to files in ${where}, or remove the import.`,
          );
      } else if (!spec.startsWith("node:") || !isBuiltin(spec))
        problems.push(
          `${who}: ${loc(line)} imports "${spec}", which is not a node: built-in. Fix: children have no dependencies; use a node: built-in (with the "node:" prefix) or remove the import.`,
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
          `${who}: ${loc(line)} reads "${spec}" (${t}) next to itself, which is not in the child. Fix: add it to ${isPublished ? "files" : "devFiles"} in ${where}, or remove the reference.`,
        );
    }
    // Package-root reads of published copied code only: tests run in the repository too (a
    // test helper may name a file that exists only there), and the isolated run covers them.
    if (own === null && src === f && isPublished)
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
        if (linked.has(f)) return null;
        try {
          return readText(root, f);
        } catch {
          return null;
        }
      },
      who,
    ),
  );

  if (!pluginKind)
    for (const [k, v] of Object.entries(manifest.exports)) {
      const t = v.replace(/^\.\//, "");
      if (!publishedSet.has(t))
        problems.push(
          `${who}: exports["${k}"] points at ${t}, which is not a published file. Fix: add ${t} to files in ${where}, or correct the export.`,
        );
    }

  problems.push(...cliProblems(manifest, sets, who));

  // "requires" (kind plugin only) exempts every file that lands in skills/ or agents/
  // (REQUIRES_EXEMPTS): theme plugins built on the source CLI name its commands there on
  // purpose. A copied skill folder is exempt whole, its scripts included; files in files and
  // devFiles, hooks/, bin/ and .mcp.json are still scanned.
  const exempt = pluginKind && manifest.requires !== undefined ? layout.skillSources : new Set();
  const hitsByFile = new Map();
  for (const f of sources) {
    if (exempt.has(f) || linked.has(f)) continue;
    let text;
    try {
      text = readText(root, f);
    } catch {
      continue;
    }
    hitsByFile.set(f, leakHits(text, id));
  }
  const leaks = sets.leaks.filter((l) => {
    if (!exempt.has(l.file)) return true;
    problems.push(
      `${who}: leaks lists ${l.file}, a skill or agent file, but "requires": "${manifest.requires}" skips the leak scan for ${REQUIRES_EXEMPTS}. Fix: remove the entry from ${where}.`,
    );
    return false;
  });
  problems.push(...compareLeaks(hitsByFile, leaks, who));
  // Generated files cannot be allow-listed: a hit there is the generator's to fix.
  for (const [f, b] of genCode)
    for (const h of leakHits(b.toString(), id))
      problems.push(
        `${who}: generated ${f}:${h.line}: "${h.text}" is source-repository naming. Fix: the template in scripts/children.mjs ${CLI_GENERATED.includes(f) ? "cliFiles" : "generatedCode"}.`,
      );

  // The plugin layout (SKILL.md frontmatter, hooks.json, ${CLAUDE_PLUGIN_ROOT} paths…), read
  // from the planned tree. Planning refuses what the checks above report, so it runs only
  // when they found nothing that stops it.
  if (isPluginChild(manifest))
    try {
      problems.push(
        ...assembleChild(root, short, { manifest, bundles, tracked: null }).pluginIssues,
      );
    } catch (e) {
      if (!problems.length) problems.push(`${who}: ${e?.message ?? e}`);
    }
  return problems;
}

/**
 * Problems across all children: each child, the bundles, files shared outside a bundle, and
 * the marketplace when children/marketplace.json exists.
 */
export function checkAll(root, { tracked } = /** @type {any} */ ({})) {
  const bundles = loadBundles(root);
  const problems = validateBundles(bundles);
  const t = tracked === undefined ? trackedFiles(root) : tracked;
  // childNames lists real folders only; a linked child folder is reported, not followed.
  try {
    for (const e of readdirSync(join(root, CHILDREN_DIR), { withFileTypes: true }))
      if (e.isSymbolicLink())
        problems.push(
          `${CHILDREN_DIR}/${e.name} is a symbolic link, which check and build never follow. Fix: replace the link with the folder itself.`,
        );
  } catch {}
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
        `${f} is listed by ${names.map((n) => `${CHILDREN_DIR}/${n}`).join(" and ")}. Fix: a file shared by children goes in a bundle in ${BUNDLES_FILE}, which each manifest names under "use" (or "devUse" for a child that only tests with it).`,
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
  if (existsSync(join(root, MARKETPLACE_FILE))) {
    if (t && !t.has(MARKETPLACE_FILE))
      problems.push(
        `${MARKETPLACE_FILE} is not tracked by git, so a build from a clean checkout would not have it. Fix: commit it.`,
      );
    try {
      problems.push(...planMarketplace(root, { tracked: t, bundles }).problems);
    } catch (e) {
      problems.push(`${MARKETPLACE_FILE}: ${e?.message ?? e}`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------
// marketplace: one Claude Code marketplace listing every plugin child.
// ---------------------------------------------------------------------------------------

const MARKETPLACE_KEYS = Object.freeze([
  "$comment",
  "name",
  "description",
  "owner",
  "extra",
  "allowCrossMarketplaceDependenciesOn",
]);
/** Plugin sources an `extra` entry may use, with their keys (marketplace reference). */
const EXTRA_SOURCES = Object.freeze({
  github: ["source", "repo", "ref", "sha"],
  url: ["source", "url", "ref", "sha"],
  "git-subdir": ["source", "url", "path", "ref", "sha"],
  npm: ["source", "package", "version", "registry"],
});
const SOURCE_REQUIRED = Object.freeze({
  github: "repo",
  url: "url",
  "git-subdir": "url",
  npm: "package",
});

/** children/marketplace.json, or null when there is none. */
export function loadMarketplaceSettings(root) {
  return existsSync(join(root, MARKETPLACE_FILE)) ? readJson(root, MARKETPLACE_FILE) : null;
}

/**
 * Problems with children/marketplace.json: `name` (also the repository's name), `description`,
 * `owner` ({name, email?, url?}), `extra` (entries for plugins that are not children, each
 * {name, source, description} with an object source) and `allowCrossMarketplaceDependenciesOn`.
 * @param {any} s
 * @returns {string[]}
 */
export function validateMarketplaceSettings(s) {
  const at = MARKETPLACE_FILE;
  const problems = [];
  const p = (msg) => problems.push(`${at}: ${msg}`);
  if (!isObj(s)) return [`${at}: must be a JSON object {name, description, owner, extra?}`];
  for (const k of Object.keys(s))
    if (!MARKETPLACE_KEYS.includes(k))
      p(`unknown key "${k}" (allowed: ${MARKETPLACE_KEYS.join(", ")})`);
  const bad = marketplaceNameProblem(s.name);
  if (bad) p(`name ${bad}. Fix: choose another name (users type it after @ to install)`);
  if (!isStr(s.description))
    p("description is required (users see it when they add the marketplace)");
  if (!isObj(s.owner) || !isStr(s.owner.name)) p("owner must be an object with a name");
  else
    for (const [k, v] of Object.entries(s.owner))
      if (!["name", "email", "url"].includes(k)) p(`owner has unknown key "${k}"`);
      else if (!isStr(v)) p(`owner.${k} must be a string`);
  if (s.extra !== undefined && !Array.isArray(s.extra))
    p("extra must be a list of {name, source, description}");
  for (const [i, e] of (Array.isArray(s.extra) ? s.extra : []).entries()) {
    const ea = `extra[${i}]`;
    if (!isObj(e)) {
      p(`${ea} must be an object {name, source, description}`);
      continue;
    }
    for (const k of Object.keys(e))
      if (!["name", "source", "description"].includes(k)) p(`${ea} has unknown key "${k}"`);
    if (typeof e.name !== "string" || !PLUGIN_ID.test(e.name))
      p(`${ea}.name must be a plugin name (letters, digits, ".", "_" and "-")`);
    else {
      const reserved = pluginNameProblem(e.name);
      if (reserved) p(`${ea}: ${reserved}`);
    }
    if (!isStr(e.description)) p(`${ea}.description is required`);
    const src = e.source;
    if (!isObj(src))
      p(
        `${ea}.source must be an object such as {"source": "github", "repo": "owner/repo"}: a relative path needs the plugin inside the marketplace, which this build does not put there`,
      );
    else if (!Object.hasOwn(EXTRA_SOURCES, src.source))
      p(`${ea}.source.source must be one of ${Object.keys(EXTRA_SOURCES).join(", ")}`);
    else {
      for (const k of Object.keys(src))
        if (!EXTRA_SOURCES[src.source].includes(k)) p(`${ea}.source has unknown key "${k}"`);
        else if (!isStr(src[k])) p(`${ea}.source.${k} must be a string`);
      if (!isStr(src[SOURCE_REQUIRED[src.source]]))
        p(`${ea}.source needs ${SOURCE_REQUIRED[src.source]}`);
      if (src.source === "github" && isStr(src.repo) && !/^[\w.-]+\/[\w.-]+$/.test(src.repo))
        p(`${ea}.source.repo must be "owner/repo"`);
      if (src.sha !== undefined && !/^[0-9a-f]{40}$/.test(String(src.sha)))
        p(`${ea}.source.sha must be a full 40-character lower-case commit SHA`);
    }
  }
  const cross = s.allowCrossMarketplaceDependenciesOn;
  if (
    cross !== undefined &&
    (!Array.isArray(cross) || !cross.every((x) => typeof x === "string" && PLUGIN_ID.test(x)))
  )
    p("allowCrossMarketplaceDependenciesOn must be a list of marketplace names");
  return problems;
}

/**
 * The marketplace, in memory: `.claude-plugin/marketplace.json` with one entry per `extra`
 * entry and per plugin child (kind "plugin", or a package child with "plugin"), each fetched
 * from the child's own GitHub repository, plus README.md, LICENSE and .gitignore. `problems`
 * holds what is wrong with the marketplace itself: settings, duplicate names, an entry whose
 * name differs from the plugin's own plugin.json name, a dependency the marketplace does not
 * list; `childErrors` holds plugin children that could not be planned (check reports those
 * per child).
 * @param {string} root
 * @param {{settings?: any, bundles?: object, tracked?: Set<string>|null}} [opts]
 */
export function planMarketplace(root, opts = {}) {
  const id = sourceIdentity(root);
  const settings = opts.settings ?? loadMarketplaceSettings(root);
  if (settings === null)
    throw new Error(
      `${MARKETPLACE_FILE} is missing. Fix: write it ({name, description, owner, extra?}) to build the marketplace.`,
    );
  const problems = validateMarketplaceSettings(settings);
  /** @type {string[]} */
  const childErrors = [];
  /** @type {{name: string, source: any, description: string}[]} */
  const entries = [];
  const files = new Map();
  if (problems.length)
    return { name: settings?.name, settings, entries, files, problems, childErrors };
  const at = MARKETPLACE_FILE;
  const bundles = opts.bundles ?? loadBundles(root);
  const tracked = opts.tracked === undefined ? trackedFiles(root) : opts.tracked;
  const children = [];
  for (const short of childNames(root)) {
    let manifest;
    try {
      manifest = loadManifest(root, short);
    } catch {
      continue; // check reports it per child
    }
    if (!isPluginChild(manifest)) continue;
    let pluginName = null;
    try {
      const plan = planChild(root, short, { manifest, bundles, tracked });
      pluginName = JSON.parse(plan.files.get(PLUGIN_MANIFEST).toString()).name;
    } catch (e) {
      childErrors.push(`${CHILDREN_DIR}/${short}: ${e?.message ?? e}`);
    }
    children.push({ short, manifest, pluginName });
  }
  // Every child, plugin or package alike, is built as <out>/<folder name>.
  if (childNames(root).includes(settings.name))
    problems.push(
      `${at}: name "${settings.name}" is also a child's folder name (${CHILDREN_DIR}/${settings.name}), and both would be built as <out>/${settings.name}. Fix: choose another marketplace name.`,
    );
  for (const e of settings.extra ?? [])
    entries.push({ name: e.name, source: e.source, description: e.description });
  for (const c of children)
    entries.push({
      name: c.short,
      source: { source: "github", repo: `${id.owner}/${c.short}` },
      description: c.manifest.description,
    });
  if (!entries.length)
    problems.push(
      `${at}: the marketplace lists no plugin. Fix: add a plugin child or an extra entry.`,
    );
  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e.name))
      problems.push(
        `${at}: the plugin name "${e.name}" appears twice (a child and an extra entry, or two extra entries). Fix: keep one; users install a plugin by its name.`,
      );
    seen.add(e.name);
  }
  // Users install by the entry name, and the plugin's skills are named by its own manifest
  // name; Claude Code expects the two to be the same.
  for (const c of children)
    if (c.pluginName !== null && c.pluginName !== c.short)
      problems.push(
        `${CHILDREN_DIR}/${c.short}: its plugin.json name is "${c.pluginName}", but its marketplace entry is "${c.short}". Fix: they must be the same.`,
      );
  const cross = settings.allowCrossMarketplaceDependenciesOn ?? [];
  for (const c of children)
    for (const d of pluginDependencies(c.manifest)) {
      const market = d.marketplace ?? settings.name;
      if (market === settings.name) {
        if (!seen.has(d.name))
          problems.push(
            `${CHILDREN_DIR}/${c.short}: plugin.dependencies names ${d.name}, which is not in the marketplace ${settings.name}. Fix: add it as a plugin child or an extra entry in ${at}, or name its own marketplace (${d.name}@<marketplace>).`,
          );
      } else if (!cross.includes(market))
        problems.push(
          `${CHILDREN_DIR}/${c.short}: plugin.dependencies names ${d.name}@${market}, from another marketplace that ${at} does not allow. Fix: add "${market}" to allowCrossMarketplaceDependenciesOn in ${at}, or depend on a plugin this marketplace lists.`,
        );
    }
  if (problems.length)
    return { name: settings.name, settings, entries, files, problems, childErrors };

  const market = {
    name: settings.name,
    description: settings.description,
    owner: settings.owner,
    ...(cross.length ? { allowCrossMarketplaceDependenciesOn: cross } : {}),
    plugins: entries,
  };
  files.set(".claude-plugin/marketplace.json", Buffer.from(json(market)));
  files.set("README.md", Buffer.from(marketplaceReadme(settings, entries, id)));
  files.set("LICENSE", readFileSync(join(root, "LICENSE")));
  files.set(".gitignore", Buffer.from("node_modules/\n"));
  return { name: settings.name, settings, entries, files, problems, childErrors };
}

/**
 * The marketplace README: what it is, how to add it and install a plugin (the commands as
 * Claude Code's "Create a marketplace" page gives them), and one line per plugin.
 */
function marketplaceReadme(settings, entries, id) {
  const name = settings.name;
  const repo = `${id.owner}/${name}`;
  const link = (e) =>
    e.source?.source === "github" ? `[${e.name}](https://github.com/${e.source.repo})` : e.name;
  const first = entries[0]?.name ?? "<plugin>";
  return [
    `# ${name}`,
    "",
    settings.description,
    "",
    "A Claude Code plugin marketplace. Add it once, then install any plugin below by name.",
    "",
    "## Install",
    "",
    "In a Claude Code session:",
    "",
    "```text",
    `/plugin marketplace add ${repo}`,
    `/plugin install ${first}@${name}`,
    "```",
    "",
    `From your shell, the same two steps are \`claude plugin marketplace add ${repo}\` and \`claude plugin install ${first}@${name}\`.`,
    "",
    "## Plugins",
    "",
    ...entries.map(
      (e) => `- **${link(e)}**: ${e.description} Install: \`/plugin install ${e.name}@${name}\``,
    ),
    "",
    "## Where this comes from",
    "",
    `This README and \`.claude-plugin/marketplace.json\` are generated from ${id.repo} (\`${MARKETPLACE_FILE}\` and the manifests of its plugin children) by \`scripts/children.mjs marketplace\`. Change them there; a rebuild overwrites this repository.`,
    "",
  ].join("\n");
}

/**
 * Write a planned marketplace to `<out>/<name>/`. An existing target is replaced only when it
 * holds an earlier build of the same marketplace; its `.git` is kept.
 * @returns {string} the marketplace directory
 */
export function writeMarketplace(root, plan, out) {
  const isEarlier = (d) => {
    try {
      const m = JSON.parse(readFileSync(join(d, ".claude-plugin", "marketplace.json"), "utf8"));
      return m?.name === plan.name;
    } catch {
      return false;
    }
  };
  const dir = prepareTarget(root, out, plan.name, `the marketplace ${plan.name}`, isEarlier);
  writeTree(dir, plan.files);
  return dir;
}

/** Plan and write the marketplace; throws on any problem. */
export function buildMarketplace(root, { out } = /** @type {any} */ ({})) {
  if (!out) throw new Error("marketplace needs --out <dir> (outside the repository)");
  assertOutsideRepo(root, out);
  const plan = planMarketplace(root);
  const problems = [...plan.problems, ...plan.childErrors];
  if (problems.length) throw new Error(problems.join("\n"));
  return { plan, dir: writeMarketplace(root, plan, out) };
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
 * tarball into a scratch project and import every export. A plugin child (kind "plugin") has
 * no npm package: it is built and its generated layout validator is run there, nothing else.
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

  if (plan.manifest.kind === "plugin") {
    const v = run(process.execPath, [PLUGIN_VALIDATOR], dir);
    if (!v.ok) return [`${who}: ${PLUGIN_VALIDATOR} failed in ${dir}:\n${tail(v)}`];
    log(`${short}: ${PLUGIN_VALIDATOR}: ${v.stdout.trim()}`);
    return [];
  }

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
  if (!cliSpec(plan.manifest)) return [];
  const problems = binProbes(plan, scratch, sourceIdentity(root), log);
  return problems.map((p) => `${who}: ${p}`);
}

/**
 * Run the installed executable of a child with a command line, offline: each probe is input
 * the command answers or refuses before any network use. One command: `--help`, `--version`,
 * an unknown flag and no arguments. Several: `--help`, `--version`, an unknown command and each
 * command's `--help`. A package that is also a plugin: its installed `bin/<bin>` as well.
 * Returns problems.
 * @param {ReturnType<typeof planChild>} plan
 * @param {string} scratch the project the tarball was installed into
 * @param {{cli: string}} source the source repository's identity
 * @param {(line: string) => void} log
 */
function binProbes(plan, scratch, source, log) {
  const spec = cliSpec(plan.manifest);
  const { bin } = spec;
  const win = process.platform === "win32";
  const exe = join(scratch, "node_modules", ".bin", win ? `${bin}.cmd` : bin);
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  const call = (file, args) => {
    const r = spawnSync(...shellSafe(file, args), {
      cwd: scratch,
      encoding: "utf8",
      env,
      shell: win,
      timeout: 30_000,
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
  };
  // The source repository's form of each command (`forge <command>`) must never be printed.
  const theirs = spec.commands.map((c) => `${source.cli} ${c.command}`);
  const problems = [];
  const probe = (label, args, judge, file = exe, shown = bin) => {
    const r = call(file, args);
    const leaked = theirs.find((t) => `${r.stdout}${r.stderr}`.includes(t));
    const why = r.error
      ? `could not run: ${r.error.message}`
      : leaked
        ? `prints "${leaked}", the source repository's command line`
        : judge(r);
    if (why)
      problems.push(
        `\`${shown} ${args.join(" ")}\` ${why} (exit ${r.status}; stdout: ${JSON.stringify(r.stdout.slice(0, 300))}; stderr: ${JSON.stringify(r.stderr.slice(0, 300))})`,
      );
    else log(`${plan.short}: ok ${label}${r.stderr ? ` (${r.stderr.split("\n")[0]})` : ""}`);
  };
  const usage = (start) => (r) =>
    r.status !== 0
      ? "did not exit 0"
      : !r.stdout.split("\n").some((l) => l.trim().startsWith(start))
        ? `printed no usage line starting with "${start}"`
        : null;
  const version = (r) =>
    r.status !== 0 || r.stdout !== `${plan.version}\n`
      ? `did not print exactly ${plan.version}`
      : null;
  if (!spec.multi) {
    probe(
      `\`${bin} --help\` exits 0 and prints the usage line \`${bin} …\``,
      ["--help"],
      usage(`${bin} `),
    );
    probe(`\`${bin} --version\` prints ${plan.version}`, ["--version"], version);
    // The wording of a refusal is the command's own (a strict command says "unknown flag",
    // one with subcommands may say "unknown subcommand", and some indent their messages), so
    // the probe checks only what every refusal shares: exit 1, the command's own name first,
    // and the refused word named.
    const refusal = (r) => r.stderr.trimStart().startsWith(`${bin}: `);
    probe(`an unknown flag exits 1, naming it, prefixed "${bin}:"`, ["--no-such-flag"], (r) =>
      r.status !== 1 || !refusal(r) || !r.stderr.includes("--no-such-flag")
        ? `did not exit 1 with a message starting "${bin}: " that names --no-such-flag`
        : null,
    );
    // No arguments either runs a default (atlas builds its index) or refuses; never a crash.
    probe(`no arguments exits 0, or exits 1 with a message prefixed "${bin}:"`, [], (r) =>
      r.status === 0 || (r.status === 1 && refusal(r))
        ? /\n\s+at /.test(r.stderr)
          ? "printed a stack trace"
          : null
        : `exited ${r.status}, or 1 without a message starting "${bin}: "`,
    );
  } else {
    const names = spec.commands.map((c) => c.command);
    probe(`\`${bin} --help\` exits 0 and lists every command`, ["--help"], (r) =>
      r.status !== 0
        ? "did not exit 0"
        : names.filter((n) => !r.stdout.split("\n").some((l) => l.trim().startsWith(`${n} `)))
              .length
          ? "did not list every command with its summary"
          : null,
    );
    probe(`\`${bin} --version\` prints ${plan.version}`, ["--version"], version);
    probe(`an unknown command exits 1 with "unknown command"`, ["no-such-command"], (r) =>
      r.status !== 1 || !r.stderr.startsWith(`${bin}: unknown command no-such-command`)
        ? `did not exit 1 with "${bin}: unknown command no-such-command"`
        : null,
    );
    for (const n of names)
      probe(
        `\`${bin} ${n} --help\` exits 0 and prints the usage line \`${bin} ${n} …\``,
        [n, "--help"],
        usage(`${bin} ${n}`),
      );
  }
  if (plan.manifest.plugin?.bin === true) {
    // The plugin's bin/<bin>, as the npm package installed it (Claude Code puts bin/ on PATH).
    const shim = join(scratch, "node_modules", ...plan.manifest.name.split("/"), "bin", bin);
    probe(
      `the plugin's bin/${bin} --version prints ${plan.version}`,
      win ? [shim, "--version"] : ["--version"],
      version,
      win ? process.execPath : shim,
      `bin/${bin}`,
    );
  }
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
  const out = git(root, ["log", "--format=%s", `${base}..HEAD`, "--", ...plan.sources]);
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
 * must exist whose executable (cli.bin, else cli.command) is `bin` and whose commands include
 * the MOVED key. Once `removed` is set, forgekit has deleted the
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
    else {
      // The executable is cli.bin when set (a renamed command, or several), else cli.command.
      const spec = cliSpec(m);
      const key = m.cli?.bin !== undefined ? "cli.bin" : "cli.command";
      if (spec?.bin !== e.bin)
        problems.push(
          `MOVED["${cmd}"].bin is "${e.bin}", but ${at(m)} has ${key} ${JSON.stringify(spec?.bin ?? null)}. Fix: make them the same ${key === "cli.bin" ? "executable" : "command"} name.`,
        );
      else if (!spec.commands.some((c) => c.command === cmd))
        problems.push(
          `MOVED["${cmd}"] is not a command of ${at(m)} (its commands: ${spec.commands.map((c) => c.command).join(", ")}). Fix: the MOVED key is the command's name in the source CLI, which the child's cli must keep.`,
        );
    }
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
  const settings = loadMarketplaceSettings(root);
  const okLine = `children check: ${names.length} child(ren) ok${settings ? `, marketplace ${settings.name} ok` : ""}`;
  if (!isolated) {
    if (asJson) emit({ ok: true, problems });
    else print(okLine);
    return 0;
  }
  if (!asJson) print(okLine);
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
  // The marketplace needs no npm: it is built into the same folder, next to the children.
  if (settings)
    try {
      const { plan, dir } = buildMarketplace(root, { out });
      say(`marketplace ${plan.name}: built in ${dir} with ${plan.entries.length} plugin(s)`);
    } catch (e) {
      failures.push(`${MARKETPLACE_FILE}: ${e?.message ?? e}`);
    }
  const market = settings ? { marketplace: settings.name } : {};
  if (asJson)
    emit({
      ok: !failures.length,
      problems,
      isolated: { out, children: names, failures, log, ...market },
    });
  else if (failures.length) for (const p of failures) warn(`✗ ${p}`);
  else
    print(
      `children check --isolated: ${names.length} child(ren) ok${settings ? `, marketplace ${settings.name} built` : ""} (in ${out})`,
    );
  return failures.length ? 1 : 0;
}

const USAGE = `Usage:
  node scripts/children.mjs list [--json]
  node scripts/children.mjs closure <repo-file> [--json]
  node scripts/children.mjs build <name>|--all --out <dir> [--version x.y.z]
  node scripts/children.mjs check [--isolated] [--out <dir>] [--json]
  node scripts/children.mjs marketplace --out <dir>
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
        `${plan.manifest.name}@${plan.version} -> ${dir} (${plan.files.size} files, ${plan.pkg ? `${plan.packed.length} packed` : "a plugin, no npm package"})`,
      );
    }
    return 0;
  }

  if (cmd === "check")
    return runCheck(root, { isolated: values.isolated, out: values.out, json: values.json });

  if (cmd === "marketplace") {
    if (!values.out) throw new Error("marketplace needs --out <dir> (outside the repository)");
    const { plan, dir } = buildMarketplace(root, { out: values.out });
    print(`${plan.name} -> ${dir} (${plan.entries.length} plugin(s))`);
    return 0;
  }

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
