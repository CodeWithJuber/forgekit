// Release-merge detection for .github/workflows/bump.yml. Offline: every GitHub read goes
// through an injected getter (or a fake `gh` on PATH for the one end-to-end run).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  detectRelease,
  gatherReleaseInput,
  main,
  PR_COMMIT_PAGES,
  PR_COMMITS_PER_PAGE,
  PULLS_ATTEMPTS,
  releaseBranchVersion,
} from "../scripts/release_detect.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/release_detect.mjs", import.meta.url));
const REPO = "CodeWithJuber/forgekit";
// PR #347 (v2.2.0), from the review evidence (01-release/commit-and-package.json): the merge,
// its 2nd parent (master merged into the release branch), and the release commit one deeper.
const MERGE = "77790481436fe974ca6e950457f794c9ca278140";
const SECOND_PARENT = "3ab6d0fa606f33cad63cd6c88d2e7b8f51de7599";
const RELEASE_COMMIT = "4979b71a2e82f8022db91f687d6293437b925234";
const ELSEWHERE = "1b5f420ce1933077dd270a5cb6719f1bc5f91174";
const TAG_OBJECT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

/** A GitHub pull request object, as Get a pull request returns it. */
function pull(over = {}) {
  const { head = "release/v2.2.0", base = "master", headRepo = REPO, ...rest } = over;
  return {
    number: 347,
    state: "closed",
    merged: true,
    merged_at: "2026-11-30T10:00:00Z",
    merge_commit_sha: MERGE,
    base: { ref: base, repo: { full_name: REPO } },
    head: { ref: head, repo: headRepo === null ? null : { full_name: headRepo } },
    ...rest,
  };
}

/** The decision input for one release-branch pull request. */
function input(over = {}) {
  return {
    sha: MERGE,
    pulls: [pull()],
    commits: { 347: ["Merge branch 'master' into release/v2.2.0", "chore(release): v2.2.0"] },
    packageVersion: "2.2.0",
    tags: {},
    ...over,
  };
}

test("releaseBranchVersion reads only release/vX.Y.Z", () => {
  assert.equal(releaseBranchVersion("release/v2.2.0"), "2.2.0");
  assert.equal(releaseBranchVersion("release/v10.0.12"), "10.0.12");
  for (const ref of [
    "release/2.2.0",
    "release/v2.2",
    "release/v2.2.0-rc.1",
    "hotfix/v2.2.0",
    "xrelease/v2.2.0",
    "release/v2.2.0\n",
    "",
    null,
    undefined,
    42,
  ]) {
    assert.equal(releaseBranchVersion(ref), null, String(ref));
  }
});

test("a clean release merge is a release", () => {
  const d = detectRelease(input({ commits: { 347: ["chore(release): v2.2.0"] } }));
  assert.deepEqual(d, { release: true, version: "2.2.0", pr: 347, tagExists: false });
});

test("PR #347 shape: release branch updated from master is still a release", () => {
  // The old rule read the merge's 2nd parent subject; here it is the master merge, not the
  // release commit, which is why v2.2.0 was never tagged.
  const commits = {
    347: [
      "chore(release): v2.2.0", // RELEASE_COMMIT
      "Merge branch 'master' into release/v2.2.0", // SECOND_PARENT
    ],
  };
  const d = detectRelease(input({ commits }));
  assert.equal(d.release, true);
  assert.equal(d.version, "2.2.0");
  assert.equal(d.pr, 347);
});

test("list-shaped pull requests (merged_at, no merged flag) are read as merged", () => {
  const p = pull();
  delete p.merged;
  assert.equal(detectRelease(input({ pulls: [p] })).release, true);
  p.merged_at = null;
  assert.equal(detectRelease(input({ pulls: [p] })).release, false);
});

test("a re-run with the tag already on this merge is idempotent", () => {
  const d = detectRelease(input({ tags: { "v2.2.0": MERGE } }));
  assert.deepEqual(d, { release: true, version: "2.2.0", pr: 347, tagExists: true });
});

test("a tag on another commit refuses with a clear reason", () => {
  const d = detectRelease(input({ tags: { "v2.2.0": ELSEWHERE } }));
  assert.equal(d.release, false);
  assert.equal(d.refuse, true);
  assert.match(d.reason, /tag v2\.2\.0 already points at/);
  assert.match(d.reason, new RegExp(ELSEWHERE));
});

