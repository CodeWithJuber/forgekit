#!/usr/bin/env node
/**
 * Release-merge detection for .github/workflows/bump.yml (node stdlib only).
 *
 * Usage:
 *   node scripts/release_detect.mjs --repo <owner/name> --sha <sha> [--package <path>] [--expect <X.Y.Z>]
 *
 * A push to master merged a release when GitHub records a pull request that is merged, whose
 * merge commit is the pushed commit, from `release/vX.Y.Z` (same repository) into master, that
 * contains the `chore(release): vX.Y.Z` commit, and package.json at the pushed commit says
 * X.Y.Z. The merge commit's parents are deliberately not consulted: in PR #347 (v2.2.0) master
 * had been merged into the release branch, so the 2nd parent was that merge, the old
 * 2nd-parent check said "not a release", and v2.1.0 and v2.2.0 were never tagged.
 *
 * The detect job and the finalize guard both run this command. It prints the decision as JSON
 * and writes `release_version` (empty when not a release), `tag_exists` and `pr` to
 * $GITHUB_OUTPUT. Exit 0: a release, or not a release. Exit 1: a release-branch merge that must
 * not be tagged (the reason follows `::error::`), or `--expect` not met. Exit 2: bad arguments,
 * an unreadable package.json, or a failed GitHub read.
 *
 * GitHub is read only, through `gh api` (the job's GH_TOKEN), with these endpoints (docs read
 * 2026-11-30):
 *   commits/{sha}/pulls  "Lists the merged pull request that introduced the commit"
 *     https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit
 *   pulls/{n}            merged + merge_commit_sha ("If merged as a merge commit,
 *     merge_commit_sha represents the SHA of the merge commit")
 *     https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
 *   pulls/{n}/commits    "Lists a maximum of 250 commits", per_page max 100
 *     https://docs.github.com/en/rest/pulls/pulls#list-commits-on-a-pull-request
 *   git/matching-refs/tags/{tag}  prefix match, so the exact name is filtered here
 *     https://docs.github.com/en/rest/git/refs#list-matching-references
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The branch a release pull request merges into. */
export const RELEASE_BASE = "master";

// Hand-set: how many times to read an empty commit-to-pull-request association, and the wait
// between reads (~10 s in all), in case the push event outruns the association. No measured
// lag data exists; a merge whose association never appears is "not a release", as before.
export const PULLS_ATTEMPTS = 3;
export const PULLS_RETRY_MS = 5000;

// GitHub's own limits for List commits on a pull request (100 per page, 250 commits in all,
// so 3 pages), docs read 2026-11-30.
export const PR_COMMITS_PER_PAGE = 100;
export const PR_COMMIT_PAGES = 3;

// Hand-set: the longest tag-to-tag chain followed before a tag must resolve to a commit.
export const TAG_DEREF_LIMIT = 5;

const SHA_RE = /^[0-9a-f]{40}$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const RELEASE_HEAD_RE = /^release\/v(\d+\.\d+\.\d+)$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** A value for a reason string: JSON-quoted (no raw newlines) and bounded. */
function show(value) {
  const s = typeof value === "string" ? value : String(value);
  return JSON.stringify(s.length > 80 ? `${s.slice(0, 80)}…` : s);
}

