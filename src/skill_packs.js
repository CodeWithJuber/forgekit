// forge skills — skill packs: Agent Skills from a git repository, pinned to one commit, run
// through the skill-gate, copied into the project skills folder of every agent this repo is
// wired for, and recorded in a lockfile people can review.
//
//   source ──fetch (git, shallow + blobless, exactly one commit)──▶ temp checkout
//          ──verify (HEAD = the pin; every byte hashes to the commit's blob)──▶ discover
//          ──validate (Agent Skills frontmatter) + scan (skill-gate, every file)──▶ install
//          ──copy (never a link) + LICENSE + SOURCE.md──▶ .claude/skills, .agents/skills
//          ──record (SHA-256 of every file)──▶ .forge/skills.lock.json
//
// Nothing here follows a moving branch unless the user names one, and then the commit it
// resolved to is what gets recorded. The network is touched by `add` and `update` only, always
// through `git` with an argument array (no shell), a timeout, prompts off, and every transport
// but the source's own turned off. A path that leaves its skill folder, a symlink or a
// submodule inside a skill, and a pack over MAX_PACK_BYTES are refused before anything is
// written. `remove` deletes only folders the lock says this command installed.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { BRAND } from "./brand.js";
import { detectTools, parseTools, readForgeConfig, recordedTools } from "./repo_config.js";
import { parseSkillFile } from "./skill_audit.js";
import { scan as gateScan, heuristicScan } from "./skillgate.js";

/** Curated packs: an alias for one repository at one reviewed commit. */
export const PACKS = Object.freeze({
  // Google's Gemini API skills (Apache-2.0). The repository publishes no release tags, so the
  // pin is a commit: the default-branch head on 2026-11-18.
  gemini: Object.freeze({
    host: "github.com",
    owner: "google-gemini",
    repo: "gemini-skills",
    commit: "c4d0c62c1240e08a90546186bf320600ab6a039a",
    pinnedOn: "2026-11-18",
  }),
  // Web-platform guidance from the Chrome team, stewarded with the Edge, Firefox and MDN teams
  // (Apache-2.0). Skills are in skills/<name>/SKILL.md, so default discovery finds them. The
  // repository does publish release tags, but a tag can be moved, so the pin is the commit: the
  // default-branch head on 2026-11-30, which is also tag v1.0.2. Installed through the gate that
  // day: 2 skills, 240 files, about 2.2 MB, nothing refused.
  "modern-web": Object.freeze({
    host: "github.com",
    owner: "GoogleChrome",
    repo: "modern-web-guidance",
    commit: "2b4aa13a72dd47cd135b06ce5abfccd92e19b24f",
    pinnedOn: "2026-11-30",
  }),
});

/**
 * Where each agent reads project skills. Every host but Claude Code reads the shared
 * `.agents/skills`, so one copy there serves them all (checked against each vendor's skills
 * docs on 2026-11-29; docs/GUIDE.md "Skill packs" names the sources).
 * @type {Readonly<Record<string, {label: string, dir: string}>>}
 */
export const SKILL_HOSTS = Object.freeze({
  claude: { label: "Claude Code", dir: ".claude/skills" },
  codex: { label: "Codex", dir: ".agents/skills" },
  gemini: { label: "Gemini CLI", dir: ".agents/skills" },
  cursor: { label: "Cursor", dir: ".agents/skills" },
  copilot: { label: "GitHub Copilot", dir: ".agents/skills" },
  opencode: { label: "OpenCode", dir: ".agents/skills" },
  pi: { label: "Pi", dir: ".agents/skills" },
  kimi: { label: "Kimi Code", dir: ".agents/skills" },
  hermes: { label: "Hermes Agent", dir: ".agents/skills" },
});

/** The repo-relative lockfile: committed, so a reviewer sees every pin and digest. */
export const LOCK_REL = `.${BRAND.cli}/skills.lock.json`;
/** A pack's skill files (and the LICENSE copied beside them) may total this many bytes. */
export const MAX_PACK_BYTES = 10 * 1024 * 1024;
/** …and this many files. */
export const MAX_PACK_FILES = 2000;
/** One git command may take this long before it is stopped. */
export const GIT_TIMEOUT_MS = 120000;

// Agent Skills (agentskills.io): `name` is lowercase letters and digits in hyphen-joined runs,
// at most 64 characters, the same as its folder; `description` is required, at most 1,024.
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
// GitHub's own rules: an owner is alphanumeric runs joined by single hyphens, at most 39.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
// A branch or tag name; git's own refname rules (no "..", "@{", "//", a ".lock" or "/" end).
const REF_RE = /^(?!.*\.\.)(?!.*@\{)(?!.*\/\/)(?!.*\.lock$)(?!.*[/.]$)[A-Za-z0-9][\w./-]{0,127}$/;
// A DNS name whose last label is letters: an IP address, `localhost` and a bare name fail.
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Critical findings a person who has read them may accept, per skill, with the --accept-risk
// value they need: an install line that pipes a remote script into a shell (`<skill>`), and a
// binary file the scan cannot read (`<skill>:binary`). Every other critical finding blocks.
/** @type {Readonly<Record<string, string>>} */
const ACCEPTABLE = Object.freeze({
  "curl-pipe-shell": "",
  "wget-pipe-shell": "",
  binary: ":binary",
});
const acceptable = (f) => Object.hasOwn(ACCEPTABLE, f.id ?? "");
const DEFAULT_HOST = "github.com";

/** A refusal with a message meant for the person running the command. */
export class SkillPackError extends Error {}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isSha = (ref) => SHA_RE.test(String(ref ?? ""));
const sortObject = (obj) => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => cmp(a, b)));
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ── sources ──────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{host: string, owner: string, repo: string, slug: string, ref: string,
 *   url: string, pack?: string}} Source
 */

/**
 * Parse `gemini[@ref]`, `owner/repo@ref` or `host/owner/repo@ref` (an `https://` prefix and a
 * `.git` suffix are accepted). Pure; throws SkillPackError on anything else.
 * @param {string} spec
 * @param {{allowHosts?: string[]}} [o]
 * @returns {Source}
 */
export function parseSource(spec, { allowHosts = [] } = {}) {
  const raw = String(spec ?? "").trim();
  if (!raw)
    throw new SkillPackError(
      `name a source: owner/repo@<commit>, or a pack: ${Object.keys(PACKS).join(", ")}`,
    );
  const at = raw.lastIndexOf("@");
  const base = at < 0 ? raw : raw.slice(0, at);
  const refPart = at < 0 ? "" : raw.slice(at + 1);
  if (at >= 0 && !refPart) throw new SkillPackError(`no ref after "@" in ${raw}`);
  // Hex that is not a full lowercase commit (an abbreviation, upper case) is refused rather
  // than read as a branch name: a pin is written out in full.
  const looksHex = /^[0-9a-f]{7,40}$/i.test(refPart) && !isSha(refPart);
  if (refPart && (looksHex || (!isSha(refPart) && !REF_RE.test(refPart))))
    throw new SkillPackError(
      `"${refPart}" is not a 40-character commit SHA (lowercase hex) or a branch/tag name`,
    );
  const pack = PACKS[/** @type {keyof typeof PACKS} */ (base)];
  if (pack) {
    const ref = refPart || pack.commit;
    return { ...sourceOf(pack.host, pack.owner, pack.repo, ref), pack: base };
  }
  const parts = base
    .replace(/^https:\/\//, "")
    .replace(/\.git$/, "")
    .split("/");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !p))
    throw new SkillPackError(
      `"${raw}" is not owner/repo[@commit], host/owner/repo[@commit] or a pack (${Object.keys(PACKS).join(", ")})`,
    );
  const [host, owner, repo] = parts.length === 3 ? parts : [DEFAULT_HOST, ...parts];
  if (!HOST_RE.test(host)) throw new SkillPackError(`"${host}" is not a host name`);
  if (host !== DEFAULT_HOST && !allowHosts.map((h) => h.toLowerCase()).includes(host))
    throw new SkillPackError(
      `${host} is not ${DEFAULT_HOST}: pass --allow-host ${host} to fetch from it`,
    );
  if (!OWNER_RE.test(owner)) throw new SkillPackError(`"${owner}" is not a valid owner name`);
  if (!REPO_RE.test(repo) || repo === "." || repo === "..")
    throw new SkillPackError(`"${repo}" is not a valid repository name`);
  if (!refPart)
    throw new SkillPackError(
      `pin a commit: ${owner}/${repo}@<40-character sha>, or name a branch with @<branch> to resolve it to one`,
    );
  return sourceOf(host, owner, repo, refPart);
}

