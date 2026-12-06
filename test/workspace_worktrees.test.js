// FR-006: one git worktree per editing session, under .forge/worktrees/ws/<id> on branch
// forge/ws/<id>. Close removes it only when `git status --porcelain` in it is empty; a dirty one
// is kept with its branch and a reason. Ids that are not session ids are refused before any
// path is built.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  branchName,
  createWorktree,
  discardWorktree,
  listWorktrees,
  removeWorktree,
  resolveBase,
  samePath,
  worktreePath,
} from "../src/workspace/worktrees.js";

const ID = "0b6c8f2e-1111-4a2b-8c3d-000000000001";
const ID2 = "0b6c8f2e-1111-4a2b-8c3d-000000000002";

test("samePath: git's `C:/…` spelling matches Windows paths, case-insensitively; POSIX is exact", () => {
  // `git worktree list` prints forward slashes on Windows, while Node builds backslash paths.
  assert.equal(samePath("C:/Users/dev/repo/.forge", "C:\\Users\\dev\\repo\\.forge", "win32"), true);
  assert.equal(samePath("c:/users/DEV/repo", "C:\\Users\\dev\\repo\\", "win32"), true);
  assert.equal(samePath("C:/Users/dev/repo", "C:\\Users\\dev\\other", "win32"), false);
  assert.equal(samePath("/home/dev/repo/", "/home/dev/repo", "linux"), true);
  assert.equal(samePath("/home/dev/Repo", "/home/dev/repo", "linux"), false);
});

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A temp repo with one commit and a local identity (no global config is read for it). */
function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  writeFileSync(join(root, "README.md"), "one\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "one");
  return root;
}

test("createWorktree: the path, the branch and the base commit", (t) => {
  const root = repo(t);
  const head = git(root, "rev-parse", "HEAD");
  const wt = createWorktree(root, ID);
  assert.equal(wt.path, join(root, ".forge", "worktrees", "ws", ID));
  assert.equal(wt.path, worktreePath(root, ID));
  assert.equal(wt.branch, `forge/ws/${ID}`);
  assert.equal(wt.branch, branchName(ID));
  assert.equal(wt.base, head);
  assert.ok(existsSync(join(wt.path, "README.md")));
  assert.equal(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD"), wt.branch);
  assert.equal(git(wt.path, "rev-parse", "HEAD"), head);
  assert.deepEqual(
    listWorktrees(root).map((w) => [w.id, w.branch, w.head]),
    [[ID, wt.branch, head]],
  );
});

test("createWorktree: a chosen base, and a base that is not a commit is refused", (t) => {
  const root = repo(t);
  const first = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, "README.md"), "two\n");
  git(root, "commit", "-qam", "two");
  assert.equal(resolveBase(root), git(root, "rev-parse", "HEAD"));
  assert.equal(resolveBase(root, "HEAD~1"), first);
  const wt = createWorktree(root, ID, { base: first });
  assert.equal(wt.base, first);
  assert.equal(git(wt.path, "rev-parse", "HEAD"), first);
  for (const bad of ["no-such-branch", "-b", "--orphan", "a b", "main..HEAD", "", 7])
    assert.throws(
      () => createWorktree(root, ID2, { base: /** @type {any} */ (bad) }),
      /base/,
      String(bad),
    );
  assert.equal(existsSync(worktreePath(root, ID2)), false, "nothing is created for a bad base");
});

test("createWorktree: an id that is not a session id is refused before any path is built", (t) => {
  const root = repo(t);
  for (const bad of ["../escape", "abc", ID.toUpperCase(), `${ID}/x`, "", null])
    assert.throws(() => createWorktree(root, /** @type {any} */ (bad)), /session id/, String(bad));
  for (const bad of ["../escape", "abc"])
    assert.throws(() => removeWorktree(root, bad), /session id/);
  assert.equal(existsSync(join(root, ".forge")), false);
});

test("createWorktree: an existing folder or branch is never reused", (t) => {
  const root = repo(t);
  mkdirSync(worktreePath(root, ID), { recursive: true });
  assert.throws(() => createWorktree(root, ID), /exists/);
  git(root, "branch", branchName(ID2));
  assert.throws(() => createWorktree(root, ID2), /exists/);
});

