// The eight human-in-the-loop controls in forge harness: dual control in the approval store,
// the kill switch the loop obeys, a reproducible review sample, and the controls report.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  controlsReport,
  harnessPaused,
  pauseHarness,
  resumeHarness,
  sampleRuns,
} from "../src/harness_controls.js";
import { runHarness } from "../src/harness_loop.js";
import { approvalStore, defaultHarnessPolicy } from "../src/harness_policy.js";
import { createHarnessTools } from "../src/harness_tools.js";
import { privateWorkspaceFile } from "../src/workspace_preference.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const NOW = Date.parse("2026-11-29T12:00:00Z");
function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-controls-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return root;
}
const binding = (extra = {}) => ({
  runId: "run-1",
  profile: "coder",
  attempt: 1,
  call: { name: "refund", args: { amount: 900 } },
  ...extra,
});

test("dual control: two different people must grant; one denial denies; single approvals unchanged", (t) => {
  const root = workspace(t);
  const store = approvalStore(root);
  const dual = store.request(binding({ approvers: 2 }));
  assert.equal(dual.approvers, 2);
  assert.throws(() => store.grant(dual.id), /needs 2 different approvers: pass --by/);
  assert.equal(store.grant(dual.id, "Aisha").status, "pending");
  assert.deepEqual(
    store.grant(dual.id, "aisha").grants,
    ["Aisha"],
    "the same person twice counts once",
  );
  const done = store.grant(dual.id, "Omar");
  assert.equal(done.status, "granted");
  assert.deepEqual(done.grants.sort(), ["Aisha", "Omar"]);

  const other = store.request(binding({ runId: "run-2", approvers: 2 }));
  store.grant(other.id, "Aisha");
  assert.equal(store.deny(other.id, "Omar").status, "denied");

  const single = store.request(binding({ runId: "run-3" }));
  assert.equal(single.approvers, undefined);
  assert.equal(store.grant(single.id).status, "granted", "a one-person approval needs no name");
});

test("the kill switch pauses supervised runs at their next step, resumably", async (t) => {
  const root = workspace(t);
  pauseHarness(root, { reason: "error rate over limit", by: "ops" });
  assert.equal(harnessPaused(root)?.reason, "error rate over limit");
  const r = await runHarness({
    root,
    request: { task: "check controls", acceptance: ["verify actual result"], profile: "coder" },
    policy: defaultHarnessPolicy(),
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "fixture", output: "ok" }),
    model: async () => ({ finalText: "candidate", tokens: 5, costUsd: 0 }),
  });
  assert.equal(r.status, "killed");
  assert.match(r.reason, /Paused by the kill switch: error rate over limit/);
  assert.equal(resumeHarness(root, { rehearsal: true }).resumed, true);
  assert.equal(harnessPaused(root), null);
});

test("sampling is reproducible, covers the rate, and keeps to recent runs", () => {
  const runs = Array.from({ length: 40 }, (_, i) => ({
    id: `r${String(i).padStart(2, "0")}`,
    status: "done",
    updatedAt: new Date(NOW - i * 3600000).toISOString(),
  }));
  runs.push({ id: "old", status: "done", updatedAt: "2026-01-01T00:00:00Z" });
  const a = sampleRuns(runs, { rate: 10, seed: "week-48", now: NOW });
  const b = sampleRuns(runs, { rate: 10, seed: "week-48", now: NOW });
  assert.deepEqual(a.runs, b.runs);
  assert.equal(a.from, 40);
  assert.equal(a.runs.length, 4);
  assert.ok(!a.runs.some((r) => r.id === "old"));
  assert.equal(sampleRuns(runs.slice(0, 3), { rate: 1, now: NOW }).runs.length, 1, "at least one");
  assert.throws(() => sampleRuns(runs, { rate: 0 }), /percentage/);
});

