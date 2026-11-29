// forge sdlc fence, living and usage: an AI-SDLC on GitHub where each agent writes only its
// own folders, code changes carry their living specs, and every phase's tokens are logged.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  agentFor,
  changedSince,
  fenceCheck,
  globToRegExp,
  livingCheck,
  parseFences,
  usageAdd,
  usageReport,
} from "../src/sdlc.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const FENCES = {
  agents: {
    "requirements-refiner": ["specs/**", "intent/**"],
    designer: ["design/**", "specs/**"],
    developer: ["src/**", "test/**", "CODEMAP.md"],
    tester: ["e2e/**"],
  },
};

function repo() {
  const root = mkdtempSync(join(tmpdir(), "forge-fence-"));
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("README.md", "# app\n");
  put("fences.json", JSON.stringify(FENCES));
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "work");
  return { root, git, put };
}

test("globs: folders, single segments and exact files", () => {
  assert.ok(globToRegExp("src/**").test("src/a/b.js"));
  assert.ok(globToRegExp("specs/*.md").test("specs/x.md"));
  assert.ok(!globToRegExp("specs/*.md").test("specs/a/x.md"));
  assert.ok(globToRegExp("CODEMAP.md").test("CODEMAP.md"));
  assert.ok(!globToRegExp("src/**").test("srcx/a.js"));
  assert.throws(() => parseFences('{"agents":{}}'), /needs "agents"/);
});

test("fence: an agent's change must stay in its folders; living: code comes with its specs", () => {
  const { root, git, put } = repo();
  put("src/cart.js", "export {};\n");
  put("CODEMAP.md", "# map\n");
  git("add", "-A");
  git("commit", "-q", "-m", "build");
  put("e2e/cart.spec.js", "// uncommitted\n");
  const files = changedSince(root, "main");
  assert.deepEqual(files, ["CODEMAP.md", "e2e/cart.spec.js", "src/cart.js"]);
  const fences = parseFences(JSON.stringify(FENCES));
  assert.deepEqual(fenceCheck(files, fences, "developer").outside, ["e2e/cart.spec.js"]);
  assert.equal(fenceCheck(["src/cart.js"], fences, "developer").ok, true);
  assert.throws(() => fenceCheck(files, fences, "reviewer"), /no fence for agent "reviewer"/);
  assert.equal(livingCheck(files, fences).ok, true, "CODEMAP.md changed with the code");
  assert.deepEqual(livingCheck(["src/cart.js"], fences), {
    code: ["src/cart.js"],
    context: [],
    ok: false,
  });
  assert.equal(livingCheck(["README.md"], fences).ok, true, "no code, nothing to keep in step");
  assert.throws(() => changedSince(root, "no-such-ref"), /unknown base/);
});

test("usage: each phase's tokens and cost, summed per issue", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-usage-"));
  usageAdd(root, {
    issue: "67",
    phase: "refine",
    agent: "requirements-refiner",
    tokens: 18200,
    cost: 0.05,
  });
  usageAdd(root, { issue: "67", phase: "build", agent: "developer", tokens: 3940000, cost: 0.98 });
  usageAdd(root, { issue: "68", phase: "build", agent: "developer", tokens: 100, cost: 0.01 });
  const r = usageReport(root, { issue: "67" });
  assert.equal(r.rows, 2);
  assert.deepEqual(
    [r.issues[0].tokens, r.issues[0].costUsd, r.issues[0].phases.map((p) => p.phase)],
    [3958200, 1.03, ["refine", "build"]],
  );
  assert.equal(usageReport(root).issues.length, 2);
  assert.throws(
    () => usageAdd(root, { issue: "67", phase: "build", agent: "dev", tokens: -1, cost: 0 }),
    /whole number/,
  );
  assert.throws(
    () => usageAdd(root, { issue: "67", phase: "a,b", agent: "dev", tokens: 1, cost: 0 }),
    /--phase/,
  );
});

test("forge sdlc fence, living and usage through the CLI", () => {
  const { root, git, put } = repo();
  put("src/a.js", "1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "code only");
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "sdlc", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(
    cli("fence", "--config", "fences.json", "--agent", "developer", "--base", "main").status,
    0,
  );
  const tester = cli("fence", "--config", "fences.json", "--agent", "tester", "--base", "main");
  assert.equal(tester.status, 1);
  assert.match(tester.stdout, /outside its folders:\n\s+src\/a\.js/);
  assert.equal(cli("living", "--config", "fences.json", "--base", "main").status, 1);
  assert.equal(
    cli(
      "usage",
      "add",
      "--issue",
      "67",
      "--phase",
      "test",
      "--agent",
      "tester",
      "--tokens",
      "1290000",
      "--cost",
      "0.46",
    ).status,
    0,
  );
  assert.match(cli("usage", "report").stdout, /issue 67: 1,290,000 tokens · \$0\.46/);
  assert.match(cli("fence", "--config", "fences.json").stderr, /needs --agent/);
});

test("review fixes: renames list both paths, odd names stay unquoted, accounts pick the agent, tight globs", () => {
  const { root, git, put } = repo();
  put("protected/rules.js", "1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "protected file");
  git("branch", "-f", "main");
  mkdirSync(join(root, "src"), { recursive: true });
  git("mv", "protected/rules.js", "src/rules.js");
  put("src/café.js", "2\n");
  const files = changedSince(root, "main");
  assert.deepEqual(files, ["protected/rules.js", "src/café.js", "src/rules.js"]);
  const fences = parseFences(JSON.stringify({ ...FENCES, accounts: { "dev-bot": "developer" } }));
  assert.deepEqual(fenceCheck(files, fences, agentFor(fences, { account: "dev-bot" })).outside, [
    "protected/rules.js",
  ]);
  assert.throws(() => agentFor(fences, { account: "someone" }), /not mapped to an agent/);
  assert.throws(
    () => parseFences(JSON.stringify({ ...FENCES, accounts: { x: "nobody" } })),
    /unknown agent "nobody"/,
  );
  assert.ok(globToRegExp("**/foo.js").test("foo.js"));
  assert.ok(globToRegExp("**/foo.js").test("a/b/foo.js"));
  assert.ok(!globToRegExp("**/foo.js").test("afoo.js"));
  // From a subfolder, paths stay relative to the repository root.
  mkdirSync(join(root, "sub"), { recursive: true });
  assert.deepEqual(changedSince(join(root, "sub"), "main"), files);
});