/** @returns {Source} */
const sourceOf = (host, owner, repo, ref) => ({
  host,
  owner,
  repo,
  slug: `${owner}/${repo}`,
  ref,
  url: `https://${host}/${owner}/${repo}.git`,
});

// ── hosts ────────────────────────────────────────────────────────────────────────────────

// Names people type for a host that repo_config's aliases do not cover.
const HOST_ALIASES = { "gemini-cli": "gemini", "github-copilot": "copilot", vscode: "copilot" };

/** One typed host name → a SKILL_HOSTS id, or null. */
function hostId(name) {
  const n = String(name).trim().toLowerCase();
  if (n in SKILL_HOSTS) return n;
  if (n in HOST_ALIASES) return HOST_ALIASES[n];
  const tool = parseTools(n).tools?.[0];
  const id = tool === "vscode" ? "copilot" : tool;
  return id && id in SKILL_HOSTS ? id : null;
}

const inHostOrder = (ids) => Object.keys(SKILL_HOSTS).filter((id) => ids.includes(id));

/**
 * The hosts to install for: `--host` when given, else every host this repo is wired for — the
 * tools `forge init` recorded (`all` is every host), else its explicit hook hosts, else the
 * agents whose files the repo already has.
 * @param {string} root @param {string[]} [requested]
 * @returns {{hosts: string[], from: string}}
 */
export function resolveHosts(root, requested = []) {
  const typed = requested.flatMap((s) => String(s).split(",")).filter((s) => s.trim());
  if (typed.length) {
    const unknown = typed.filter((t) => !hostId(t));
    if (unknown.length)
      throw new SkillPackError(
        `unknown host(s): ${unknown.join(", ")} (known: ${Object.keys(SKILL_HOSTS).join(", ")})`,
      );
    return { hosts: inHostOrder(typed.map(hostId)), from: "--host" };
  }
  const cfg = readForgeConfig(root);
  if (cfg.tools !== undefined) {
    const tools = recordedTools(cfg);
    if (tools === null) return { hosts: Object.keys(SKILL_HOSTS), from: "config (all)" };
    return { hosts: inHostOrder(tools.map(hostId).filter(Boolean)), from: "config" };
  }
  if (Array.isArray(cfg.hooks?.hosts))
    return { hosts: inHostOrder(cfg.hooks.hosts.map(hostId).filter(Boolean)), from: "hooks" };
  return { hosts: inHostOrder(detectTools(root).map(hostId).filter(Boolean)), from: "detected" };
}

/**
 * The skills folders those hosts read, each once: two hosts that share `.agents/skills` (or a
 * folder that is a link to another) get one copy.
 * @param {string} root @param {string[]} hosts
 * @returns {{dir: string, hosts: string[]}[]}
 */
export function hostDirs(root, hosts) {
  /** @type {Map<string, {dir: string, hosts: string[]}>} */
  const byReal = new Map();
  for (const id of hosts) {
    const dir = SKILL_HOSTS[id].dir;
    const real = realOrSelf(join(root, dir));
    const seen = byReal.get(real);
    if (seen) seen.hosts.push(id);
    else byReal.set(real, { dir, hosts: [id] });
  }
  return [...byReal.values()];
}

/** The real path of `p`, resolving its nearest existing ancestor when `p` itself is missing. */
function realOrSelf(p) {
  const tail = [];
  let cur = resolve(p);
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...tail);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(p);
      tail.unshift(cur.slice(parent.length).replace(/^[\\/]/, ""));
      cur = parent;
    }
  }
}

