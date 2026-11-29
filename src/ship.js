// forge ship — get a finished branch to a pull request with green checks, for any coding host.
// It is the host-neutral counterpart of Claude Code's built-in /ship: it refuses what it should
// not ship (the default branch, a dirty tree, a secret in the diff, a verify that is not PASS),
// pushes without force, opens or reuses the PR, and with --watch waits for the checks and saves
// each failing check's log tail to .forge/ship/pr-<n>.md for the agent to fix. It never commits
// and never merges. Every git/gh call goes through an injectable runner with argument arrays.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { lineBlockSecret } from "./commit_gate.js";
import { redactSecrets } from "./secrets.js";

/** @typedef {{status: number|null, stdout: string, stderr: string}} RunResult */
/** @typedef {(cmd: string, args: string[], opts?: {cwd?: string}) => RunResult} Runner */

/** @type {Runner} */
export const defaultRunner = (cmd, args, { cwd } = {}) => {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

const LOG_TAIL_LINES = 200;

/** The branch PRs merge into: origin's HEAD (local, else asked of the remote), else main/master. */
export function defaultBranch(root, run) {
  const head = run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: root });
  if (head.status === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, "");
  // A shallow or single-branch clone often has no symbolic origin/HEAD; the remote knows.
  const remote = run("git", ["ls-remote", "--symref", "origin", "HEAD"], { cwd: root });
  const named = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(remote.stdout ?? "");
  if (remote.status === 0 && named) return named[1];
  for (const b of ["main", "master"])
    if (
      run("git", ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${b}`], { cwd: root })
        .status === 0
    )
      return b;
  return "main";
}

/**
 * Added lines that hold a secret, as `{file, line}` (never the value). Judged by the commit
 * gate's own rule, so `forge ship` and `forge precommit` never disagree about a line.
 */
export function secretsInDiff(diffText) {
  const hits = [];
  let file = "";
  let line = 0;
  // File headers ("--- a/x", "+++ b/x") come only between a file's "diff --git" line and its
  // first hunk. Inside a hunk an added line whose text starts with "++ " also reads "+++ …",
  // and must still be scanned rather than taken for a header.
  let inHeader = true;
  for (const raw of String(diffText).split("\n")) {
    if (raw.startsWith("diff --git ")) {
      inHeader = true;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) {
      inHeader = false;
      line = Number(hunk[1]);
      continue;
    }
    if (inHeader) {
      if (raw.startsWith("+++ ")) file = raw.replace(/^\+\+\+ (b\/)?/, "");
      continue;
    }
    if (raw.startsWith("+")) {
      if (lineBlockSecret(raw.slice(1))) hits.push({ file, line });
      line++;
    } else if (!raw.startsWith("-")) line++;
  }
  return hits;
}

/**
 * Everything that must hold before pushing. Returns the facts and every refusal, so a dry run
 * can show them all at once.
 * @param {string} root
 * @param {{run?: Runner, base?: string, verify?: () => RunResult}} [opts]
 */
export function preflightShip(root, { run = defaultRunner, base, verify } = {}) {
  const refusals = [];
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root }).stdout.trim();
  if (!branch || branch === "HEAD") refusals.push("HEAD is detached — check out a branch first");
  const target = base || defaultBranch(root, run);
  if (branch && branch === target)
    refusals.push(
      `you are on ${target}, the base branch — move your commits to a new branch first`,
    );
  const dirty = run("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root });
  if (dirty.stdout.trim())
    refusals.push(
      `uncommitted changes to tracked files — ${BRAND.cli} ship never commits; commit or stash them first`,
    );
  const fetched = run("git", ["fetch", "--quiet", "origin", target], { cwd: root });
  const tracking = `origin/${target}`;
  const hasTracking =
    run("git", ["rev-parse", "--verify", "--quiet", tracking], { cwd: root }).status === 0;
  // A narrow refspec fetches into FETCH_HEAD only; with no fetch at all, the last known copy.
  const baseRef = hasTracking ? tracking : fetched.status === 0 ? "FETCH_HEAD" : target;
  const ahead = Number(
    run("git", ["rev-list", "--count", `${baseRef}..HEAD`], { cwd: root }).stdout.trim() || 0,
  );
  if (!ahead) refusals.push(`no commits ahead of ${baseRef} — nothing to ship`);
  const diff = run("git", ["diff", "--unified=0", `${baseRef}...HEAD`], { cwd: root });
  const secrets = secretsInDiff(diff.stdout);
  if (secrets.length)
    refusals.push(
      `possible secret in the diff at ${secrets
        .slice(0, 5)
        .map((s) => `${s.file}:${s.line}`)
        .join(
          ", ",
        )}${secrets.length > 5 ? ` and ${secrets.length - 5} more` : ""} — remove it from the commits (and rotate it)`,
    );
  let verdict = "not run";
  if (verify && !refusals.length) {
    const v = verify();
    verdict = v.status === 0 ? "PASS" : "not PASS";
    if (v.status !== 0)
      refusals.push(
        `\`${BRAND.cli} verify\` did not PASS — fix it first (INCOMPLETE and NOT_CONFIGURED are not a pass)`,
      );
  }
  return { branch, base: target, baseRef, ahead, secrets: secrets.length, verdict, refusals };
}

