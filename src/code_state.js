// The code-state fingerprint a verify stamp, a session trail's e2e run and the Stop gate are
// bound to, with the git wrappers it reads through. On its own so a caller that only needs
// the fingerprint (the session trail in src/session.js, which the capture hook runs on every
// tool call) does not load the verifier and the atlas, substrate and test integrity it
// imports. Moved from src/verify.js, which re-exports every name it exported before.
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { readForgeConfig } from "./repo_config.js";
import { matchesWorkspaceGlob } from "./stack.js";

// git output can be large (a lockfile regen, a generated asset): the 1 MiB execFileSync
// default turned an over-size diff into "" — for computeCodeState that made every state
// with a big pending change hash identically, so a stale PASS survived later edits.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
/** @param {string[]} args @param {string} cwd — THROWS on any git error / overflow. */
// A repository's `core.fsmonitor` is a COMMAND git runs: reading a nested repository's state
// must never execute that repository's configuration (review N05 round 2), so every read here
// turns it off. stderr is never echoed (an unborn HEAD is a state, not an error to print).
const GIT_SAFE = ["-c", "core.fsmonitor=false"];

// The supervised verifier pins a system Git and a child-only PATH for the entire
// authenticated receipt check, including recursive submodule fingerprints.
const verificationGit = new AsyncLocalStorage();
export function withVerificationGit(binary, path, verify) {
  return verificationGit.run({ binary, env: { ...process.env, PATH: path } }, verify);
}