test("a non-release merge is not a release and does not refuse", () => {
  const d = detectRelease(
    input({ pulls: [pull({ number: 349, head: "claude/wave-5" })], commits: {} }),
  );
  assert.equal(d.release, false);
  assert.equal(d.refuse, undefined);
  assert.match(d.reason, /release\/vX\.Y\.Z/);
  assert.equal(detectRelease(input({ pulls: [] })).release, false);
  assert.equal(detectRelease(input({ pulls: [] })).refuse, undefined);
});

test("another head branch or another base is not a release", () => {
  for (const p of [
    pull({ head: "release/2.2.0" }),
    pull({ head: "hotfix/v2.2.0" }),
    pull({ head: "release/v2.2.0-rc.1" }),
    pull({ base: "develop" }),
    pull({ base: "release/v2.1.0" }),
  ]) {
    const d = detectRelease(input({ pulls: [p] }));
    assert.equal(d.release, false, JSON.stringify(p.head.ref + p.base.ref));
    assert.equal(d.refuse, undefined);
  }
});

test("a release branch from another repository is not a release", () => {
  for (const headRepo of ["someone/forgekit", null]) {
    const d = detectRelease(input({ pulls: [pull({ headRepo })] }));
    assert.equal(d.release, false);
    assert.equal(d.refuse, undefined);
    assert.match(d.reason, /another repository/);
  }
  // Repository names compare without case, as GitHub's do.
  const d = detectRelease(input({ pulls: [pull({ headRepo: REPO.toLowerCase() })] }));
  assert.equal(d.release, true);
});

test("a release pull request not merged as the pushed commit is not a release", () => {
  for (const p of [
    pull({ merged: false, merged_at: null }),
    pull({ merge_commit_sha: SECOND_PARENT }),
    pull({ merge_commit_sha: null }),
  ]) {
    const d = detectRelease(input({ pulls: [p] }));
    assert.equal(d.release, false);
    assert.equal(d.refuse, undefined);
  }
});

test("a version mismatch refuses", () => {
  for (const packageVersion of ["2.1.0", "2.2.1", "v2.2.0", null, undefined, 220]) {
    const d = detectRelease(input({ packageVersion }));
    assert.equal(d.release, false);
    assert.equal(d.refuse, true, String(packageVersion));
    assert.match(d.reason, /package\.json/);
  }
});

test("a release branch without its chore(release) commit refuses", () => {
  for (const commits of [
    { 347: ["feat: something"] },
    { 347: ["chore(release): v2.1.0"] },
    { 347: ["chore(release): v2.2.0 extra"] },
    { 347: [] },
    {},
    { 347: "chore(release): v2.2.0" },
  ]) {
    const d = detectRelease(input({ commits }));
    assert.equal(d.release, false);
    assert.equal(d.refuse, true, JSON.stringify(commits));
  }
  // A CRLF subject or trailing blanks still match.
  assert.equal(
    detectRelease(input({ commits: { 347: ["chore(release): v2.2.0\r"] } })).release,
    true,
  );
});

test("two qualifying pull requests refuse", () => {
  const d = detectRelease(input({ pulls: [pull(), pull({ number: 348 })] }));
  assert.equal(d.refuse, true);
  assert.match(d.reason, /more than one/);
});

test("malformed input refuses instead of guessing", () => {
  for (const bad of [
    null,
    "x",
    input({ sha: "HEAD" }),
    input({ sha: MERGE.toUpperCase() }),
    input({ sha: `${MERGE}\n` }),
    input({ pulls: "nope" }),
    input({ pulls: [pull({ number: "347" })] }),
    input({ pulls: [pull({ number: -1 })] }),
  ]) {
    const d = detectRelease(bad);
    assert.equal(d.release, false);
    assert.equal(d.refuse, true, JSON.stringify(bad)?.slice(0, 80));
  }
  // Junk entries in the list are skipped, not trusted.
  assert.equal(detectRelease(input({ pulls: [null, 7, "x", pull()] })).release, true);
});

test("prototype keys never count as commits or tags", () => {
  const inheritedCommits = Object.create({ 347: ["chore(release): v2.2.0"] });
  assert.equal(detectRelease(input({ commits: inheritedCommits })).refuse, true);
  const inheritedTags = Object.create({ "v2.2.0": ELSEWHERE });
  assert.equal(detectRelease(input({ tags: inheritedTags })).release, true);
  const parsed = JSON.parse('{"__proto__": {"v2.2.0": "x"}, "constructor": "y"}');
  assert.equal(detectRelease(input({ tags: parsed })).tagExists, false);
});

