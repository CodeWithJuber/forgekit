// forge harness ux and forge harness revert: the harness as the person delegating to it meets
// it. The report is pure over plain arrays (fixtures below, no filesystem); the thin reader and
// the CLI are checked on a temp workspace built through the real run, approval and revert APIs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pauseHarness } from "../src/harness_controls.js";
import { approvalStore } from "../src/harness_policy.js";
import { openHarnessRun } from "../src/harness_trace.js";
import {
  END_STATES,
  harnessUx,
  recordRevert,
  UX_MIN_SAMPLES,
  UX_NOT_VERIFIED,
  uxReport,
} from "../src/harness_ux.js";
import { privateWorkspaceFile } from "../src/workspace_preference.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "src", "cli.js");
const T = Date.parse("2026-11-29T08:00:00Z");

function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-ux-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return root;
}
const iso = (ms) => new Date(ms).toISOString();

// ── End states ──────────────────────────────────────────────────────────────

test("END_STATES maps every terminal status to what a person sees, and is frozen", () => {
  assert.ok(Object.isFrozen(END_STATES));
  const expect = {
    done: "done",
    approval_pending: "needs input",
    budget_exhausted: "partial",
    recovered: "partial",
    interrupted: "partial",
    approval_denied: "stopped",
    // An approval nobody answered in time is a person not proceeding, not the agent failing.
    approval_timeout: "stopped",
    killed: "stopped",
    running: "running",
  };
  for (const [status, state] of Object.entries(expect)) assert.equal(END_STATES[status], state);
  for (const s of [
    "hook_veto",
    "drift",
    "invalid_reply",
    "checkpoint_failed",
    "provider_accounting_failed",
    "provider_failed",
    "verification_failed",
    "stuck_repeat",
    "harness_failed",
    "tool_timeout",
    "operation_timeout",
  ])
    assert.equal(END_STATES[s], "failed", s);
});

