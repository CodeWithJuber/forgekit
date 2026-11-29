// forge ship — the flow from a working tree to a green pull request, against real git: a temp
// repository with a bare local remote, and a fake `gh` first on PATH (a small Node script that
// records its argv and answers from a fixture). Model calls never happen: the fixer and, where a
// test does not exercise it, the verifier are injected; the clock and sleep are injected so CI
// polling runs instantly.
import assert from "node:assert/strict";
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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  configuredChecks,
  detectChecks,
  pushArgs,
  readShipState,
  reviewReport,
  runShip,
  STAGES,
  shipExitCode,
  tokenize,
} from "../src/ship.js";
import { DISABLING, disablingFindings, tamperingFindings } from "../src/ship_guard.js";
import {
  autoCommitMessage,
  checkOutcome,
  composePrBody,
  inferRepro,
  prTitle,
  stripActionsPrefix,
  templateSections,
  withAttribution,
} from "../src/ship_text.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIP_CLI = pathToFileURL(join(HERE, "..", "src", "cli", "ship.js")).href;
// The fake gh is an executable script with a shebang, and ship spawns gh without a shell, which
// is also why a gh.cmd shim cannot stand in for it on Windows.
const POSIX_ONLY = process.platform === "win32" && "the fake gh is a POSIX executable script";

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), "utf8");
/** A GitHub-token-shaped string, assembled at run time so this file holds no credential. */
const fakeToken = () =>
  `gh${"p_"}${createHash("sha256").update("forge ship fixture").digest("hex").slice(0, 36)}`;
/** One `export const <name> = <value>;` line of a fixture module. */
const exportLine = (name, value) => `export const ${name} = ${JSON.stringify(value)};\n`;

// The repo's check: passes, unless a BROKEN file exists — then it fails with a noisy log.
const CHECK_JS = `const fs = require("node:fs");
if (process.env.SHIP_RUNS) fs.appendFileSync(process.env.SHIP_RUNS, "x");
if (fs.existsSync("BROKEN")) {
  for (let i = 0; i < 120; i++) console.log("ok " + i + " - unrelated passing case " + i);
  console.error("not ok 121 - adds numbers");
  console.error("  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 3 !== 4");
  console.error("      at TestContext.<anonymous> (test/app.test.js:7:10)");
  process.exit(1);
}
console.log("all checks passed");
`;
const APP_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { add } from "../src/app.js";

