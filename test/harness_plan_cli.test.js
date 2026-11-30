// forge harness plan check|status|approve|reject (spec FR-009, FR-010): the CLI over the plan
// review core and the record store, run as a real process in a temp FORGE_HOME and workspace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appendPlanRecord, PLAN_GATE_LIMITS, readPlanRecords } from "../src/plan_gate.js";
import { PLAN_MAX_BYTES, reviewPlan } from "../src/plan_review.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const RISKY =
  "# Plan\n\n1. Read src/app.js\n2. Edit src/app.js to add the flag\n3. Deploy to production\n";
const SAFE = "# Plan\n\n1. Read src/app.js\n2. Edit src/app.js to add the flag\n3. Run the tests\n";
const OTHER = "# Plan\n\n1. Read src/b.js\n2. Deploy to production\n";

/** A workspace and a private home; `run` spawns the CLI there with a scrubbed agent env. */
function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "forge-plan-cli-")));
  const root = join(base, "project");
  const home = join(base, "home");
  mkdirSync(root);
  mkdirSync(home);
  process.env.FORGE_HOME = home;
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [CLI, "harness", "plan", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, FORGE_HOME: home, NO_COLOR: "1", ...env },
      timeout: 30_000,
    });
  const review = (plan, session = "s1", at = new Date().toISOString()) =>
    appendPlanRecord(root, {
      kind: "review",
      session,
      hash: reviewPlan(plan).hash,
      at,
      risky: reviewPlan(plan).risky.length,
      steps: reviewPlan(plan).steps.length,
      policy: "risky",
    });
  const file = (name, text) => {
    const p = join(root, name);
    writeFileSync(p, text);
    return p;
  };
  return { root, run, review, file };
}

test("check: a safe plan exits 0, a risky one exits 2, both print the card", () => {
  const { run, file } = setup();
  const safe = run(["check", file("safe.md", SAFE)]);
  assert.equal(safe.status, 0, safe.stderr);
  const risky = run(["check", file("risky.md", RISKY)]);
  assert.equal(risky.status, 2, risky.stderr);
  assert.match(risky.stdout, /Deploy to production/);
  assert.ok(risky.stdout.includes(reviewPlan(RISKY).hash.slice(0, 12)));
});

test("check --json prints the review and the same exit code", () => {
  const { run, file } = setup();
  const r = run(["check", file("risky.md", RISKY), "--json"]);
  assert.equal(r.status, 2);
  const review = JSON.parse(r.stdout);
  assert.equal(review.needsApproval, true);
  assert.equal(review.hash, reviewPlan(RISKY).hash);
});

test("check: a missing file, a directory and an oversized file exit 1 with a message", () => {
  const { root, run, file } = setup();
  const missing = run(["check", join(root, "nope.md")]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /nope\.md/);
  const dir = run(["check", root]);
  assert.equal(dir.status, 1);
  assert.match(dir.stderr, /not a regular file|directory/i);
  const big = run(["check", file("big.md", `1. ${"x".repeat(PLAN_MAX_BYTES + 10)}\n`)]);
  assert.equal(big.status, 1);
  assert.match(big.stderr, /too large|larger than/i);
});

test("check: bad usage prints the usage block and exits 1", () => {
  const { run } = setup();
  const none = run(["check"]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /usage: forge harness plan/);
  const unknown = run(["frobnicate"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /usage: forge harness plan/);
});

test("status: no records is one line; the limits are printed as not checked", () => {
  const { run } = setup();
  const r = run(["status"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no plan reviews/);
  const json = JSON.parse(run(["status", "--json"]).stdout);
  assert.deepEqual(json.pending, []);
  assert.deepEqual(json.limits, [...PLAN_GATE_LIMITS]);
});

test("status: lists a pending review with its short hash, then the recorded decision", () => {
  const { run, review } = setup();
  review(RISKY, "session-aaaa");
  const short = reviewPlan(RISKY).hash.slice(0, 12);
  const before = run(["status"]);
  assert.equal(before.status, 0, before.stderr);
  assert.ok(before.stdout.includes(short));
  assert.match(before.stdout, /pending/i);
  assert.match(before.stdout, /not checked/i);
  assert.equal(JSON.parse(run(["status", "--json"]).stdout).pending.length, 1);
  assert.equal(run(["approve", short, "--notes", "fine"]).status, 0);
  const after = run(["status", "--json"]);
  const doc = JSON.parse(after.stdout);
  assert.equal(doc.pending.length, 0);
  assert.equal(doc.recent[0].decision, "approve");
  assert.equal(doc.recent[0].by, "cli");
});

test("approve and reject record a decision made by the cli", () => {
  const { root, run, review } = setup();
  review(RISKY, "s1");
  const ok = run(["approve", reviewPlan(RISKY).hash.slice(0, 10), "--notes", "ship it"]);
  assert.equal(ok.status, 0, ok.stderr);
  const [, approval] = readPlanRecords(root);
  assert.equal(approval.kind, "approval");
  assert.equal(approval.by, "cli");
  assert.equal(approval.notes, "ship it");

  review(OTHER, "s2");
  const no = run(["reject", reviewPlan(OTHER).hash.slice(0, 10), "--session", "s2"]);
  assert.equal(no.status, 0, no.stderr);
  assert.equal(readPlanRecords(root).at(-1).kind, "rejection");
});

test("approve and reject are refused inside an agent session and write nothing", () => {
  const { root, run, review } = setup();
  review(RISKY);
  const short = reviewPlan(RISKY).hash.slice(0, 12);
  for (const env of [{ CLAUDECODE: "1" }, { FORGE_HOOK: "1" }]) {
    for (const verb of ["approve", "reject"]) {
      const r = run([verb, short], env);
      assert.equal(r.status, 1, `${verb} ${JSON.stringify(env)}`);
      assert.match(r.stderr, /reply `approve` in the chat instead/);
    }
  }
  assert.equal(readPlanRecords(root).length, 1, "only the review");
});

test("approve: an unknown or ambiguous short hash exits 1 and lists the candidates", () => {
  const { root, run, review } = setup();
  review(RISKY, "s1");
  review(RISKY, "s2");
  const both = run(["approve", reviewPlan(RISKY).hash.slice(0, 12)]);
  assert.equal(both.status, 1);
  assert.match(both.stderr, /2 plans match/);
  assert.match(both.stderr, /s1/);
  assert.match(both.stderr, /s2/);
  const none = run(["approve", "ffffffff"]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no pending plan review/);
  const noHash = run(["approve"]);
  assert.equal(noHash.status, 1);
  assert.match(noHash.stderr, /usage: forge harness plan/);
  assert.equal(readPlanRecords(root).length, 2);
});
