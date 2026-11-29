// The three-agent app harness gate (src/sprint_harness.js) on a real git repository: no model,
// no network. The agents are played by the test; the gate is what is under test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { estimateSpendFromLogs } from "../src/cost_report.js";
import {
  acceptSpec,
  appDir,
  checkContract,
  contractPath,
  gradeSprint,
  handOff,
  initSprintHarness,
  nextStep,
  parseSpec,
  readSprintState,
  specPath,
  sprintStatus,
} from "../src/sprint_harness.js";

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-sprint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(root, "README.md"), "app\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const commit = (file, text, msg) => {
    writeFileSync(join(root, file), text);
    git("add", file);
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  return { root, git, commit };
}
const APP = "A tiny todo app. Users add todos and finish them.";
const SPEC =
  "# Todos\nFor people with too much to do.\n\n## Sprint 1: basics\n- F1: add a todo — as a user I type and press Enter\n- F2: finish a todo — as a user I tick it off\n\n## Sprint 2: lists\n- F3: group todos into lists — as a user I keep work and home apart\n";
const CONTRACT =
  "# Sprint 1 contract\nVersion: 2\nFeatures: F1, F2\n## Criteria\n- C1 [ui]: typing and Enter adds a todo — test: Playwright types and presses Enter\n- C2 [db]: a finished todo stays finished — test: reload and check it\n";
const signed = (v = 2) => `${CONTRACT}Agreed-by: generator v${v}\nAgreed-by: evaluator v${v}\n`;

function through(root, commit, n = 1) {
  initSprintHarness(root, { app: APP, stack: "React · Vite · FastAPI · SQLite", bar: 7 });
  writeFileSync(specPath(root), SPEC);
  assert.equal(acceptSpec(root).ok, true);
  mkdirSync(join(appDir(root), "sprints", String(n)), { recursive: true });
  writeFileSync(contractPath(root, n), signed());
  assert.equal(checkContract(root, n).agreed, true);
  const head = commit(
    "app.js",
    "const todos = [];\nexport function add(t) { todos.push(t); }\n",
    "sprint 1",
  );
  handOff(root, n);
  return head;
}
const report = (root, head, over = {}) => ({
  role: "evaluator",
  sprint: 1,
  commit: head.slice(0, 10),
  contract: readSprintState(root).sprints[1].contract.hash.slice(0, 16),
  criteria: [
    { id: "C1", pass: true, evidence: "typed 'milk', pressed Enter, the row appeared" },
    { id: "C2", pass: true, evidence: "ticked, reloaded, still ticked" },
  ],
  bugs: [],
  scores: { depth: 8, functionality: 8, design: 7, code: 7 },
  ...over,
});

test("init takes the three blanks: 1-4 sentences, a stack and a bar", (t) => {
  const { root } = repo(t);
  assert.throws(
    () => initSprintHarness(root, { app: "One. Two. Three. Four. Five.", stack: "x" }),
    /1-4 sentences/,
  );
  assert.throws(() => initSprintHarness(root, { app: APP, stack: "" }), /stack/);
  assert.throws(() => initSprintHarness(root, { app: APP, stack: "x", bar: 11 }), /1 to 10/);
  initSprintHarness(root, { app: APP, stack: "x", budgetUsd: 200, budgetHours: 6 });
  assert.match(readFileSync(join(appDir(root), "brief.md"), "utf8"), /Quality bar: 7\/10/);
  assert.equal(nextStep(root).action, "plan");
  assert.throws(() => initSprintHarness(root, { app: APP, stack: "x" }), /already exists/);
});

test("the planner's spec stays at product level and every feature sits in one sprint", () => {
  const ok = parseSpec(SPEC, "React · Vite · FastAPI · SQLite");
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.features, 3);
  const bad = parseSpec(
    "## Sprint 1\n- F1: a React form posts to /api\n- F1: again\n```js\nx()\n```\n## Sprint 3\n- F2: store it in todos.sql\n",
    "React · Vite",
  );
  for (const want of [
    /names the stack \("react"\)/,
    /appears twice/,
    /code block/,
    /numbered 1\.\.N/,
    /names a file/,
  ])
    assert.ok(
      bad.problems.some((p) => want.test(p)),
      `missing ${want}`,
    );
  assert.ok(parseSpec("- F1: orphan\n").problems.some((p) => /in no sprint/.test(p)));
});

