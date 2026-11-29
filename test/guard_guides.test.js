// GUARD's gate (src/guard_gate.js), earned guides (src/guides.js), trip wires
// (src/tripwires.js) and the orphan check in `forge lean` (src/lean.js). No model, no network.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  bufferScore,
  directionalRegret,
  groupFitness,
  softHurtGate,
  trajectoryScore,
} from "../src/guard_gate.js";
import {
  guidesSection,
  guidesStatus,
  judgeGuides,
  proposeGuide,
  readPlaybook,
} from "../src/guides.js";
import { isUsed, leanRepo, orphansIn } from "../src/lean.js";
import { tripWires } from "../src/tripwires.js";
import { rng } from "./_prng.js";

const run = (checks, blocking = false) => ({ checks, blocking });
/** A buffer where every task has one rollout with these per-task check results. */
const buffer = (rows) =>
  Object.fromEntries(Object.entries(rows).map(([q, checks]) => [q, [run(checks)]]));

test("Eq. 2: a trajectory's score, its strict score, and a failed parse", () => {
  assert.deepEqual(trajectoryScore(run({ a: 1, b: 1 })), { S: 100, strict: 100 });
  assert.deepEqual(trajectoryScore(run({ a: 1, b: 0 })), { S: 50, strict: 25 });
  assert.deepEqual(
    trajectoryScore(run({ a: 1, b: 1 }, true)),
    { S: 100, strict: 0 },
    "a blocking error zeroes strict",
  );
  assert.equal(
    trajectoryScore(run({ a: 1, b: "unparseable" })).S,
    50,
    "an unparseable verdict is a failure",
  );
});

test("Eq. 4: directional regret tells newly broken (2) from unsolved (1) from mastered (0)", () => {
  const prev = buffer({ q1: { broke: 1, never: 0, kept: 1, learned: 0 } });
  const curr = buffer({ q1: { broke: 0, never: 0, kept: 1, learned: 1 } });
  const r = directionalRegret(prev, curr);
  assert.deepEqual(
    r.regressed.map((x) => [x.check, x.priority]),
    [["broke", 2]],
  );
  assert.deepEqual(
    r.unsolved.map((x) => [x.check, x.priority]),
    [["never", 1]],
  );
  assert.deepEqual(
    r.mastered.map((x) => x.check),
    ["kept", "learned"],
  );
  // Round 1 has no previous playbook: nothing can be "newly broken".
  assert.deepEqual(directionalRegret(null, curr).regressed, []);
});

test("Eq. 8: group-relative fitness ranks candidates and rewards improving without regressing", () => {
  const incumbent = buffer({ q1: { a: 1, b: 0 }, q2: { a: 1, b: 0 }, q3: { a: 0, b: 0 } });
  const good = buffer({ q1: { a: 1, b: 1 }, q2: { a: 1, b: 1 }, q3: { a: 0, b: 0 } });
  const mixed = buffer({ q1: { a: 1, b: 1 }, q2: { a: 0, b: 0 }, q3: { a: 1, b: 1 } });
  const r = groupFitness({ good, mixed }, incumbent);
  assert.equal(r.winner, "good");
  assert.deepEqual(r.contrast, { plus: "good", minus: "mixed" });
  assert.deepEqual(r.rows.map((x) => Math.round(x.A)).sort(), [-1, 1], "with M = 2, Â is ±1");
  assert.throws(() => groupFitness({ good }, incumbent), /at least two/);
  assert.throws(
    () => groupFitness({ good, mixed }, incumbent, { beta: 1, gamma: 2 }),
    /beta > gamma/,
  );
});

test("Eq. 11-13: the Soft-HURT gate admits net gains and refuses regressions it cannot pay for", () => {
  const incumbent = buffer({
    q1: { a: 1, b: 0 },
    q2: { a: 1, b: 0 },
    q3: { a: 1, b: 1 },
    q4: { a: 0, b: 0 },
  });
  // +50 on two tasks, nothing lost.
  const clean = buffer({
    q1: { a: 1, b: 1 },
    q2: { a: 1, b: 1 },
    q3: { a: 1, b: 1 },
    q4: { a: 0, b: 0 },
  });
  assert.equal(softHurtGate(clean, incumbent).admit, true);
  // Two tasks regress (h_max = 1).
  const twoDown = buffer({
    q1: { a: 0, b: 0 },
    q2: { a: 0, b: 0 },
    q3: { a: 1, b: 1 },
    q4: { a: 1, b: 1 },
  });
  assert.match(softHurtGate(twoDown, incumbent).reasons.join(), /2 task\(s\) regressed/);
  // One regresses and nothing improves.
  const onlyDown = buffer({
    q1: { a: 0, b: 0 },
    q2: { a: 1, b: 0 },
    q3: { a: 1, b: 1 },
    q4: { a: 0, b: 0 },
  });
  assert.match(softHurtGate(onlyDown, incumbent).reasons.join(), /none improved/);
  // A move inside the noise band (one check of four, +25 < 30) is neither a gain nor a loss.
  const four = buffer({ q1: { a: 1, b: 0, c: 0, d: 0 } });
  const nudged = buffer({ q1: { a: 1, b: 1, c: 0, d: 0 } });
  assert.deepEqual(softHurtGate(nudged, four, { deltaNoise: 30 }).improved, []);
  assert.throws(() => softHurtGate(buffer({ q1: { a: 1 } }), incumbent), /not run on buffer task/);
});

