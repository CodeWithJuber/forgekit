// `forge harness jobs work --parallel N`: each claimed job runs in its own git worktree on its
// own branch (.forge/worktrees/jobs/<id>, forge/jobs/<id>); claims stay race-free through the
// queue's lease transaction; finished worktrees are removed, failed ones kept on request.
// Real temp git repositories, no model and no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRAND } from "../src/brand.js";
import { dispatchParallel, enqueueJob, listJobs, MAX_PARALLEL } from "../src/harness_jobs.js";
import { handleHarnessJobs } from "../src/harness_jobs_cli.js";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "forge-jobs-par-")));
  const before = process.env.FORGE_HOME;
  process.env.FORGE_HOME = join(dir, "private");
  const root = join(dir, "repo");
  mkdirSync(root);
  t.after(() => {
    if (before === undefined) delete process.env.FORGE_HOME;
    else process.env.FORGE_HOME = before;
    rmSync(dir, { recursive: true, force: true });
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}
const enqueue = (root, key) => enqueueJob(root, { key, request: { task: `job ${key}` } });

test("parallel jobs each run at once in their own worktree and branch, and are cleaned up", async (t) => {
  const root = repo(t);
  const queued = ["a", "b", "c"].map((k) => enqueue(root, k));
  const seen = [];
  let running = 0;
  let peak = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const run = async (request, opts) => {
    running++;
    peak = Math.max(peak, running);
    const dir = opts.workdir;
    assert.equal(dir, join(root, ".forge", "worktrees", "jobs", request.id));
    assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD"), `${BRAND.cli}/jobs/${request.id}`);
    // The worktree is a full checkout of HEAD.
    assert.ok(existsSync(join(dir, "README.md")));
    seen.push(request.id);
    if (seen.length === 2) release();
    await gate; // both lanes are inside run() at the same moment
    running--;
    return { status: "done", evidence: { ok: true }, certainty: { verification: "L3" } };
  };
  const r = await dispatchParallel(root, run, { parallel: 2 });
  assert.equal(peak, 2, "two jobs ran concurrently");
  assert.equal(r.parallel, 2);
  assert.equal(r.jobs.length, 2);
  assert.equal(new Set(seen).size, 2, "no job was claimed twice");
  for (const job of r.jobs) {
    assert.equal(job.state, "done");
    assert.equal(job.worktree.removed, true);
    assert.ok(!existsSync(job.worktree.path));
    assert.equal(
      git(root, "rev-parse", "--verify", `refs/heads/${job.worktree.branch}`).length,
      40,
    );
  }
  // The third job is still queued for the next worker.
  const states = Object.fromEntries(listJobs(root).map((j) => [j.id, j.state]));
  assert.equal(Object.values(states).filter((s) => s === "queued").length, 1);
  assert.ok(queued.every((q) => q.id in states));
  // Nothing left to claim: a lane that finds no job reports nothing.
  const rest = await dispatchParallel(root, run, { parallel: 3 });
  assert.equal(rest.jobs.length, 1);
  assert.deepEqual((await dispatchParallel(root, run, { parallel: 2 })).jobs, []);
});

test("a failed job's worktree is removed unless --keep-failed; a parked job keeps it to resume", async (t) => {
  const root = repo(t);
  enqueueJob(root, { key: "broken", request: { task: "job broken" }, maxAttempts: 1 });
  const fail = async (_request, opts) => {
    writeFileSync(join(opts.workdir, "partial.txt"), "half done\n");
    return { status: "verification_failed", reason: "tests failed" };
  };
  const kept = await dispatchParallel(root, fail, { parallel: 1, keepFailed: true });
  assert.equal(kept.jobs[0].state, "dead_letter");
  assert.equal(kept.jobs[0].worktree.removed, false);
  assert.match(kept.jobs[0].worktree.reason, /--keep-failed/);
  assert.ok(existsSync(join(kept.jobs[0].worktree.path, "partial.txt")));

  enqueueJob(root, { key: "broken-clean", request: { task: "job clean" }, maxAttempts: 1 });
  const cleanFail = async () => ({ status: "verification_failed", reason: "tests failed" });
  const removed = await dispatchParallel(root, cleanFail, { parallel: 1 });
  assert.equal(removed.jobs[0].state, "dead_letter");
  assert.equal(removed.jobs[0].worktree.removed, true);

  // Uncommitted work is never deleted: a dirty worktree is kept with the reason.
  enqueueJob(root, { key: "dirty", request: { task: "job dirty" }, maxAttempts: 1 });
  const dirty = await dispatchParallel(root, fail, { parallel: 1 });
  assert.equal(dirty.jobs[0].worktree.removed, false);
  assert.match(dirty.jobs[0].worktree.reason, /uncommitted changes: partial\.txt/);

  // An approval pause parks the job; its worktree stays for the resumed run, which reuses it.
  enqueueJob(root, { key: "approve", request: { task: "job approve" } });
  let calls = 0;
  const pause = async (_request, opts) => {
    calls++;
    if (calls === 1) {
      writeFileSync(join(opts.workdir, "step1.txt"), "before approval\n");
      return { status: "approval_pending", approval: { id: "grant-me" } };
    }
    assert.ok(existsSync(join(opts.workdir, "step1.txt")), "the resumed run sees its earlier work");
    assert.equal(opts.resume, true);
    return { status: "done", evidence: { ok: true }, certainty: { verification: "L3" } };
  };
  const parked = await dispatchParallel(root, pause, { parallel: 1 });
  assert.equal(parked.jobs[0].state, "awaiting_approval");
  assert.equal(parked.jobs[0].worktree.removed, false);
  assert.match(parked.jobs[0].worktree.reason, /resume/);
  const { releaseJob } = await import("../src/harness_jobs.js");
  releaseJob(root, parked.jobs[0].id);
  const resumed = await dispatchParallel(root, pause, { parallel: 1 });
  assert.equal(resumed.jobs[0].state, "done");
  assert.equal(resumed.jobs[0].worktree.path, parked.jobs[0].worktree.path);
  // step1.txt is uncommitted work, so the worktree is kept rather than deleted.
  assert.equal(resumed.jobs[0].worktree.removed, false);
});

test("the parallel count is capped, and a non-repository is refused before any job is claimed", async (t) => {
  const root = repo(t);
  enqueue(root, "x");
  const run = async () => ({ status: "done" });
  for (const n of [0, -1, MAX_PARALLEL + 1, 1.5, Number.NaN, "2"])
    await assert.rejects(dispatchParallel(root, run, { parallel: n }), /parallel/);
  const plain = join(root, "..", "plain");
  mkdirSync(plain);
  await assert.rejects(
    dispatchParallel(plain, run, { parallel: 2 }),
    /git repository with a commit/,
  );
  assert.equal(listJobs(root)[0].state, "queued");
});

test("jobs work parses --parallel N and --keep-failed and refuses anything else", async (t) => {
  const root = repo(t);
  enqueue(root, "one");
  const ctx = { config: {}, run: async () => ({ status: "done", evidence: { ok: true } }) };
  const r = await handleHarnessJobs(
    root,
    "jobs",
    ["work", "--parallel", "2", "--keep-failed"],
    ctx,
  );
  assert.equal(r.parallel, 2);
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].worktree.branch.startsWith(`${BRAND.cli}/jobs/`), true);
  for (const bad of [
    ["work", "--parallel"],
    ["work", "--parallel", "0"],
    ["work", "--parallel", "-3"],
    ["work", "--parallel", "999"],
    ["work", "--parallel", "2x"],
    ["work", "--keep-failed"],
    ["work", "--parallel", "2", "--force"],
    ["work", "extra"],
  ])
    await assert.rejects(handleHarnessJobs(root, "jobs", bad, ctx), /parallel|keep-failed|jobs:/);
});