/** An own property only, so `__proto__` and inherited keys never count. */
function own(obj, key) {
  return obj !== null && typeof obj === "object" && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** The X.Y.Z of a `release/vX.Y.Z` head ref, else null. */
export function releaseBranchVersion(ref) {
  const m = typeof ref === "string" ? RELEASE_HEAD_RE.exec(ref) : null;
  return m ? m[1] : null;
}

/** Get a pull request has `merged`; list endpoints only have `merged_at`. */
function isMerged(pull) {
  if (typeof pull.merged === "boolean") return pull.merged;
  return typeof pull.merged_at === "string" && pull.merged_at !== "";
}

/** The head is in another repository (a fork, or a deleted one). Unknown names are not checked. */
function fromOtherRepository(pull) {
  if (pull.head?.repo === null) return true;
  const head = pull.head?.repo?.full_name;
  const base = pull.base?.repo?.full_name;
  return (
    typeof head === "string" &&
    typeof base === "string" &&
    head.toLowerCase() !== base.toLowerCase()
  );
}

/** @param {string} reason @returns {{release: false, reason: string}} */
const skip = (reason) => ({ release: false, reason });
/** @param {string} reason @returns {{release: false, refuse: true, reason: string}} */
const refuse = (reason) => ({ release: false, refuse: true, reason });

/** `#123` for a reason string; anything else quoted. */
const prRef = (p) => `#${Number.isSafeInteger(p.number) ? p.number : show(p.number)}`;

/**
 * Decide whether the pushed commit merged a release pull request. Pure: no I/O.
 *
 * @param {{
 *   sha: string,
 *   pulls: any[],
 *   commits?: Record<string, string[]>,
 *   packageVersion?: unknown,
 *   tags?: Record<string, string>,
 *   base?: string,
 * }} input  `pulls`: GitHub pull request objects associated with `sha`; `commits`: commit
 *   subjects per pull request number; `tags`: tag name -> the commit it points at.
 * @returns {{release: true, version: string, pr: number, tagExists: boolean}
 *   | {release: false, reason: string, refuse?: true}}
 */
export function detectRelease(input) {
  if (input === null || typeof input !== "object") return refuse("no release-detection input");
  const { sha, pulls, commits, packageVersion, tags } = input;
  const base = input.base ?? RELEASE_BASE;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) return refuse(`not a commit SHA: ${show(sha)}`);
  if (!Array.isArray(pulls)) return refuse("the associated pull requests are not a list");
  const short = sha.slice(0, 7);

  const fromRelease = pulls.filter(
    (p) => p !== null && typeof p === "object" && releaseBranchVersion(p.head?.ref),
  );
  if (fromRelease.length === 0) {
    return skip(`no pull request from a release/vX.Y.Z branch is associated with ${short}`);
  }
  const mergedAsThis = fromRelease.filter((p) => isMerged(p) && p.merge_commit_sha === sha);
  if (mergedAsThis.length === 0) {
    return skip(`${prRef(fromRelease[0])} (${fromRelease[0].head.ref}) was not merged as ${short}`);
  }
  const intoBase = mergedAsThis.filter((p) => p.base?.ref === base);
  if (intoBase.length === 0) {
    return skip(
      `${prRef(mergedAsThis[0])} merged into ${show(mergedAsThis[0].base?.ref)}, not ${base}`,
    );
  }
  const sameRepo = intoBase.filter((p) => !fromOtherRepository(p));
  if (sameRepo.length === 0) {
    return skip(`${prRef(intoBase[0])} comes from another repository`);
  }
  if (sameRepo.length > 1) {
    return refuse(
      `more than one release pull request merged as ${short}: ${sameRepo
        .slice(0, 5)
        .map(prRef)
        .join(", ")}`,
    );
  }

  const pull = sameRepo[0];
  const number = pull.number;
  if (!Number.isSafeInteger(number) || number < 1) {
    return refuse(`release pull request number is not a positive integer: ${show(number)}`);
  }
  const version = releaseBranchVersion(pull.head.ref);
  const want = `chore(release): v${version}`;
  const subjects = own(commits, String(number));
  if (
    !Array.isArray(subjects) ||
    !subjects.some((s) => typeof s === "string" && s.trimEnd() === want)
  ) {
    return refuse(
      `#${number} from release/v${version} has no "${want}" commit, so it is not the release its branch names`,
    );
  }
  if (packageVersion !== version) {
    return refuse(
      `package.json at ${short} says ${show(packageVersion)}, but #${number} releases ${version}`,
    );
  }
  const tagged = own(tags, `v${version}`);
  if (tagged === sha) return { release: true, version, pr: number, tagExists: true };
  if (tagged !== undefined) {
    return refuse(
      `tag v${version} already points at ${show(tagged)}, not at this merge ${sha}; refusing to move it`,
    );
  }
  return { release: true, version, pr: number, tagExists: false };
}

