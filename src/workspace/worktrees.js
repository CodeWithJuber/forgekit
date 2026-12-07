// One git worktree per editing session (FR-006): `.forge/worktrees/ws/<id>` on branch
// `<cli>/ws/<id>`, from a chosen base commit. A plan or ask session may run in place and needs
// none; an accept-edits session always gets one (src/workspace/sessions.js enforces that).
// Harness jobs run in parallel get the same treatment in their own namespace (`kind: "jobs"`:
// `.forge/worktrees/jobs/<id>` on `<cli>/jobs/<id>`, src/harness_jobs.js dispatchParallel).
// Each eval attempt gets a throwaway one (`kind: "evals"`, src/cli/eval.js), so every repeat of
// a task starts from the same commit.
//
// Close removes a worktree only when `git status --porcelain` in it is empty, and never with
// --force: git itself refuses a worktree with changes, so a status that could not be read
// cannot delete work. A dirty worktree is kept with its branch and the reason. The branch is
// always kept, so nothing committed in the worktree is lost. The one exception is
// discardWorktree, which only takes the "evals" kind: an eval attempt's edits are recorded in
// its harness run and are not work anyone keeps.
//
// Every git call goes through util.git (no new git spawn site). It returns "" on any failure,
// so each step checks its own effect (the folder exists, the branch resolves) instead of
// trusting the output.

import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { BRAND } from "../brand.js";
import { git } from "../util.js";
import { SESSION_ID_RE } from "./events.js";

/** Where session worktrees live, relative to the project root. */
export const WORKTREES_DIR = join(".forge", "worktrees", "ws");
/** The namespaces a worktree may belong to: editing sessions, harness jobs and eval attempts. */
const KINDS = new Set(["ws", "jobs", "evals"]);
// A base is a branch, tag, sha or a simple revision (`HEAD~1`); never an option, a range or
// anything with spaces. Hand-set, 2026-11-30.
const BASE_RE = /^[A-Za-z0-9][A-Za-z0-9._/@{}~^-]{0,255}$/;
const SHA_RE = /^[0-9a-f]{40,64}$/;
const MAX_LISTED = 20; // dirty paths named in a reason

/**
 * @typedef {{id: string, path: string, branch: string, base: string}} Worktree
 * @typedef {{removed: true, path: string, branch: string}|
 *   {removed: false, path: string, branch: string, reason: string}} Removal
 * @typedef {{id: string, path: string, branch: string, head: string|null}} ListedWorktree
 */

// A session or job id is a UUID, so it can never hold "..", a path separator or a leading
// "-" that git would read as an option.
function checkId(id) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id))
    throw new TypeError("a worktree needs a session id");
}
function checkKind(kind) {
  if (!KINDS.has(kind)) throw new TypeError(`unknown worktree kind ${JSON.stringify(kind)}`);
  return kind;
}
const homeOf = (kind) => join(".forge", "worktrees", checkKind(kind));

/** The branch of a session's worktree: `<cli>/ws/<id>` (`<cli>/jobs/<id>` for a job). */
export function branchName(id, kind = "ws") {
  checkId(id);
  return `${BRAND.cli}/${checkKind(kind)}/${id}`;
}

/** The folder of a session's (or job's) worktree. */
export function worktreePath(root, id, kind = "ws") {
  checkId(id);
  return join(root, homeOf(kind), id);
}

/**
 * The commit `base` names (default HEAD), as a full sha. Throws when it is not a commit of this
 * repository or not a plain revision.
 * @param {string} root
 * @param {string} [base]
 * @returns {string}
 */