test("adds", () => {
  assert.equal(add(1, 2), 3);
  assert.equal(add(2, 2), 4);
});
`;

/** A repository on `main`, pushed to a bare local remote. */
function repo({
  checks = [{ name: "test", run: ["node", "check.js"] }],
  files = {},
  ship = {},
} = {}) {
  const root = tmp("forge-ship-");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "ship@example.com");
  git(root, "config", "user.name", "Ship Test");
  write(root, "check.js", CHECK_JS);
  write(root, "src/app.js", "export const add = (a, b) => a + b;\n");
  write(root, "test/app.test.js", APP_TEST);
  write(root, "README.md", "# demo\n");
  if (checks)
    write(root, ".forge/forge.config.json", JSON.stringify({ ship: { checks, ...ship } }));
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const remote = tmp("forge-ship-remote-");
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "-u", "origin", "main");
  return { root, remote };
}

/** A feature branch with one committed change. */
function feature(root, name, subject = "feat: add sub") {
  git(root, "switch", "-q", "-c", name);
  write(
    root,
    "src/app.js",
    "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n",
  );
  git(root, "commit", "-q", "-am", subject);
}

const PR_URL = "https://github.com/acme/demo/pull/7";
const LINK = "https://github.com/acme/demo/actions/runs/111/job/222";
const checksJson = (state) => JSON.stringify([{ name: "test (ubuntu-latest)", state, link: LINK }]);
const PENDING = { code: 8, stdout: checksJson("PENDING") };
const SUCCESS = { code: 0, stdout: checksJson("SUCCESS") };
const FAILURE = { code: 1, stdout: checksJson("FAILURE") };
const PREFIX = "test (ubuntu-latest)\tRun tests\t2026-11-29T10:00:00.0000000Z ";
const ACTIONS_LOG = [
  "##[group]Run npm test",
  "npm test",
  "##[endgroup]",
  "> demo@1.0.0 test",
  ...Array.from({ length: 150 }, (_, i) => `ok ${i} - unrelated passing case ${i}`),
  "not ok 151 - adds numbers",
  "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 3 !== 4",
  "      at TestContext.<anonymous> (test/app.test.js:7:10)",
  "##[error]Process completed with exit code 1.",
]
  .map((l) => PREFIX + l)
  .join("\n");
/** gh answers for a repo where everything works; override per test. */
const gh = (over = {}) => ({
  "--version": { stdout: "gh version 2.60.0\n" },
  "auth status": { code: 0, stderr: "Logged in to github.com\n" },
  "pr view": { code: 1, stderr: "no pull requests found for branch\n" },
  "pr create": { stdout: `${PR_URL}\n` },
  "pr checks": [PENDING, SUCCESS],
  "run view": { stdout: ACTIONS_LOG },
  ...over,
});

/** A fake `gh` in a fresh bin directory: records argv, answers from a fixture (a list answers
 *  successive calls of one subcommand, the last one repeating). */
function fakeGh(fixture) {
  const bin = tmp("forge-ship-bin-");
  const setFixture = (f) => writeFileSync(join(bin, "fixture.json"), JSON.stringify(f));
  setFixture(fixture);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const dir = ${JSON.stringify(bin)};
const args = process.argv.slice(2);
fs.appendFileSync(dir + "/calls.jsonl", JSON.stringify(args) + "\\n");
const fixture = JSON.parse(fs.readFileSync(dir + "/fixture.json", "utf8"));
const key = args[0] === "--version" ? "--version" : args.slice(0, 2).join(" ");
let counts = {};
try { counts = JSON.parse(fs.readFileSync(dir + "/counts.json", "utf8")); } catch {}
const n = counts[key] || 0;
counts[key] = n + 1;
fs.writeFileSync(dir + "/counts.json", JSON.stringify(counts));
let answer = fixture[key] || { code: 0, stdout: "" };
if (Array.isArray(answer)) answer = answer[Math.min(n, answer.length - 1)];
if (answer.stdout) process.stdout.write(answer.stdout);
if (answer.stderr) process.stderr.write(answer.stderr);
process.exit(answer.code || 0);
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const calls = () => {
    try {
      return read(bin, "calls.jsonl")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { bin, setFixture, calls, path: `${bin}${delimiter}${process.env.PATH}` };
}

/** A PATH with git and nothing else: no gh anywhere. */
function noGhPath() {
  const bin = tmp("forge-ship-nogh-");
  const real = (process.env.PATH ?? "")
    .split(delimiter)
    .map((d) => join(d, "git"))
    .find((p) => existsSync(p));
  symlinkSync(/** @type {string} */ (real), join(bin, "git"));
  return bin;
}

/** Run `fn` with PATH set to `path`. */
async function withPath(path, fn) {
  const saved = process.env.PATH;
  process.env.PATH = path;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
  }
}

/** Injected clock and sleep (polls run instantly), quiet log, no model. */
function deps(extra = {}) {
  let clock = 1_800_000_000_000;
  const logs = [];
  return {
    logs,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => logs.push(line),
    llm: async () => false,
    ...extra,
  };
}
const passVerify = async () => ({ ok: true, tests: { status: "PASS", executed: [] }, unknown: [] });

const subject = (root) => git(root, "log", "-1", "--format=%s");
const remoteSha = (remote, branch) => {
  try {
    return git(remote, "rev-parse", `refs/heads/${branch}`);
  } catch {
    return null;
  }
};

// ── preflight ────────────────────────────────────────────────────────────────────────

test("preflight on the default branch creates ship/<slug>; the commit waits for --commit or --commit-auto", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo({
    ship: { attribution: ["Co-Authored-By: Ship Bot <bot@example.com>"] },
  });
  write(
    root,
    "src/app.js",
    "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n",
  );
  write(
    root,
    "changelog.d/subtraction.md",
    "### Added\n\n- **Subtract two numbers with `sub(a, b)`.** It returns a − b.\n",
  );
  const init = git(root, "rev-parse", "HEAD");
  const fake = fakeGh(gh());

  const first = await withPath(fake.path, () => runShip(root, {}, deps()));
  assert.equal(first.stages.preflight.status, "done");
  assert.equal(first.stages.preflight.created, true);
  assert.equal(first.branch, "ship/subtraction");
  assert.equal(
    git(root, "branch", "--show-current"),
    "ship/subtraction",
    "shipping never happens on main",
  );
  assert.equal(first.stages.gate.status, "done");
  assert.equal(first.stages.commit.status, "blocked");
  assert.match(first.stages.commit.detail, /--commit "<message>" or --commit-auto/);
  assert.equal(git(root, "rev-parse", "HEAD"), init, "nothing is committed without the flag");
  assert.equal(first.stoppedAt, "commit");
  assert.equal(first.stages.push, undefined, "the flow stops at the commit");
  assert.equal(shipExitCode(first), 1);

  const s = await withPath(fake.path, () =>
    runShip(root, { commitAuto: true }, deps({ verify: passVerify })),
  );
  assert.equal(s.stages.commit.status, "done");
  assert.equal(subject(root), "feat(app): subtract two numbers with `sub(a, b)`");
  assert.match(
    git(root, "log", "-1", "--format=%B"),
    /\n\nCo-Authored-By: Ship Bot <bot@example\.com>/,
  );
  assert.equal(s.stages.gate.cached, true, "the gated tree is the committed tree: not gated twice");
  // push: exactly `git push -u origin <branch>`, never forced
  assert.deepEqual(s.stages.push.command, ["git", "push", "-u", "origin", "ship/subtraction"]);
  assert.ok(!pushArgs("x").some((a) => /force|^\+/.test(a)));
  assert.equal(remoteSha(remote, "ship/subtraction"), git(root, "rev-parse", "HEAD"));
  // pr → review → ci: pending, then success
  assert.equal(s.pr.number, 7);
  assert.equal(s.stages.pr.status, "done");
  assert.equal(s.stages.ci.status, "done");
  assert.equal(s.stages.ci.polls, 2, "polled while pending, stopped once green");
  assert.equal(s.stages.fix.status, "skipped");
  assert.equal(s.status, "done");
  assert.equal(shipExitCode(s), 0);
  const create = fake.calls().find((c) => c[0] === "pr" && c[1] === "create");
  assert.ok(create.includes("--draft"), "draft by default");
  assert.deepEqual(readShipState(root).stages.ci.status, "done", "the state is on disk");
});

test("preflight refuses a mid-merge tree, a detached HEAD and a missing remote", async () => {
  const { root } = repo();
  git(root, "switch", "-q", "-c", "side");
  write(root, "README.md", "# side\n");
  git(root, "commit", "-q", "-am", "side");
  git(root, "switch", "-q", "main");
  write(root, "README.md", "# main\n");
  git(root, "commit", "-q", "-am", "main");
  const merge = spawnSync("git", ["merge", "side"], { cwd: root, encoding: "utf8" });
  assert.notEqual(merge.status, 0, "the fixture conflicts");
  let s = await runShip(root, {}, deps());
  assert.equal(s.stages.preflight.status, "blocked");
  assert.match(s.stages.preflight.detail, /a merge is in progress/);
  assert.equal(git(root, "branch", "--list", "ship/*"), "", "no branch was created");
  assert.equal(shipExitCode(s), 1);

  git(root, "merge", "--abort");
  git(root, "checkout", "-q", "--detach");
  s = await runShip(root, {}, deps());
  assert.match(s.stages.preflight.detail, /HEAD is detached/);

  git(root, "switch", "-q", "main");
  git(root, "remote", "remove", "origin");
  s = await runShip(root, {}, deps());
  assert.match(s.stages.preflight.detail, /no `origin` remote/);
});

// ── gate ─────────────────────────────────────────────────────────────────────────────

test("the gate stops on the first failing check and prints its squeezed evidence", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  git(root, "switch", "-q", "-c", "feature/broken");
  write(root, "BROKEN", "1\n");
  const d = deps();
  const fake = fakeGh(gh());
  const s = await withPath(fake.path, () => runShip(root, { commit: "test: break it" }, d));
  const gate = s.stages.gate;
  assert.equal(gate.status, "failed");
  assert.match(gate.detail, /test failed \(exit 1\): node check\.js/);
  assert.match(
    gate.evidence,
    /AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal/,
  );
  const raw = read(root, gate.checks[0].log);
  assert.ok(
    gate.evidence.split("\n").length * 3 < raw.split("\n").length,
    "the evidence is squeezed, not the raw log",
  );
  assert.ok(
    d.logs.some((l) => l.includes("AssertionError")),
    "the evidence is printed",
  );
  assert.equal(s.stages.commit, undefined, "nothing after the gate ran");
  assert.equal(remoteSha(remote, "feature/broken"), null, "nothing was pushed");
  assert.equal(fake.calls().length, 0, "gh was never called");
});

test("the gate refuses to ship a secret: in a change, in the branch's history, or a staged .env", {
  skip: POSIX_ONLY,
}, async () => {
  const { root } = repo();
  const fake = fakeGh(gh());
  git(root, "switch", "-q", "-c", "feature/key");
  const head = git(root, "rev-parse", "HEAD");
  write(root, "src/config.js", exportLine("token", fakeToken()));
  let s = await withPath(fake.path, () => runShip(root, { commitAuto: true }, deps()));
  assert.equal(s.stages.gate.status, "blocked");
  assert.match(s.stages.gate.detail, /refusing to ship a credential/);
  assert.deepEqual(s.stages.gate.flagged, ["src/config.js"]);
  assert.equal(git(root, "rev-parse", "HEAD"), head, "nothing was committed");

  // Added in one commit and removed in the next: the push would still publish it.
  git(root, "add", "src/config.js");
  git(root, "commit", "-q", "-m", "add config");
  write(root, "src/config.js", "export const token = process.env.TOKEN;\n");
  git(root, "commit", "-q", "-am", "read the token from the environment");
  s = await withPath(fake.path, () => runShip(root, {}, deps()));
  assert.equal(s.stages.gate.status, "blocked");
  assert.deepEqual(s.stages.gate.flagged, ["src/config.js"]);

  // A secret-shaped path: left out of the commit when untracked, refused when staged.
  const clean = repo();
  git(clean.root, "switch", "-q", "-c", "feature/env");
  write(clean.root, ".env", "API_URL=http://localhost\n");
  write(clean.root, "src/app.js", "export const add = (a, b) => b + a;\n");
  s = await withPath(fake.path, () =>
    runShip(clean.root, { commitAuto: true }, deps({ verify: passVerify })),
  );
  assert.equal(s.stages.commit.status, "done");
  assert.match(s.stages.commit.detail, /left out \.env \(env file\)/);
  assert.doesNotMatch(git(clean.root, "show", "--name-only", "--format=", "HEAD"), /\.env/);
  git(clean.root, "add", "-f", ".env");
  write(clean.root, "README.md", "# demo, again\n");
  s = await withPath(fake.path, () => runShip(clean.root, { commitAuto: true }, deps()));
  assert.equal(s.stages.gate.status, "blocked");
  assert.match(s.stages.gate.detail, /staged secret-shaped path: \.env/);
});

// ── push ─────────────────────────────────────────────────────────────────────────────

test("push refuses when the remote branch has commits this one lacks, and never forces", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  feature(root, "feature/race");
  git(root, "push", "-q", "-u", "origin", "feature/race");
  const other = tmp("forge-ship-other-");
  git(other, "clone", "-q", "--branch", "feature/race", remote, ".");
  git(other, "config", "user.email", "other@example.com");
  git(other, "config", "user.name", "Other");
  write(other, "README.md", "# theirs\n");
  git(other, "commit", "-q", "-am", "their commit");
  git(other, "push", "-q");
  const theirs = git(other, "rev-parse", "HEAD");
  write(root, "src/app.js", "export const add = (a, b) => a + b; // mine\n");
  git(root, "commit", "-q", "-am", "my commit");
  const fake = fakeGh(gh());
  const s = await withPath(fake.path, () => runShip(root, {}, deps({ verify: passVerify })));
  assert.equal(s.stages.push.status, "blocked");
  assert.match(s.stages.push.detail, /origin\/feature\/race has 1 commit\(s\) this branch lacks/);
  assert.match(s.stages.push.detail, /never force-pushes or rebases/);
  assert.equal(remoteSha(remote, "feature/race"), theirs, "the remote branch is untouched");
  assert.equal(s.stages.pr, undefined);
  assert.ok(!fake.calls().some((c) => c[1] === "create"), "no PR was opened");
});

// ── pr ───────────────────────────────────────────────────────────────────────────────

test("the PR body carries the branch's changelog fragment and mirrors the PR template's headings", {
  skip: POSIX_ONLY,
}, async () => {
  const template =
    "## Summary\n\n<!-- What does this change, and why? -->\n\n## How was this tested?\n\n<!-- The commands you ran. -->\n\n## Checklist\n\n- [ ] Docs updated\n";
  const { root } = repo({ files: { ".github/PULL_REQUEST_TEMPLATE.md": template } });
  git(root, "switch", "-q", "-c", "feature/body");
  write(
    root,
    "src/app.js",
    "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n",
  );
  write(
    root,
    "changelog.d/multiply.md",
    "### Added\n\n- **`mul(a, b)`** multiplies two numbers.\n",
  );
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "feat: multiply");
  const fake = fakeGh(gh());
  const s = await withPath(fake.path, () =>
    runShip(root, { ready: true }, deps({ verify: passVerify })),
  );
  assert.equal(s.stages.pr.status, "done");
  const body = read(root, ".forge/ship/pr-body.md");
  const at = (re) => body.search(re);
  assert.ok(at(/^## Summary$/m) >= 0 && at(/^### Added$/m) > at(/^## Summary$/m));
  assert.match(body, /- \*\*`mul\(a, b\)`\*\* multiplies two numbers\./);
  assert.match(body, /## How was this tested\?\n\n- ✓ `node check\.js` \(test, /);
  assert.match(body, /secret scan of \d+ changed file\(s\)/);
  assert.match(
    body,
    /## Checklist\n\n- \[ \] Docs updated/,
    "a heading no part fits keeps its text",
  );
  assert.ok(at(/^## Files changed$/m) > at(/^## Checklist$/m), "an unasked-for part follows");
  assert.match(body, /`src\/app\.js` \(modified\)/);
  assert.doesNotMatch(body, /<!--/, "template comments are dropped");
  const create = fake.calls().find((c) => c[0] === "pr" && c[1] === "create");
  assert.deepEqual(create.slice(2), [
    "--base",
    "main",
    "--head",
    "feature/body",
    "--title",
    "feat: multiply",
    "--body-file",
    ".forge/ship/pr-body.md",
  ]);
});

test("without gh the PR stage prints the exact command and the body file, and stops", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  feature(root, "feature/nogh");
  const path = noGhPath();
  const s = await withPath(path, () => runShip(root, {}, deps({ verify: passVerify })));
  assert.equal(s.stages.push.status, "done");
  assert.ok(remoteSha(remote, "feature/nogh"), "the branch was pushed");
  const pr = s.stages.pr;
  assert.equal(pr.status, "blocked");
  assert.equal(pr.reason, "gh-missing");
  assert.equal(
    pr.command,
    "gh pr create --base main --head feature/nogh --title 'feat: add sub' --body-file .forge/ship/pr-body.md --draft",
  );
  assert.ok(pr.detail.includes(pr.command));
  assert.ok(existsSync(join(root, pr.bodyFile)));
  assert.equal(s.stoppedAt, "pr");

  const cli = runCli(root, ["ship"], { PATH: path });
  assert.equal(cli.status, 1);
  assert.ok(cli.stdout.includes(pr.command), cli.stdout);
  assert.match(cli.stdout, /stopped at pr \(blocked\)/);
});

// ── review ───────────────────────────────────────────────────────────────────────────

test("the review stage runs forge verify on the branch's diff and writes .forge/ship/review.md", {
  skip: POSIX_ONLY,
}, async () => {
  const pkg = JSON.stringify({ name: "demo", private: true, scripts: { test: "node check.js" } });
  const { root } = repo({ checks: null, files: { "package.json": pkg } });
  feature(root, "feature/review");
  const fake = fakeGh(gh());
  const s = await withPath(fake.path, () => runShip(root, {}, deps()));
  assert.deepEqual(
    s.stages.gate.checks.map((c) => c.command),
    ["npm test"],
    "checks detected from package.json",
  );
  assert.equal(s.stages.review.status, "done");
  const md = read(root, ".forge/ship/review.md");
  assert.match(md, /^# Review — feature\/review @ [0-9a-f]{7}/);
  assert.match(md, /verdict: \*\*PASS\*\*/);
  assert.match(md, /## Blocking\n\n- none/);
  assert.equal(s.status, "done");

  // A blocking finding stops the flow before CI.
  write(root, "src/app.js", "export const add = (a, b) => a + b + 0;\n");
  git(root, "commit", "-q", "-am", "feat: tweak");
  const failVerify = async () => ({
    ok: false,
    tests: { status: "FAIL", output: "npm test exited 1", executed: [] },
    unknown: [],
  });
  const b = await withPath(fake.path, () => runShip(root, {}, deps({ verify: failVerify })));
  assert.equal(b.stages.review.status, "blocked");
  assert.match(read(root, ".forge/ship/review.md"), /tests failed under verify: npm test exited 1/);
  assert.equal(b.stages.ci, undefined, "CI is not watched past a blocking review");
});

// ── ci ───────────────────────────────────────────────────────────────────────────────

test("CI polling: pending, then a failure writes ci-failure.md with the squeezed log and a local repro", {
  skip: POSIX_ONLY,
}, async () => {
  const { root } = repo();
  feature(root, "feature/ci");
  const fake = fakeGh(gh({ "pr checks": [PENDING, FAILURE] }));
  const s = await withPath(fake.path, () =>
    runShip(root, { interval: 5 }, deps({ verify: passVerify })),
  );
  assert.equal(s.stages.ci.status, "failed");
  assert.equal(s.stages.ci.polls, 2);
  const md = read(root, ".forge/ship/ci-failure.md");
  assert.match(md, /^## test \(ubuntu-latest\)$/m);
  assert.match(md, /reproduce locally: `npm test`/, "the failing step's own command");
  assert.match(md, /AssertionError \[ERR_ASSERTION\]/);
  assert.doesNotMatch(md, /2026-11-29T10:00:00/, "the Actions line prefixes are stripped");
  assert.ok(md.split("\n").length * 2 < ACTIONS_LOG.split("\n").length, "the log is squeezed");
  assert.ok(
    fake.calls().some((c) => c.join(" ") === "run view 111 --job 222 --log-failed"),
    "the failing job's log was fetched",
  );
  assert.equal(s.stages.fix.status, "skipped", "no --fix: nothing is attempted");
  assert.equal(s.status, "failed");
  assert.equal(shipExitCode(s), 1);
});

test("CI still running at --timeout is waiting (exit 2); no checks at all is skipped", {
  skip: POSIX_ONLY,
}, async () => {
  const { root } = repo();
  feature(root, "feature/slow");
  const fake = fakeGh(gh({ "pr checks": [PENDING] }));
  const s = await withPath(fake.path, () =>
    runShip(root, { interval: 30, timeout: 2 }, deps({ verify: passVerify })),
  );
  assert.equal(s.stages.ci.status, "waiting");
  assert.equal(shipExitCode(s), 2);
  fake.setFixture(
    gh({ "pr checks": { code: 1, stderr: "no checks reported on the 'feature/slow' branch\n" } }),
  );
  const none = await withPath(fake.path, () => runShip(root, {}, deps({ verify: passVerify })));
  assert.equal(none.stages.ci.status, "skipped");
  assert.match(none.stages.ci.detail, /no CI checks reported/);
});

// ── fix ──────────────────────────────────────────────────────────────────────────────

test("--fix without a model provider prints the fix brief and stops with needs-fix", {
  skip: POSIX_ONLY,
}, async () => {
  const { root } = repo();
  feature(root, "feature/needs-fix");
  const head = git(root, "rev-parse", "HEAD");
  const fake = fakeGh(gh({ "pr checks": [FAILURE] }));
  const d = deps({ verify: passVerify });
  const s = await withPath(fake.path, () => runShip(root, { fix: true }, d));
  assert.equal(s.stages.fix.status, "needs-fix", JSON.stringify(s.stages.fix));
  assert.match(s.stages.fix.detail, /no model provider is configured/);
  const brief = read(root, ".forge/ship/fix-brief.md");
  assert.match(brief, /^make test \(ubuntu-latest\) pass$/m);
  assert.match(brief, /`npm test` exits 0/);
  assert.match(brief, /AssertionError/);
  assert.ok(
    d.logs.some((l) => l.includes("# Fix brief")),
    "the brief is printed",
  );
  assert.equal(git(root, "rev-parse", "HEAD"), head);
  assert.equal(s.status, "needs-fix");
});

test("--fix: a harness attempt that adds .skip is refused and left uncommitted", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  feature(root, "feature/tamper");
  const head = git(root, "rev-parse", "HEAD");
  const fake = fakeGh(gh({ "pr checks": [FAILURE] }));
  let request = null;
  const s = await withPath(fake.path, () =>
    runShip(
      root,
      { fix: true },
      deps({
        verify: passVerify,
        harnessReady: async () => ({ ok: true }),
        harness: async (_root, r) => {
          request = r;
          write(root, "test/app.test.js", APP_TEST.replace('test("adds"', 'test.skip("adds"'));
          return { status: "done" };
        },
      }),
    ),
  );
  assert.match(request.task, /^# Fix brief — make test \(ubuntu-latest\) pass/);
  assert.deepEqual(request.acceptance, ["npm test exits 0"]);
  assert.equal(s.stages.fix.status, "blocked");
  assert.match(s.stages.fix.detail, /refused attempt 1: it switches tests off/);
  assert.ok(s.stages.fix.findings.some((f) => f.pattern === "skip-marker"));
  assert.match(read(root, ".forge/ship/fix-refused.md"), /test\.skip\("adds"/);
  assert.equal(git(root, "rev-parse", "HEAD"), head, "nothing was committed");
  assert.equal(remoteSha(remote, "feature/tamper"), head, "nothing more was pushed");
  assert.match(git(root, "status", "--porcelain"), /test\/app\.test\.js/, "left for review");
  assert.equal(readShipState(root).fixAttempts, 1);
});

test("--fix: an honest attempt is gated, committed as fix(ci), pushed, and CI is watched again", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  feature(root, "feature/fixed");
  const fake = fakeGh(gh({ "pr checks": [FAILURE, SUCCESS] }));
  const s = await withPath(fake.path, () =>
    runShip(
      root,
      { fix: true },
      deps({
        verify: passVerify,
        harnessReady: async () => ({ ok: true }),
        harness: async () => {
          write(
            root,
            "src/app.js",
            "export const add = (a, b) => Number(a) + Number(b);\nexport const sub = (a, b) => a - b;\n",
          );
          return { status: "done" };
        },
      }),
    ),
  );
  assert.equal(s.status, "done");
  assert.equal(subject(root), "fix(ci): make test (ubuntu-latest) pass");
  assert.equal(remoteSha(remote, "feature/fixed"), git(root, "rev-parse", "HEAD"));
  assert.equal(s.stages.fix.status, "done");
  assert.match(s.stages.fix.detail, /attempt 1: pushed/);
  assert.equal(s.stages.ci.status, "done", "back to the ci stage, now green");
});

// ── the tampering guard ──────────────────────────────────────────────────────────────

/** A committed repository whose working tree then changes by `edit`. */
function guarded(edit) {
  const { root } = repo();
  edit(root);
  return tamperingFindings(root, "HEAD");
}

test("tampering guard: a .skip in a test is refused by both the diff scan and the test comparison", () => {
  const r = guarded((root) =>
    write(root, "test/app.test.js", APP_TEST.replace('test("adds"', 'test.skip("adds"')),
  );
  assert.equal(r.ok, false);
  assert.ok(r.findings.some((f) => f.source === "diff" && f.pattern === "skip-marker"));
  assert.ok(r.findings.some((f) => f.source === "test-integrity"));
});

test("tampering guard: it.only, xit and a node:test skip option are refused", () => {
  for (const [from, to, pattern] of [
    ['test("adds"', 'it.only("adds"', "skip-marker"],
    ['test("adds"', 'xit("adds"', "x-test"],
    ['test("adds", ()', 'test("adds", { skip: "flaky" }, ()', "test-option"],
  ]) {
    const r = guarded((root) => write(root, "test/app.test.js", APP_TEST.replace(from, to)));
    assert.ok(
      r.findings.some((f) => f.source === "diff" && f.pattern === pattern),
      `${to}: ${JSON.stringify(r.findings)}`,
    );
  }
});

test("tampering guard: a new, untracked test file with describe.only is refused", () => {
  const r = guarded((root) =>
    write(
      root,
      "test/extra.test.js",
      'import { describe } from "node:test";\ndescribe.only("x", () => {});\n',
    ),
  );
  assert.ok(
    r.findings.some((f) => f.source === "diff" && f.file === "test/extra.test.js"),
    JSON.stringify(r.findings),
  );
});

test("tampering guard: a baseline it cannot compare against is refused, not passed", () => {
  const r = guarded(() => {});
  assert.equal(r.ok, true, "a clean tree passes");
  const { root } = repo();
  const bad = tamperingFindings(root, "no-such-ref");
  assert.equal(bad.ok, false);
  assert.ok(
    bad.findings.some((f) => f.source === "test-integrity" && /could not run/.test(f.reason)),
  );
});

test("tampering guard: a removed assertion is refused", () => {
  const r = guarded((root) =>
    write(root, "test/app.test.js", APP_TEST.replace("  assert.equal(add(2, 2), 4);\n", "")),
  );
  assert.equal(r.ok, false);
  assert.ok(
    r.findings.some(
      (f) => f.source === "test-integrity" && /fewer recognizable assertions/.test(f.reason),
    ),
    JSON.stringify(r.findings),
  );
  assert.ok(!r.findings.some((f) => f.source === "diff"), "nothing was added");
});

test("tampering guard: a deleted test file is refused", () => {
  const r = guarded((root) => execFileSync("git", ["rm", "-q", "test/app.test.js"], { cwd: root }));
  assert.equal(r.ok, false);
  assert.ok(r.findings.some((f) => f.source === "deleted" && f.file === "test/app.test.js"));
});

test("tampering guard: runner and CI settings that drop tests or swallow failures are refused", () => {
  const r = guarded((root) => {
    write(
      root,
      "package.json",
      JSON.stringify({ scripts: { test: "jest --testPathIgnorePatterns app || true" } }, null, 2),
    );
    write(
      root,
      ".github/workflows/ci.yml",
      "jobs:\n  t:\n    steps:\n      - run: npm test\n        continue-on-error: true\n",
    );
  });
  const ids = new Set(r.findings.filter((f) => f.source === "diff").map((f) => f.pattern));
  for (const id of ["jest-ignore", "cannot-fail", "continue-on-error"]) assert.ok(ids.has(id), id);
});

test("tampering guard: an honest source fix passes", () => {
  const r = guarded((root) =>
    write(root, "src/app.js", "export const add = (a, b) => Number(a) + Number(b);\n"),
  );
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.equal(r.integrity, "clear");
});

test("disablingFindings: patterns are scoped to source, test or any file", () => {
  const f = disablingFindings(
    new Map([
      ["docs/testing.md", ["Use `it.skip(` only while debugging."]],
      ["src/opts.js", ["const o = { skip: count };"]],
      ["src/run.py", ["@pytest.mark.skip(reason='flaky')"]],
      ["scripts/clean.sh", ["rm -rf build || true"]],
    ]),
  );
  assert.deepEqual(
    f.map((x) => `${x.file}:${x.pattern}`),
    ["src/run.py:py-skip"],
    "prose is not source; a data object's skip key is not a test option; `|| true` off a check is fine",
  );
  assert.ok(DISABLING.every((p) => p.id && p.re instanceof RegExp && p.what));
});

// ── resume and dry run ───────────────────────────────────────────────────────────────

test("an interrupted ship resumes where it stopped, without repeating finished stages", {
  skip: POSIX_ONLY,
}, async () => {
  const { root } = repo();
  const runs = join(tmp("forge-ship-runs-"), "runs");
  process.env.SHIP_RUNS = runs;
  try {
    feature(root, "feature/resume");
    const first = await withPath(noGhPath(), () => runShip(root, {}, deps({ verify: passVerify })));
    assert.equal(first.stoppedAt, "pr");
    assert.equal(read(runs, ""), "x", "the gate ran once");

    // gh is back; the run is interrupted while CI is pending (Ctrl-C during the poll's sleep).
    const fake = fakeGh(gh({ "pr checks": [PENDING] }));
    const d = deps({
      verify: passVerify,
      sleep: async () => {
        throw new Error("interrupted");
      },
    });
    await assert.rejects(
      withPath(fake.path, () => runShip(root, {}, d)),
      /interrupted/,
    );
    const saved = readShipState(root);
    assert.equal(saved.stages.pr.status, "done");
    assert.equal(saved.pr.number, 7);
    assert.equal(saved.stages.ci, undefined, "interrupted before CI recorded anything");
    assert.ok(d.logs.some((l) => /✓ gate: done \(unchanged since the last run\)/.test(l)));

    fake.setFixture(gh({ "pr checks": [SUCCESS] }));
    const done = await withPath(fake.path, () => runShip(root, {}, deps({ verify: passVerify })));
    assert.equal(done.status, "done");
    assert.equal(read(runs, ""), "x", "the gate never ran again");
    assert.equal(
      fake.calls().filter((c) => c[0] === "pr" && c[1] === "create").length,
      1,
      "one PR, not one per run",
    );
  } finally {
    delete process.env.SHIP_RUNS;
  }
});

/** Every byte of the repository (its .git included) and the remote's refs. */
function snapshot(root, remote) {
  const h = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const st = lstatSync(p);
      h.update(`${p}\0${st.mode}\0`);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) h.update(readFileSync(p));
    }
  };
  walk(root);
  h.update(git(remote, "for-each-ref"));
  return h.digest("hex");
}

test("--dry-run prints what each stage would do and changes nothing", {
  skip: POSIX_ONLY,
}, async () => {
  const { root, remote } = repo();
  write(root, "src/app.js", "export const add = (a, b) => a + b; // changed\n");
  const fake = fakeGh(gh());
  const before = snapshot(root, remote);
  const plan = await withPath(fake.path, () =>
    runShip(root, { dryRun: true, commitAuto: true, fix: true }, deps()),
  );
  assert.equal(snapshot(root, remote), before, "not one byte changed");
  assert.equal(plan.dryRun, true);
  assert.deepEqual(
    plan.stages.map((s) => s.stage),
    STAGES,
  );
  const would = Object.fromEntries(plan.stages.map((s) => [s.stage, s.would]));
  assert.match(would.preflight, /would create ship\/src-app from main/);
  assert.match(would.gate, /test \(node check\.js\)/);
  assert.match(would.commit, /would commit 1 file\(s\) as "chore\(app\): update src\/app\.js"/);
  assert.match(would.push, /git push -u origin ship\/src-app/);
  assert.match(would.pr, /gh pr create --base main --head ship\/src-app/);
  assert.match(would.fix, /harness run \(at most 2 attempt\(s\)\)/);
  assert.ok(
    fake.calls().every((c) => c[0] === "--version"),
    "gh is never asked to do anything",
  );
  assert.equal(shipExitCode(plan), 0);
});

// ── CLI ──────────────────────────────────────────────────────────────────────────────

/** Run the handler as the dispatcher would, in a child process. */
function runCli(cwd, argv, env = {}) {
  const script = `const { handleShip } = await import(${JSON.stringify(SHIP_CLI)});
try { await handleShip(${JSON.stringify(argv)}); } catch (e) { console.error(e.message); process.exitCode = 1; }`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("forge ship: usage errors, and status with and without saved state", () => {
  const { root } = repo();
  for (const [argv, re] of [
    [["ship", "--commit", "x", "--commit-auto"], /--commit and --commit-auto are exclusive/],
    [["ship", "--interval", "0"], /--interval must be a whole number from 1 to 3600/],
    [["ship", "--fix", "--max-fixes", "11"], /--max-fixes must be a whole number from 0 to 10/],
    [["ship", "--max-fixes", "1"], /--max-fixes only applies together with --fix/],
    [["ship", "status", "--fix"], /--fix applies to run, not status/],
    [["ship", "publish"], /unknown form "publish"/],
    [["ship", "--comit", "x"], /unknown flag --comit \(did you mean --commit\?\)/],
  ]) {
    const r = runCli(root, argv);
    assert.equal(r.status, 1, argv.join(" "));
    assert.match(r.stderr, re, `${argv.join(" ")}: ${r.stderr}`);
  }
  const none = runCli(root, ["ship", "status", "--json"]);
  assert.equal(none.status, 1);
  assert.match(JSON.parse(none.stdout).error, /no ship in progress/);

  git(root, "remote", "remove", "origin");
  const run = runCli(root, ["ship", "--json"]);
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).stages.preflight.status, "blocked");
  const status = runCli(root, ["ship", "status"]);
  assert.match(status.stdout, /✗ preflight blocked\s+no `origin` remote/);
  assert.match(status.stdout, /· gate\s+not reached/);
  assert.equal(status.status, 1);
});

// ── pure parts ───────────────────────────────────────────────────────────────────────

test("checks: ship.checks runs without a shell; detection reads package scripts and runners", () => {
  assert.deepEqual(tokenize(`node -e "console.log('a b')"`), ["node", "-e", "console.log('a b')"]);
  assert.throws(() => tokenize("npm test | tee log"), /needs a shell \(\|\)/);
  assert.throws(() => tokenize("npm test && npm run lint"), /needs a shell/);
  assert.deepEqual(
    configuredChecks([
      "npm run lint",
      ["pytest", "-q"],
      { name: "types", run: "tsc --noEmit" },
    ]).map((c) => [c.name, c.command]),
    [
      ["lint", "npm run lint"],
      ["pytest", "pytest -q"],
      ["types", "tsc --noEmit"],
    ],
  );
  assert.throws(() => configuredChecks([42]), /ship\.checks\[0\] is not a command/);
  const root = tmp("forge-ship-detect-");
  write(
    root,
    "package.json",
    JSON.stringify({
      bin: { forge: "src/cli.js" },
      scripts: { test: "node --test", lint: "biome lint .", typecheck: "tsc", build: "x" },
    }),
  );
  write(root, "src/cli.js", "");
  write(root, "src/docs_check.js", "");
  assert.deepEqual(
    detectChecks(root).map((c) => c.command),
    ["npm run lint", "npm run typecheck", "node src/cli.js docs check", "npm test"],
  );
});

test("templateSections drops every HTML comment, even one a single pass would splice together", () => {
  const { lead, sections } = templateSections(
    "intro <!<!-- x -->-- hidden -->\r\n## What & why\n<!-- describe it -->\nbody\n<!-- unclosed",
  );
  const all = [lead, ...sections.map((s) => `${s.title}\n${s.body}`)].join("\n");
  assert.doesNotMatch(all, /<!--/);
  assert.doesNotMatch(all, /hidden|describe it/);
  assert.deepEqual(
    sections.map((s) => s.title),
    ["What & why"],
  );
  assert.match(sections[0].body, /^body\n/);
});

test("text: titles, commit messages, attribution, check states and repro inference", () => {
  assert.equal(prTitle(["feat: a", "fix(ci): make test pass"], "ship/x"), "feat: a");
  assert.equal(prTitle(["fix(ci): make test pass"], "ship/x"), "fix(ci): make test pass");
  assert.equal(prTitle([], "ship/add-retry"), "add retry");
  assert.equal(
    autoCommitMessage({
      fragments: [
        {
          file: "changelog.d/x.md",
          text: "### Fixed\n\n- The parser keeps quoted commas. More.\n",
        },
      ],
      paths: ["src/parser.js", "test/parser.test.js", "changelog.d/x.md"],
    }),
    "fix(parser): the parser keeps quoted commas",
  );
  assert.equal(autoCommitMessage({ paths: ["docs/a.md", "README.md"] }), "docs: update 2 files");
  assert.equal(
    withAttribution("feat: x", [
      "Co-Authored-By: A <a@example.com>",
      "Co-Authored-By: A <a@example.com>",
    ]),
    "feat: x\n\nCo-Authored-By: A <a@example.com>\n",
  );
  assert.equal(
    withAttribution(
      "feat: x\n\nCo-Authored-By: A <a@example.com>",
      "Co-Authored-By: A <a@example.com>",
    ),
    "feat: x\n\nCo-Authored-By: A <a@example.com>\n",
  );
  assert.deepEqual(
    ["SUCCESS", "SKIPPED", "FAILURE", "TIMED_OUT", "IN_PROGRESS", "QUEUED", ""].map(checkOutcome),
    ["pass", "pass", "fail", "fail", "pending", "pending", "pending"],
  );
  assert.equal(stripActionsPrefix(`${PREFIX}hello`), "hello");
  assert.equal(inferRepro("lint", "x\t##[group]Run npm run lint\n", []), "npm run lint");
  assert.equal(
    inferRepro("typecheck (node 20)", "##[group]Run ./scripts/ci.sh | tee out", [
      { name: "check", command: "npm run check" },
      { name: "typecheck", command: "npm run typecheck" },
    ]),
    "npm run typecheck",
    "a piped step is not a repro; the matching gate check is",
  );
  assert.equal(inferRepro("deploy", "", []), null);
  const body = composePrBody({ subjects: ["feat: a"], files: [{ status: "A", path: "src/a.js" }] });
  assert.match(body, /^## Summary\n\n- feat: a\n\n## Checks\n\n- no checks configured/);
  assert.match(body, /## Files changed\n\n- `src\/a\.js` \(added\)/);
});

test("reviewReport: SUSPECT test coverage blocks; unknown symbols are advisory", () => {
  const r = reviewReport({
    result: {
      tests: { status: "SUSPECT", executed: [] },
      testIntegrity: {
        findings: [{ file: "test/a.test.js", line: 3, reason: "A test case was removed" }],
      },
      unknown: ["frobnicate"],
    },
    deep: false,
    branch: "b",
    head: "abcdef1234",
    base: "main",
    mergeBase: "1234567890",
  });
  assert.equal(r.verdict, "BLOCKED");
  assert.ok(r.blocking.some((b) => b.includes("test/a.test.js:3")));
  assert.ok(r.advisory.some((a) => a.includes("frobnicate")));
});