test("no code before both roles sign the same contract version; a later edit unlocks it", (t) => {
  const { root, commit } = repo(t);
  initSprintHarness(root, { app: APP, stack: "x" });
  writeFileSync(specPath(root), SPEC);
  acceptSpec(root);
  assert.equal(nextStep(root).action, "contract");
  mkdirSync(join(appDir(root), "sprints", "1"), { recursive: true });
  writeFileSync(
    contractPath(root, 1),
    `${CONTRACT}Agreed-by: generator v2\nAgreed-by: evaluator v1\n`,
  );
  assert.deepEqual(checkContract(root, 1).waiting, ["evaluator"], "signed an older version");
  writeFileSync(
    contractPath(root, 1),
    CONTRACT.replace("Features: F1, F2", "Features: F1") +
      "Agreed-by: generator v2\nAgreed-by: evaluator v2\n",
  );
  assert.ok(checkContract(root, 1).problems.some((p) => /exactly this sprint's/.test(p)));
  writeFileSync(
    contractPath(root, 1),
    CONTRACT.replace(" — test: reload and check it", "") +
      "Agreed-by: generator v2\nAgreed-by: evaluator v2\n",
  );
  assert.ok(checkContract(root, 1).problems.some((p) => /how it is tested/.test(p)));
  writeFileSync(contractPath(root, 1), signed());
  assert.equal(checkContract(root, 1).agreed, true);
  assert.equal(nextStep(root).action, "build");
  assert.throws(() => handOff(root, 1), /No commit since the contract/);
  writeFileSync(join(root, "wip.js"), "x\n");
  assert.throws(() => handOff(root, 1), /uncommitted changes/);
  commit("wip.js", "x\n", "wip");
  writeFileSync(contractPath(root, 1), `${signed()}- C3 [ui]: sneaked in — test: none\n`);
  assert.throws(() => handOff(root, 1), /contract changed since it was agreed/);
  assert.equal(nextStep(root).action, "contract");
});

test("only the evaluator grades, the commit and contract handed off, every criterion, real file:line", (t) => {
  const { root, commit, git } = repo(t);
  const head = through(root, commit);
  assert.equal(nextStep(root).action, "grade");
  const refused = (over) => gradeSprint(root, 1, report(root, head, over)).problems.join(" | ");
  assert.match(refused({ role: "generator" }), /no self-grading/);
  assert.match(refused({ commit: "0000000000" }), /different commit/);
  assert.match(refused({ contract: "0".repeat(16) }), /different contract/);
  assert.match(
    refused({ criteria: [{ id: "C1", pass: true, evidence: "ok" }] }),
    /C2 was not graded/,
  );
  assert.match(
    refused({
      criteria: [
        { id: "C1", pass: true, evidence: "" },
        { id: "C2", pass: true, evidence: "x" },
      ],
    }),
    /evidence/,
  );
  assert.match(
    refused({
      criteria: [
        { id: "C1", pass: true, evidence: "ok" },
        { id: "C2", pass: false, evidence: "lost on reload" },
      ],
    }),
    /C2 has no bug filed/,
  );
  assert.match(
    refused({ bugs: [{ file: "app.js", line: 40, summary: "x", criterion: "C2" }] }),
    /file has 3 lines/,
  );
  assert.match(
    refused({ bugs: [{ file: "../etc/passwd", line: 1, summary: "x" }] }),
    /outside the repository/,
  );
  assert.match(refused({ scores: { depth: 8, functionality: 8, design: 7 } }), /code must be 0-10/);
  // The evaluator grades; it does not edit. A changed tree is refused.
  writeFileSync(join(root, "app.js"), "patched by the grader\n");
  assert.throws(
    () => gradeSprint(root, 1, report(root, head)),
    /evaluator grades, it does not edit/,
  );
  git("checkout", "--", "app.js");
  assert.equal(
    readSprintState(root).sprints[1].attempts.length,
    0,
    "no refused report was recorded",
  );
});

test("any score under the bar fails the sprint and sends file:line feedback; the fix passes", (t) => {
  const { root, commit, git } = repo(t);
  const head = through(root, commit);
  const r1 = gradeSprint(
    root,
    1,
    report(root, head, {
      criteria: [
        { id: "C1", pass: true, evidence: "added" },
        { id: "C2", pass: false, evidence: "reload lost the tick" },
      ],
      bugs: [{ file: "app.js", line: 2, summary: "add() never persists", criterion: "C2" }],
      scores: { depth: 8, functionality: 5, design: 9, code: 7 },
    }),
  );
  assert.equal(r1.pass, false);
  assert.deepEqual(r1.low, ["functionality"]);
  assert.deepEqual(r1.failed, ["C2"]);
  const feedback = readFileSync(join(appDir(root), "sprints", "1", "feedback.md"), "utf8");
  assert.match(feedback, /app\.js:2 \(C2\) — add\(\) never persists/);
  assert.match(feedback, /Under the bar \(7\/10\): functionality 5/);
  assert.equal(nextStep(root).action, "fix");
  assert.throws(
    () => handOff(root, 1),
    /already graded/,
    "the same commit cannot be handed off again",
  );
  const fixed = commit(
    "app.js",
    "const todos = load();\nexport function add(t) { todos.push(t); save(todos); }\n",
    "persist",
  );
  handOff(root, 1);
  // A bar-level score passes; a perfect scorecard with one failed criterion would not.
  const r2 = gradeSprint(
    root,
    1,
    report(root, fixed, { scores: { depth: 7, functionality: 7, design: 7, code: 7 } }),
  );
  assert.equal(r2.pass, true, JSON.stringify(r2));
  assert.equal(nextStep(root).action, "contract", "on to sprint 2");
  assert.equal(nextStep(root).sprint, 2);
  const progress = readFileSync(join(appDir(root), "progress.md"), "utf8");
  assert.match(progress, /\| 1 \| F1, F2 \| passed \| 2 \|/);
  assert.match(progress, /\| 2 \| F3 \| planned \| 0 \|/);
  void git;
});

test("the loop stops on time, on spend, and after max attempts; done when every sprint passes", (t) => {
  const { root, commit } = repo(t);
  initSprintHarness(root, {
    app: APP,
    stack: "x",
    budgetUsd: 50,
    budgetHours: 2,
    maxAttempts: 1,
    now: Date.now(),
  });
  writeFileSync(specPath(root), "## Sprint 1\n- F1: add a todo\n");
  acceptSpec(root);
  assert.equal(nextStep(root, { now: Date.now() + 3 * 3600e3 }).action, "stop");
  assert.match(nextStep(root, { spendUsd: 51 }).detail, /spend budget/);
  assert.equal(nextStep(root, { spendUsd: 10 }).action, "contract");
  mkdirSync(join(appDir(root), "sprints", "1"), { recursive: true });
  writeFileSync(
    contractPath(root, 1),
    "Version: 1\nFeatures: F1\n- C1 [ui]: Enter adds a todo — test: type and press Enter\nAgreed-by: generator v1\nAgreed-by: evaluator v1\n",
  );
  checkContract(root, 1);
  const head = commit("app.js", "a\nb\n", "s1");
  handOff(root, 1);
  const base = {
    role: "evaluator",
    sprint: 1,
    commit: head,
    contract: readSprintState(root).sprints[1].contract.hash,
    criteria: [{ id: "C1", pass: true, evidence: "ok" }],
    bugs: [],
  };
  gradeSprint(root, 1, { ...base, scores: { depth: 6, functionality: 9, design: 9, code: 9 } });
  assert.match(nextStep(root).detail, /failed 1 times: a person decides/);
  const fixed = commit("app.js", "a\nc\n", "deeper");
  handOff(root, 1);
  gradeSprint(root, 1, {
    ...base,
    commit: fixed,
    scores: { depth: 9, functionality: 9, design: 9, code: 9 },
  });
  assert.equal(nextStep(root).action, "done");
  const st = sprintStatus(root, { spendUsd: 12.345 });
  assert.equal(st.usage.spendUsd, 12.35);
  assert.equal(st.sprints[0].attempts, 2);
});

test("spend since a start time, for one project only, from Claude Code logs", (t) => {
  const home = mkdtempSync(join(tmpdir(), "forge-spend-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = "/work/my-app";
  const line = (id, at, out) =>
    JSON.stringify({
      timestamp: new Date(at).toISOString(),
      message: {
        id,
        model: "claude-sonnet-4-5",
        usage: { input_tokens: 1000, output_tokens: out },
      },
    });
  const mine = join(home, ".claude", "projects", "-work-my-app");
  const other = join(home, ".claude", "projects", "-work-other");
  mkdirSync(mine, { recursive: true });
  mkdirSync(other, { recursive: true });
  const start = Date.parse("2026-11-20T10:00:00Z");
  writeFileSync(
    join(mine, "a.jsonl"),
    [line("m1", start - 60e3, 1000), line("m2", start + 60e3, 1000)].join("\n"),
  );
  writeFileSync(join(other, "b.jsonl"), line("o1", start + 60e3, 1000));
  const fetchImpl = () => ({ ok: false, status: 503, json: async () => ({}) });
  const all = estimateSpendFromLogs({ home, fetchImpl });
  const scoped = estimateSpendFromLogs({ home, fetchImpl, project, since: start });
  const tokens = (r) => r.byModel.reduce((n, m) => n + m.inTokens + m.outTokens, 0);
  assert.equal(tokens(all), 6000, "three responses in all");
  assert.equal(tokens(scoped), 2000, "only m2: this project, after the start");
});