test("every status the loop and run recovery write has an end state (drift guard)", () => {
  const src = ["harness_loop.js", "harness_trace.js"]
    .map((f) => readFileSync(join(HERE, "..", "src", f), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
  const found = new Set();
  const patterns = [
    /statusError\(\s*"([a-z_]+)"/g,
    /\bclose\(\s*"([a-z_]+)"/g,
    /\.status = "([a-z_]+)"/g,
    /statusError\(\s*[\w.]+(?: === "[a-z_]+")? \? "([a-z_]+)" : "([a-z_]+)"/g,
  ];
  for (const re of patterns)
    for (const m of src.matchAll(re)) for (const s of m.slice(1)) if (s) found.add(s);
  assert.ok(found.size >= 12, `the patterns still find the statuses (${[...found]})`);
  const missing = [...found].filter((s) => !Object.hasOwn(END_STATES, s));
  assert.deepEqual(missing, [], "a new terminal status needs an END_STATES entry");
});

// ── The pure report ─────────────────────────────────────────────────────────

const PAUSE_AT = "2026-11-29T10:00:00Z";
const before = "2026-11-28T12:00:00Z";
const fixtureRuns = [
  { id: "r1", status: "done", updatedAt: before },
  { id: "r2", status: "done", updatedAt: before },
  { id: "r3", status: "done", updatedAt: before },
  { id: "r4", status: "approval_pending", updatedAt: before },
  { id: "r5", status: "budget_exhausted", updatedAt: before },
  { id: "r6", status: "killed", updatedAt: before },
  { id: "r7", status: "hook_veto", updatedAt: before },
  { id: "r8", status: "weird_status", updatedAt: before },
  { id: "r9", status: "running", updatedAt: "2026-11-29T11:00:00Z" },
  { id: "r10", status: "approval_denied", updatedAt: "2026-11-29T11:00:00Z" },
  { id: "r11" },
  null,
  7,
  "r12",
  { status: "done" },
];
const fixtureApprovals = [
  { runId: "r1", status: "consumed", at: T, decision: { status: "granted", at: T + 1000 } },
  { runId: "r2", status: "granted", at: T, decision: { status: "granted", at: T + 3000 } },
  { runId: "r3", status: "denied", at: T, decision: { status: "denied", at: T + 2000 } },
  { runId: "r4", status: "pending", at: T, decision: null },
  { runId: "r10", status: "expired", at: T, decision: null },
  // Granted, then left unused past its lifetime: the person still accepted it.
  { runId: "ghost", status: "expired", at: T, decision: { status: "granted", at: T + 5000 } },
  { runId: "r5", status: "denied", at: T, decision: { status: "denied", at: T + 4000 } },
  null,
  { runId: "r1", status: "bogus", at: T },
];
const fixtureReverts = [
  { runId: "r1", reason: "wrong file", by: "Aisha", at: iso(T) },
  { runId: "r1", reason: "again", by: "Omar", at: iso(T + 1) },
  { runId: "r5", reason: "partial edit undone", at: iso(T + 2) },
  { runId: 3 },
  null,
];

test("uxReport: end states, unknown statuses named, malformed rows skipped and counted", () => {
  const r = uxReport({
    runs: fixtureRuns,
    approvals: fixtureApprovals,
    reverts: fixtureReverts,
    paused: { paused: true, at: PAUSE_AT, reason: "drill" },
  });
  assert.deepEqual(r.runs, { total: 11, running: 1, ended: 10, skipped: 4 });
  assert.deepEqual(r.endStates, {
    done: 3,
    "needs input": 1,
    partial: 1,
    stopped: 2,
    failed: 3,
    running: 1,
  });
  assert.deepEqual(r.unknownStatuses, [
    { status: "unknown", runs: 1 },
    { status: "weird_status", runs: 1 },
  ]);
  assert.deepEqual(
    r.statuses.find((s) => s.status === "weird_status"),
    { status: "weird_status", state: "failed", runs: 1 },
    "an unknown status is counted as failed, never dropped",
  );
});

test("uxReport: approval rates, dwell, per-run, needs-input, interruption and reversion carry num/den", () => {
  const r = uxReport({
    runs: fixtureRuns,
    approvals: fixtureApprovals,
    reverts: fixtureReverts,
    paused: { paused: true, at: PAUSE_AT, reason: "drill" },
  });
  assert.deepEqual(r.approvals, {
    total: 7,
    decided: 6,
    granted: 3,
    denied: 2,
    expired: 1,
    pending: 1,
    ofRecordedRuns: 6,
    skipped: 2,
  });
  const pick = (k) => {
    const { num, den, value } = r.rates[k];
    return { num, den, value };
  };
  assert.deepEqual(pick("acceptanceRate"), { num: 3, den: 6, value: 0.5 });
  assert.deepEqual(pick("denialRate"), { num: 2, den: 6, value: 2 / 6 });
  assert.deepEqual(pick("expiryRate"), { num: 1, den: 6, value: 1 / 6 });
  assert.deepEqual(pick("approvalsPerRun"), { num: 6, den: 11, value: 6 / 11 });
  assert.deepEqual(pick("needsInputRate"), { num: 1, den: 10, value: 0.1 });
  // r6 ended killed; r10 ended after the pause began; r9 is still running.
  assert.deepEqual(pick("interruptionRate"), { num: 2, den: 11, value: 2 / 11 });
  // r1 reverted twice counts once; r5 was not done, so it is reported apart.
  assert.deepEqual(pick("reversionRate"), { num: 1, den: 3, value: 1 / 3 });
  assert.deepEqual(r.reverts, { lines: 3, runs: 2, ofDoneRuns: 1, ofOtherRuns: 1, skipped: 2 });
  // Dwell over granted and denied approvals with a decision time: 1, 2, 3, 4, 5 seconds.
  assert.equal(r.dwell.n, 5);
  assert.equal(r.dwell.medianMs, 3000);
  assert.equal(r.dwell.p90Ms, 5000);
  for (const m of Object.values(r.rates)) assert.ok(m.counts.length > 10, "says what it counts");
  assert.deepEqual(r.notVerified, [...UX_NOT_VERIFIED]);
  assert.deepEqual(r.notVerified, [
    "whether a granted approval was read (dwell time is a proxy)",
    "undo that happened outside forgekit (only `harness revert` counts)",
  ]);
});

test("uxReport: zero denominators give null, never 0; no input never throws", () => {
  for (const r of [
    uxReport(),
    uxReport({}),
    uxReport({ runs: "nope", approvals: {}, reverts: null, paused: 5, thresholds: null }),
  ]) {
    for (const [k, m] of Object.entries(r.rates)) {
      assert.equal(m.den, 0, k);
      assert.equal(m.value, null, `${k} is null over nothing`);
    }
    assert.deepEqual([r.dwell.n, r.dwell.medianMs, r.dwell.p90Ms], [0, null, null]);
    assert.equal(r.tripwire.declared, false);
    assert.equal(r.tripwire.tripped, false);
  }
  const allDoneNoReverts = uxReport({ runs: [{ id: "a", status: "done" }] });
  assert.deepEqual(
    [allDoneNoReverts.rates.reversionRate.num, allDoneNoReverts.rates.reversionRate.value],
    [0, 0],
    "a real zero stays 0",
  );
});

test("uxReport: prototype keys as statuses or limits neither resolve nor pollute", () => {
  const r = uxReport({
    runs: [
      { id: "a", status: "__proto__" },
      { id: "b", status: "constructor" },
      { id: "c", status: "toString" },
    ],
    thresholds: JSON.parse('{"__proto__": 0.1, "constructor": 0.2}'),
  });
  assert.equal(r.endStates.failed, 3);
  assert.deepEqual(
    r.unknownStatuses.map((u) => u.status),
    ["__proto__", "constructor", "toString"],
  );
  assert.deepEqual(
    r.tripwire.limits.map((l) => [l.key, l.state]),
    [
      ["__proto__", "invalid"],
      ["constructor", "invalid"],
    ],
  );
  assert.deepEqual(Object.keys(Object.prototype), [], "Object.prototype is untouched");
  assert.equal(Object.getPrototypeOf(r.endStates), Object.prototype);
});

test("uxReport stays linear on a large archive", () => {
  const runs = Array.from({ length: 200000 }, (_, i) => ({
    id: `r${i}`,
    status: i % 7 ? "done" : "killed",
    updatedAt: before,
  }));
  const approvals = Array.from({ length: 100000 }, (_, i) => ({
    runId: `r${i}`,
    status: "granted",
    at: T,
    decision: { status: "granted", at: T + (i % 997) },
  }));
  const started = Date.now();
  const r = uxReport({
    runs,
    approvals,
    reverts: runs.slice(0, 1000).map((x) => ({ runId: x.id })),
  });
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  assert.equal(r.runs.total, 200000);
  assert.equal(r.dwell.n, 100000);
});

// ── The tripwire ────────────────────────────────────────────────────────────

/** `n` decided approvals of which `denied` were denied. */
const decided = (n, denied) =>
  Array.from({ length: n }, (_, i) => ({
    runId: `r${i}`,
    status: i < denied ? "denied" : "granted",
    at: T,
    decision: { status: i < denied ? "denied" : "granted", at: T + 1000 },
  }));

test("tripwire: no declared limits never trips and offers Yocco's proposals, labelled unvalidated", () => {
  for (const thresholds of [undefined, null, {}]) {
    const r = uxReport({ approvals: decided(40, 30), thresholds });
    assert.equal(r.tripwire.declared, false);
    assert.equal(r.tripwire.tripped, false);
    assert.deepEqual(r.tripwire.limits, []);
  }
  const { proposals } = uxReport();
  assert.match(proposals.label, /proposed \(Yocco 2026\), not validated/);
  assert.match(proposals.source, /^https:\/\/www\.smashingmagazine\.com\/2026\/02\//);
  const text = proposals.items.map((p) => `${p.metric}: ${p.proposal}`).join("\n");
  for (const n of ["5%", "85%", "10%"]) assert.ok(text.includes(n), n);
});

test(`tripwire: under ${UX_MIN_SAMPLES} samples a limit reports too few samples and never trips`, () => {
  assert.equal(UX_MIN_SAMPLES, 20);
  const few = uxReport({ approvals: decided(19, 19), thresholds: { denialMax: 0.1 } });
  assert.equal(few.tripwire.declared, true);
  assert.equal(few.tripwire.tripped, false);
  assert.deepEqual(
    (({ key, state, num, den }) => ({ key, state, num, den }))(few.tripwire.limits[0]),
    { key: "denialMax", state: "too few samples", num: 19, den: 19 },
  );
});

test("tripwire: exceeding a declared limit trips and names the fix; at the limit does not", () => {
  const over = uxReport({ approvals: decided(20, 5), thresholds: { denialMax: 0.2 } });
  assert.equal(over.tripwire.tripped, true);
  const row = over.tripwire.limits[0];
  assert.equal(row.state, "exceeded");
  assert.equal(row.value, 0.25);
  assert.match(row.fix, /lower the profile's stage/);
  assert.match(row.fix, /forge harness pause/);

  const at = uxReport({ approvals: decided(20, 4), thresholds: { denialMax: 0.2 } });
  assert.equal(at.tripwire.limits[0].state, "ok");
  assert.equal(at.tripwire.tripped, false);

  const runs = [
    ...Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, status: "done" })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, status: "approval_pending" })),
  ];
  const r = uxReport({
    runs,
    reverts: [{ runId: "d0" }, { runId: "d1" }],
    thresholds: { reversionMax: 0.05, needsInputMax: 0.5 },
  });
  assert.deepEqual(
    r.tripwire.limits.map((l) => [l.key, l.state, l.num, l.den]),
    [
      ["reversionMax", "exceeded", 2, 20],
      ["needsInputMax", "ok", 5, 25],
    ],
  );
});

test("tripwire: a limit that is not a fraction, an unknown key or a non-object is invalid, with the fix", () => {
  const r = uxReport({
    approvals: decided(30, 0),
    thresholds: { denialMax: 2, reversionmax: 0.1, needsInputMax: "0.1" },
  });
  assert.equal(r.tripwire.invalid, true);
  assert.deepEqual(
    r.tripwire.limits.map((l) => [l.key, l.state]),
    [
      ["denialMax", "invalid"],
      ["reversionmax", "invalid"],
      ["needsInputMax", "invalid"],
    ],
  );
  assert.ok(r.tripwire.limits.every((l) => l.fix));
  for (const thresholds of [[0.1], "0.05", 3]) {
    const bad = uxReport({ thresholds });
    assert.equal(bad.tripwire.invalid, true, String(thresholds));
    assert.match(bad.tripwire.limits[0].fix, /reversionMax, denialMax, needsInputMax/);
  }
});

// ── The reader and the revert log on a real workspace ───────────────────────

function saveRun(root, id, status) {
  const run = openHarnessRun(root, id);
  try {
    run.save({ version: 1, id, status, events: [] });
  } finally {
    run.release();
  }
}

test("recordRevert: needs a reason and a recorded run, writes one line next to the approvals, once", (t) => {
  const root = workspace(t);
  saveRun(root, "run-done-1", "done");
  assert.throws(
    () => recordRevert(root, { runId: "run-done-1", reason: "   " }),
    /--reason "<why>"/,
  );
  assert.throws(
    () => recordRevert(root, { runId: "no-such-run", reason: "bad edit" }),
    /No recorded run "no-such-run".*harness sample --rate 100/,
  );
  const first = recordRevert(root, {
    runId: "run-done-1",
    reason: "  reverted the wrong file  ",
    by: "Aisha",
    now: T,
  });
  assert.equal(first.recorded, true);
  assert.deepEqual(first.revert, {
    runId: "run-done-1",
    reason: "reverted the wrong file",
    by: "Aisha",
    at: iso(T),
  });
  const again = recordRevert(root, { runId: "run-done-1", reason: "twice", now: T + 1 });
  assert.equal(again.recorded, false);
  assert.equal(again.revert.reason, "reverted the wrong file");
  const harnessDir = privateWorkspaceFile(root, "harness").replace(/\.json$/, "");
  assert.equal(first.log, join(harnessDir, "reverts.jsonl"));
  const lines = readFileSync(first.log, "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 1, "reverting the same run twice is recorded once");
  assert.equal(JSON.parse(lines[0]).runId, "run-done-1");
});

test("harnessUx reads recorded runs, the approval store with decision times, the pause and the reverts", (t) => {
  const root = workspace(t);
  saveRun(root, "run-done-1", "done");
  saveRun(root, "run-done-2", "done");
  saveRun(root, "run-killed", "killed");
  saveRun(root, "run-odd", "made_up_status");
  const at = (ms) => approvalStore(root, { now: () => ms });
  const call = { name: "write_file", args: { path: "a.txt" } };
  const req = (runId, ttlMs) =>
    at(T).request({ runId, profile: "coder", attempt: 1, call, ...(ttlMs ? { ttlMs } : {}) });
  const granted = req("run-done-1");
  at(T + 2000).grant(granted.id);
  const denied = req("run-killed");
  at(T + 6000).deny(denied.id, "Omar");
  req("run-done-2", 1); // expires before anyone decides
  const { log } = recordRevert(root, { runId: "run-done-1", reason: "undo", now: T });
  writeFileSync(log, `${readFileSync(log, "utf8")}{torn\n`);
  mkdirSync(join(root, ".forge"));
  writeFileSync(
    join(root, ".forge", "controls.json"),
    JSON.stringify({ ux: { reversionMax: 0.05 } }),
  );

  const r = harnessUx(root, { now: T + 10000 });
  assert.equal(r.config, ".forge/controls.json");
  assert.equal(r.runs.total, 4);
  assert.deepEqual(r.unknownStatuses, [{ status: "made_up_status", runs: 1 }]);
  assert.deepEqual(
    [r.approvals.granted, r.approvals.denied, r.approvals.expired, r.approvals.pending],
    [1, 1, 1, 0],
  );
  assert.deepEqual([r.dwell.n, r.dwell.medianMs, r.dwell.p90Ms], [2, 2000, 6000]);
  assert.deepEqual([r.rates.reversionRate.num, r.rates.reversionRate.den], [1, 2]);
  assert.deepEqual([r.rates.interruptionRate.num, r.rates.interruptionRate.den], [1, 4]);
  assert.equal(r.reverts.skipped, 1, "a torn log line is skipped and counted");
  assert.equal(r.tripwire.limits[0].state, "too few samples");
  assert.equal(r.tripwire.tripped, false);

  pauseHarness(root, { reason: "drill", now: T });
  assert.equal(harnessUx(root, { now: T + 10000 }).paused?.reason, "drill");

  writeFileSync(join(root, ".forge", "controls.json"), "{half");
  assert.throws(() => harnessUx(root), /\.forge\/controls\.json is not valid JSON/);
});

// ── The CLI ─────────────────────────────────────────────────────────────────

test("forge harness ux and revert through the CLI: exit codes, the human report, the fixes", (t) => {
  const root = workspace(t);
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "harness", ...args], { cwd: root, encoding: "utf8" });
  saveRun(root, "run-a", "done");

  const json = cli("ux", "--json");
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.runs.total, 1);
  assert.equal(report.rates.acceptanceRate.value, null);

  const human = cli("ux");
  assert.equal(human.status, 0, human.stderr);
  for (const line of UX_NOT_VERIFIED) assert.ok(human.stdout.includes(line), line);
  assert.match(human.stdout, /proposed \(Yocco 2026\), not validated/);
  assert.match(human.stdout, /approvals granted ÷ approvals decided/);
  assert.match(human.stdout, /needs input/);
  assert.notEqual(cli("ux", "--bogus").status, 0);

  const unknown = cli("revert", "no-such-run", "--reason", "x");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /No recorded run "no-such-run"/);
  const empty = cli("revert", "run-a", "--reason", "");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /--reason "<why>"/);
  assert.equal(cli("revert", "run-a").status, 1, "a reason is required");
  const ok = cli("revert", "run-a", "--reason", "bad edit", "--by", "Aisha");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).recorded, true);
  assert.equal(JSON.parse(cli("revert", "run-a", "--reason", "again").stdout).recorded, false);

  // Twenty decided approvals, five denied, against a declared 20% denial limit: exit 2.
  const store = approvalStore(root);
  for (let i = 0; i < 20; i++) {
    const a = store.request({
      runId: "run-a",
      profile: "coder",
      attempt: i + 1,
      call: { name: "write_file", args: { path: `f${i}.txt` } },
    });
    if (i < 5) store.deny(a.id);
    else store.grant(a.id);
  }
  mkdirSync(join(root, ".forge"));
  writeFileSync(join(root, ".forge", "controls.json"), JSON.stringify({ ux: { denialMax: 0.2 } }));
  const tripped = cli("ux");
  assert.equal(tripped.status, 2, tripped.stderr);
  assert.match(tripped.stdout, /exceeded/);
  assert.match(tripped.stdout, /forge harness pause/);
  assert.equal(cli("ux", "--json").status, 2);

  writeFileSync(join(root, ".forge", "controls.json"), JSON.stringify({ ux: { denialMax: 5 } }));
  const invalid = cli("ux");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /fraction from 0 to 1/);
});

