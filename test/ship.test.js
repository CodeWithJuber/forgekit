// forge ship with a scripted git/gh: refusals, PR create vs reuse, check buckets, the watch
// loop and its failure report. No real git remote or GitHub call is made.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  bucketOf,
  parseDuration,
  preflightShip,
  pushAndOpen,
  secretsInDiff,
  watchChecks,
} from "../src/ship.js";
import { fakeAnthropic } from "./_fixtures.js";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const no = (stderr = "") => ({ status: 1, stdout: "", stderr });

/** A runner that answers from a table of `cmd args…` prefixes and records every call. */
function scripted(table) {
  const calls = [];
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    for (const [prefix, answer] of table)
      if (line.startsWith(prefix)) return typeof answer === "function" ? answer(line) : answer;
    return ok();
  };
  return { run, calls };
}

const cleanRepo = (extra = []) => [
  ["git rev-parse --abbrev-ref HEAD", ok("feature/x\n")],
  ["git symbolic-ref --short refs/remotes/origin/HEAD", ok("origin/main\n")],
  ["git status --porcelain", ok("")],
  ["git rev-list --count", ok("2\n")],
  ["git diff --unified=0", ok("+++ b/src/a.js\n@@ -0,0 +1 @@\n+const a = 1;\n")],
  ...extra,
];

test("a clean feature branch passes the preflight, verify included", () => {
  const { run } = scripted(cleanRepo());
  const r = preflightShip("/repo", { run, verify: () => ok() });
  assert.deepEqual(r.refusals, []);
  assert.equal(r.branch, "feature/x");
  assert.equal(r.base, "main");
  assert.equal(r.ahead, 2);
  assert.equal(r.verdict, "PASS");
});

test("the preflight refuses the base branch, a dirty tree, an empty diff and a failed verify", () => {
  const onMain = scripted([
    ["git rev-parse --abbrev-ref HEAD", ok("main\n")],
    ...cleanRepo().slice(1),
  ]);
  assert.match(preflightShip("/r", { run: onMain.run }).refusals.join(), /base branch/);
  const dirty = scripted([["git status --porcelain", ok(" M src/a.js\n")], ...cleanRepo()]);
  assert.match(preflightShip("/r", { run: dirty.run }).refusals.join(), /never commits/);
  const empty = scripted([["git rev-list --count", ok("0\n")], ...cleanRepo()]);
  assert.match(preflightShip("/r", { run: empty.run }).refusals.join(), /nothing to ship/);
  const failing = scripted(cleanRepo());
  const r = preflightShip("/r", { run: failing.run, verify: () => no() });
  assert.match(r.refusals.join(), /did not PASS/);
  const detached = scripted([["git rev-parse --abbrev-ref HEAD", ok("HEAD\n")], ...cleanRepo()]);
  assert.match(preflightShip("/r", { run: detached.run }).refusals.join(), /detached/);
});

test("a secret in the commits is refused by location, and the value is never printed", () => {
  const key = fakeAnthropic("AAAAbbbbCCCCddddEEEEffff");
  const diff = `+++ b/config.js\n@@ -0,0 +3,2 @@\n+const ok = 1;\n+const k = "${key}";\n`;
  assert.deepEqual(secretsInDiff(diff), [{ file: "config.js", line: 4 }]);
  const { run } = scripted([["git diff --unified=0", ok(diff)], ...cleanRepo()]);
  const r = preflightShip("/r", { run, verify: () => ok() });
  assert.match(r.refusals.join(), /config\.js:4/);
  assert.doesNotMatch(r.refusals.join(), /AAAAbbbb/);
  assert.equal(r.verdict, "not run", "verify is skipped once something already refuses");
});