const insideDir = (base, p) => {
  const rel = relative(base, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Refuse a project path that resolves outside the project (a linked skills folder). */
function assertInsideRoot(root, rel) {
  const real = realOrSelf(join(root, rel));
  if (!insideDir(realOrSelf(root), real))
    throw new SkillPackError(`${rel} resolves outside this project (${real}) — refusing to write`);
}

// ── paths ────────────────────────────────────────────────────────────────────────────────

/**
 * A file path inside a skill folder, or null when it could leave it: absolute, a drive or a
 * backslash, an empty, `.` or `..` segment, a control character, or a `.git` segment.
 * @param {string} rel
 */
export function safeRelPath(rel) {
  const s = String(rel ?? "");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses
  if (!s || s.length > 1024 || /[\\\u0000-\u001f\u007f]/.test(s) || isAbsolute(s)) return null;
  if (/^[A-Za-z]:/.test(s)) return null;
  const segs = s.split("/");
  if (segs.some((g) => !g || g === "." || g === ".." || g.toLowerCase() === ".git")) return null;
  return s;
}

// ── git ──────────────────────────────────────────────────────────────────────────────────

/** The transport a fetch URL uses; only https in production (a local path is the test seam). */
function protocolOf(url) {
  if (/^https:\/\//.test(url)) return "https";
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[A-Za-z]:[\\/]/.test(url))
    throw new SkillPackError(`only https sources are fetched, not ${url.split(":")[0]}`);
  return "file";
}

// The only variables git inherits: where programs and the temp dir are, the locale, the
// Windows basics, and how to reach the network — the proxy and the extra CA bundles that a
// proxied or TLS-inspecting network needs (a CA path only adds trust anchors; it cannot redirect
// a request or run a command). Every other variable is dropped, every GIT_* one above all: a
// caller's GIT_DIR (set inside git hooks and wrappers) would point these commands at the
// caller's own repository, and GIT_CONFIG_PARAMETERS or GIT_CONFIG_COUNT pairs would inject
// config such as url.*.insteadOf.
const ENV_KEEP = new Set(
  [
    ...["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE"],
    ...["SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR"],
    ...["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY"],
    ...["SSL_CERT_FILE", "SSL_CERT_DIR", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH"],
  ].map((k) => k.toUpperCase()),
);

/**
 * The environment every git command runs with: the allowlist above, then no system or global
 * config (`GIT_CONFIG_GLOBAL` is an empty file), no prompt, no LFS smudge, and repository
 * discovery stopped above our temp dir. Pure.
 * @param {NodeJS.ProcessEnv} env @param {{emptyFile: string, ceiling: string}} o
 */
export function gitEnv(env, { emptyFile, ceiling }) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    const key = k.toUpperCase();
    if (v !== undefined && (ENV_KEEP.has(key) || /^LC_[A-Z]+$/.test(key))) out[k] = v;
  }
  return {
    ...out,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: emptyFile,
    GIT_CEILING_DIRECTORIES: ceiling,
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
  };
}

/**
 * Run one git command: an argument array (no shell), a timeout, the environment above, and
 * on the command line no hooks, fsmonitor, credential helper, attributes file, submodules or
 * required LFS filter, with every transport but `protocol` turned off.
 * @param {string} cwd @param {string[]} args
 * @param {{protocol: string, timeoutMs?: number, noHooks: string, emptyFile: string,
 *   ceiling: string}} o
 */
function git(cwd, args, { protocol, timeoutMs = GIT_TIMEOUT_MS, noHooks, emptyFile, ceiling }) {
  const r = spawnSync(
    "git",
    [
      ...["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${noHooks}`],
      ...["-c", "credential.helper=", "-c", `core.attributesFile=${emptyFile}`],
      ...["-c", "filter.lfs.required=false", "-c", "core.autocrlf=false"],
      ...["-c", "core.symlinks=false", "-c", "protocol.allow=never"],
      ...["-c", `protocol.${protocol}.allow=always`, "-c", "submodule.recurse=false"],
      ...["-c", "advice.detachedHead=false"],
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: gitEnv(process.env, { emptyFile, ceiling }),
    },
  );
  const err = /** @type {NodeJS.ErrnoException|undefined} */ (r.error);
  if (err?.code === "ENOENT") throw new SkillPackError("git is not installed (or not on PATH)");
  if (err?.code === "ETIMEDOUT" || r.signal)
    throw new SkillPackError(`git ${args[0]} timed out after ${Math.round(timeoutMs / 1000)} s`);
  if (r.status !== 0) {
    const why = String(r.stderr ?? "")
      .trim()
      .split("\n")
      .slice(-3)
      .join(" / ");
    throw new SkillPackError(`git ${args[0]} failed${why ? `: ${why}` : ""}`);
  }
  return String(r.stdout ?? "");
}

/**
 * A branch or tag name → the commit it names now (`git ls-remote`). A tag is peeled to its
 * commit; a name that is both a branch and a tag is refused as ambiguous.
 * @param {string} cwd @param {string} url @param {string} ref @param {Parameters<typeof git>[2]} o
 */
function resolveRef(cwd, url, ref, o) {
  const out = git(
    cwd,
    ["ls-remote", "--", url, `refs/heads/${ref}`, `refs/tags/${ref}`, `refs/tags/${ref}^{}`],
    o,
  );
  const rows = new Map(
    out
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\t"))
      .map(([sha, name]) => [name, sha]),
  );
  const head = rows.get(`refs/heads/${ref}`);
  const tag = rows.get(`refs/tags/${ref}^{}`) ?? rows.get(`refs/tags/${ref}`);
  if (head && tag && head !== tag)
    throw new SkillPackError(`"${ref}" is both a branch and a tag — pin a commit instead`);
  const sha = head ?? tag;
  if (!sha || !isSha(sha)) throw new SkillPackError(`no branch or tag named "${ref}" at ${url}`);
  return sha;
}

/** @typedef {{mode: string, type: string, oid: string, path: string}} TreeEntry */

/** `git ls-tree -r -z` output → entries (paths are the commit's, never the disk's). */
function parseTree(out) {
  /** @type {TreeEntry[]} */
  const entries = [];
  for (const row of out.split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    const [mode, type, oid] = row.slice(0, tab).split(" ");
    entries.push({ mode, type, oid, path: row.slice(tab + 1) });
  }
  return entries;
}

/** Git's object id of these bytes as a blob (SHA-1, or SHA-256 for a 64-hex id). */
const blobId = (bytes, oid) =>
  createHash(oid.length === 64 ? "sha256" : "sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

// ── fetch + discover ─────────────────────────────────────────────────────────────────────

/**
 * @typedef {{path: string, bytes: Buffer, mode: number, binary: boolean}} PackFile
 * @typedef {{name: string, path: string, description: string, license: string|null,
 *   files: PackFile[], problems: string[]}} PackSkill
 * @typedef {{source: Source, commit: string, dir: string, license: string,
 *   licenseFile: Buffer|null, skills: PackSkill[], cleanup: () => void}} Pack
 */

/**
 * Fetch exactly one commit of `source` into a temp dir and read its skills. Throws
 * SkillPackError when the commit cannot be fetched, the checkout is not that commit, the
 * checked-out bytes differ from the commit's, or the pack is over its caps.
 * @param {Source} source
 * @param {{urlFor?: (s: Source) => string, timeoutMs?: number, maxBytes?: number,
 *   maxFiles?: number}} [o]
 * @returns {Pack}
 */
export function fetchPack(source, o = {}) {
  const url = o.urlFor ? o.urlFor(source) : source.url;
  const tmp = mkdtempSync(join(tmpdir(), `${BRAND.cli}-skills-`));
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  try {
    const emptyFile = join(tmp, "empty");
    writeFileSync(emptyFile, "");
    const g = {
      protocol: protocolOf(url),
      timeoutMs: o.timeoutMs,
      noHooks: join(tmp, "none"),
      emptyFile,
      ceiling: dirname(tmp),
    };
    const commit = isSha(source.ref) ? source.ref : resolveRef(tmp, url, source.ref, g);
    const dir = join(tmp, "repo");
    git(tmp, ["init", "-q", "--template=", dir], g);
    git(dir, ["remote", "add", "origin", url], g);
    git(
      dir,
      ["fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags"].concat([
        "--no-recurse-submodules",
        "origin",
        commit,
      ]),
      g,
    );
    const fetched = git(
      dir,
      ["rev-parse", "--verify", "--end-of-options", "FETCH_HEAD^{commit}"],
      g,
    );
    if (fetched.trim() !== commit)
      throw new SkillPackError(`the fetch returned ${fetched.trim()}, not the pin ${commit}`);
    const entries = parseTree(git(dir, ["ls-tree", "-r", "-z", "--full-tree", commit], g));
    const layout = skillLayout(entries);
    refuseUnsafe(entries, layout.folders);
    sparse(dir, layout.cone, g);
    git(dir, ["checkout", "-q", "--detach", commit], g);
    const head = git(dir, ["rev-parse", "HEAD"], g).trim();
    if (head !== commit) throw new SkillPackError(`checked out ${head}, not the pin ${commit}`);
    const pack = readPack(source, commit, dir, entries, layout.folders, o);
    return { ...pack, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/**
 * Where a repository keeps its skills: `skills/<name>/SKILL.md`, else `<name>/SKILL.md` at
 * the root, else one skill at the root itself. `cone` is the sparse checkout that holds them.
 * @param {TreeEntry[]} entries
 */
function skillLayout(entries) {
  const holds = (re) => entries.filter((e) => re.test(e.path) && safeRelPath(e.path));
  const under = holds(/^skills\/[^/]+\/SKILL\.md$/);
  if (under.length) return { folders: under.map((e) => dirname(e.path)), cone: ["skills"] };
  const top = holds(/^[^/.][^/]*\/SKILL\.md$/);
  if (top.length) {
    const folders = top.map((e) => dirname(e.path));
    return { folders, cone: folders };
  }
  return { folders: entries.some((e) => e.path === "SKILL.md") ? ["."] : [], cone: null };
}

/**
 * Before anything is checked out: a path in a skill folder that could leave it (`..`, a
 * backslash, a control character) means the commit was built to attack an installer, so the
 * whole pack is refused rather than the one skill.
 * @param {TreeEntry[]} entries @param {string[]} folders
 */
function refuseUnsafe(entries, folders) {
  for (const folder of folders) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const bad = entries.find((e) => e.path.startsWith(prefix) && !safeRelPath(e.path));
    if (bad)
      throw new SkillPackError(
        `${JSON.stringify(bad.path)} leaves its skill folder — refusing the whole pack`,
      );
  }
}

/** Check out only the skill folders (plus the root's own files: LICENSE, plugin.json). */
function sparse(dir, cone, g) {
  if (!cone) return;
  git(dir, ["config", "core.sparseCheckout", "true"], g);
  git(dir, ["config", "core.sparseCheckoutCone", "true"], g);
  const lines = ["/*", "!/*/", ...cone.map((c) => `/${c}/`)];
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  writeFileSync(join(dir, ".git", "info", "sparse-checkout"), `${lines.join("\n")}\n`);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const isBinary = (bytes) => {
  if (bytes.includes(0)) return true;
  try {
    utf8.decode(bytes);
    return false;
  } catch {
    return true;
  }
};

/**
 * One checked-out file as the commit holds it: refused unless it is a regular file on disk
 * whose bytes hash to the commit's blob id (no smudge filter or line-ending rule changed it).
 * @param {string} dir @param {TreeEntry} e
 */
function readCommitted(dir, e) {
  const abs = join(dir, ...e.path.split("/"));
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    throw new SkillPackError(`${e.path} is in the commit but missing from the checkout`);
  }
  if (!st.isFile()) throw new SkillPackError(`${e.path} is not a regular file in the checkout`);
  const bytes = readFileSync(abs);
  if (blobId(bytes, e.oid) !== e.oid)
    throw new SkillPackError(`${e.path}: the checked-out bytes differ from the commit's`);
  return bytes;
}

/** Read and validate every skill folder; enforce the pack's size and file caps. */
function readPack(source, commit, dir, entries, folders, o) {
  const maxBytes = o.maxBytes ?? MAX_PACK_BYTES;
  const maxFiles = o.maxFiles ?? MAX_PACK_FILES;
  const { license, licenseFile } = repoLicense(dir, entries);
  let total = licenseFile?.length ?? 0;
  let count = 0;
  /** @type {PackSkill[]} */
  const skills = [];
  for (const folder of folders) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const own = entries.filter((e) => e.path.startsWith(prefix));
    const clash = caseCollision(own.map((e) => e.path.slice(prefix.length)));
    if (clash) {
      // Not read: on a case-insensitive disk the checkout already wrote one over the other.
      skills.push(refusedSkill(folder, source, `${clash} differ only in case — refused`));
      continue;
    }
    const skill = readSkill(dir, folder, own, source);
    for (const f of skill.files) total += f.bytes.length;
    count += skill.files.length;
    if (total > maxBytes)
      throw new SkillPackError(
        `the pack's skills exceed ${Math.round(maxBytes / 1024)} KB — refusing it (cap: ${maxBytes} bytes)`,
      );
    if (count > maxFiles)
      throw new SkillPackError(`the pack's skills hold more than ${maxFiles} files — refusing it`);
    skills.push(skill);
  }
  return { source, commit, dir, license, licenseFile, skills };
}

/**
 * The first two paths (or folders) that are the same name in a different case, as
 * `"A" and "a"`, or null. On macOS and Windows they would land in one file, or one folder.
 * @param {string[]} paths
 */
export function caseCollision(paths) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const p of paths) {
    const segs = p.split("/");
    for (let i = 1; i <= segs.length; i++) {
      const prefix = segs.slice(0, i).join("/");
      const prev = seen.get(prefix.toLowerCase());
      if (prev === undefined) seen.set(prefix.toLowerCase(), prefix);
      else if (prev !== prefix) return `${JSON.stringify(prev)} and ${JSON.stringify(prefix)}`;
    }
  }
  return null;
}

/** A skill refused before any of its files were read. @returns {PackSkill} */
const refusedSkill = (folder, source, problem) => ({
  name: folder === "." ? source.repo : folder.split("/").pop() || folder,
  path: folder,
  description: "",
  license: null,
  files: [],
  problems: [problem],
});

/** One skill folder: its files (refusing traversal, links and submodules) and frontmatter. */
function readSkill(dir, folder, entries, source) {
  const prefix = folder === "." ? "" : `${folder}/`;
  const name = folder === "." ? source.repo : folder.split("/").pop() || folder;
  /** @type {string[]} */
  const problems = [];
  /** @type {PackFile[]} */
  const files = [];
  for (const e of entries) {
    const rel = safeRelPath(e.path.slice(prefix.length));
    if (!rel) {
      problems.push(`${e.path}: the path leaves its skill folder — refused`);
      continue;
    }
    if (e.mode === "120000") {
      problems.push(`${rel}: a symbolic link — skills are installed as plain files only`);
      continue;
    }
    if (e.mode === "160000" || e.type !== "blob") {
      problems.push(`${rel}: a submodule or non-file entry — refused`);
      continue;
    }
    const bytes = readCommitted(dir, e);
    const binary = isBinary(bytes);
    // A text script keeps its exec bit; a binary never gets one.
    files.push({ path: rel, bytes, mode: !binary && e.mode === "100755" ? 0o755 : 0o644, binary });
  }
  const skillMd = files.find((f) => f.path === "SKILL.md");
  const { meta } = parseSkillFile(skillMd && !skillMd.binary ? skillMd.bytes.toString("utf8") : "");
  problems.push(...validateFrontmatter(meta, folder === "." ? null : name));
  return {
    // A valid skill's name is its folder's; a root skill is named by its frontmatter.
    name: folder === "." && NAME_RE.test(String(meta.name ?? "")) ? String(meta.name) : name,
    path: folder,
    description: String(meta.description ?? "").trim(),
    license: spdx(meta.license),
    files: files.sort((a, b) => cmp(a.path, b.path)),
    problems,
  };
}

/**
 * Agent Skills frontmatter rules. Returns the problems, empty when the skill is valid.
 * @param {Record<string, string>} meta @param {string|null} folder the folder name it must match
 */
export function validateFrontmatter(meta, folder) {
  const out = [];
  const name = String(meta?.name ?? "").trim();
  const description = String(meta?.description ?? "").trim();
  if (!name) out.push("SKILL.md frontmatter has no `name`");
  else if (!NAME_RE.test(name) || name.length > NAME_MAX)
    out.push(
      `name "${name.slice(0, 80)}" must be lowercase letters, digits and single hyphens, at most ${NAME_MAX} characters`,
    );
  else if (folder !== null && name !== folder)
    out.push(`name "${name}" does not match its folder "${folder}"`);
  if (!description) out.push("SKILL.md frontmatter has no `description`");
  else if (description.length > DESCRIPTION_MAX)
    out.push(`description is ${description.length} characters (at most ${DESCRIPTION_MAX})`);
  return out;
}

// ── licence ──────────────────────────────────────────────────────────────────────────────

const LICENSE_FILES = ["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"];
/** @type {[RegExp, string][]} */
const LICENSE_TEXTS = [
  [/Apache License\s+Version 2\.0/i, "Apache-2.0"],
  [/\bMIT License\b|Permission is hereby granted, free of charge/i, "MIT"],
  [/Mozilla Public License,?\s+(?:version|v\.?)\s*2\.0/i, "MPL-2.0"],
  [/GNU GENERAL PUBLIC LICENSE\s+Version 3/i, "GPL-3.0"],
  [/\bISC License\b/i, "ISC"],
  [/Redistribution and use in source and binary forms[\s\S]*Neither the name/i, "BSD-3-Clause"],
];
const SPDX_RE = /^[A-Za-z0-9.+-]{2,64}(?: (?:AND|OR|WITH) [A-Za-z0-9.+-]{2,64})*$/;
const spdx = (v) => (typeof v === "string" && SPDX_RE.test(v.trim()) ? v.trim() : null);

/** The repository's licence: plugin.json / package.json `license`, else the LICENSE text. */
function repoLicense(dir, entries) {
  const root = (name) => entries.find((e) => e.path === name && e.type === "blob");
  let declared = null;
  for (const manifest of ["plugin.json", "package.json"]) {
    const e = root(manifest);
    if (!e || declared) continue;
    try {
      declared = spdx(JSON.parse(readCommitted(dir, e).toString("utf8"))?.license);
    } catch {
      // an unreadable manifest names no licence; the LICENSE text below still can
    }
  }
  const file = LICENSE_FILES.map(root).find((e) => e && e.mode !== "120000");
  const licenseFile = file ? readCommitted(dir, file) : null;
  const text = licenseFile && !isBinary(licenseFile) ? licenseFile.toString("utf8") : "";
  const detected = LICENSE_TEXTS.find(([re]) => re.test(text))?.[1] ?? null;
  return { license: declared ?? detected ?? "NOASSERTION", licenseFile };
}

// ── scan ─────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{sev: string, msg: string, id?: string}} RawFinding
 * @typedef {RawFinding & {file: string, line?: number, digest?: string}} Finding
 * @typedef {{findings: Finding[], blocking: Finding[], acceptable: Finding[],
 *   warnings: Finding[]}} ScanResult
 */

/** Every line of `text` the same heuristic rule fires on by itself. */
function linesOf(text, finding) {
  if (!finding.id) return [];
  return text
    .split("\n")
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => heuristicScan(line).some((f) => f.id === finding.id));
}

/**
 * Scan every file a skill would install with the skill-gate: SKILL.md through the full gate
 * (`forge scan`: the heuristic plus any installed external scanner), every other text file
 * through its heuristic. A rule that fires on several lines is one finding per line. Each
 * finding carries the SHA-256 of what it matched — the line, else the whole file — so an
 * acceptance covers exactly the text a person read. A binary file cannot be read at all, so it
 * is a critical finding that only `--accept-risk <skill>:binary` clears.
 * @param {{files: PackFile[]}} skill
 * @param {{gate?: (path: string) => {findings: RawFinding[]}, dir?: string, path?: string}} [o]
 * @returns {ScanResult}
 */
export function scanSkill(skill, { gate = gateScan, dir, path } = {}) {
  /** @type {Finding[]} */
  const findings = [];
  for (const f of skill.files) {
    if (f.binary) {
      findings.push({
        file: f.path,
        sev: "critical",
        id: "binary",
        msg: "binary file — the scan cannot read it",
        digest: sha256(f.bytes),
      });
      continue;
    }
    const text = f.bytes.toString("utf8");
    const abs = dir && path !== undefined ? join(dir, path, f.path) : null;
    const raw =
      f.path === "SKILL.md" && abs && existsSync(abs) ? gate(abs).findings : heuristicScan(text);
    for (const x of raw) {
      const hits = linesOf(text, x);
      if (!hits.length) findings.push({ file: f.path, ...x, digest: sha256(text) });
      for (const { line, n } of hits)
        findings.push({ file: f.path, line: n, ...x, digest: sha256(line) });
    }
  }
  const critical = findings.filter((f) => f.sev === "critical");
  return {
    findings,
    blocking: critical.filter((f) => !acceptable(f)),
    acceptable: critical.filter(acceptable),
    warnings: findings.filter((f) => f.sev !== "critical"),
  };
}

/** An acceptance is of one rule on one exact text in one file — never of the file or the rule. */
const findingKey = (f) => `${f.file}\0${f.id ?? f.msg}\0${f.digest ?? ""}`;
/** The --accept-risk value that accepts this finding of `name`. */
const acceptToken = (name, f) => `${name}${ACCEPTABLE[f.id ?? ""] ?? ""}`;

// ── lock ─────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{source: {host: string, repo: string, url: string, ref: string, commit: string,
 *   path: string, pack?: string}, license: string, hosts: string[], dirs: string[],
 *   files: Record<string, string>, acceptedRisk: Finding[], warnings: Finding[],
 *   installedAt: string}} LockEntry
 * @typedef {{lockfileVersion: 1, skills: Record<string, LockEntry>}} Lock
 */

