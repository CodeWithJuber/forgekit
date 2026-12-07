// `forge eval` end to end (src/cli/eval.js over src/rollout_eval.js): a real recorded harness
// run becomes a regression task, the lite set is frozen in the repo and guards its tasks, and
// run/ab drive a stub runner (no model, no network).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRAND } from "../src/brand.js";
import { handleEval } from "../src/cli/eval.js";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { createHarnessTools } from "../src/harness_tools.js";

// Built at run time so no credential-shaped literal is ever committed.
const fakeToken = () => ["gh", "p_", "y".repeat(36)].join("");

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "forge-eval-cli-"));
  const root = join(dir, "project");
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return root;
}
const suitePath = (root) => join(root, ".forge", "evals", "suite.json");
const litePath = (root) => join(root, ".forge", "evals", "suite.lite.json");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const quiet = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
};
const evalCli = (root, args, opts = {}) =>
  quiet(() => handleEval(["eval", ...args], { root, ...opts }));

async function recordedRun(root, { ok }) {
  const final = (finalText) => ({ finalText, tokens: 5, costUsd: 0 });
  return runHarness({
    root,
    request: {
      task: `Fix login; the old token ${fakeToken()} leaked`,
      acceptance: ["login tests pass"],
      profile: "coder",
    },
    policy: defaultHarnessPolicy(),
    tools: createHarnessTools(),
    budget: { turns: 4, toolCalls: 4, tokens: 100000, milliseconds: 60000, repairs: 0 },
    verify: async () => ({
      ok,
      command: "npm test",
      output: ok ? "passed" : `failed: ${fakeToken()}`,
    }),
    model: async (x) =>
      x.step === "checkpoint" || x.step === "review"
        ? final('{"verdict":"continue","next":"fix the failure"}')
        : final("candidate"),
  });
}

test("eval add-failure turns a failed recorded run into a redacted regression task", async (t) => {
  const root = project(t);
  const failed = await recordedRun(root, { ok: false });
  assert.equal(failed.status, "verification_failed", failed.reason);
  const r = await evalCli(root, ["add-failure", failed.id]);
  assert.equal(r.added, true);
  const suite = readJson(suitePath(root));
  assert.equal(suite.version, 1);
  assert.equal(suite.tasks.length, 1);
  const [task] = suite.tasks;
  assert.match(task.id, /^regression-[a-f0-9]{12}$/);
  assert.equal(task.source.run, failed.id);
  assert.equal(task.source.status, "verification_failed");
  assert.deepEqual(task.acceptance, ["login tests pass"]);
  const written = readFileSync(suitePath(root), "utf8");
  assert.ok(!written.includes(fakeToken()), "no secret reaches the suite file");
  assert.match(written, /\[REDACTED\]/);
  // Adding the same run again is a no-op; a different task under the same id is refused.
  assert.equal((await evalCli(root, ["add-failure", failed.id])).added, false);
  const other = await recordedRun(root, { ok: false });
  await assert.rejects(evalCli(root, ["add-failure", other.id, "--id", task.id]), /already/);
  assert.equal((await evalCli(root, ["add-failure", other.id, "--id", "login-2"])).added, true);
  assert.equal(readJson(suitePath(root)).tasks.length, 2);
});

test("eval add-failure refuses a passed run, an unknown run and a run id that would escape", async (t) => {
  const root = project(t);
  const passed = await recordedRun(root, { ok: true });
  assert.equal(passed.status, "done", passed.reason);
  await assert.rejects(evalCli(root, ["add-failure", passed.id]), /passed; only a failed run/);
  for (const id of ["../../etc/passwd", "..", "a/b", ".hidden", "x".repeat(121)])
    await assert.rejects(evalCli(root, ["add-failure", id]), /Invalid harness run ID/);
  // A leading dash is a flag to the parser, and an invalid id even after `--`.
  await assert.rejects(evalCli(root, ["add-failure", "-rf"]), /unknown flag/);
  await assert.rejects(evalCli(root, ["add-failure", "--", "-rf"]), /Invalid harness run ID/);
  await assert.rejects(evalCli(root, ["add-failure", "no-such-run"]), /No recorded harness run/);
  await assert.rejects(evalCli(root, ["add-failure"]), /run id/);
  assert.equal(existsSync(suitePath(root)), false);
});