test("huge input stays fast", () => {
  const many = Array.from({ length: 20000 }, (_, i) => pull({ number: i + 1000, head: `f/${i}` }));
  const t0 = Date.now();
  const d = detectRelease(input({ pulls: [...many, pull()], packageVersion: "9".repeat(5000) }));
  assert.equal(d.refuse, true);
  assert.ok(d.reason.length < 600, "reasons are bounded");
  assert.ok(Date.now() - t0 < 2000);
});

// ---------------------------------------------------------------------------
// gathering (fake GitHub)
// ---------------------------------------------------------------------------

/** A fake read-only GitHub: path -> JSON, every call recorded. Unknown paths are a 404. */
function fakeGitHub(routes) {
  const calls = [];
  const getJson = async (p) => {
    calls.push(p);
    const r = routes[p];
    if (typeof r === "function") return r(calls.filter((c) => c === p).length);
    return r === undefined ? null : structuredClone(r);
  };
  return { calls, getJson };
}

const commitPage = (subjects) =>
  subjects.map((s, i) => ({ sha: `${i}`.padStart(40, "c"), commit: { message: s } }));

function pr347Routes(over = {}) {
  const listed = pull();
  delete listed.merged;
  return {
    [`repos/${REPO}/commits/${MERGE}/pulls`]: [listed],
    [`repos/${REPO}/pulls/347`]: pull(),
    [`repos/${REPO}/pulls/347/commits?per_page=${PR_COMMITS_PER_PAGE}&page=1`]: [
      { sha: RELEASE_COMMIT, commit: { message: "chore(release): v2.2.0\n\nbody line" } },
      { sha: SECOND_PARENT, commit: { message: "Merge branch 'master' into release/v2.2.0" } },
    ],
    [`repos/${REPO}/git/matching-refs/tags/v2.2.0`]: [],
    ...over,
  };
}

test("gather + detect: the PR #347 shape is a release", async () => {
  const gh = fakeGitHub(pr347Routes());
  const got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.deepEqual(got.commits, {
    347: ["chore(release): v2.2.0", "Merge branch 'master' into release/v2.2.0"],
  });
  assert.deepEqual(got.tags, {});
  assert.deepEqual(detectRelease(got), {
    release: true,
    version: "2.2.0",
    pr: 347,
    tagExists: false,
  });
  // Read-only and narrow: nothing but these four reads.
  assert.equal(gh.calls.length, 4);
});

test("gather: matching refs are filtered to the exact tag and annotated tags dereferenced", async () => {
  const gh = fakeGitHub(
    pr347Routes({
      [`repos/${REPO}/git/matching-refs/tags/v2.2.0`]: [
        { ref: "refs/tags/v2.2.0-rc1", object: { type: "commit", sha: ELSEWHERE } },
        { ref: "refs/tags/v2.2.0", object: { type: "tag", sha: TAG_OBJECT } },
        { ref: "refs/tags/v2.2.01", object: { type: "commit", sha: ELSEWHERE } },
      ],
      [`repos/${REPO}/git/tags/${TAG_OBJECT}`]: { object: { type: "commit", sha: MERGE } },
    }),
  );
  const got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.deepEqual(got.tags, { "v2.2.0": MERGE });
  assert.equal(detectRelease(got).tagExists, true);
});

test("gather: a 404 for the tag lookup means no tag", async () => {
  const routes = pr347Routes();
  delete routes[`repos/${REPO}/git/matching-refs/tags/v2.2.0`];
  const gh = fakeGitHub(routes);
  const got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.deepEqual(got.tags, {});
});

test("gather: pull request commits are read page by page, at most the API cap", async () => {
  const full = Array.from({ length: PR_COMMITS_PER_PAGE }, (_, i) => `fix: ${i}`);
  const page = (n) => `repos/${REPO}/pulls/347/commits?per_page=${PR_COMMITS_PER_PAGE}&page=${n}`;
  let gh = fakeGitHub(
    pr347Routes({
      [page(1)]: commitPage(full),
      [page(2)]: commitPage(["chore(release): v2.2.0"]),
    }),
  );
  let got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.equal(got.commits[347].length, PR_COMMITS_PER_PAGE + 1);
  assert.equal(detectRelease(got).release, true);
  assert.equal(gh.calls.filter((c) => c.includes("/commits?")).length, 2);

  const routes = pr347Routes();
  for (let n = 1; n <= PR_COMMIT_PAGES + 2; n++) routes[page(n)] = commitPage(full);
  gh = fakeGitHub(routes);
  got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.equal(gh.calls.filter((c) => c.includes("/commits?")).length, PR_COMMIT_PAGES);
});