/** @param {string} root @returns {Lock} */
export function readLock(root) {
  const path = join(root, LOCK_REL);
  if (!existsSync(path)) return { lockfileVersion: 1, skills: {} };
  let lock;
  try {
    lock = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new SkillPackError(`${LOCK_REL} is not valid JSON — fix or delete it`);
  }
  if (!lock || typeof lock !== "object" || typeof lock.skills !== "object" || !lock.skills)
    throw new SkillPackError(`${LOCK_REL} has no "skills" object — fix or delete it`);
  for (const [name, entry] of Object.entries(lock.skills)) {
    const why = lockProblem(name, entry);
    if (why)
      throw new SkillPackError(
        `${LOCK_REL}: "${name}" ${why} — review the lock (an edit may point it elsewhere)`,
      );
  }
  return lock;
}

/** The folders a skill may own: `<a host's skills folder>/<name>`, nothing else. */
const ownedDirs = (name) => new Set(Object.values(SKILL_HOSTS).map((h) => `${h.dir}/${name}`));

/**
 * Why a lock entry cannot be trusted, or null. The lock is committed, so an edit could point
 * `remove` or `update` at any folder, or `update` at another host: every field that steers a
 * write or a fetch is checked here, on every read.
 * @param {string} name @param {any} e
 */