test("the controls report names each gap and matches controls to risk tiers", (t) => {
  const root = workspace(t);
  const empty = controlsReport(root, { now: NOW, config: null, policy: null });
  assert.equal(empty.controls.length, 8);
  assert.ok(empty.controls.filter((c) => c.state === "gap").every((c) => c.fix));
  assert.match(
    empty.controls.find((c) => c.control === "kill switch")?.evidence ?? "",
    /never rehearsed/,
  );

  const config = {
    tiers: { high: { controls: ["approval", "dual"] }, low: { controls: ["sampled"] } },
    actions: [{ name: "refunds over 500", tier: "high" }],
    sampling: { rate: 0.5, lastReview: "2026-11-27" },
    confidence: { threshold: 0.8, calibrated: "2026-11-20" },
    escalation: [{ owner: "Operations" }, { owner: "Specialist" }, { owner: "Risk owner" }],
    killSwitch: { limits: { costUsd: 50, errorRate: 0.2 }, lastRehearsal: "2026-11-15" },
  };
  const policy = { profiles: { coder: { stage: 3, tools: { refund: "approval" } } } };
  const r = controlsReport(root, { now: NOW, config, policy });
  const by = Object.fromEntries(r.controls.map((c) => [c.control, c.state]));
  assert.deepEqual(
    [
      by["approval gate"],
      by["confidence routing"],
      by["sampled review"],
      by["escalation path"],
      by["dual control"],
      by["kill switch"],
    ],
    ["ok", "ok", "gap", "ok", "gap", "ok"],
  );
  assert.match(
    r.controls.find((c) => c.control === "sampled review")?.evidence ?? "",
    /too small to catch rare/,
  );
  assert.deepEqual(r.mismatches, ["refunds over 500 (high) needs dual control"]);
  const withDual = controlsReport(root, {
    now: NOW,
    config,
    policy: { profiles: { coder: { stage: 3, tools: { refund: "approval" }, dual: ["refund"] } } },
  });
  assert.deepEqual(withDual.mismatches, []);
});

test("forge harness controls, pause, resume and approvals through the CLI", (t) => {
  const root = workspace(t);
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "harness", ...args], { cwd: root, encoding: "utf8" });
  const report = cli("controls");
  assert.equal(report.status, 1, "gaps exit 1");
  assert.equal(JSON.parse(report.stdout).controls.length, 8);
  assert.equal(JSON.parse(cli("pause", "--reason", "drill").stdout).paused, true);
  assert.equal(JSON.parse(cli("resume", "--rehearsal").stdout).resumed, true);
  assert.equal(JSON.parse(cli("sample", "--rate", "5").stdout).from, 0);
  writeFileSync(join(root, "x"), "");
  const store = approvalStore(root);
  const id = store.request(binding({ approvers: 2 })).id;
  assert.equal(JSON.parse(cli("approvals", "grant", id, "--by", "Aisha").stdout).status, "pending");
  assert.equal(JSON.parse(cli("approvals", "grant", id, "--by", "Omar").stdout).status, "granted");
  assert.notEqual(cli("approvals", "grant", id, "--by").status, 0);
});

test("review fixes: a corrupt pause file counts as paused; dual must reach an approver; approval gate needs a rule", (t) => {
  const root = workspace(t);
  pauseHarness(root, { reason: "drill" });
  // Corrupt the pause file in place: unreadable must read as paused, not as running.
  writeFileSync(privateWorkspaceFile(root, "harness-pause"), "{half");
  assert.equal(harnessPaused(root)?.reason, "pause file unreadable");
  resumeHarness(root);
  assert.equal(harnessPaused(root), null);

  const config = {
    tiers: { high: { controls: ["dual"] } },
    actions: [{ name: "refund", tier: "high" }],
  };
  const notReached = controlsReport(root, {
    now: NOW,
    config,
    policy: { profiles: { coder: { stage: 3, tools: { refund: "allowed" }, dual: ["refund"] } } },
  });
  const dual = notReached.controls.find((c) => c.control === "dual control");
  assert.equal(dual?.state, "gap");
  assert.match(dual?.evidence ?? "", /rule is not "approval"/);
  const stageOnly = controlsReport(root, {
    now: NOW,
    config: null,
    policy: { profiles: { coder: { stage: 2, tools: {} } } },
  });
  assert.equal(stageOnly.controls.find((c) => c.control === "approval gate")?.state, "gap");
});