export function resolveBase(root, base = "HEAD") {
  if (typeof base !== "string" || !BASE_RE.test(base) || base.includes(".."))
    throw new Error("the base must be a branch, tag or commit");
  const sha = git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${base}^{commit}`,
  ]);
  if (!SHA_RE.test(sha)) throw new Error(`the base "${base}" is not a commit in this repository`);
  return sha;
}

/**
 * `git worktree add -b <cli>/ws/<id> <root>/.forge/worktrees/ws/<id> <base>`. Refuses an id
 * that is not a session id, a base that is not a commit, and a folder or branch that already
 * exists (a session never reuses another's work). With `reuseBranch` (a harness job resuming
 * after its folder went) an existing branch of the same id is checked out instead, with its
 * commits; it is never recreated or moved. When git leaves the new worktree on another commit,
 * what this call made is undone (see undoCreate) and the error says what was kept.
 * @param {string} root the project root (a git checkout)
 * @param {string} id a session id
 * @param {{base?: string, kind?: string, reuseBranch?: boolean}} [opts] base default HEAD,
 *   kind default "ws"
 * @returns {Worktree & {reused?: true}}
 */
export function createWorktree(root, id, { base = "HEAD", kind = "ws", reuseBranch = false } = {}) {
  const path = worktreePath(root, id, kind);
  const branch = branchName(id, kind);
  const start = resolveBase(root, base);
  if (existsSync(path)) throw new Error(`a folder already exists at ${path}`);
  // A folder deleted by hand stays registered until pruned, and git refuses to add a worktree
  // at a registered path. Pruning drops only the records of folders that no longer exist.
  if (listWorktrees(root, kind).some((w) => w.id === id)) git(root, ["worktree", "prune"]);
  const existing = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (existing && (!reuseBranch || !SHA_RE.test(existing)))
    throw new Error(`the branch ${branch} already exists`);
  const sha = existing || start;
  mkdirSync(dirname(path), { recursive: true });
  git(
    root,
    existing ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, sha],
  );
  const head = existsSync(join(path, ".git")) ? git(path, ["rev-parse", "HEAD"]) : "";
  if (head !== sha) {
    const kept = undoCreate(root, { id, kind, path, branch, base: sha, madeBranch: !existing });
    throw new Error(`git could not create the worktree at ${path}${kept}`);
  }
  return {
    id,
    path,
    branch,
    base: sha,
    ...(existing ? { reused: /** @type {const} */ (true) } : {}),
  };
}

/**
 * Undo a `git worktree add` that left the worktree on the wrong commit: only what that call
 * made. The folder did not exist before it, so its worktree is removed even with changes; the
 * branch is deleted only when this call created it and it holds no commit beyond the base, so
 * no earlier branch and no new work is ever lost. Returns what was kept, for the error.
 * @param {string} root
 * @param {{id: string, kind: string, path: string, branch: string, base: string, madeBranch: boolean}} made
 */
function undoCreate(root, { id, kind, path, branch, base, madeBranch }) {
  const notes = [];
  if (listWorktrees(root, kind).some((w) => w.id === id))
    git(root, ["worktree", "remove", "--force", path]);
  git(root, ["worktree", "prune"]);
  if (existsSync(path)) notes.push(`left ${path} in place`);
  const ref = `refs/heads/${branch}`;
  const tip = madeBranch ? git(root, ["rev-parse", "--verify", "--quiet", ref]) : "";
  if (tip) {
    const ahead = git(root, ["rev-list", "--count", `${base}..${tip}`]);
    if (ahead === "0") git(root, ["branch", "-D", branch]);
    if (git(root, ["rev-parse", "--verify", "--quiet", ref]))
      notes.push(
        `kept the branch ${branch}${/^[1-9]\d*$/.test(ahead) ? `: it has ${ahead} commit(s) not on the base` : ""}`,
      );
  }
  return notes.length ? `; ${notes.join("; ")}` : "";
}

/**
 * Whether two absolute paths name the same place. `git worktree list` prints `C:/…` on
 * Windows, where Node builds `C:\…` and case does not matter; POSIX paths compare exactly.
 * @param {string} a
 * @param {string} b
 * @param {string} [platform]
 * @returns {boolean}
 */
export function samePath(a, b, platform = process.platform) {
  if (platform === "win32")
    return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase();
  return posix.resolve(a) === posix.resolve(b);
}

/**
 * Every session (or job) worktree git knows in this repository (`git worktree list --porcelain`).
 * @param {string} root
 * @param {string} [kind] default "ws"
 * @returns {ListedWorktree[]}
 */
export function listWorktrees(root, kind = "ws") {
  const home = join(realpathSync.native(root), homeOf(kind));
  const found = [];
  for (const block of git(root, ["worktree", "list", "--porcelain"]).split(/\n\n+/)) {
    const field = (name) =>
      block
        .split("\n")
        .find((l) => l.startsWith(`${name} `))
        ?.slice(name.length + 1) ?? null;
    const listed = field("worktree");
    if (!listed) continue;
    // In this platform's spelling, so later file calls and comparisons agree with `home`.
    const path = resolve(listed);
    if (!samePath(dirname(path), home)) continue;
    const id = basename(path);
    if (!SESSION_ID_RE.test(id)) continue;
    const ref = field("branch");
    found.push({
      id,
      path,
      branch: ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : (ref ?? ""),
      head: field("HEAD"),
    });
  }
  return found;
}

/**
 * Remove a session's worktree when it holds no uncommitted work; keep it (and always the
 * branch) otherwise. Only a folder git lists as this session's worktree is ever touched.
 * @param {string} root
 * @param {string} id
 * @param {{kind?: string}} [opts] default "ws"
 * @returns {Removal}
 */
export function removeWorktree(root, id, { kind = "ws" } = {}) {
  const path = worktreePath(root, id, kind);
  const branch = branchName(id, kind);
  const kept = (reason) => /** @type {Removal} */ ({ removed: false, path, branch, reason });
  const listed = listWorktrees(root, kind).find((w) => w.id === id);
  if (!listed) return kept(`there is no worktree for this session at ${path}`);
  const top = git(listed.path, ["rev-parse", "--show-toplevel"]);
  if (!top || !samePath(realpathSync.native(top), listed.path))
    return kept("its git status could not be read");
  const status = git(listed.path, ["status", "--porcelain"]);
  if (status) {
    const lines = status.split("\n");
    // "XY path"; util.git trims the output, so the first line may have lost its leading blank.
    const names = lines.slice(0, MAX_LISTED).map((l) => l.replace(/^[ MTADRCU?!]{1,2} /, ""));
    const more = lines.length > MAX_LISTED ? ` and ${lines.length - MAX_LISTED} more` : "";
    return kept(`it has uncommitted changes: ${names.join(", ")}${more}`);
  }
  git(root, ["worktree", "remove", listed.path]);
  if (existsSync(listed.path)) return kept("git refused to remove it");
  return { removed: true, path, branch };
}

/**
 * Throw away an eval attempt's worktree: its changes, the folder and its branch. Only the "evals"
 * kind, whose worktrees src/cli/eval.js creates for one attempt and discards right after it, so
 * no session's or job's work can reach this. Only a folder git lists as that attempt's worktree
 * is removed.
 * @param {string} root
 * @param {string} id
 * @returns {{removed: boolean, path: string, branch: string}}
 */
export function discardWorktree(root, id) {
  const path = worktreePath(root, id, "evals");
  const branch = branchName(id, "evals");
  const listed = listWorktrees(root, "evals").find((w) => w.id === id);
  if (listed) git(root, ["worktree", "remove", "--force", listed.path]);
  if (git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]))
    git(root, ["branch", "-D", branch]);
  const gone =
    !existsSync(path) && !git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  return { removed: gone, path, branch };
}