function gitStrict(args, cwd) {
  return execFileSync(verificationGit.getStore()?.binary ?? "git", [...GIT_SAFE, ...args], {
    env: verificationGit.getStore()?.env,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function git(args, cwd) {
  try {
    return execFileSync(verificationGit.getStore()?.binary ?? "git", [...GIT_SAFE, ...args], {
      env: verificationGit.getStore()?.env,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
    });
  } catch (err) {
    if (process.env.FORGE_DEBUG === "1")
      process.stderr.write(`forge verify git: ${err?.message ?? err}\n`);
    return "";
  }
}

// src/verify.js runs its own diffs through the same wrapper, so the git a supervised run
// pins with withVerificationGit covers those reads too.
export { git };

/** The fingerprint scheme. v2 (review F01): a canonical, length-delimited MANIFEST — the v1
 *  hash concatenated untracked files' bytes with no path and no boundary, so renaming an
 *  untracked file, or moving bytes from one file to the next, kept the same hash. v3 (review
 *  N05): nested repositories and submodules are bound by their own code state, and declared
 *  `verify.external` paths are part of the hashed policy. */
export const CODE_STATE_SCHEME = "manifest-v3";

/**
 * The per-repo `verify` settings from `.forge/forge.config.json` (`verify` key), validated:
 *   - `workspaces`: "auto" (default — every nested package that declares a suite runs, unless
 *     the root script is a recursive workspace run) or "root" (an explicit declaration that the
 *     root test command covers every nested package).
 *   - `exclude`: package paths (workspace-glob syntax) that are not required suites.
 *   - `generated`: git glob pathspecs for outputs a test run may legitimately write (coverage
 *     reports, build output that is not gitignored). They are excluded from the code-state
 *     fingerprint EVERYWHERE, so they can never invalidate — or be vouched for by — a stamp.
 *   - `external`: paths deliberately OUTSIDE the verified code (a vendored checkout, a nested
 *     repository you do not own). Excluded from the fingerprint like `generated`, but recorded
 *     in every verifier event as a declared boundary (review N05): code the fingerprint cannot
 *     bind otherwise makes a PASS INCOMPLETE.
 * Malformed values are dropped, never trusted.
 * @param {string} root
 * @returns {{workspaces: "auto"|"root", exclude: string[], generated: string[], external: string[], duplicates?: boolean}}
 */
export function verifyConfig(root) {
  let raw = {};
  try {
    raw = readForgeConfig(root)?.verify ?? {};
  } catch {}
  const strings = (v) =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : [];
  return {
    workspaces: raw?.workspaces === "root" ? "root" : "auto",
    exclude: strings(raw?.exclude),
    generated: strings(raw?.generated),
    external: strings(raw?.external),
    ...(raw?.duplicates === true ? { duplicates: true } : {}),
  };
}

// Interpreter/tool caches that are never source, whatever a repo's .gitignore says: running a
// suite writes them (pytest's __pycache__, .pytest_cache), and counting them as code changes
// would make every Python verify "mutated during the run". Always excluded, stated as policy.
export const BUILTIN_GENERATED = [
  "**/__pycache__/**",
  "**/*.pyc",
  "**/.pytest_cache/**",
  "**/.mypy_cache/**",
  "**/.ruff_cache/**",
];

// Canonical diff flags: binary-safe, no external drivers/textconv (repo attributes must not be
// able to hide a change), fixed prefixes and no rename detection (user config must not change
// the bytes that are hashed).
const DIFF_FLAGS = [
  "--binary",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

/** How deep nested repositories are followed (a repo inside a repo inside a repo…). */
const NESTED_DEPTH = 3;

/**
 * A nested repository's own code state, as a manifest record (review N05). Git lists an
 * untracked embedded repository as one `dir/` entry and a submodule as one gitlink, so its
 * FILES never reach the outer fingerprint: a test could rewrite code it imports from there and
 * the stamp would still match. It is bound by its own HEAD, diffs and untracked manifest,
 * recursively. What cannot be bound (no repository there, too deep, unreadable) is `unbound`.
 * @param {string} cwd @param {string} rel @param {string} type @param {number} depth
 * @returns {{record: any[], unbound?: string[]}}
 */
function nestedRecord(cwd, rel, type, depth, config) {
  const dir = rel.replace(/\/+$/, "");
  const abs = join(cwd, dir);
  // An uninitialized submodule is an empty directory: there is no code there to bind. A
  // registered one whose directory is GONE is not bound either (review N05 round 2).
  if (!existsSync(abs)) return { record: [type, rel, "missing"], unbound: [`${dir}/`] };
  let empty = false;
  try {
    empty = readdirSync(abs).length === 0;
  } catch {}
  if (empty) return { record: [type, rel, "empty"] };
  if (depth >= NESTED_DEPTH || !existsSync(join(abs, ".git")))
    return { record: [type, rel, null], unbound: [`${dir}/`] };
  // The OUTER repository's declarations govern (rebased to the nested root): a nested repo's
  // own forge config cannot exclude its files from the outer proof (review N05 round 2).
  const inner = computeCodeState(abs, { depth: depth + 1, config: rebaseConfig(config, dir) });
  if (typeof inner.dirtyHash !== "string")
    return { record: [type, rel, null], unbound: [`${dir}/`] };
  return {
    record: [type, rel, inner.scheme, inner.head ?? "", inner.dirtyHash],
    ...(inner.unbound ? { unbound: inner.unbound.map((u) => `${dir}/${u}`) } : {}),
  };
}

/**
 * One manifest record for an untracked path — `[type, path, …]` as canonical JSON, so every
 * field is unambiguously delimited. Symlinks are recorded by TARGET (never followed); a nested
 * repository (`sub/`) by its own code state (nestedRecord); a regular file by exec bit, size
 * and content sha256; anything else (a socket, a FIFO) by path only, reported in `unbound`.
 * Throws when a file cannot be read — the caller turns that into an unbindable state instead
 * of hashing around the gap.
 * @param {string} cwd @param {string} rel @param {number} depth
 * @returns {{record: any[], unbound?: string[]}}
 */
function manifestRecord(cwd, rel, depth, config) {
  const abs = join(cwd, rel);
  if (rel.endsWith("/")) return nestedRecord(cwd, rel, "repo", depth, config);
  const st = lstatSync(abs);
  if (st.isSymbolicLink()) return { record: ["symlink", rel, readlinkSync(abs)] };
  if (!st.isFile()) return { record: ["other", rel], unbound: [rel] };
  // git tracks only the executable bit; on Windows it is not meaningful at all.
  const mode = platform() === "win32" ? "-" : st.mode & 0o111 ? "755" : "644";
  const digest = createHash("sha256").update(readFileSync(abs)).digest("hex");
  return { record: ["file", rel, mode, st.size, digest] };
}

/**
 * Every submodule path — each a working tree of another repository: the index's gitlinks
 * (mode 160000 — a repo committed with `git add inner` has one and no `.gitmodules` entry) and
 * the paths `.gitmodules` declares, read by git's own config parser (quoted values, inline
 * comments, any key case: review N05 round 2 — a hand-rolled reader skipped
 * `path = vendor/lib ; pinned` and left the submodule unbound).
 * @param {string} cwd
 */
function submodulePaths(cwd) {
  const out = new Set();
  for (const entry of gitStrict(["ls-files", "-s", "-z"], cwd).split("\0")) {
    const m = /^160000 [0-9a-f]+ \d\t(.+)$/.exec(entry);
    if (m) out.add(m[1]);
  }
  if (existsSync(join(cwd, ".gitmodules")))
    for (const entry of git(
      ["config", "-f", ".gitmodules", "-z", "--get-regexp", "^submodule\\..*\\.path$"],
      cwd,
    ).split("\0")) {
      const nl = entry.indexOf("\n");
      const path = nl < 0 ? "" : entry.slice(nl + 1).replace(/\/+$/, "");
      if (path) out.add(path);
    }
  return [...out].sort();
}

/** The outer repository's verify declarations, as they apply INSIDE the nested repository at
 *  `dir`: patterns under `dir/` rebased, `**`-anchored ones kept, the rest dropped. */
function rebaseConfig(config, dir) {
  if (!config) return undefined;
  const rebase = (list) =>
    list.flatMap((g) =>
      g.startsWith(`${dir}/`) ? [g.slice(dir.length + 1)] : g.startsWith("**/") ? [g] : [],
    );
  return {
    ...config,
    generated: rebase(config.generated),
    external: rebase(config.external),
  };
}

/**
 * A fingerprint of the exact code state: HEAD plus the FULL working-tree change relative to
 * it — the unstaged diff, the staged diff, and a canonical manifest of every untracked
 * (non-ignored) path. Two states with the same `dirtyHash` have the same HEAD and
 * byte-identical pending changes, file NAMES and boundaries included, so a `verify` stamp can
 * be BOUND to the code state it validated (HI-02): at Stop the gate recomputes this and only
 * trusts the PASS when the hash still matches.
 *
 * Policy (review F01), stated so nothing is implicit:
 *   - tracked changes: `git diff` with canonical flags (paths, contents and mode changes);
 *   - untracked files: path + exec bit + size + sha256 — a rename, a repartition of bytes
 *     between files, an added EMPTY file, or a mode change all change the hash;
 *   - untracked symlinks: bound by their target string, never followed;
 *   - nested repositories — an untracked embedded repo, or a submodule's working tree — are
 *     bound by THEIR OWN code state (HEAD, diffs, untracked manifest), recursively to depth
 *     NESTED_DEPTH (review N05: a test that rewrote code it imported from a nested repo used to
 *     leave the fingerprint unchanged). Whatever cannot be bound is listed in `unbound`, and a
 *     verdict is never PASS while code is unbound (see verify);
 *   - gitignored files are not code state (generated/untracked-by-design), and neither are
 *     interpreter/tool caches (BUILTIN_GENERATED), the `verify.generated` pathspecs, paths
 *     declared `verify.external` (outside the verified code, by declaration), or forge's own
 *     `.forge/` directory;
 *   - an untracked file that cannot be read makes the state UNBINDABLE (`dirtyHash: null`,
 *     `unbindable` says why) — never hashed around.
 * Never throws; `gitAvailable:false` / `dirtyHash:null` is the honest "cannot bind" signal
 * (the gate then refuses to count the stamp) — including when git cannot produce a diff (an
 * error or an over-size output hashes as "cannot bind", never as the empty diff). Pure w.r.t.
 * the tree — reads git + files, writes nothing.
 * @param {string} [cwd]
 * @param {{depth?: number, config?: ReturnType<typeof verifyConfig>}} [opts] nesting depth and
 *   the governing config (internal: nested repositories recurse under the outer config)
 * @returns {{head: string|null, dirtyHash: string|null, gitAvailable: boolean, scheme: string,
 *   unbound?: string[], external?: string[], unbindable?: string}}
 */
export function computeCodeState(cwd = process.cwd(), { depth = 0, config: given } = {}) {
  const scheme = CODE_STATE_SCHEME;
  try {
    if (git(["rev-parse", "--is-inside-work-tree"], cwd).trim() !== "true")
      return { head: null, dirtyHash: null, gitAvailable: false, scheme };
    const head = git(["rev-parse", "--verify", "-q", "HEAD"], cwd).trim() || null;
    const config = given ?? verifyConfig(cwd);
    const generated = [...BUILTIN_GENERATED, ...config.generated];
    const external = config.external;
    // Generated outputs (built-in caches + what the repo declared) and declared-external paths
    // are excluded on BOTH sides; an external path is excluded as itself and as a directory.
    const excludes = [
      ...generated,
      ...external.flatMap((g) => [g, `${g.replace(/\/+$/, "")}/**`]),
    ].map((g) => `:(top,exclude,glob)${g}`);
    const trackedSpec = excludes.length ? ["--", ":/", ...excludes] : [];
    const untrackedSpec = excludes.length ? ["--", ".", ...excludes] : [];
    // Exclude forge's OWN state dir: writing provenance.json / session files must never
    // perturb the fingerprint the stamp is bound to (self-reference), and it's ignored in
    // real repos anyway — this keeps the hash stable even if a user forgot to gitignore it.
    // A nested repository's untracked files are read with its COMMITTED .gitignore files
    // only — never its private `.git/info/exclude` or a global excludes file, which would
    // silently hide its code from the outer proof (review N05 round 2).
    const ignore = depth > 0 ? ["--exclude-per-directory=.gitignore"] : ["--exclude-standard"];
    const untracked = gitStrict(["ls-files", "--others", ...ignore, "-z", ...untrackedSpec], cwd)
      .split("\0")
      .filter((f) => f && !f.startsWith(".forge/"))
      .sort();
    const h = createHash("sha256");
    // Every section is length-prefixed: no section's bytes can masquerade as another's.
    const section = (name, data) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
      h.update(`${name}\u0000${buf.length}\u0000`);
      h.update(buf);
    };
    section("scheme", scheme);
    section("head", head ?? "");
    section("generated", JSON.stringify(generated));
    section("external", JSON.stringify(external));
    if (config.duplicates) section("verify.duplicates", "true");
    // Unborn HEAD (no commit yet): index-vs-worktree + staged covers the whole change.
    section(
      "worktree",
      gitStrict(
        head
          ? ["diff", "HEAD", ...DIFF_FLAGS, ...trackedSpec]
          : ["diff", ...DIFF_FLAGS, ...trackedSpec],
        cwd,
      ),
    );
    section("index", gitStrict(["diff", "--cached", ...DIFF_FLAGS, ...trackedSpec], cwd));
    const unbound = [];
    const lines = [];
    for (const f of untracked) {
      let rec;
      try {
        rec = manifestRecord(cwd, f, depth, config);
      } catch (err) {
        return {
          head,
          dirtyHash: null,
          gitAvailable: true,
          scheme,
          unbindable: `untracked file ${f} could not be read (${err?.code ?? "error"})`,
        };
      }
      if (rec.unbound) unbound.push(...rec.unbound);
      lines.push(JSON.stringify(rec.record));
    }
    section("untracked", lines.join("\n"));
    // Submodule working trees: the outer diff shows only their commit (plus a "-dirty" flag
    // that cannot tell one edit from the next), so each is bound by its own state.
    const isExternal = (p) =>
      external.some((g) => matchesWorkspaceGlob(g, p) || p.startsWith(`${g.replace(/\/+$/, "")}/`));
    const subs = [];
    for (const p of submodulePaths(cwd)) {
      if (isExternal(p)) continue;
      const rec = nestedRecord(cwd, p, "submodule", depth, config);
      if (rec.unbound) unbound.push(...rec.unbound);
      subs.push(JSON.stringify(rec.record));
    }
    section("submodules", subs.join("\n"));
    return {
      head,
      dirtyHash: h.digest("hex"),
      gitAvailable: true,
      scheme,
      ...(unbound.length ? { unbound: [...new Set(unbound)].sort() } : {}),
      ...(external.length ? { external } : {}),
    };
  } catch {
    return { head: null, dirtyHash: null, gitAvailable: false, scheme };
  }
}