test("pushAndOpen pushes without force and reuses an open PR", () => {
  const { run, calls } = scripted([
    [
      "gh pr view feature/x",
      ok(JSON.stringify({ number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN" })),
    ],
  ]);
  const r = pushAndOpen("/r", { branch: "feature/x", base: "main", run });
  assert.deepEqual(r, {
    ok: true,
    created: false,
    number: 7,
    url: "https://github.com/o/r/pull/7",
  });
  assert.equal(calls[0], "git push -u origin feature/x");
  assert.ok(!calls.some((c) => c.includes("--force")));
  assert.ok(!calls.some((c) => c.startsWith("gh pr create")));
});

test("pushAndOpen creates a PR when none is open, as a draft when asked", () => {
  const { run, calls } = scripted([
    ["gh pr view", no("no pull requests found")],
    ["gh pr create", ok("https://github.com/o/r/pull/12\n")],
  ]);
  const r = pushAndOpen("/r", { branch: "f", base: "main", draft: true, run });
  assert.equal(r.number, 12);
  assert.equal(r.created, true);
  assert.ok(calls.includes("gh pr create --base main --head f --fill --draft"));
  const failedPush = scripted([["git push", no("rejected")]]);
  assert.equal(pushAndOpen("/r", { branch: "f", base: "main", run: failedPush.run }).ok, false);
});

test("bucketOf reads check runs and commit statuses", () => {
  assert.equal(bucketOf({ __typename: "CheckRun", status: "IN_PROGRESS" }), "pending");
  assert.equal(
    bucketOf({ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }),
    "pass",
  );
  assert.equal(
    bucketOf({ __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" }),
    "skipping",
  );
  assert.equal(
    bucketOf({ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }),
    "fail",
  );
  assert.equal(bucketOf({ __typename: "StatusContext", state: "PENDING" }), "pending");
  assert.equal(bucketOf({ __typename: "StatusContext", state: "ERROR" }), "fail");
});

test("watchChecks waits out pending checks, then reports green", async () => {
  let polls = 0;
  const { run } = scripted([
    [
      "gh pr view 7 --json statusCheckRollup",
      () => {
        polls++;
        const status = polls < 3 ? "IN_PROGRESS" : "COMPLETED";
        return ok(
          JSON.stringify({
            statusCheckRollup: [
              { __typename: "CheckRun", name: "ci", status, conclusion: "SUCCESS" },
            ],
          }),
        );
      },
    ],
  ]);
  const r = await watchChecks("/r", 7, { run, sleep: async () => {} });
  assert.equal(r.state, "green");
  assert.equal(polls, 3);
});

test("a failing check writes the redacted log tail to .forge/ship/pr-<n>.md", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-ship-"));
  const key = fakeAnthropic("AAAAbbbbCCCCddddEEEEffff");
  const { run } = scripted([
    [
      "gh pr view 9 --json statusCheckRollup",
      ok(
        JSON.stringify({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              name: "test",
              status: "COMPLETED",
              conclusion: "FAILURE",
              detailsUrl: "https://github.com/o/r/actions/runs/555/job/1",
            },
            { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
          ],
        }),
      ),
    ],
    ["gh run view 555 --log-failed", ok(`step 1\nAssertionError: expected 2\ntoken ${key}\n`)],
  ]);
  const r = await watchChecks(root, 9, { run, sleep: async () => {} });
  assert.equal(r.state, "failing");
  assert.equal(r.report, join(root, ".forge", "ship", "pr-9.md"));
  const md = readFileSync(r.report, "utf8");
  assert.match(md, /## test/);
  assert.match(md, /AssertionError: expected 2/);
  assert.doesNotMatch(md, /AAAAbbbb/, "secrets in CI logs are redacted");
  assert.ok(!md.includes("## lint"), "passing checks are not reported");
});

test("watchChecks times out with checks still pending", async () => {
  let t = 0;
  const { run } = scripted([
    [
      "gh pr view",
      ok(
        JSON.stringify({
          statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "QUEUED" }],
        }),
      ),
    ],
  ]);
  const r = await watchChecks("/r", 1, {
    run,
    timeoutMs: 1000,
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    intervalMs: 400,
  });
  assert.equal(r.state, "timeout");
  assert.ok(!existsSync(join("/r", ".forge")));
});

test("parseDuration reads s/m/h and plain minutes", () => {
  assert.equal(parseDuration("90s", 0), 90_000);
  assert.equal(parseDuration("30m", 0), 1_800_000);
  assert.equal(parseDuration("2h", 0), 7_200_000);
  assert.equal(parseDuration("5", 0), 300_000);
  assert.equal(parseDuration("soon", 42), 42);
});

test("defaultBranch asks the remote when origin/HEAD is not a symbolic ref", async () => {
  const { defaultBranch } = await import("../src/ship.js");
  const { run, calls } = scripted([
    ["git symbolic-ref", no("not a symbolic ref")],
    ["git ls-remote --symref origin HEAD", ok("ref: refs/heads/master\tHEAD\nabc123\tHEAD\n")],
  ]);
  assert.equal(defaultBranch("/r", run), "master");
  assert.ok(calls.some((c) => c.startsWith("git ls-remote")));
  const offline = scripted([
    ["git symbolic-ref", no()],
    ["git ls-remote", no()],
    ["git rev-parse", no()],
  ]);
  assert.equal(defaultBranch("/r", offline.run), "main");
});

test("an added line starting with '++ ' is scanned, not taken for a file header", () => {
  const key = fakeAnthropic("AAAAbbbbCCCCddddEEEEffff");
  const diff = [
    "diff --git a/notes.txt b/notes.txt",
    "--- a/notes.txt",
    "+++ b/notes.txt",
    "@@ -1,2 +1,3 @@",
    " keep",
    "--- removed line that starts with two dashes",
    `+++ ${key}`,
    "diff --git a/b.js b/b.js",
    "--- a/b.js",
    "+++ b/b.js",
    "@@ -0,0 +7 @@",
    `+const k = "${key}";`,
  ].join("\n");
  assert.deepEqual(secretsInDiff(diff), [
    { file: "notes.txt", line: 2 },
    { file: "b.js", line: 7 },
  ]);
});