function lockProblem(name, e) {
  if (!NAME_RE.test(name) || name.length > NAME_MAX) return "is not a valid skill name";
  if (!e || typeof e !== "object" || !e.source || typeof e.source !== "object")
    return "has no source";
  const { host, repo, ref, commit } = e.source;
  if (typeof host !== "string" || !HOST_RE.test(host)) return "names no valid host";
  const [owner, repoName, ...rest] = String(repo ?? "").split("/");
  if (rest.length || !OWNER_RE.test(owner ?? "") || !REPO_RE.test(repoName ?? ""))
    return "names no valid repository";
  if (!isSha(commit)) return "has no 40-character commit";
  if (!isSha(ref) && !REF_RE.test(String(ref ?? ""))) return "has no valid ref";
  const owned = ownedDirs(name);
  if (!Array.isArray(e.dirs) || !e.dirs.every((d) => owned.has(d)))
    return `lists a folder that is not ${[...owned].join(" or ")}`;
  if (!Array.isArray(e.hosts) || !e.hosts.every((h) => h in SKILL_HOSTS))
    return "lists an unknown host";
  const files = e.files && typeof e.files === "object" ? Object.entries(e.files) : null;
  if (!files?.every(([p, h]) => safeRelPath(p) && /^[0-9a-f]{64}$/.test(String(h))))
    return "has a file path or digest that is not valid";
  if (!Array.isArray(e.acceptedRisk ?? [])) return "has an invalid acceptedRisk";
  return null;
}