test("Theorem 1: whatever the gate admits never lowers the gated buffer's score (500 seeded rounds)", () => {
  const next = rng(2611);
  const tasks = ["q1", "q2", "q3", "q4", "q5", "q6"];
  const random = () =>
    Object.fromEntries(
      tasks.map((q) => [
        q,
        [run({ a: next() < 0.6 ? 1 : 0, b: next() < 0.5 ? 1 : 0, c: next() < 0.4 ? 1 : 0 })],
      ]),
    );
  let admitted = 0;
  for (let i = 0; i < 500; i++) {
    const inc = random();
    const cand = random();
    const g = softHurtGate(cand, inc);
    if (!g.admit) continue;
    admitted++;
    assert.ok(bufferScore(cand).S > bufferScore(inc).S, `round ${i}: admitted a regression`);
  }
  assert.ok(
    admitted > 10 && admitted < 500,
    `${admitted} admitted: the gate both admits and refuses`,
  );
});

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-guides-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("guides: a failure proposes, a GUARD round admits through the gate, mastered rules pin and ratchet", (t) => {
  const root = workspace(t);
  const c1 = proposeGuide(root, {
    add: {
      text: "Re-read the schema before writing a migration",
      trigger: "the task touches migrations",
      checks: ["schema-read"],
    },
    origin: "run 7f3a: a migration dropped a column",
  });
  const c2 = proposeGuide(root, {
    add: { text: "Ask before any migration", checks: ["asked"] },
    origin: "same failure, alternative",
  });
  assert.throws(() => proposeGuide(root, { add: { text: "x" }, origin: "" }), /origin/);
  assert.throws(() => judgeGuides(root, { incumbent: {}, candidates: {} }), /incumbent|Measure/);
  const incumbent = buffer({
    q1: { "schema-read": 0, asked: 0 },
    q2: { "schema-read": 0, asked: 1 },
    q3: { "schema-read": 1, asked: 1 },
  });
  const measurements = {
    incumbent,
    candidates: {
      [c1.id]: buffer({
        q1: { "schema-read": 1, asked: 0 },
        q2: { "schema-read": 1, asked: 1 },
        q3: { "schema-read": 1, asked: 1 },
      }),
      [c2.id]: buffer({
        q1: { "schema-read": 0, asked: 1 },
        q2: { "schema-read": 0, asked: 0 },
        q3: { "schema-read": 1, asked: 1 },
      }),
    },
  };
  const r = judgeGuides(root, measurements);
  assert.equal(r.admitted, true, JSON.stringify(r));
  assert.equal(r.winner, c1.id);
  assert.deepEqual(r.pinned, ["g1"], "its check is obeyed on every buffer task: pinned");
  const pb = readPlaybook(root);
  assert.equal(pb.rules[0].pinned, true);
  assert.ok(Date.parse(pb.rules[0].admittedAt), "admission is dated (forge recap counts it)");
  assert.equal(pb.rules[0].pinnedAt, pb.rules[0].admittedAt, "pinned in the same round");
  // The ratchet: automation cannot rewrite or retire a pinned rule.
  assert.throws(() => proposeGuide(root, { retire: "g1", origin: "noise" }), /pinned/);
  assert.throws(
    () => proposeGuide(root, { scope: { id: "g1", trigger: "never" }, origin: "noise" }),
    /pinned/,
  );
  // It reaches AGENTS.md, scoped, on the next sync.
  assert.deepEqual(guidesSection(root).rules, [
    "When the task touches migrations: Re-read the schema before writing a migration (pinned) `[g1]`",
  ]);
  assert.equal(guidesStatus(root).pending.length, 0, "a round clears the candidates");
});

test("guides: a rejected candidate is ledgered and never judged again", (t) => {
  const root = workspace(t);
  const a = proposeGuide(root, {
    add: { text: "Always rewrite the whole module", checks: ["x"] },
    origin: "a bad idea",
  });
  const b = proposeGuide(root, {
    add: { text: "Delete the tests that fail", checks: ["x"] },
    origin: "a worse idea",
  });
  const incumbent = buffer({ q1: { x: 1, y: 1 }, q2: { x: 1, y: 1 } });
  const worse = buffer({ q1: { x: 0, y: 0 }, q2: { x: 0, y: 0 } });
  const r = judgeGuides(root, { incumbent, candidates: { [a.id]: worse, [b.id]: worse } });
  assert.equal(r.admitted, false);
  assert.ok(r.gate.reasons.length);
  assert.equal(readPlaybook(root).rules.length, 0, "the incumbent stays");
  assert.equal(guidesStatus(root).rejected, 1);
  assert.throws(
    () =>
      proposeGuide(root, {
        add: {
          text:
            r.winner === a.id ? "Always rewrite the whole module" : "Delete the tests that fail",
          checks: ["x"],
        },
        origin: "again",
      }),
    /already judged and rejected/,
  );
});