test("removeWorktree: a clean worktree goes, its branch stays", (t) => {
  const root = repo(t);
  const wt = createWorktree(root, ID);
  // A commit made in the worktree is not uncommitted work: the branch keeps it.
  writeFileSync(join(wt.path, "notes.md"), "kept on the branch\n");
  git(wt.path, "add", "-A");
  git(wt.path, "commit", "-q", "-m", "notes");
  const r = removeWorktree(root, ID);
  assert.deepEqual(r, { removed: true, path: wt.path, branch: wt.branch });
  assert.equal(existsSync(wt.path), false);
  assert.match(git(root, "branch", "--list", wt.branch), /forge\/ws\//);
  assert.deepEqual(listWorktrees(root), []);
});

test("removeWorktree: a dirty worktree is kept with its branch and a reason", (t) => {
  const root = repo(t);
  const wt = createWorktree(root, ID);
  writeFileSync(join(wt.path, "untracked.txt"), "work in progress\n");
  const untracked = removeWorktree(root, ID);
  assert.equal(untracked.removed, false);
  assert.match(untracked.reason, /uncommitted/);
  assert.match(untracked.reason, /untracked\.txt/);
  assert.ok(existsSync(join(wt.path, "untracked.txt")));
  assert.match(git(root, "branch", "--list", wt.branch), /forge\/ws\//);

  rmSync(join(wt.path, "untracked.txt"));
  writeFileSync(join(wt.path, "README.md"), "edited\n");
  const modified = removeWorktree(root, ID);
  assert.equal(modified.removed, false);
  assert.match(modified.reason, /README\.md/);
  assert.ok(existsSync(wt.path));
});

test("removeWorktree: no worktree for the id is not removed, and says so", (t) => {
  const root = repo(t);
  const r = removeWorktree(root, ID);
  assert.equal(r.removed, false);
  assert.match(r.reason, /no worktree/);
  // A plain folder at the path that git does not know as a worktree is never deleted.
  mkdirSync(worktreePath(root, ID), { recursive: true });
  writeFileSync(join(worktreePath(root, ID), "keep.txt"), "x");
  const plain = removeWorktree(root, ID);
  assert.equal(plain.removed, false);
  assert.ok(existsSync(join(worktreePath(root, ID), "keep.txt")));
});

test("kind: harness jobs get their own namespace, .forge/worktrees/jobs/<id> on forge/jobs/<id>", (t) => {
  const root = repo(t);
  const wt = createWorktree(root, ID, { kind: "jobs" });
  assert.equal(wt.path, join(root, ".forge", "worktrees", "jobs", ID));
  assert.equal(wt.branch, `forge/jobs/${ID}`);
  assert.equal(branchName(ID, "jobs"), wt.branch);
  assert.equal(worktreePath(root, ID, "jobs"), wt.path);
  // Each namespace lists and removes only its own worktrees.
  createWorktree(root, ID2);
  assert.deepEqual(
    listWorktrees(root, "jobs").map((w) => w.id),
    [ID],
  );
  assert.deepEqual(
    listWorktrees(root).map((w) => w.id),
    [ID2],
  );
  assert.equal(removeWorktree(root, ID2, { kind: "jobs" }).removed, false);
  assert.equal(removeWorktree(root, ID, { kind: "jobs" }).removed, true);
  assert.ok(!existsSync(wt.path));
  assert.equal(git(root, "rev-parse", "--verify", `refs/heads/${wt.branch}`).length, 40);
  // No other namespace, and no id that could become a path or an option.
  for (const kind of ["../ws", "", "JOBS", "jobs/x"])
    assert.throws(() => worktreePath(root, ID, kind), /worktree kind/);
  for (const id of ["..", "../x", "-b", "a/b", `${ID}/..`, ` ${ID}`])
    assert.throws(() => branchName(id, "jobs"), /session id/);
});

test("discardWorktree: an eval attempt's worktree goes with its changes and branch; no other kind is touched", (t) => {
  const root = repo(t);
  const wt = createWorktree(root, ID, { kind: "evals" });
  assert.equal(wt.path, join(root, ".forge", "worktrees", "evals", ID));
  writeFileSync(join(wt.path, "attempt.txt"), "an eval attempt's edit\n");
  // A session worktree under the same id holds work and must survive the discard.
  const session = createWorktree(root, ID);
  writeFileSync(join(session.path, "keep.txt"), "a person's work\n");
  const r = discardWorktree(root, ID);
  assert.equal(r.removed, true);
  assert.ok(!existsSync(wt.path));
  assert.equal(git(root, "branch", "--list", wt.branch), "");
  assert.ok(existsSync(join(session.path, "keep.txt")));
  assert.equal(git(root, "rev-parse", "--verify", `refs/heads/${session.branch}`).length, 40);
  // Discarding again, or an id that was never made, is a no-op that reports the folder gone.
  assert.equal(discardWorktree(root, ID).removed, true);
  assert.equal(discardWorktree(root, ID2).removed, true);
  assert.throws(() => discardWorktree(root, "../x"), /session id/);
});

// A post-checkout hook runs inside the new worktree (its .git is a file there): it can leave the
// worktree on another commit after `git worktree add` succeeded, which is the failure to clean up.
function hook(root, body) {
  writeFileSync(
    join(root, ".git", "hooks", "post-checkout"),
    `#!/bin/sh\nif [ -f .git ]; then ${body}; fi\nexit 0\n`,
    { mode: 0o755 },
  );
}

test("createWorktree: a worktree git made on the wrong commit is cleaned up, never a branch with new commits", {
  skip: process.platform === "win32" && "the fixture needs a POSIX shell hook",
}, (t) => {
  const root = repo(t);
  writeFileSync(join(root, "second.txt"), "two\n");
  git(root, "add", "second.txt");
  git(root, "commit", "-q", "-m", "second");
  hook(root, "git reset -q --hard HEAD~1");
  assert.throws(() => createWorktree(root, ID), /could not create the worktree/);
  assert.ok(!existsSync(worktreePath(root, ID)), "the half-made folder is removed");
  assert.deepEqual(listWorktrees(root), []);
  // The new branch only points at the base's history, so removing it loses nothing.
  assert.equal(git(root, "branch", "--list", branchName(ID)), "");
  // A branch that gained a commit of its own is kept, and the error says so.
  hook(root, "git commit -q --allow-empty -m hooked");
  assert.throws(() => createWorktree(root, ID2), new RegExp(`kept the branch ${branchName(ID2)}`));
  assert.ok(!existsSync(worktreePath(root, ID2)));
  assert.equal(
    git(root, "branch", "--list", branchName(ID2)).replace(/^[*+ ]+/, ""),
    branchName(ID2),
  );
});

test("createWorktree reuseBranch: a job's leftover branch is checked out with its commits, never recreated", (t) => {
  const root = repo(t);
  const first = createWorktree(root, ID, { kind: "jobs" });
  writeFileSync(join(first.path, "step1.txt"), "committed before the folder went\n");
  git(first.path, "add", "step1.txt");
  git(first.path, "commit", "-q", "-m", "step 1");
  const tip = git(first.path, "rev-parse", "HEAD");
  // Someone deletes the folder by hand: git still lists it until it is pruned.
  rmSync(first.path, { recursive: true, force: true });
  // Without reuse the branch is refused, as before.
  assert.throws(() => createWorktree(root, ID, { kind: "jobs" }), /already exists/);
  const again = createWorktree(root, ID, { kind: "jobs", reuseBranch: true });
  assert.equal(again.path, first.path);
  assert.equal(again.base, tip);
  assert.equal(again.reused, true);
  assert.ok(existsSync(join(again.path, "step1.txt")));
  // Removed through git this time: the branch is reused again.
  git(root, "worktree", "remove", again.path);
  const third = createWorktree(root, ID, { kind: "jobs", reuseBranch: true });
  assert.equal(git(third.path, "rev-parse", "HEAD"), tip);
});