/** Atomic write, skills and files sorted, so the diff a reviewer reads is stable. */
export function writeLock(root, lock) {
  const path = join(root, LOCK_REL);
  mkdirSync(dirname(path), { recursive: true });
  const skills = {};
  for (const [name, e] of Object.entries(lock.skills).sort(([a], [b]) => cmp(a, b)))
    skills[name] = { ...e, files: sortObject(e.files) };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ lockfileVersion: 1, skills }, null, 2)}\n`);
  renameSync(tmp, path);
  return LOCK_REL;
}

// ── install ──────────────────────────────────────────────────────────────────────────────

/** SOURCE.md: where the skill came from. No timestamp, so it changes only with the source. */
function sourceNote(source, commit, path, license) {
  const web = `https://${source.host}/${source.slug}`;
  return [
    "# Source",
    "",
    `Installed by \`${BRAND.cli} skills\` from a pinned commit. \`${BRAND.cli} skills list\` reports`,
    `an edit here as drift; \`${BRAND.cli} skills update\` replaces these files.`,
    "",
    `- Repository: ${web}`,
    `- Commit: ${commit}`,
    `- Path: ${path === "." ? "(repository root)" : path}`,
    `- Licence: ${license}${license === "NOASSERTION" ? " (none declared; check the repository)" : " (see LICENSE)"}`,
    "",
  ].join("\n");
}

/**
 * The files a skill installs: its own, plus the repository's LICENSE and a SOURCE.md when the
 * folder holds none of its own.
 * @param {Pack} pack @param {PackSkill} skill
 * @returns {PackFile[]}
 */
export function installFiles(pack, skill) {
  const files = [...skill.files];
  const has = (n) => files.some((f) => f.path.toLowerCase() === n.toLowerCase());
  const license = skill.license ?? pack.license;
  if (pack.licenseFile && !LICENSE_FILES.some(has))
    files.push({ path: "LICENSE", bytes: pack.licenseFile, mode: 0o644, binary: false });
  if (!has("SOURCE.md"))
    files.push({
      path: "SOURCE.md",
      bytes: Buffer.from(sourceNote(pack.source, pack.commit, skill.path, license)),
      mode: 0o644,
      binary: false,
    });
  return files.sort((a, b) => cmp(a.path, b.path));
}

const digests = (files) => Object.fromEntries(files.map((f) => [f.path, sha256(f.bytes)]));

/**
 * Write one skill folder: staged beside the target, then renamed into place, so a failure
 * leaves the old folder (or none). Files are copied, never linked.
 * @param {string} root @param {string} rel e.g. `.claude/skills/<name>` @param {PackFile[]} files
 */
function writeFolder(root, rel, files) {
  assertInsideRoot(root, dirname(rel));
  const target = join(root, rel);
  const base = dirname(target);
  mkdirSync(base, { recursive: true });
  const tag = randomBytes(4).toString("hex");
  const stage = join(base, `.${rel.split("/").pop()}.${BRAND.cli}-${tag}`);
  try {
    for (const f of files) {
      const abs = join(stage, ...f.path.split("/"));
      if (!insideDir(stage, abs)) throw new SkillPackError(`${f.path} leaves the skill folder`);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, f.bytes, { mode: f.mode });
      chmodSync(abs, f.mode);
    }
    if (existsSync(target)) {
      const old = `${stage}-old`;
      renameSync(target, old);
      renameSync(stage, target);
      rmSync(old, { recursive: true, force: true });
    } else renameSync(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Every file under a folder, without following links (a link counts as a changed file). */
function walk(dir) {
  /** @type {Map<string, string|null>} */
  const out = new Map();
  const go = (d, prefix) => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isDirectory()) go(abs, rel);
      else out.set(rel, st.isFile() ? sha256(readFileSync(abs)) : null);
    }
  };
  go(dir, "");
  return out;
}

/** True when a folder holds an empty directory at any depth (walk() lists files only). */
function hasEmptyDir(dir) {
  const all = readdirSync(dir, { recursive: true, withFileTypes: true });
  if (!all.length) return true;
  return all.some((e) => e.isDirectory() && !readdirSync(join(e.parentPath, e.name)).length);
}

/**
 * How one installed copy compares with the lock: files `modified`, `removed` (in the lock,
 * gone from disk) and `added` (on disk, not in the lock), or the whole folder `missing`.
 * @param {string} root @param {LockEntry} entry @param {string} dir
 */
export function folderDrift(root, entry, dir) {
  const abs = join(root, dir);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return { dir, status: "missing", modified: [], removed: [], added: [] };
  }
  if (!st.isDirectory())
    return { dir, status: "drift", modified: [], removed: Object.keys(entry.files), added: ["."] };
  const disk = walk(abs);
  const modified = [];
  const removed = [];
  for (const [path, hash] of Object.entries(entry.files)) {
    if (!disk.has(path)) removed.push(path);
    else if (disk.get(path) !== hash) modified.push(path);
  }
  const added = [...disk.keys()].filter((p) => !(p in entry.files));
  const clean = !modified.length && !removed.length && !added.length;
  return { dir, status: clean ? "ok" : "drift", modified, removed, added };
}

/**
 * Decide one skill against its scan: installed when nothing blocks and every acceptable
 * finding (a piped remote script, a binary) was accepted now with the --accept-risk value it
 * needs, or before for the same file, rule and matched text.
 * @param {string} name @param {ScanResult} scan @param {string[]} accept @param {Finding[]} [prior]
 */
function verdictFor(name, scan, accept, prior = []) {
  if (scan.blocking.length) return { ok: false, why: "blocked" };
  const before = new Set(prior.map(findingKey));
  const open = scan.acceptable.filter(
    (f) => !accept.includes(acceptToken(name, f)) && !before.has(findingKey(f)),
  );
  if (!open.length) return { ok: true, accepted: scan.acceptable };
  return {
    ok: false,
    why: "needs-acceptance",
    accept: [...new Set(open.map((f) => acceptToken(name, f)))],
  };
}

/**
 * @typedef {{name: string, status: "installed"|"ready"|"unchanged"|"blocked"|
 *   "needs-acceptance"|"invalid"|"conflict"|"skipped", reason?: string, findings: Finding[],
 *   files?: number, dirs?: string[], accept?: string[],
 *   diff?: {added: string[], removed: string[], changed: string[]}}} SkillResult
 */

/**
 * `forge skills add`: fetch a pinned pack, scan it, install its skills for every wired host.
 * @param {string} root
 * @param {string} spec
 * @param {{skills?: string[], hosts?: string[], acceptRisk?: string[], allowHosts?: string[],
 *   urlFor?: (s: Source) => string, gate?: (p: string) => {findings: RawFinding[]},
 *   now?: () => Date, timeoutMs?: number, maxBytes?: number, maxFiles?: number}} [o]
 */
export function addSkills(root, spec, o = {}) {
  const source = parseSource(spec, { allowHosts: o.allowHosts });
  const { hosts, from } = resolveHosts(root, o.hosts);
  if (!hosts.length)
    throw new SkillPackError(
      `no agent is wired here — run \`${BRAND.cli} init\`, or name one with --host (${Object.keys(SKILL_HOSTS).join(", ")})`,
    );
  const lock = readLock(root);
  const pack = fetchPack(source, o);
  try {
    if (!pack.skills.length)
      throw new SkillPackError(
        `no skills in ${source.slug}@${pack.commit.slice(0, 12)}: looked for skills/<name>/SKILL.md, <name>/SKILL.md and SKILL.md`,
      );
    const wanted = o.skills?.length ? o.skills : pack.skills.map((s) => s.name);
    const unknown = wanted.filter((n) => !pack.skills.some((s) => s.name === n));
    if (unknown.length)
      throw new SkillPackError(
        `no skill named ${unknown.join(", ")} in ${source.slug}@${pack.commit.slice(0, 12)} (it has: ${pack.skills.map((s) => s.name).join(", ") || "none"})`,
      );
    const dirs = hostDirs(root, hosts);
    for (const d of dirs) assertInsideRoot(root, d.dir);
    // The lock is committed after each installed skill, so a run stopped part-way keeps what it
    // finished; the folder a stop cut short is adopted on retry (see addOne).
    const results = pack.skills
      .filter((s) => wanted.includes(s.name))
      .map((skill) => {
        const r = addOne(root, lock, pack, skill, dirs, o);
        if (r.status === "installed") writeLock(root, lock);
        return r;
      });
    return report(pack, results, { hosts, from, dirs });
  } finally {
    pack.cleanup();
  }
}