/** The open PR for `branch`, or null. */
export function findPr(root, branch, run = defaultRunner) {
  const r = run("gh", ["pr", "view", branch, "--json", "number,url,state"], { cwd: root });
  if (r.status !== 0) return null;
  try {
    const pr = JSON.parse(r.stdout);
    return pr.state === "OPEN" ? { number: pr.number, url: pr.url } : null;
  } catch {
    return null;
  }
}

/**
 * Push without force, then reuse the open PR or create one.
 * @returns {{ok: boolean, reason?: string, created?: boolean, number?: number, url?: string}}
 */
export function pushAndOpen(root, { branch, base, draft = false, run = defaultRunner }) {
  const push = run("git", ["push", "-u", "origin", branch], { cwd: root });
  if (push.status !== 0)
    return { ok: false, reason: `git push failed: ${push.stderr.trim().slice(0, 400)}` };
  const existing = findPr(root, branch, run);
  if (existing) return { ok: true, created: false, ...existing };
  const args = ["pr", "create", "--base", base, "--head", branch, "--fill"];
  if (draft) args.push("--draft");
  const made = run("gh", args, { cwd: root });
  if (made.status !== 0)
    return { ok: false, reason: `gh pr create failed: ${made.stderr.trim().slice(0, 400)}` };
  const url = /https:\/\/\S+\/pull\/(\d+)/.exec(made.stdout);
  if (!url) return { ok: false, reason: "gh pr create printed no pull request URL" };
  return { ok: true, created: true, number: Number(url[1]), url: url[0] };
}

/**
 * One check from `statusCheckRollup` as pass | fail | pending | skipping. Reads both shapes:
 * check runs (status + conclusion) and commit statuses (state).
 */
export function bucketOf(item) {
  if (item.__typename === "StatusContext" || ("state" in item && !("status" in item))) {
    const s = String(item.state).toUpperCase();
    return s === "SUCCESS" ? "pass" : s === "PENDING" || s === "EXPECTED" ? "pending" : "fail";
  }
  if (String(item.status).toUpperCase() !== "COMPLETED") return "pending";
  const c = String(item.conclusion).toUpperCase();
  if (c === "SUCCESS" || c === "NEUTRAL") return "pass";
  if (c === "SKIPPED") return "skipping";
  return "fail";
}

/** The PR's checks, read through `gh pr view --json statusCheckRollup` (works on every gh 2.x). */
export function readChecks(root, number, run = defaultRunner) {
  const r = run("gh", ["pr", "view", String(number), "--json", "statusCheckRollup"], { cwd: root });
  if (r.status !== 0) return { ok: false, reason: r.stderr.trim().slice(0, 300), checks: [] };
  let rollup = [];
  try {
    rollup = JSON.parse(r.stdout).statusCheckRollup ?? [];
  } catch {
    return { ok: false, reason: "unreadable gh output", checks: [] };
  }
  return {
    ok: true,
    checks: rollup.map((c) => ({
      name: c.name ?? c.context ?? "check",
      bucket: bucketOf(c),
      link: c.detailsUrl ?? c.targetUrl ?? "",
    })),
  };
}

/** The failing tail of each failed Actions run, secrets redacted, as one Markdown report. */
export function failureReport(root, number, failed, run = defaultRunner) {
  const parts = [
    `# Failing checks on PR #${number}`,
    "",
    "Written by `forge ship --watch`. Fix the cause, run `forge verify`, push, and watch again.",
    "",
  ];
  const seen = new Set();
  for (const c of failed) {
    parts.push(`## ${c.name}`, "", c.link ? `Details: ${c.link}` : "", "");
    const runId = /\/actions\/runs\/(\d+)/.exec(c.link)?.[1];
    if (!runId || seen.has(runId)) continue;
    seen.add(runId);
    const log = run("gh", ["run", "view", runId, "--log-failed"], { cwd: root });
    const tail = log.stdout.split("\n").slice(-LOG_TAIL_LINES).join("\n");
    parts.push("```text", redactSecrets(tail || log.stderr.trim() || "(no log)"), "```", "");
  }
  return parts.join("\n");
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll the PR's checks until none is pending or the time runs out.
 * @returns {Promise<{state: "green"|"failing"|"timeout"|"error", checks: any[], report?: string, reason?: string}>}
 */
export async function watchChecks(
  root,
  number,
  {
    run = defaultRunner,
    timeoutMs = 30 * 60_000,
    intervalMs = 30_000,
    sleep = sleepMs,
    now = Date.now,
  } = {},
) {
  const end = now() + timeoutMs;
  for (;;) {
    const r = readChecks(root, number, run);
    if (!r.ok) return { state: "error", checks: [], reason: r.reason };
    const pending = r.checks.filter((c) => c.bucket === "pending");
    const failed = r.checks.filter((c) => c.bucket === "fail");
    if (!pending.length) {
      if (!failed.length) return { state: "green", checks: r.checks };
      const dir = join(root, ".forge", "ship");
      mkdirSync(dir, { recursive: true });
      const report = join(dir, `pr-${number}.md`);
      writeFileSync(report, failureReport(root, number, failed, run));
      return { state: "failing", checks: r.checks, report };
    }
    if (now() >= end) return { state: "timeout", checks: r.checks };
    await sleep(intervalMs);
  }
}

/** "30m", "90s", "2h" or plain minutes → milliseconds. */
export function parseDuration(text, fallbackMs) {
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(String(text ?? "").trim());
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  const unit = (m[2] ?? "m").toLowerCase();
  return n * (unit === "s" ? 1000 : unit === "h" ? 3_600_000 : 60_000);
}