// ── Plan review metrics (spec FR-011) ───────────────────────────────────────

const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);
const planRev = (session, hash, at) => ({
  kind: "review",
  session,
  hash,
  at: iso(at),
  risky: 1,
  steps: 3,
  policy: "risky",
});
const planDecision = (kind, session, hash, at) =>
  kind === "approval"
    ? { kind, session, hash, at: iso(at), notes: "", by: "cli", used: false }
    : { kind, session, hash, at: iso(at), notes: "", by: "cli" };

/** A metric without its `counts` text. */
const nvd = ({ num, den, value }) => ({ num, den, value });

test("plan metrics are null on zero denominators, never 0", () => {
  const p = uxReport({ plans: [] }).plans;
  for (const key of [
    "plansReviewed",
    "planAcceptance",
    "revisionsBeforeApproval",
    "planOverrides",
    "medianPlanDecisionMs",
  ])
    assert.equal(p[key].value, null, key);
  assert.equal(p.planAcceptance.den, 0);
  assert.deepEqual(nvd(uxReport().plans.plansReviewed), { num: 0, den: 0, value: null });
});

test("plan metrics over hand-built records", () => {
  const plans = [
    // s1: H1 reviewed, revised to H2, approved 60 s after its card: one revision.
    planRev("s1", H1, T),
    planRev("s1", H2, T + 10_000),
    planDecision("approval", "s1", H2, T + 70_000),
    // s2: H1 approved, then the plan changed afterwards: approved but revised later.
    planRev("s2", H1, T),
    planDecision("approval", "s2", H1, T + 20_000),
    planRev("s2", H3, T + 30_000),
    // s3: rejected 100 s after its card.
    planRev("s3", H1, T),
    planDecision("rejection", "s3", H1, T + 100_000),
    // s4: still pending.
    planRev("s4", H1, T),
    "garbage",
    null,
  ];
  const p = uxReport({ plans }).plans;
  assert.deepEqual(nvd(p.plansReviewed), { num: 6, den: 6, value: 6 });
  // Decided plans: s1/H2, s2/H1, s3/H1. Approved with no revision before it (FR-011): s2/H1
  // only; s1 revised H1 into H2 first. A plan reviewed after an approval is a new plan.
  assert.deepEqual(nvd(p.planAcceptance), { num: 1, den: 3, value: 1 / 3 });
  assert.equal(p.planAcceptance.value, 1 / 3);
  assert.deepEqual(nvd(p.planOverrides), { num: 1, den: 3, value: 1 / 3 });
  // Revisions before approval: s1 had H1 before approving H2 (1), s2 had none (0).
  assert.deepEqual(nvd(p.revisionsBeforeApproval), { num: 1, den: 2, value: 0.5 });
  // Card-to-decision: 60 s, 20 s, 100 s; nearest-rank median 60 s.
  assert.equal(p.medianPlanDecisionMs.value, 60_000);
  assert.equal(p.medianPlanDecisionMs.den, 3);
});