/** Install one skill of a fetched pack (or say why not), updating `lock` in place. */
function addOne(root, lock, pack, skill, dirs, o) {
  const files = installFiles(pack, skill);
  const scan = scanSkill({ files }, { gate: o.gate, dir: pack.dir, path: skill.path });
  /** @type {SkillResult} */
  const base = { name: skill.name, status: "skipped", findings: scan.findings };
  if (skill.problems.length)
    return { ...base, status: "invalid", reason: skill.problems.join("; ") };
  const prior = lock.skills[skill.name];
  const { host, slug } = pack.source;
  if (prior && (prior.source.host !== host || prior.source.repo !== slug))
    return {
      ...base,
      status: "conflict",
      reason: `already installed from ${prior.source.repo} — \`${BRAND.cli} skills remove ${skill.name}\` first`,
    };
  if (prior && prior.source.commit !== pack.commit)
    return {
      ...base,
      status: "conflict",
      reason: `installed at ${prior.source.commit.slice(0, 12)} — use \`${BRAND.cli} skills update ${skill.name} --to ${pack.commit}\``,
    };
  const targets = dirs.map((d) => `${d.dir}/${skill.name}`);
  // A folder the lock does not know is adopted only when it is byte-identical to this install
  // (every file digest, no extra file): the leftover of an interrupted run. Anything else is
  // a person's folder and is left alone.
  const want = digests(files);
  const isLeftover = (t) =>
    folderDrift(root, /** @type {LockEntry} */ (/** @type {unknown} */ ({ files: want })), t)
      .status === "ok" &&
    !lstatSync(join(root, t)).isSymbolicLink() &&
    !hasEmptyDir(join(root, t));
  const unknown = targets.filter((t) => existsSync(join(root, t)) && !prior?.dirs.includes(t));
  const adopted = unknown.filter(isLeftover);
  const foreign = unknown.filter((t) => !adopted.includes(t));
  if (foreign.length)
    return {
      ...base,
      status: "conflict",
      reason: `${foreign.join(", ")} exists and was not installed by \`${BRAND.cli} skills\` — left alone`,
    };
  if (prior) {
    const drifted = prior.dirs
      .map((d) => folderDrift(root, prior, d))
      .filter((d) => d.status === "drift");
    if (drifted.length)
      return {
        ...base,
        status: "conflict",
        reason: `local changes in ${drifted.map((d) => d.dir).join(", ")} — \`${BRAND.cli} skills list\` shows them`,
      };
  }
  const fresh = targets.filter((t) => !prior?.dirs.includes(t));
  if (prior && !fresh.length) return { ...base, status: "unchanged", dirs: prior.dirs };
  const v = verdictFor(skill.name, scan, o.acceptRisk ?? [], prior?.acceptedRisk);
  if (!v.ok) return { ...base, status: v.why, ...(v.accept ? { accept: v.accept } : {}) };
  for (const t of fresh) if (!adopted.includes(t)) writeFolder(root, t, files);
  const allDirs = [...new Set([...(prior?.dirs ?? []), ...targets])];
  const allHosts = inHostOrder([...(prior?.hosts ?? []), ...dirs.flatMap((d) => d.hosts)]);
  lock.skills[skill.name] = lockEntry(pack, skill, files, {
    hosts: allHosts,
    dirs: allDirs,
    scan,
    accepted: v.accepted,
    now: o.now,
  });
  return { ...base, status: "installed", files: files.length, dirs: fresh };
}

/** @returns {LockEntry} */
function lockEntry(pack, skill, files, { hosts, dirs, scan, accepted, now }) {
  const { source } = pack;
  return {
    source: {
      host: source.host,
      repo: source.slug,
      url: `https://${source.host}/${source.slug}`,
      ref: source.ref,
      commit: pack.commit,
      path: skill.path,
      ...(source.pack ? { pack: source.pack } : {}),
    },
    license: skill.license ?? pack.license,
    hosts,
    dirs: dirs.sort(cmp),
    files: digests(files),
    acceptedRisk: accepted.map(({ file, line, id, msg, digest }) => ({
      file,
      line,
      id,
      msg,
      digest,
    })),
    warnings: scan.warnings.map(({ file, line, sev, msg }) => ({ file, line, sev, msg })),
    installedAt: (now ? now() : new Date()).toISOString(),
  };
}

/** The report every subcommand prints (and --json emits). */
function report(pack, results, extra = {}) {
  return {
    source: pack.source.slug,
    url: `https://${pack.source.host}/${pack.source.slug}`,
    ref: pack.source.ref,
    commit: pack.commit,
    license: pack.license,
    ...extra,
    skills: results,
    lock: LOCK_REL,
  };
}

/**
 * `forge skills list`: every installed skill from the lock, each copy checked against its
 * digests. No network.
 * @param {string} root
 */
export function listSkills(root) {
  const lock = readLock(root);
  const skills = Object.entries(lock.skills).map(([name, entry]) => {
    const copies = entry.dirs.map((d) => folderDrift(root, entry, d));
    const status = copies.some((c) => c.status !== "ok")
      ? copies.some((c) => c.status === "drift")
        ? "drift"
        : "missing"
      : "ok";
    return {
      name,
      status,
      source: entry.source,
      license: entry.license,
      hosts: entry.hosts,
      copies,
    };
  });
  return { lock: LOCK_REL, skills, drift: skills.some((s) => s.status !== "ok") };
}

/** Which files differ between the lock's digests and a new file set. */
function fileDiff(before, files) {
  const after = digests(files);
  return {
    added: Object.keys(after).filter((p) => !(p in before)),
    removed: Object.keys(before).filter((p) => !(p in after)),
    changed: Object.keys(after).filter((p) => p in before && before[p] !== after[p]),
  };
}

/**
 * What `forge skills update` does without `--yes`: "show" (nothing to apply, or a dry run),
 * "apply", "ask" (an interactive terminal is asked) or "hold" (nothing is written, exit 1).
 * @param {{ready: number, yes?: boolean, dryRun?: boolean, tty?: boolean}} o
 * @returns {"show"|"apply"|"ask"|"hold"}
 */
export function updateAction({ ready, yes = false, dryRun = false, tty = false }) {
  if (!ready || dryRun) return "show";
  if (yes) return "apply";
  return tty ? "ask" : "hold";
}

/**
 * `forge skills update [<name>|<pack>] [--to <ref>]`, first half: re-fetch at the new pin and
 * work out, per skill, the files that would change and the new scan — writing nothing. A skill
 * that would be installed is `ready`; `apply()` installs every ready skill (re-checking for
 * local changes first) and writes the lock. `cleanup()` removes the fetched packs.
 * @param {string} root
 * @param {string|undefined} target
 * @param {Parameters<typeof addSkills>[2] & {to?: string}} [o]
 */
