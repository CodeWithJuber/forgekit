import assert from "node:assert/strict";
import test from "node:test";
import {
  checkEvalSuite,
  compareArms,
  evaluateRollout,
  failureTask,
  freezeLite,
  freezeSuite,
  liteTasks,
  passAtK,
  passHatK,
  runRepeats,
  summarizeRepeats,
  taskDigest,
} from "../src/rollout_eval.js";

const suite = () => ({
  version: 1,
  purpose: "parallel",
  baseline: "one lead",
  candidate: "two workers",
  controls: "same host, acceptance script, frozen model and budgets",
  tasks: Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    repo: "app",
    revision: "abc123",
    task: `fixture ${i}`,
    acceptance: "node test.mjs",
  })),
});
const run = (frozen) => ({
  suiteHash: frozen.hash,
  source: "observed",
  runs: frozen.spec.tasks.map(({ id }) => {
    const a = {
      seconds: 100,
      quality: 90,
      costUsd: 0.2,
      accepted: true,
      wrongPackages: 0,
      tokens: 100,
      toolCalls: 3,
      newDuplicates: 0,
    };
    return {
      id,
      baseline: { ...a, evidence: `local-baseline.log:${id}` },
      candidate: { ...a, seconds: 80, evidence: `local-candidate.log:${id}` },
    };
  }),
});
test("20 paired tasks cross the exact parallel speed boundary; regressions and simulations stay visible", () => {
  const frozen = freezeSuite(suite());
  const r = run(frozen);
  assert.equal(evaluateRollout(frozen, r).verdict, "eligible");
  r.runs[0].candidate.seconds = 81;
  assert.equal(evaluateRollout(frozen, r).verdict, "keep-baseline");
  r.runs[0].candidate.seconds = 79;
  r.runs[1].candidate.accepted = false;
  assert.deepEqual(evaluateRollout(frozen, r).checks.acceptanceRegressions, [
    frozen.spec.tasks[1].id,
  ]);
  r.source = "simulation";
  assert.equal(evaluateRollout(frozen, r).verdict, "simulation-only");
});
test("tampered snapshots, mismatched results, duplicate cases and reused evidence are rejected", () => {
  const raw = suite();
  const f = freezeSuite(raw),
    r = run(f);
  r.runs[0].candidate.evidence = r.runs[0].baseline.evidence;
  assert.throws(() => evaluateRollout(f, r), /distinct/);
  r.suiteHash = "old";
  assert.throws(() => evaluateRollout(f, r), /different/);
  raw.tasks[1].id = raw.tasks[0].id;
  assert.throws(() => freezeSuite(raw), /Duplicate/);
  f.spec.tasks[0].revision = "different";
  assert.throws(() => evaluateRollout(f, r), /hash/);
});
test("routing needs lower cost at equal quality; context needs fewer tokens at equal quality", () => {
  for (const purpose of ["routing", "context"]) {
    const frozen = freezeSuite({ ...suite(), purpose });
    const r = run(frozen);
    assert.equal(evaluateRollout(frozen, r).verdict, "keep-baseline");
    r.runs[0].candidate.costUsd = 0.1;
    r.runs[0].candidate.tokens = 99;
    assert.equal(evaluateRollout(frozen, r).verdict, "eligible");
    r.runs[0].candidate.quality--;
    assert.equal(evaluateRollout(frozen, r).verdict, "keep-baseline");
  }
});

// ------------------------------------------------------------------ repeats per task

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
// Built at run time so no credential-shaped literal is ever committed.
const fakeToken = () => ["gh", "p_", "x".repeat(36)].join("");

test("pass@k is Chen's unbiased 1 − C(n−c,k)/C(n,k); pass^k is C(c,k)/C(n,k)", () => {
  close(passAtK(5, 2, 2), 1 - 3 / 10);
  close(passHatK(5, 2, 2), 1 / 10);
  close(passAtK(10, 0, 3), 0);
  close(passHatK(10, 10, 3), 1);
  close(passAtK(10, 7, 4), 1); // n − c = 3 < k: some draw must pass
  close(passHatK(10, 3, 4), 0); // c = 3 < k: four cannot all pass
  // k = 1: both are the plain pass rate.
  close(passAtK(8, 3, 1), 3 / 8);
  close(passHatK(8, 3, 1), 3 / 8);
  // Chen et al. by brute force over every k-subset of n = 6 runs, c = 2 of them passing.
  const runs = [1, 1, 0, 0, 0, 0];
  const subsets = (k, from = 0) =>
    k === 0
      ? [[]]
      : runs
          .slice(from)
          .flatMap((_, i) => subsets(k - 1, from + i + 1).map((s) => [from + i, ...s]));
  for (const k of [1, 2, 3, 4]) {
    const all = subsets(k);
    close(passAtK(6, 2, k), all.filter((s) => s.some((i) => runs[i])).length / all.length);
    close(passHatK(6, 2, k), all.filter((s) => s.every((i) => runs[i])).length / all.length);
  }
  for (const [n, c, k] of [
    [3, 1, 4],
    [3, 4, 1],
    [3, 1, 0],
    [0, 0, 1],
    [2.5, 1, 1],
  ]) {
    assert.throws(() => passAtK(n, c, k), /runs/);
    assert.throws(() => passHatK(n, c, k), /runs/);
  }
});