test("gather: an empty association is retried a bounded number of times", async () => {
  const list = `repos/${REPO}/commits/${MERGE}/pulls`;
  const routes = pr347Routes();
  const listed = routes[list];
  routes[list] = (n) => (n < 3 ? [] : listed);
  let sleeps = [];
  let gh = fakeGitHub(routes);
  let got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(sleeps.length, 2);
  assert.equal(detectRelease(got).release, true);

  sleeps = [];
  gh = fakeGitHub({ [list]: [] });
  got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(gh.calls.length, PULLS_ATTEMPTS);
  assert.equal(sleeps.length, PULLS_ATTEMPTS - 1);
  assert.equal(detectRelease(got).release, false);
});

test("gather: a non-release merge costs one read", async () => {
  const gh = fakeGitHub({
    [`repos/${REPO}/commits/${MERGE}/pulls`]: [pull({ number: 349, head: "claude/wave-5" })],
  });
  const got = await gatherReleaseInput({
    repo: REPO,
    sha: MERGE,
    packageVersion: "2.2.0",
    getJson: gh.getJson,
    sleep: async () => {},
  });
  assert.equal(gh.calls.length, 1);
  assert.equal(detectRelease(got).release, false);
});

test("gather: hostile arguments and responses are rejected before any read", async () => {
  const gh = fakeGitHub({});
  for (const [repo, sha] of [
    ["../../x", MERGE],
    ["../x", MERGE],
    ["o/..", MERGE],
    ["a/b/c", MERGE],
    ["a b/c", MERGE],
    [REPO, "HEAD"],
    [REPO, `${MERGE}?x=1`],
  ]) {
    await assert.rejects(
      gatherReleaseInput({ repo, sha, packageVersion: "2.2.0", getJson: gh.getJson }),
    );
  }
  assert.equal(gh.calls.length, 0);
  // A list that is not a list, or a tag that resolves to a junk SHA, fails loudly.
  await assert.rejects(
    gatherReleaseInput({
      repo: REPO,
      sha: MERGE,
      packageVersion: "2.2.0",
      getJson: fakeGitHub({ [`repos/${REPO}/commits/${MERGE}/pulls`]: { message: "x" } }).getJson,
      sleep: async () => {},
    }),
    /pull requests/,
  );
  await assert.rejects(
    gatherReleaseInput({
      repo: REPO,
      sha: MERGE,
      packageVersion: "2.2.0",
      getJson: fakeGitHub(
        pr347Routes({
          [`repos/${REPO}/git/matching-refs/tags/v2.2.0`]: [
            { ref: "refs/tags/v2.2.0", object: { type: "tag", sha: "../../../x" } },
          ],
        }),
      ).getJson,
      sleep: async () => {},
    }),
    /tag v2\.2\.0/,
  );
});

// ---------------------------------------------------------------------------
// command
// ---------------------------------------------------------------------------

function cliFixture(t, version = "2.2.0") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-release-detect-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, "package.json");
  fs.writeFileSync(pkg, JSON.stringify({ name: "x", version }));
  const output = path.join(dir, "output");
  fs.writeFileSync(output, "");
  let printed = "";
  return {
    dir,
    pkg,
    output,
    printed: () => printed,
    outputs: () => fs.readFileSync(output, "utf8"),
    deps: (routes) => ({
      getJson: fakeGitHub(routes).getJson,
      sleep: async () => {},
      env: { GITHUB_OUTPUT: output },
      out: (s) => {
        printed += s;
      },
    }),
  };
}