export function planUpdate(root, target, o = {}) {
  const lock = readLock(root);
  const names = Object.keys(lock.skills).filter((n) => {
    const e = lock.skills[n];
    return !target || n === target || e.source.pack === target;
  });
  if (target && !names.length)
    throw new SkillPackError(`nothing installed by \`${BRAND.cli} skills\` is named ${target}`);
  if (o.to && !isSha(o.to) && (/^[0-9a-f]{7,40}$/i.test(o.to) || !REF_RE.test(o.to)))
    throw new SkillPackError(
      `--to "${o.to}" is not a 40-character commit SHA (lowercase hex) or a branch/tag name`,
    );
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const n of names) {
    const s = lock.skills[n].source;
    const key = `${s.host}/${s.repo}`;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  /** @type {Pack[]} */
  const fetched = [];
  /** @type {Map<SkillResult, {pack: Pack, skill: PackSkill, files: PackFile[], scan: ScanResult, accepted: Finding[]}>} */
  const pending = new Map();
  const cleanup = () => {
    for (const p of fetched) p.cleanup();
  };
  const packs = [];
  try {
    for (const [key, members] of groups) packs.push(planGroup(root, lock, key, members, o));
  } catch (e) {
    cleanup();
    throw e;
  }
  const summary = { lock: LOCK_REL, applied: false, packs };
  const ready = packs.flatMap((p) => p.skills).filter((r) => r.status === "ready").length;
  /** Install every ready skill, then write the lock. */
  const apply = () => {
    for (const [r, w] of pending) {
      const entry = lock.skills[r.name];
      const drifted = entry.dirs
        .map((d) => folderDrift(root, entry, d))
        .filter((d) => d.status === "drift");
      if (drifted.length) {
        Object.assign(r, {
          status: "conflict",
          reason: `local changes in ${drifted.map((d) => d.dir).join(", ")} appeared before the update — restore or remove them first`,
        });
        continue;
      }
      for (const d of entry.dirs) writeFolder(root, d, w.files);
      lock.skills[r.name] = lockEntry(w.pack, w.skill, w.files, {
        hosts: entry.hosts,
        dirs: entry.dirs,
        scan: w.scan,
        accepted: w.accepted,
        now: o.now,
      });
      Object.assign(r, { status: "installed", files: w.files.length, dirs: entry.dirs });
    }
    if ([...pending.keys()].some((r) => r.status === "installed")) writeLock(root, lock);
    summary.applied = true;
    return summary;
  };
  return { report: summary, ready, apply, cleanup };

  /** One source's skills: fetched once, each one planned against it. */
  function planGroup(root, lock, key, members, o) {
    const first = lock.skills[members[0]];
    const ref = nextRef(first, o.to);
    const [, owner, repo] = key.split("/");
    if (!ref)
      return {
        source: `${owner}/${repo}`,
        skills: members.map((name) => ({
          name,
          status: "skipped",
          findings: [],
          reason: `pinned to ${first.source.commit.slice(0, 12)} — pass --to <commit|branch> to move it`,
        })),
      };
    // Rebuilt through parseSource, so a lock entry is held to the same rules as a typed
    // source: a host other than github.com still needs --allow-host.
    const alias = first.source.pack in PACKS ? first.source.pack : null;
    const spec = alias ? `${alias}@${ref}` : `${key}@${ref}`;
    const pack = fetchPack(parseSource(spec, { allowHosts: o.allowHosts }), o);
    fetched.push(pack);
    const results = members.map((name) => planOne(root, lock, pack, name, o));
    const fresh = pack.skills.map((s) => s.name).filter((n) => !(n in lock.skills));
    return report(pack, results, { newUpstream: fresh });
  }

  /** One installed skill against the fetched pack: what would change, and may it. */
  function planOne(root, lock, pack, name, o) {
    const entry = lock.skills[name];
    const skill = pack.skills.find((s) => s.name === name);
    /** @type {SkillResult} */
    const base = { name, status: "skipped", findings: [] };
    if (!skill)
      return {
        ...base,
        reason: `no longer in ${pack.source.slug}@${pack.commit.slice(0, 12)} — kept; \`${BRAND.cli} skills remove ${name}\` drops it`,
      };
    const files = installFiles(pack, skill);
    const diff = fileDiff(entry.files, files);
    const scan = scanSkill({ files }, { gate: o.gate, dir: pack.dir, path: skill.path });
    const withScan = { ...base, findings: scan.findings, diff };
    if (skill.problems.length)
      return { ...withScan, status: "invalid", reason: skill.problems.join("; ") };
    const drifted = entry.dirs
      .map((d) => folderDrift(root, entry, d))
      .filter((d) => d.status === "drift");
    if (drifted.length)
      return {
        ...withScan,
        status: "conflict",
        reason: `local changes in ${drifted.map((d) => d.dir).join(", ")} — restore or remove them first`,
      };
    const same = !diff.added.length && !diff.removed.length && !diff.changed.length;
    if (same && entry.source.commit === pack.commit) return { ...withScan, status: "unchanged" };
    const v = verdictFor(name, scan, o.acceptRisk ?? [], entry.acceptedRisk);
    if (!v.ok) return { ...withScan, status: v.why, ...(v.accept ? { accept: v.accept } : {}) };
    /** @type {SkillResult} */
    const r = { ...withScan, status: "ready" };
    pending.set(r, { pack, skill, files, scan, accepted: v.accepted });
    return r;
  }
}

/**
 * `forge skills update`: plan, then apply only with `yes` (a dry run never applies). Without
 * `yes` the report is the plan — every ready skill still `ready`, nothing written.
 * @param {string} root
 * @param {string|undefined} target
 * @param {Parameters<typeof planUpdate>[2] & {yes?: boolean, dryRun?: boolean}} [o]
 */
export function updateSkills(root, target, o = {}) {
  const plan = planUpdate(root, target, o);
  try {
    const action = updateAction({ ready: plan.ready, yes: o.yes, dryRun: o.dryRun });
    return action === "apply" ? plan.apply() : plan.report;
  } finally {
    plan.cleanup();
  }
}

/** The new ref for a group: --to, the curated pin, or the branch it was added from. */
function nextRef(entry, to) {
  if (to) return to;
  const pack = entry.source.pack && PACKS[/** @type {keyof typeof PACKS} */ (entry.source.pack)];
  if (pack) return pack.commit;
  return isSha(entry.source.ref) ? null : entry.source.ref;
}

/**
 * `forge skills remove <name>`: delete the folders the lock says this command installed, and
 * the lock entry. A folder with local changes is kept unless `force`; a skill not in the lock
 * (one a person wrote) is never touched.
 * @param {string} root @param {string} name @param {{force?: boolean}} [o]
 */
export function removeSkill(root, name, { force = false } = {}) {
  const lock = readLock(root);
  const entry = lock.skills[name];
  if (!entry)
    throw new SkillPackError(
      `${name} is not in ${LOCK_REL}: \`${BRAND.cli} skills\` did not install it, so it is left alone`,
    );
  const copies = entry.dirs.map((d) => folderDrift(root, entry, d));
  const drifted = copies.filter((c) => c.status === "drift");
  if (drifted.length && !force)
    throw new SkillPackError(
      `local changes in ${drifted.map((d) => `${d.dir} (${[...d.modified, ...d.added].join(", ") || "changed"})`).join("; ")} — pass --force to remove them anyway`,
    );
  const removed = [];
  for (const c of copies) {
    if (c.status === "missing") continue;
    const rel = safeRelPath(c.dir);
    if (!rel) throw new SkillPackError(`${c.dir} in ${LOCK_REL} is not a project path`);
    assertInsideRoot(root, rel);
    const abs = join(root, rel);
    if (!lstatSync(abs).isDirectory()) throw new SkillPackError(`${rel} is not a folder`);
    rmSync(abs, { recursive: true, force: true });
    removed.push(rel);
  }
  delete lock.skills[name];
  writeLock(root, lock);
  return { name, removed, lock: LOCK_REL };
}