const seedSuite = (root, tasks) => {
  mkdirSync(join(root, ".forge", "evals"), { recursive: true });
  writeFileSync(suitePath(root), JSON.stringify({ version: 1, tasks }, null, 2));
};
const threeTasks = () => [
  { id: "retry", task: "Fix the retry bug", acceptance: ["retry tests pass"] },
  { id: "parser", task: "Handle an empty config file", profile: "coder" },
  { id: "docs", task: "Document the cache flag" },
];

test("eval freeze stores the lite set in the repo; run --lite refuses a changed task until --refreeze", async (t) => {
  const root = project(t);
  seedSuite(root, threeTasks());
  await evalCli(root, ["freeze", "--ids", "retry,docs"]);
  const lite = readJson(litePath(root));
  assert.deepEqual(
    lite.tasks.map((x) => x.id),
    ["retry", "docs"],
  );
  const calls = [];
  const runner =
    ({ profile }) =>
    async (task, { attempt }) => {
      calls.push(`${profile}:${task.id}:${attempt}`);
      return { passed: task.id === "retry" || attempt === 1, tokens: 10 };
    };
  const r = await evalCli(root, ["run", "--lite", "--repeats", "2", "--k", "2"], { runner });
  assert.deepEqual(calls, ["coder:retry:1", "coder:retry:2", "coder:docs:1", "coder:docs:2"]);
  assert.equal(r.passAtK, 1);
  assert.equal(r.passHatK, 0.5);
  assert.equal(r.lite, true);
  // Edit a frozen task: refused, with the task named, and nothing runs.
  const edited = threeTasks();
  edited[2].task = "Document the cache flag and its default";
  seedSuite(root, edited);
  calls.length = 0;
  await assert.rejects(
    evalCli(root, ["run", "--lite"], { runner }),
    /lite task "docs" changed since it was frozen.*--refreeze/s,
  );
  assert.deepEqual(calls, []);
  const again = await evalCli(root, ["run", "--lite", "--refreeze", "--repeats", "1"], { runner });
  assert.deepEqual(again.refrozen, ["docs"]);
  assert.notEqual(readJson(litePath(root)).tasks[1].sha256, lite.tasks[1].sha256);
  // The refrozen set is now the reference.
  await evalCli(root, ["run", "--lite", "--repeats", "1"], { runner });
  // Without --lite every task runs; --profile overrides each task's own profile.
  calls.length = 0;
  await evalCli(root, ["run", "--repeats", "1", "--profile", "reviewer"], { runner });
  assert.deepEqual(calls, ["reviewer:retry:1", "reviewer:parser:1", "reviewer:docs:1"]);
  await assert.rejects(evalCli(root, ["run", "--repeats", "2", "--k", "3"], { runner }), /k/);
});

test("eval ab compares two profiles on the same route and reports each arm and the ladder", async (t) => {
  const root = project(t);
  seedSuite(
    root,
    Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, task: `task number ${i}` })),
  );
  const seen = new Set();
  const runner =
    ({ profile, route }) =>
    async (task, { attempt }) => {
      seen.add(`${profile}@${route}`);
      const passed = profile === "careful" || (Number(task.id.slice(1)) + attempt) % 2 === 0;
      return { passed, tokens: 500 };
    };
  const r = await evalCli(
    root,
    ["ab", "--a", "coder", "--b", "careful", "--repeats", "4", "--k", "2", "--route", "default"],
    { runner },
  );
  assert.deepEqual([...seen].sort(), ["careful@default", "coder@default"]);
  assert.equal(r.a.name, "coder");
  assert.equal(r.b.passHatK, 1);
  assert.equal(r.ladder.level, 3);
  assert.equal(r.winner, "careful");
  await assert.rejects(evalCli(root, ["ab", "--a", "coder"], { runner }), /--a and --b/);
  await assert.rejects(evalCli(root, ["ab", "--a", "x", "--b", "x"], { runner }), /differ/);
});