const evalSuite = () => ({
  version: 1,
  tasks: [
    { id: "retry", task: "Fix the retry bug", acceptance: ["Retry tests pass"] },
    { id: "parser", task: "Handle an empty config file", profile: "coder" },
    { id: "docs", task: "Document the cache flag" },
  ],
});

test("an eval suite is validated; secrets, duplicates and unsafe ids are refused", () => {
  const s = checkEvalSuite(evalSuite());
  assert.deepEqual(
    s.tasks.map((t) => t.id),
    ["retry", "parser", "docs"],
  );
  assert.deepEqual(s.tasks[1].acceptance, []);
  const bad = (edit, re) => {
    const raw = evalSuite();
    edit(raw);
    assert.throws(() => checkEvalSuite(raw), re);
  };
  bad((r) => (r.tasks[1].id = "retry"), /Duplicate/);
  bad((r) => (r.tasks[0].id = "../escape"), /task id/);
  bad((r) => (r.tasks[0].id = "-flag"), /task id/);
  bad((r) => (r.tasks[0].task = `Use ${fakeToken()}`), /secret/);
  bad((r) => (r.tasks[0].acceptance = [`token ${fakeToken()}`]), /secret/);
  bad((r) => (r.tasks[0].profile = "../x"), /profile/);
  bad((r) => (r.version = 2), /version 1/);
  bad((r) => (r.tasks = []), /1–1000/);
});

test("a frozen lite set pins each task's SHA-256; a changed task is refused unless refrozen", () => {
  const suite = checkEvalSuite(evalSuite());
  const lite = freezeLite(suite, ["retry", "docs"]);
  assert.deepEqual(
    lite.tasks.map((t) => t.id),
    ["retry", "docs"],
  );
  assert.equal(lite.tasks[0].sha256, taskDigest(suite.tasks[0]));
  assert.match(lite.tasks[0].sha256, /^[a-f0-9]{64}$/);
  // Key order and whitespace are immaterial; content is not.
  const reordered = checkEvalSuite({
    version: 1,
    tasks: evalSuite().tasks.map((t) => Object.fromEntries(Object.entries(t).reverse())),
  });
  assert.deepEqual(
    liteTasks(reordered, lite).tasks.map((t) => t.id),
    ["retry", "docs"],
  );
  const edited = evalSuite();
  edited.tasks[2].task = "Document the cache flag and its default";
  const changed = checkEvalSuite(edited);
  assert.throws(
    () => liteTasks(changed, lite),
    /lite task "docs" changed since it was frozen.*--refreeze/s,
  );
  const refrozen = liteTasks(changed, lite, { refreeze: true });
  assert.deepEqual(refrozen.changed, ["docs"]);
  assert.equal(refrozen.lite.tasks[1].sha256, taskDigest(changed.tasks[2]));
  assert.deepEqual(liteTasks(changed, refrozen.lite).changed, []);
  // A frozen task that left the suite is refused too, and dropped only by --refreeze.
  const removed = checkEvalSuite({ version: 1, tasks: evalSuite().tasks.slice(0, 2) });
  assert.throws(() => liteTasks(removed, lite), /lite task "docs" is no longer in the suite/);
  assert.deepEqual(
    liteTasks(removed, lite, { refreeze: true }).lite.tasks.map((t) => t.id),
    ["retry"],
  );
  assert.throws(() => freezeLite(suite, ["missing"]), /not in the suite/);
  assert.throws(
    () => liteTasks(suite, { version: 1, tasks: [{ id: "retry", sha256: "x" }] }),
    /SHA-256/,
  );
});