test("plan acceptance counts only plans approved with no revision before them", () => {
  // Review A, revise to B, approve B: one revision, so not accepted as first shown.
  const revised = uxReport({
    plans: [
      planRev("s", H1, T),
      planRev("s", H2, T + 1000),
      planDecision("approval", "s", H2, T + 2000),
    ],
  }).plans;
  assert.deepEqual(nvd(revised.planAcceptance), { num: 0, den: 1, value: 0 });
  assert.deepEqual(nvd(revised.revisionsBeforeApproval), { num: 1, den: 1, value: 1 });
  // Two separate tasks in one session, each approved first time: an earlier decided plan is
  // not a revision of the next one.
  const twoTasks = uxReport({
    plans: [
      planRev("s", H1, T),
      planDecision("approval", "s", H1, T + 1000),
      planRev("s", H2, T + 2000),
      planDecision("approval", "s", H2, T + 3000),
    ],
  }).plans;
  assert.deepEqual(nvd(twoTasks.planAcceptance), { num: 2, den: 2, value: 1 });
  assert.deepEqual(nvd(twoTasks.revisionsBeforeApproval), { num: 0, den: 2, value: 0 });
});

test("revisions before approval is null without approvals", () => {
  const p = uxReport({
    plans: [planRev("s", H1, T), planDecision("rejection", "s", H1, T + 1000)],
  }).plans;
  assert.equal(p.revisionsBeforeApproval.value, null);
  assert.equal(p.planOverrides.value, 1);
});