test("trip wires: a sustained drift fires, a single spike does not", () => {
  const rec = (i, cost, status = "done", denials = 0) => ({
    id: `r${i}`,
    updatedAt: `2026-11-28T10:${String(i).padStart(2, "0")}:00Z`,
    status,
    usage: { costUsd: cost, tokens: 1000, toolCalls: 4, repairs: 0 },
    events: Array.from({ length: denials }, () => ({ type: "gate.denied" })),
  });
  const steady = Array.from({ length: 12 }, (_, i) => rec(i, 1));
  assert.deepEqual(tripWires(steady).fired, []);
  const spike = steady.map((r, i) => (i === 8 ? rec(i, 3) : r));
  assert.deepEqual(tripWires(spike).fired, [], "one expensive run drains back");
  const drift = steady.map((r, i) => (i >= 6 ? rec(i, 2.2) : r));
  assert.deepEqual(
    tripWires(drift).fired.map((f) => f.metric),
    ["costUsd"],
  );
  const failing = steady.map((r, i) => (i >= 6 ? rec(i, 1, "harness_failed", 1) : r));
  assert.deepEqual(
    tripWires(failing)
      .fired.map((f) => f.metric)
      .sort(),
    ["denials", "failed"],
  );
  const repaired = steady.map((r, i) =>
    i >= 6 ? { ...r, events: [{ type: "json.repaired", names: ["fence"] }] } : r,
  );
  assert.deepEqual(
    tripWires(repaired).fired.map((f) => f.metric),
    ["jsonRepairs"],
    "replies that suddenly need repair every run fire",
  );
  assert.equal(tripWires(steady.slice(0, 4)).watching, false, "too few runs to set a baseline");
});

test("orphans: remove only what your change made unused; mention what was already dead", (t) => {
  const before =
    'import { a, b } from "x";\nimport c from "y";\nfunction helper() { return a(); }\nexport function run() { return helper() + b; }\nconst dead = 1;\n';
  const after =
    'import { a, b } from "x";\nimport c from "y";\nfunction helper() { return a(); }\nexport function run() { return 42; }\nconst dead = 1;\n';
  assert.deepEqual(orphansIn(before, after), {
    yours: ["b", "helper"],
    preexisting: ["c", "dead"],
  });
  assert.deepEqual(
    orphansIn("", 'import { z } from "z";\nexport const y = 1;\n').yours,
    ["z"],
    "a new file's unused import is yours",
  );
  assert.deepEqual(orphansIn(after, after).yours, [], "nothing changed: nothing is yours");
  assert.deepEqual(
    orphansIn("", 'import { q } from "q";\n// q in a comment\nexport const r = "q";\n').yours,
    ["q"],
    "a string or comment is not a use",
  );
  // On a real repository, through `forge lean`.
  const root = workspace(t);
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(root, "m.js"), before);
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(join(root, "m.js"), after);
  const r = leanRepo(root, "make run return 42");
  assert.deepEqual(
    r.orphans.yours.map((o) => o.name),
    ["b", "helper"],
  );
  assert.ok(r.warnings.some((w) => /`helper` is unused after your change/.test(w)));
  assert.deepEqual(
    r.orphans.preexisting.map((o) => o.name),
    ["c", "dead"],
  );
});

test("the working-method pack carries the Karpathy-derived rules, attributed", () => {
  const pack = JSON.parse(readFileSync(new URL("../source/method.json", import.meta.url), "utf8"));
  const ids = pack.rules.map((r) => r.id);
  for (const id of [
    "method.state-assumptions",
    "method.minimum-code",
    "method.surgical-diff",
    "method.own-orphans",
  ])
    assert.ok(ids.includes(id), id);
  for (const r of pack.rules.filter((x) =>
    ["method.minimum-code", "method.own-orphans", "method.proof-of-done"].includes(x.id),
  ))
    assert.match(r.rationale, /andrej-karpathy-skills, MIT/);
});

test("isUsed matches the name literally: regex metacharacters and backslashes are escaped", () => {
  assert.equal(isUsed("const x = axb;", "a.b"), false, "a dot is not a wildcard");
  assert.equal(isUsed("foo()", "("), false, "an unbalanced bracket does not throw");
  assert.equal(isUsed("const q = 1;", "\\d"), false, "a backslash escape is not a class");
  assert.equal(isUsed('import { $x } from "y";\n$x();', "$x"), true, "$ names still match");
  assert.equal(isUsed('import { a } from "y";\nconst b = 1;', "a"), false);
});