test("eval refuses a missing or invalid suite with a message that names it", async (t) => {
  const root = project(t);
  await assert.rejects(evalCli(root, ["run"], { runner: () => async () => ({}) }), /suite/);
  seedSuite(root, [{ id: "../x", task: "t" }]);
  await assert.rejects(evalCli(root, ["freeze"]), /task id/);
  await assert.rejects(evalCli(root, ["bogus"]), /subcommand/);
});

// The suite is read by certify's shared readInput, which refuses a link by opening with
// O_NOFOLLOW; Windows has no such flag (src/cli/certify.js OPEN_INPUT), as certify's own link
// tests note.
const posixOnly = { skip: process.platform === "win32" && "links are refused with O_NOFOLLOW" };

test("eval refuses a suite file that is a symbolic link", posixOnly, async (t) => {
  const root = project(t);
  const real = join(root, "real.json");
  writeFileSync(real, JSON.stringify({ version: 1, tasks: threeTasks() }));
  seedSuite(root, threeTasks());
  rmSync(suitePath(root));
  symlinkSync(real, suitePath(root));
  await assert.rejects(evalCli(root, ["freeze"]), /symbolic link/);
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("the real runner starts every attempt from HEAD in a fresh worktree and throws it away", async (t) => {
  const root = project(t);
  // Without a repository there is nothing to branch attempts from: refused before any run.
  seedSuite(root, [{ id: "edit", task: "Add a scratch file", acceptance: ["scratch exists"] }]);
  const never = async () => assert.fail("no run without a repository");
  await assert.rejects(
    evalCli(root, ["run", "--repeats", "1"], { runHarness: never }),
    /git repository with a commit/,
  );
  git(root, "init", "-q");
  // A Windows git converts LF to CRLF on checkout (core.autocrlf), so a worktree would read
  // "base\r\n"; this test is about which commit an attempt starts from, not line endings.
  git(root, "config", "core.autocrlf", "false");
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, "add", "README.md");
  git(root, "-c", "user.email=e@x", "-c", "user.name=e", "commit", "-qm", "base");
  const seen = [];
  const runHarness = async (projectRoot, request, options) => {
    assert.equal(projectRoot, root, "the record and trust stay with the project");
    const dir = options.workdir;
    assert.equal(dir, join(root, ".forge", "worktrees", "evals", dir.split(/[\\/]/).pop()));
    // A fresh checkout of HEAD: the earlier attempt's edit is not here.
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "base\n");
    assert.equal(existsSync(join(dir, "scratch.txt")), false);
    writeFileSync(join(dir, "scratch.txt"), `attempt of ${request.id}\n`);
    seen.push({ dir, route: options.route });
    return { status: "done", evidence: { ok: true }, usage: { tokens: 7, costUsd: 0 } };
  };
  const r = await evalCli(root, ["run", "--repeats", "3", "--route", "default"], { runHarness });
  assert.equal(r.passHatK, 1);
  // With the default receipt verifier only an attempt that leaves the tree as verified can pass,
  // so the result says so up front instead of reporting a silent pass@k of 0 for edits.
  assert.equal(r.verifier, "receipt");
  assert.match(r.caution, /leaves the tree exactly as .* verified/);
  assert.match(r.caution, /harness verifier set/);
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen.map((x) => x.dir)).size, 3, "every attempt gets its own worktree");
  assert.ok(seen.every((x) => x.route === "default"));
  // Nothing is left behind: no worktree folder, no listed worktree, no eval branch, and the
  // project checkout never saw an attempt's edit.
  for (const { dir } of seen) assert.equal(existsSync(dir), false);
  assert.equal(git(root, "worktree", "list", "--porcelain").split("\n\n").length, 1);
  assert.equal(git(root, "branch", "--list", `${BRAND.cli}/evals/*`), "");
  assert.equal(existsSync(join(root, "scratch.txt")), false);
  // A runner that throws still throws its attempt's worktree away.
  const boom = async () => {
    throw new Error("model route unavailable");
  };
  await assert.rejects(
    evalCli(root, ["run", "--repeats", "1"], { runHarness: boom }),
    /unavailable/,
  );
  assert.equal(git(root, "worktree", "list", "--porcelain").split("\n\n").length, 1);
  assert.equal(git(root, "branch", "--list", `${BRAND.cli}/evals/*`), "");
});