/** The first line of each commit message of a pull request, page by page. */
async function pullCommitSubjects(repo, number, getJson) {
  const subjects = [];
  for (let page = 1; page <= PR_COMMIT_PAGES; page++) {
    const batch = await getJson(
      `repos/${repo}/pulls/${number}/commits?per_page=${PR_COMMITS_PER_PAGE}&page=${page}`,
    );
    if (!Array.isArray(batch)) throw new Error(`the commits of #${number} are not a list`);
    for (const c of batch) {
      const message = c?.commit?.message;
      if (typeof message === "string") subjects.push(message.split("\n", 1)[0]);
    }
    if (batch.length < PR_COMMITS_PER_PAGE) break;
  }
  return subjects;
}

/** The commit a tag points at (annotated tags dereferenced), or null when there is no such tag. */
async function tagCommit(repo, tag, getJson) {
  const refs = await getJson(`repos/${repo}/git/matching-refs/tags/${tag}`);
  if (refs === null) return null; // a 404 is "no such tag"
  if (!Array.isArray(refs)) throw new Error(`the refs matching ${tag} are not a list`);
  const ref = refs.find((r) => r?.ref === `refs/tags/${tag}`);
  if (!ref) return null;
  let object = ref.object;
  for (let i = 0; i < TAG_DEREF_LIMIT && object?.type === "tag"; i++) {
    if (!SHA_RE.test(String(object.sha))) break;
    object = (await getJson(`repos/${repo}/git/tags/${object.sha}`))?.object;
  }
  if (object?.type !== "commit" || !SHA_RE.test(String(object.sha))) {
    throw new Error(`tag ${tag} does not resolve to a commit`);
  }
  return object.sha;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read what `detectRelease` needs from GitHub. Read-only; every read goes through `getJson`
 * (an API path -> parsed JSON, or null for a 404), so tests run offline.
 *
 * @param {{repo: string, sha: string, packageVersion: unknown,
 *   getJson: (apiPath: string) => any, sleep?: (ms: number) => Promise<unknown>}} opts
 */
export async function gatherReleaseInput({ repo, sha, packageVersion, getJson, sleep = delay }) {
  if (typeof repo !== "string" || !REPO_RE.test(repo) || /(^|\/)\.+(\/|$)/.test(repo)) {
    throw new Error(`not an owner/name: ${show(repo)}`);
  }
  if (typeof sha !== "string" || !SHA_RE.test(sha))
    throw new Error(`not a commit SHA: ${show(sha)}`);

  let listed = [];
  for (let attempt = 1; attempt <= PULLS_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(PULLS_RETRY_MS);
    listed = await getJson(`repos/${repo}/commits/${sha}/pulls`);
    if (!Array.isArray(listed))
      throw new Error(`the pull requests associated with ${sha} are not a list`);
    if (listed.length > 0) break;
  }

  const pulls = [];
  /** @type {Record<string, string[]>} */
  const commits = {};
  /** @type {Record<string, string>} */
  const tags = {};
  for (const entry of listed) {
    if (!releaseBranchVersion(entry?.head?.ref)) {
      pulls.push(entry);
      continue;
    }
    if (!Number.isSafeInteger(entry.number) || entry.number < 1) {
      throw new Error(`pull request number is not a positive integer: ${show(entry.number)}`);
    }
    // The list's schema does not promise merge_commit_sha; Get a pull request does.
    const full = await getJson(`repos/${repo}/pulls/${entry.number}`);
    if (full === null || typeof full !== "object")
      throw new Error(`#${entry.number} could not be read`);
    pulls.push(full);
    const version = releaseBranchVersion(full.head?.ref);
    if (!version || !isMerged(full) || full.merge_commit_sha !== sha) continue;
    commits[String(entry.number)] = await pullCommitSubjects(repo, entry.number, getJson);
    const tag = `v${version}`;
    if (!Object.hasOwn(tags, tag)) {
      const at = await tagCommit(repo, tag, getJson);
      if (at !== null) tags[tag] = at;
    }
  }
  return { sha, pulls, commits, packageVersion, tags };
}

/** `gh api <path>` as parsed JSON; null for a 404. Uses the GH_TOKEN of the environment. */
export function ghJson(apiPath) {
  const r = spawnSync("gh", ["api", apiPath], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw new Error(`gh api ${apiPath}: ${r.error.message}`);
  if (r.status !== 0) {
    if (/\(HTTP 404\)/.test(r.stderr || "")) return null;
    throw new Error(
      `gh api ${apiPath} failed (exit ${r.status}): ${(r.stderr || "").trim().slice(0, 300)}`,
    );
  }
  return JSON.parse(r.stdout);
}

/**
 * The command. Returns the exit code.
 *
 * @param {string[]} argv
 * @param {{getJson?: (apiPath: string) => any, sleep?: (ms: number) => Promise<unknown>,
 *   env?: Record<string, string|undefined>, out?: (s: string) => void}} [deps]
 */
export async function main(argv, deps = {}) {
  const { getJson = ghJson, sleep = delay, env = process.env } = deps;
  const out = deps.out ?? ((s) => process.stdout.write(s));
  let args;
  try {
    ({ values: args } = parseArgs({
      args: argv,
      options: {
        repo: { type: "string" },
        sha: { type: "string" },
        package: { type: "string", default: "package.json" },
        expect: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
    if (!args.repo || !args.sha) throw new Error("--repo and --sha are required");
    if (args.expect !== undefined && !VERSION_RE.test(args.expect)) {
      throw new Error(`--expect takes X.Y.Z, got ${show(args.expect)}`);
    }
  } catch (err) {
    out(`::error::release_detect: ${err.message}\n`);
    return 2;
  }

  let packageVersion;
  try {
    packageVersion = JSON.parse(fs.readFileSync(args.package, "utf8"))?.version;
  } catch (err) {
    out(`::error::release_detect: cannot read ${args.package}: ${err.message}\n`);
    return 2;
  }

  // `any`: without strictNullChecks tsc does not narrow the union on `release`.
  /** @type {any} */
  let decision;
  try {
    decision = detectRelease(
      await gatherReleaseInput({ repo: args.repo, sha: args.sha, packageVersion, getJson, sleep }),
    );
  } catch (err) {
    out(`::error::release_detect could not read GitHub: ${err.message}\n`);
    return 2;
  }

  out(`${JSON.stringify(decision)}\n`);
  // Only validated values reach $GITHUB_OUTPUT: digits and dots, a boolean, an integer.
  const version = decision.release && VERSION_RE.test(decision.version) ? decision.version : "";
  const outputs = [
    `release_version=${version}`,
    `tag_exists=${decision.release && decision.tagExists === true}`,
    `pr=${decision.release ? decision.pr : ""}`,
  ];
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${outputs.join("\n")}\n`);

  if (!decision.release && decision.refuse) {
    out(`::error::${decision.reason}\n`);
    return 1;
  }
  if (args.expect !== undefined && !(decision.release && decision.version === args.expect)) {
    const got = decision.release ? `v${decision.version}` : `no release (${decision.reason})`;
    out(
      `::error::expected a release of v${args.expect} at ${args.sha}, found ${got}; refusing to tag.\n`,
    );
    return 1;
  }
  if (decision.release) {
    const tagged = decision.tagExists ? ", already tagged at this merge" : "";
    out(`::notice::Release-PR merge detected: v${decision.version} (#${decision.pr})${tagged}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