test("repeats run every task n times; pass@k and pass^k are reported per task and overall", async () => {
  const suite = checkEvalSuite(evalSuite());
  // retry passes 3 of 4, parser 1 of 4, docs never.
  const passes = { retry: [1, 1, 0, 1], parser: [0, 0, 1, 0], docs: [0, 0, 0, 0] };
  const calls = [];
  const records = await runRepeats({
    tasks: suite.tasks,
    repeats: 4,
    run: async (task, { attempt, arm }) => {
      calls.push(`${arm}:${task.id}:${attempt}`);
      return { passed: passes[task.id][attempt - 1] === 1, tokens: 100 + attempt };
    },
  });
  assert.equal(records.length, 12);
  assert.equal(calls[0], "default:retry:1");
  const r = summarizeRepeats(records, 2);
  assert.equal(r.k, 2);
  const retry = r.tasks.find((t) => t.id === "retry");
  assert.deepEqual([retry.n, retry.c], [4, 3]);
  close(retry.passAtK, 1);
  close(retry.passHatK, 3 / 6);
  const parser = r.tasks.find((t) => t.id === "parser");
  close(parser.passAtK, 1 - 3 / 6);
  close(parser.passHatK, 0);
  close(r.passAtK, (1 + 0.5 + 0) / 3);
  close(r.passHatK, (0.5 + 0 + 0) / 3);
  assert.throws(() => summarizeRepeats(records, 5), /runs/);
  await assert.rejects(
    runRepeats({ tasks: suite.tasks, repeats: 0, run: async () => ({}) }),
    /repeats/,
  );
  await assert.rejects(
    runRepeats({ tasks: suite.tasks, repeats: 101, run: async () => ({}) }),
    /repeats/,
  );
  await assert.rejects(
    runRepeats({ tasks: suite.tasks, repeats: 1, run: async () => ({ passed: "yes", tokens: 1 }) }),
    /passed/,
  );
});

test("a harness A/B runs the same tasks under two profiles and grades them on the equal-budget ladder", async () => {
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, task: `task ${i}` }));
  const suite = checkEvalSuite({ version: 1, tasks });
  const seen = [];
  const arm = (name, rate) => ({
    name,
    run: async (task, { attempt }) => {
      seen.push(name);
      // a passes about half the attempts, b passes all; both spend the same tokens.
      return { passed: rate === 1 || (Number(task.id.slice(1)) + attempt) % 2 === 0, tokens: 1000 };
    },
  });
  const r = await compareArms({
    tasks: suite.tasks,
    repeats: 4,
    k: 2,
    a: arm("coder", 0.5),
    b: arm("careful", 1),
  });
  assert.equal(seen.filter((n) => n === "coder").length, 48);
  assert.equal(seen.filter((n) => n === "careful").length, 48);
  assert.equal(r.a.name, "coder");
  close(r.a.passAtK, 1 - 1 / 6);
  close(r.a.passHatK, 1 / 6);
  close(r.b.passAtK, 1);
  close(r.b.passHatK, 1);
  close(r.ladder.nB, 1);
  assert.equal(r.ladder.level, 3);
  assert.equal(r.winner, "careful");
  assert.match(r.verdict, /careful beats coder at an equal budget/);
  // Equal arms: the ladder finds no evidence, and no winner is named.
  const tie = await compareArms({
    tasks: suite.tasks,
    repeats: 4,
    k: 2,
    a: arm("coder", 0.5),
    b: arm("copy", 0.5),
  });
  assert.equal(tie.ladder.level, 0);
  assert.equal(tie.winner, null);
  await assert.rejects(
    compareArms({ tasks: suite.tasks, repeats: 4, k: 2, a: arm("same", 1), b: arm("same", 1) }),
    /differ/,
  );
});

test("a failed recorded run becomes a redacted regression task; a passed run is refused", () => {
  const record = {
    id: "run-7",
    status: "verification_failed",
    reason: `tests failed after printing ${fakeToken()}`,
    evidence: { ok: false },
    request: {
      task: `Fix login; the old token ${fakeToken()} leaked`,
      acceptance: [`no ${fakeToken()} in logs`, "login tests pass"],
      profile: "coder",
    },
  };
  const t = failureTask(record);
  assert.match(t.id, /^regression-[a-f0-9]{12}$/);
  const text = JSON.stringify(t);
  assert.ok(!text.includes(fakeToken()), text);
  assert.match(t.task, /\[REDACTED\]/);
  assert.deepEqual(t.acceptance[1], "login tests pass");
  assert.equal(t.profile, "coder");
  assert.deepEqual(t.source.run, "run-7");
  assert.equal(t.source.status, "verification_failed");
  // The task it writes is itself a valid suite task.
  assert.equal(checkEvalSuite({ version: 1, tasks: [t] }).tasks[0].id, t.id);
  assert.equal(failureTask(record, { id: "login-regression" }).id, "login-regression");
  assert.throws(() => failureTask(record, { id: "../x" }), /task id/);
  assert.throws(
    () => failureTask({ ...record, status: "done", evidence: { ok: true } }),
    /passed; only a failed run/,
  );
  assert.throws(() => failureTask({ ...record, status: "running" }), /not finished/);
});