test("a job's leftover branch is reused after its folder went, and a worktree failure names its cause", async (t) => {
  const root = repo(t);
  const done = { status: "done", evidence: { ok: true }, certainty: { verification: "L3" } };
  const { releaseJob } = await import("../src/harness_jobs.js");
  // The first run commits its work on the job branch, then parks for an approval.
  const commitThenPark = async (_request, opts) => {
    writeFileSync(join(opts.workdir, "step1.txt"), "committed work\n");
    git(opts.workdir, "add", "step1.txt");
    git(opts.workdir, "commit", "-q", "-m", "step 1");
    return { status: "approval_pending", approval: { id: "grant-me" } };
  };
  const resumeOnBranch = async (_request, opts) => {
    assert.ok(existsSync(join(opts.workdir, "step1.txt")), "the branch's commit is checked out");
    return done;
  };
  for (const [key, lose] of [
    ["deleted-folder", (path) => rmSync(path, { recursive: true, force: true })],
    ["removed-worktree", (path) => git(root, "worktree", "remove", "--force", path)],
  ]) {
    enqueueJob(root, { key, request: { task: `job ${key}` } });
    const parked = await dispatchParallel(root, commitThenPark, { parallel: 1 });
    assert.equal(parked.jobs[0].state, "awaiting_approval", key);
    lose(parked.jobs[0].worktree.path);
    releaseJob(root, parked.jobs[0].id);
    const resumed = await dispatchParallel(root, resumeOnBranch, { parallel: 1 });
    assert.equal(resumed.jobs[0].state, "done", `${key}: ${resumed.jobs[0].result}`);
    assert.equal(resumed.jobs[0].worktree.path, parked.jobs[0].worktree.path);
  }
  // A worktree that cannot be made is reported with its real cause, not "Runner unavailable".
  const blocked = enqueueJob(root, { key: "blocked", request: { task: "job blocked" } });
  mkdirSync(join(root, ".forge", "worktrees", "jobs"), { recursive: true });
  writeFileSync(join(root, ".forge", "worktrees", "jobs", blocked.id), "not a worktree\n");
  const never = async () => assert.fail("the job must not run without its worktree");
  const r = await dispatchParallel(root, never, { parallel: 1 });
  assert.equal(r.jobs[0].worktree, null);
  assert.match(r.jobs[0].result, /worktree could not be prepared: a folder already exists/);
  assert.doesNotMatch(r.jobs[0].result, /Runner unavailable/);
  assert.equal(r.jobs[0].state, "queued", "an infrastructure failure is retried, with backoff");
});