test("command: a release writes its outputs and exits 0", async (t) => {
  const f = cliFixture(t);
  const code = await main(
    ["--repo", REPO, "--sha", MERGE, "--package", f.pkg],
    f.deps(pr347Routes()),
  );
  assert.equal(code, 0);
  assert.equal(f.outputs(), "release_version=2.2.0\ntag_exists=false\npr=347\n");
  assert.match(f.printed(), /::notice::Release-PR merge detected: v2\.2\.0 \(#347\)/);
  assert.equal(JSON.parse(f.printed().split("\n")[0]).release, true);
});

test("command: not a release writes an empty version and exits 0", async (t) => {
  const f = cliFixture(t);
  const code = await main(
    ["--repo", REPO, "--sha", MERGE, "--package", f.pkg],
    f.deps({ [`repos/${REPO}/commits/${MERGE}/pulls`]: [pull({ head: "feat/x" })] }),
  );
  assert.equal(code, 0);
  assert.equal(f.outputs(), "release_version=\ntag_exists=false\npr=\n");
});

test("command: a refusal prints ::error:: and exits 1", async (t) => {
  const f = cliFixture(t, "2.1.0");
  const code = await main(
    ["--repo", REPO, "--sha", MERGE, "--package", f.pkg],
    f.deps(pr347Routes()),
  );
  assert.equal(code, 1);
  assert.match(f.printed(), /::error::package\.json/);
  assert.equal(f.outputs(), "release_version=\ntag_exists=false\npr=\n");
});

test("command: --expect guards the finalize phase", async (t) => {
  const f = cliFixture(t);
  const routes = pr347Routes({
    [`repos/${REPO}/git/matching-refs/tags/v2.2.0`]: [
      { ref: "refs/tags/v2.2.0", object: { type: "commit", sha: MERGE } },
    ],
  });
  assert.equal(
    await main(
      ["--repo", REPO, "--sha", MERGE, "--package", f.pkg, "--expect", "2.2.0"],
      f.deps(routes),
    ),
    0,
  );
  assert.match(f.outputs(), /tag_exists=true/);
  assert.equal(
    await main(
      ["--repo", REPO, "--sha", MERGE, "--package", f.pkg, "--expect", "2.3.0"],
      f.deps(routes),
    ),
    1,
  );
  assert.match(f.printed(), /::error::expected a release of v2\.3\.0/);
  // --expect on a push that is not a release fails too.
  assert.equal(
    await main(
      ["--repo", REPO, "--sha", MERGE, "--package", f.pkg, "--expect", "2.2.0"],
      f.deps({ [`repos/${REPO}/commits/${MERGE}/pulls`]: [] }),
    ),
    1,
  );
});

test("command: bad arguments, unreadable package.json and failed reads exit 2", async (t) => {
  const f = cliFixture(t);
  const deps = f.deps(pr347Routes());
  assert.equal(await main(["--sha", MERGE, "--package", f.pkg], deps), 2);
  assert.equal(await main(["--repo", REPO, "--package", f.pkg], deps), 2);
  assert.equal(await main(["--repo", REPO, "--sha", MERGE, "--bogus"], deps), 2);
  assert.equal(
    await main(["--repo", REPO, "--sha", MERGE, "--package", f.pkg, "--expect", "v2.2.0"], deps),
    2,
  );
  assert.equal(
    await main(["--repo", REPO, "--sha", MERGE, "--package", path.join(f.dir, "nope.json")], deps),
    2,
  );
  const failing = {
    ...deps,
    getJson: async () => {
      throw new Error("HTTP 502");
    },
  };
  assert.equal(await main(["--repo", REPO, "--sha", MERGE, "--package", f.pkg], failing), 2);
  assert.match(f.printed(), /::error::.*HTTP 502/);
  assert.equal(f.outputs(), "");
});

test("end to end: the script reads GitHub through gh api", {
  skip: process.platform === "win32",
}, (t) => {
  const f = cliFixture(t);
  const bin = path.join(f.dir, "bin");
  const data = path.join(f.dir, "api");
  fs.mkdirSync(bin);
  fs.mkdirSync(data);
  for (const [route, body] of Object.entries(pr347Routes())) {
    fs.writeFileSync(path.join(data, encodeURIComponent(route)), JSON.stringify(body));
  }
  // A fake gh: `gh api <path>` prints the stored JSON, or fails like gh does on a 404.
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/bash
[ "$1" = api ] || exit 9
printf '%s\\n' "$2" >> "$FAKE_GH_LOG"
f="$FAKE_GH_DATA/$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$2")"
if [ -f "$f" ]; then cat "$f"; else echo '{"message":"Not Found"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi
`,
    { mode: 0o755 },
  );
  const log = path.join(f.dir, "gh.log");
  const r = spawnSync(
    process.execPath,
    [SCRIPT, "--repo", REPO, "--sha", MERGE, "--package", f.pkg],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        FAKE_GH_DATA: data,
        FAKE_GH_LOG: log,
        GITHUB_OUTPUT: f.output,
      },
      timeout: 20000,
    },
  );
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(f.outputs(), "release_version=2.2.0\ntag_exists=false\npr=347\n");
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 4);
});