test("harnessUx reads the plan records and the text output has a plans block", (t) => {
  const root = workspace(t);
  const home = join(root, "..", "home");
  mkdirSync(home);
  const env = { ...process.env, FORGE_HOME: home, NO_COLOR: "1" };
  const prior = process.env.FORGE_HOME;
  process.env.FORGE_HOME = home;
  t.after(() => {
    if (prior === undefined) delete process.env.FORGE_HOME;
    else process.env.FORGE_HOME = prior;
  });
  assert.equal(harnessUx(root).plans.plansReviewed.value, null);
  const file = privateWorkspaceFile(root, "plan-reviews");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      records: [planRev("s", H1, T), planDecision("approval", "s", H1, T + 5000)],
    }),
  );
  const r = harnessUx(root);
  assert.equal(r.plans.plansReviewed.value, 1);
  assert.equal(r.plans.planAcceptance.value, 1);
  const text = spawnSync(process.execPath, [CLI, "harness", "ux"], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  assert.match(text.stdout, /plans/);
  assert.match(text.stdout, /plans reviewed/);
  const json = JSON.parse(
    spawnSync(process.execPath, [CLI, "harness", "ux", "--json"], {
      cwd: root,
      encoding: "utf8",
      env,
    }).stdout,
  );
  assert.equal(json.plans.planAcceptance.num, 1);
});
