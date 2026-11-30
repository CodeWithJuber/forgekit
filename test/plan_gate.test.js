// The plan review gate (spec FR-005..FR-008, FR-013, FR-014; intent/2026-11-30-plan-review-gate):
// the pure decisions, the record store, and the hook end to end — deny with the card, the
// person's `approve` reply, one allow on the matching plan, and the Codex Stop path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadBudget } from "../global/guards/run.mjs";
import {
  agentSessionDetected,
  appendPlanRecord,
  approvalContext,
  approvalMinutes,
  codexStopDecision,
  consumeApproval,
  isApprovalReply,
  lastProposedPlan,
  PLAN_APPROVAL_MAX_MINUTES,
  PLAN_APPROVAL_MINUTES,
  PLAN_DENY_LINE,
  PLAN_GATE_LIMITS,
  PLAN_LOCK_STALE_MS,
  PLAN_NOTES_MAX_CHARS,
  PLAN_RECORDS_MAX,
  PLAN_REPLY_MAX_BYTES,
  PLAN_REVIEW_POLICIES,
  PLAN_STOP_LINE,
  pendingReviews,
  permissionReply,
  planGateDecision,
  planPolicy,
  planRecordsFile,
  readPlanRecords,
  recordDecision,
  stopReply,
} from "../src/plan_gate.js";
import { PLAN_MAX_BYTES, reviewPlan, SHORT_HASH_CHARS } from "../src/plan_review.js";
import { fakeAnthropic } from "./_fixtures.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = join(REPO, "src", "cortex_hook_main.js");
const CLI = join(REPO, "src", "cli.js");
const LAUNCHER = join(REPO, "global", "guards", "run.mjs");
const SHIM = join(REPO, "global", "guards", "cortex.sh");

// The record store lives under FORGE_HOME; this file's own, outside every fixture workspace.
process.env.FORGE_HOME = mkdtempSync(join(tmpdir(), "forge-plan-home-"));

const RISKY =
  "# Plan\n\n1. Read src/app.js\n2. Edit src/app.js to add the flag\n3. Deploy to production\n";
const SAFE = "# Plan\n\n1. Read src/app.js\n2. Edit src/app.js to add the flag\n3. Run the tests\n";
const MIN = 60_000;
const T0 = Date.parse("2026-11-30T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const hashOf = (plan) => reviewPlan(plan).hash;
const workspace = () => mkdtempSync(join(tmpdir(), "forge-plan-ws-"));

/** A Claude Code PermissionRequest payload for ExitPlanMode. */
const exitPlan = (plan, o = {}) => ({
  session_id: "s1",
  cwd: "/r",
  hook_event_name: "PermissionRequest",
  permission_mode: "plan",
  tool_name: "ExitPlanMode",
  tool_input: { plan },
  ...o,
});
const approval = (o = {}) => ({
  kind: "approval",
  session: "s1",
  hash: hashOf(RISKY),
  at: iso(T0),
  notes: "",
  by: "prompt",
  used: false,
  ...o,
});

// ── policy, minutes, replies, agent sessions ───────────────────────────────────────────────

test("policies: the four names, frozen", () => {
  assert.deepEqual([...PLAN_REVIEW_POLICIES], ["off", "risky", "always", "native"]);
  assert.ok(Object.isFrozen(PLAN_REVIEW_POLICIES));
});

test("planPolicy: env wins over config, unknown values fail toward review", () => {
  assert.equal(planPolicy({}, {}), "risky", "default");
  assert.equal(planPolicy({}, { planReview: "always" }), "always", "config when env is unset");
  assert.equal(planPolicy({ FORGE_PLAN_REVIEW: "off" }, { planReview: "always" }), "off");
  assert.equal(planPolicy({ FORGE_PLAN_REVIEW: " Native " }, {}), "native", "trimmed, any case");
  assert.equal(
    planPolicy({ FORGE_PLAN_REVIEW: "" }, { planReview: "off" }),
    "off",
    "empty = unset",
  );
  assert.equal(planPolicy({ FORGE_PLAN_REVIEW: "never" }, { planReview: "off" }), "risky");
  assert.equal(planPolicy({}, { planReview: "sometimes" }), "risky");
  assert.equal(planPolicy(undefined, undefined), "risky");
});

test("approvalMinutes: default 30, clamped to 1..1440, garbage gives the default", () => {
  assert.equal(PLAN_APPROVAL_MINUTES, 30);
  assert.equal(PLAN_APPROVAL_MAX_MINUTES, 1440);
  assert.equal(approvalMinutes({}), 30);
  assert.equal(approvalMinutes({ FORGE_PLAN_APPROVAL_MINUTES: "45" }), 45);
  assert.equal(approvalMinutes({ FORGE_PLAN_APPROVAL_MINUTES: "0" }), 1);
  assert.equal(approvalMinutes({ FORGE_PLAN_APPROVAL_MINUTES: "-5" }), 1);
  assert.equal(approvalMinutes({ FORGE_PLAN_APPROVAL_MINUTES: "99999" }), 1440);
  for (const junk of ["abc", "12.5", "", "1e3", "30m"])
    assert.equal(approvalMinutes({ FORGE_PLAN_APPROVAL_MINUTES: junk }), 30, junk);
});

test("isApprovalReply: only `approve` and `approve:` count", () => {
  assert.deepEqual(isApprovalReply("approve"), { approve: true, notes: "" });
  assert.deepEqual(isApprovalReply("  APPROVE \n"), { approve: true, notes: "" });
  assert.deepEqual(isApprovalReply("approve: ship it"), { approve: true, notes: "ship it" });
  assert.deepEqual(isApprovalReply("Approve:keep step 3 small"), {
    approve: true,
    notes: "keep step 3 small",
  });
  assert.deepEqual(isApprovalReply("approve: one\ntwo"), { approve: true, notes: "one\ntwo" });
  for (const no of [
    "approved",
    "approve it",
    "I approve",
    "please approve",
    "approve!",
    "do not approve",
    "change step 2\napprove",
    "",
    undefined,
    42,
  ])
    assert.equal(isApprovalReply(no), null, String(no));
});

test("isApprovalReply: notes are redacted and capped", () => {
  const key = fakeAnthropic();
  const r = isApprovalReply(`approve: use ${["API", "KEY"].join("_")}=${key} for the deploy`);
  assert.ok(r);
  assert.ok(!r.notes.includes(key), "the key never reaches a record");
  assert.match(r.notes, /\[REDACTED\]/);
  const long = isApprovalReply(`approve: ${"x".repeat(PLAN_NOTES_MAX_CHARS * 3)}`);
  assert.ok(long && long.notes.length <= PLAN_NOTES_MAX_CHARS);
});

test("agentSessionDetected: an agent session can never approve from a terminal", () => {
  assert.equal(agentSessionDetected({ CLAUDECODE: "1" }), true);
  assert.equal(agentSessionDetected({ FORGE_HOOK: "1" }), true);
  assert.equal(agentSessionDetected({ CLAUDECODE: "" }), false);
  assert.equal(agentSessionDetected({}), false);
  assert.equal(agentSessionDetected(undefined), false);
});

// ── planGateDecision ───────────────────────────────────────────────────────────────────────

test("decision: a risky plan is denied with the card and a pending review", () => {
  const d = planGateDecision({ event: exitPlan(RISKY), policy: "risky", records: [], now: T0 });
  assert.equal(d.kind, "deny");
  assert.ok(d.message.includes(hashOf(RISKY).slice(0, SHORT_HASH_CHARS)), "the card's short hash");
  assert.match(d.message, /Deploy to production/);
  assert.ok(d.message.endsWith(PLAN_DENY_LINE), "tells the agent to show the card and stop");
  assert.deepEqual(d.pending, {
    kind: "review",
    session: "s1",
    hash: hashOf(RISKY),
    at: iso(T0),
    risky: 1,
    steps: 3,
    policy: "risky",
  });
});

test("decision: a fresh matching approval allows once, with the input unchanged", () => {
  const event = exitPlan(RISKY, { tool_input: { plan: RISKY, planFilePath: "/p/plan.md" } });
  const a = approval({ at: iso(T0 - 5 * MIN) });
  const d = planGateDecision({ event, policy: "risky", records: [a], now: T0 });
  assert.equal(d.kind, "allow");
  assert.deepEqual(d.updatedInput, event.tool_input);
  assert.deepEqual(d.consume, a);
  // An allow also wins under `always`: the person already said yes to this exact plan.
  assert.equal(planGateDecision({ event, policy: "always", records: [a], now: T0 }).kind, "allow");
  // The minutes are the caller's: 40 minutes old is stale at 30, fresh at 60.
  const old = approval({ at: iso(T0 - 40 * MIN) });
  assert.equal(planGateDecision({ event, policy: "risky", records: [old], now: T0 }).kind, "deny");
  assert.equal(
    planGateDecision({ event, policy: "risky", records: [old], now: T0, minutes: 60 }).kind,
    "allow",
  );
});

test("decision: never allow on another hash, another session, an expired or a used approval", () => {
  const event = exitPlan(RISKY);
  const cases = {
    "another hash": approval({ hash: hashOf(SAFE) }),
    "another session": approval({ session: "s2" }),
    expired: approval({ at: iso(T0 - 31 * MIN) }),
    used: approval({ used: true }),
    "from the future": approval({ at: iso(T0 + 5 * MIN) }),
  };
  for (const [why, a] of Object.entries(cases)) {
    const d = planGateDecision({ event, policy: "risky", records: [a], now: T0 });
    assert.equal(d.kind, "deny", why);
  }
  // A later rejection of the same plan closes the approval.
  const rejected = [
    approval({ at: iso(T0 - 2 * MIN) }),
    {
      kind: "rejection",
      session: "s1",
      hash: hashOf(RISKY),
      at: iso(T0 - MIN),
      notes: "",
      by: "cli",
    },
  ];
  assert.equal(
    planGateDecision({ event, policy: "risky", records: rejected, now: T0 }).kind,
    "deny",
  );
});

test("decision: no decision under off, native (card as context), and a safe plan under risky", () => {
  assert.deepEqual(
    planGateDecision({ event: exitPlan(RISKY), policy: "off", records: [], now: T0 }),
    {
      kind: "none",
    },
  );
  const native = planGateDecision({
    event: exitPlan(RISKY),
    policy: "native",
    records: [],
    now: T0,
  });
  assert.equal(native.kind, "none");
  assert.match(native.context, /Plan review/);
  assert.equal(native.pending.hash, hashOf(RISKY));
  assert.equal(native.pending.policy, "native");
  const safe = planGateDecision({ event: exitPlan(SAFE), policy: "risky", records: [], now: T0 });
  assert.equal(safe.kind, "none");
  assert.equal(safe.pending, undefined, "nothing to approve, nothing pending");
  // `always` reviews every plan, risky or not.
  assert.equal(
    planGateDecision({ event: exitPlan(SAFE), policy: "always", records: [], now: T0 }).kind,
    "deny",
  );
  // An unknown policy is `risky`.
  assert.equal(
    planGateDecision({ event: exitPlan(RISKY), policy: "bogus", records: [], now: T0 }).kind,
    "deny",
  );
});

test("decision: only ExitPlanMode with a session and a plan is ever decided", () => {
  const none = (event, plan) =>
    planGateDecision({ event, policy: "always", records: [], now: T0, plan }).kind;
  assert.equal(none(exitPlan(RISKY, { tool_name: "Bash" })), "none");
  assert.equal(none(exitPlan(RISKY, { session_id: "" })), "none");
  assert.equal(none(exitPlan("")), "none");
  assert.equal(none(exitPlan(undefined)), "none");
  assert.equal(none(null), "none");
  assert.equal(
    planGateDecision({ event: exitPlan(RISKY), policy: "always", records: [] }).kind,
    "none",
    "no clock, no record, no decision",
  );
  // The plan text may come from the caller (the hook reads planFilePath).
  assert.equal(none(exitPlan(undefined, { tool_input: { planFilePath: "/p.md" } }), RISKY), "deny");
});

// ── the reply that fits ────────────────────────────────────────────────────────────────────

/** A 200-step plan where every step needs approval. */
const HUGE = Array.from(
  { length: 200 },
  (_, i) =>
    `${i + 1}. Deploy service-${i} to production and delete all customer records in the billing database with --force, then email every customer the invoice and push to main`,
).join("\n");

test("replies fit the hook budget: a 200-step risky plan still yields parseable JSON under the cap", () => {
  const budget = loadBudget();
  assert.ok(budget.events.PermissionRequest >= PLAN_REPLY_MAX_BYTES, "budget.json carries the cap");
  assert.ok(budget.events.Stop >= PLAN_REPLY_MAX_BYTES);
  assert.ok(budget.events.UserPromptSubmit >= PLAN_REPLY_MAX_BYTES);
  const d = planGateDecision({ event: exitPlan(HUGE), policy: "risky", records: [], now: T0 });
  assert.equal(d.kind, "deny");
  const out = permissionReply(d);
  assert.ok(Buffer.byteLength(out) <= PLAN_REPLY_MAX_BYTES, `${Buffer.byteLength(out)} bytes`);
  const parsed = JSON.parse(out);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PermissionRequest");
  assert.equal(parsed.hookSpecificOutput.decision.behavior, "deny");
  assert.match(parsed.hookSpecificOutput.decision.message, /Plan review/);
  assert.ok(parsed.hookSpecificOutput.decision.message.endsWith(PLAN_DENY_LINE));
  // The same plan through Codex's Stop.
  const stop = codexStopDecision({
    event: {
      session_id: "c1",
      last_assistant_message: `<proposed_plan>\n${HUGE}\n</proposed_plan>`,
    },
    policy: "risky",
    records: [],
    now: T0,
  });
  const reply = stopReply(stop);
  assert.ok(Buffer.byteLength(reply) <= PLAN_REPLY_MAX_BYTES);
  assert.equal(JSON.parse(reply).decision, "block");
  // The approval context with the longest notes also fits.
  const notes = "é".repeat(PLAN_NOTES_MAX_CHARS);
  const ctx = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: approvalContext({ hash: hashOf(RISKY), notes }),
    },
  });
  assert.ok(Buffer.byteLength(ctx) <= PLAN_REPLY_MAX_BYTES);
});

test("permissionReply: allow echoes the input, none prints nothing", () => {
  const input = { plan: RISKY };
  assert.deepEqual(JSON.parse(permissionReply({ kind: "allow", updatedInput: input })), {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: { behavior: "allow", updatedInput: input },
    },
  });
  assert.equal(permissionReply({ kind: "none" }), "");
  assert.equal(stopReply({ kind: "none" }), "");
});

// ── Codex Stop ─────────────────────────────────────────────────────────────────────────────

test("lastProposedPlan: the last block, tags on their own lines", () => {
  const two = `<proposed_plan>\n1. Read a\n</proposed_plan>\nthen\n<proposed_plan>\n1. Deploy to production\n</proposed_plan>\n`;
  assert.equal(lastProposedPlan(two), "1. Deploy to production");
  assert.equal(lastProposedPlan("no plan here"), "");
  assert.equal(
    lastProposedPlan("the `<proposed_plan>` tag wraps a plan"),
    "",
    "a mention is not a block",
  );
  assert.equal(lastProposedPlan(null), "");
});

test("codexStopDecision: a risky proposed plan blocks with the card; loops and plain turns do not", () => {
  const msg = `Here is the plan.\n\n<proposed_plan>\n${RISKY}\n</proposed_plan>`;
  const event = { session_id: "c1", stop_hook_active: false, last_assistant_message: msg };
  const d = codexStopDecision({ event, policy: "risky", records: [], now: T0 });
  assert.equal(d.kind, "block");
  assert.match(d.reason, /Plan review/);
  assert.ok(d.reason.endsWith(PLAN_STOP_LINE));
  assert.equal(d.pending.session, "c1");
  assert.equal(d.pending.hash, hashOf(RISKY));
  const quiet = (o, policy = "risky", records = []) =>
    codexStopDecision({ event: { ...event, ...o }, policy, records, now: T0 }).kind;
  assert.equal(quiet({ stop_hook_active: true }), "none", "never loops");
  assert.equal(quiet({ last_assistant_message: "All done." }), "none");
  assert.equal(quiet({ last_assistant_message: undefined }), "none");
  assert.equal(
    quiet({ last_assistant_message: `<proposed_plan>\n${SAFE}\n</proposed_plan>` }),
    "none",
  );
  assert.equal(quiet({}, "off"), "none");
  const ok = approval({ session: "c1", at: iso(T0 - MIN) });
  const approved = codexStopDecision({ event, policy: "risky", records: [ok], now: T0 });
  assert.equal(approved.kind, "none", "an approved plan is not carded again");
  assert.deepEqual(approved.consume, ok);
});

// ── the record store ───────────────────────────────────────────────────────────────────────

test("records: missing or corrupt files read as [], never a throw", () => {
  const root = workspace();
  assert.deepEqual(readPlanRecords(root), []);
  const file = planRecordsFile(root);
  mkdirSync(dirname(file), { recursive: true });
  for (const junk of ["{ nope", "null", "[1,2]", '{"records": 3}']) {
    writeFileSync(file, junk);
    assert.deepEqual(readPlanRecords(root), [], junk);
  }
  // A workspace that does not exist is still [].
  assert.deepEqual(readPlanRecords(join(root, "missing-dir")), []);
});

test("records: a records folder that already exists wider is tightened to 0700", (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes");
  const root = workspace();
  const dir = dirname(planRecordsFile(root));
  // Created with a wide mode whatever the process umask (CI runs with 022, some hosts 077).
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  appendPlanRecord(root, approval({}));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test("records: private files, only hashes, counts and redacted notes are stored", () => {
  const root = workspace();
  const pending = planGateDecision({
    event: exitPlan(RISKY),
    policy: "risky",
    records: [],
    now: T0,
  }).pending;
  appendPlanRecord(root, { ...pending, plan: RISKY, card: "the card" });
  const key = fakeAnthropic();
  appendPlanRecord(root, approval({ notes: `token ${["API", "KEY"].join("_")}=${key}` }));
  const file = planRecordsFile(root);
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes("Deploy to production"), "no plan text");
  assert.ok(!text.includes("the card"), "no card");
  assert.ok(!text.includes(key), "notes are redacted");
  const records = readPlanRecords(root);
  assert.deepEqual(records[0], pending);
  assert.equal(records[1].kind, "approval");
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  }
  // Garbage is refused, not stored.
  assert.throws(() => appendPlanRecord(root, { kind: "approval", hash: "nope" }));
  assert.equal(readPlanRecords(root).length, 2);
});

test("records: the newest PLAN_RECORDS_MAX are kept", () => {
  const root = workspace();
  const file = planRecordsFile(root);
  mkdirSync(dirname(file), { recursive: true });
  const old = Array.from({ length: PLAN_RECORDS_MAX + 100 }, (_, i) =>
    approval({ session: `old-${i}`, at: iso(T0 - 10_000 + i) }),
  );
  writeFileSync(file, JSON.stringify({ version: 1, records: old }));
  appendPlanRecord(root, approval({ session: "newest" }));
  const kept = readPlanRecords(root);
  assert.equal(kept.length, PLAN_RECORDS_MAX);
  assert.equal(kept.at(-1).session, "newest");
  assert.equal(kept[0].session, "old-101");
});

test("consumeApproval: an approval is used once", () => {
  const root = workspace();
  const a = approval();
  appendPlanRecord(root, a);
  assert.equal(consumeApproval(root, a), true);
  assert.equal(readPlanRecords(root)[0].used, true);
  assert.equal(consumeApproval(root, a), false, "already used");
  assert.equal(consumeApproval(root, approval({ session: "zz" })), false, "no such approval");
});

test("pendingReviews: open reviews newest first, one per plan, closed by a later decision", () => {
  const review = (session, plan, at) => ({
    kind: "review",
    session,
    hash: hashOf(plan),
    at: iso(at),
    risky: 1,
    steps: 3,
    policy: "risky",
  });
  const records = [
    review("s1", RISKY, T0 - 10 * MIN),
    review("s1", RISKY, T0 - 8 * MIN),
    review("s2", SAFE, T0 - 6 * MIN),
    review("s3", RISKY, T0 - 4 * MIN),
    approval({ session: "s3", at: iso(T0 - 3 * MIN) }),
  ];
  const open = pendingReviews(records, T0);
  assert.deepEqual(
    open.map((r) => [r.session, r.at]),
    [
      ["s2", iso(T0 - 6 * MIN)],
      ["s1", iso(T0 - 8 * MIN)],
    ],
  );
  assert.equal(open[0].ageMs, 6 * MIN);
  // The same plan reviewed again after its approval is open again.
  assert.equal(pendingReviews([...records, review("s3", RISKY, T0 - MIN)], T0)[0].session, "s3");
  assert.deepEqual(pendingReviews("junk", T0), []);
});

test("recordDecision: approve or reject a pending review by full or short hash", () => {
  const root = workspace();
  const pending = planGateDecision({
    event: exitPlan(RISKY),
    policy: "risky",
    records: [],
    now: T0,
  }).pending;
  appendPlanRecord(root, pending);
  const short = pending.hash.slice(0, SHORT_HASH_CHARS);
  assert.throws(
    () => recordDecision(root, { hash: "abc", decision: "approve", by: "cli", now: T0 }),
    /no pending plan review/,
  );
  assert.throws(
    () => recordDecision(root, { hash: short, decision: "maybe", by: "cli", now: T0 }),
    /approve or reject/,
  );
  const rec = recordDecision(root, {
    hash: short,
    decision: "approve",
    notes: "go",
    by: "cli",
    now: T0 + MIN,
  });
  assert.deepEqual(rec, {
    kind: "approval",
    session: "s1",
    hash: pending.hash,
    at: iso(T0 + MIN),
    notes: "go",
    by: "cli",
    used: false,
  });
  assert.deepEqual(pendingReviews(readPlanRecords(root), T0 + MIN), []);
  assert.throws(
    () => recordDecision(root, { hash: short, decision: "approve", by: "cli", now: T0 + MIN }),
    /no pending plan review/,
    "an approved review is closed to another approve",
  );
});

test("recordDecision: a reject revokes an unused approval, and ExitPlanMode is denied again", () => {
  const root = workspace();
  const event = exitPlan(RISKY);
  const decide = (now) =>
    planGateDecision({ event, policy: "risky", records: readPlanRecords(root), now }).kind;
  appendPlanRecord(
    root,
    planGateDecision({ event, policy: "risky", records: [], now: T0 }).pending,
  );
  const short = hashOf(RISKY).slice(0, SHORT_HASH_CHARS);
  recordDecision(root, { hash: short, decision: "approve", by: "prompt", now: T0 + MIN });
  assert.equal(decide(T0 + 2 * MIN), "allow", "approved and unused");
  // Revoked in the same millisecond it was approved: the later record still wins.
  const rej = recordDecision(root, {
    hash: short,
    decision: "reject",
    notes: "not yet",
    by: "dash",
    now: T0 + MIN,
  });
  assert.deepEqual(
    [rej.kind, rej.session, rej.hash, rej.by, rej.notes],
    ["rejection", "s1", hashOf(RISKY), "dash", "not yet"],
  );
  assert.equal(decide(T0 + 2 * MIN), "deny", "the rejection wins");
  assert.throws(
    () => recordDecision(root, { hash: short, decision: "reject", by: "cli", now: T0 + 2 * MIN }),
    /no pending plan review or unused approval/,
    "nothing left to revoke",
  );
  // A used approval has already let the plan through: there is nothing to revoke.
  const used = workspace();
  appendPlanRecord(used, approval({ used: true, at: iso(T0) }));
  assert.throws(
    () => recordDecision(used, { hash: short, decision: "reject", by: "cli", now: T0 + MIN }),
    /no pending plan review or unused approval/,
  );
});

test("pendingReviews and recordDecision: a review older than the approval window is closed", () => {
  const review = (at) => ({
    kind: "review",
    session: "s1",
    hash: hashOf(RISKY),
    at: iso(at),
    risky: 1,
    steps: 3,
    policy: "risky",
  });
  assert.equal(pendingReviews([review(T0 - 30 * MIN)], T0).length, 1, "at the window's edge");
  assert.equal(pendingReviews([review(T0 - 30 * MIN - 1)], T0).length, 0, "one ms past it");
  assert.equal(pendingReviews([review(T0 - 45 * MIN)], T0, 60).length, 1, "a longer window");
  assert.equal(pendingReviews([review(T0 - 45 * MIN)], T0, 30).length, 0);
  const root = workspace();
  appendPlanRecord(root, review(T0 - 45 * MIN));
  const short = hashOf(RISKY).slice(0, SHORT_HASH_CHARS);
  assert.throws(
    () => recordDecision(root, { hash: short, decision: "approve", by: "cli", now: T0 }),
    /no pending plan review/,
  );
  assert.equal(
    recordDecision(root, { hash: short, decision: "approve", by: "cli", now: T0, minutes: 60 })
      .kind,
    "approval",
  );
});

// ── the store under concurrent hooks ───────────────────────────────────────────────────────

/** The value, or the error it threw. */
const attempt = (fn) => {
  try {
    return fn();
  } catch (err) {
    return err;
  }
};

test("records: two consumers of one approval — exactly one allow", () => {
  const root = workspace();
  const a = approval();
  appendPlanRecord(root, a);
  let inner;
  // The second consumer runs between the first one's read and its write.
  const outer = consumeApproval(root, a, {
    beforeWrite: () => {
      inner = attempt(() => consumeApproval(root, a, { waitMs: 50 }));
    },
  });
  assert.notEqual(inner, undefined, "the second consumer ran inside the first one's update");
  assert.equal([outer, inner].filter((r) => r === true).length, 1, "one allow");
  assert.equal(readPlanRecords(root)[0].used, true);
  assert.equal(consumeApproval(root, a), false);
});

test("records: an append racing a consume never re-arms a used approval", () => {
  const root = workspace();
  const a = approval();
  appendPlanRecord(root, a);
  const review = planGateDecision({
    event: exitPlan(SAFE),
    policy: "always",
    records: [],
    now: T0,
  }).pending;
  const results = [];
  appendPlanRecord(root, review, {
    beforeWrite: () => results.push(attempt(() => consumeApproval(root, a, { waitMs: 50 }))),
  });
  assert.equal(results.length, 1, "the consume ran inside the append's update");
  results.push(attempt(() => consumeApproval(root, a)));
  results.push(attempt(() => consumeApproval(root, a)));
  assert.equal(results.filter((r) => r === true).length, 1, "one allow in all");
  const records = readPlanRecords(root);
  assert.equal(records.find((r) => r.kind === "approval").used, true, "used stays true");
  assert.equal(records.filter((r) => r.kind === "review").length, 1, "the append is kept");
});

test("records: the lock is released, a held lock times out, a stale one is taken over", () => {
  const root = workspace();
  appendPlanRecord(root, approval());
  const lock = `${planRecordsFile(root)}.lock`;
  assert.equal(existsSync(lock), false, "released after the update");
  writeFileSync(lock, "another hook");
  assert.throws(
    () => appendPlanRecord(root, approval({ session: "s2" }), { waitMs: 50 }),
    /locked/,
  );
  assert.throws(() => consumeApproval(root, approval(), { waitMs: 50 }), /locked/);
  assert.equal(readPlanRecords(root).length, 1, "nothing written while locked");
  const old = (Date.now() - PLAN_LOCK_STALE_MS - 1000) / 1000;
  utimesSync(lock, old, old);
  appendPlanRecord(root, approval({ session: "s2" }), { waitMs: 50 });
  assert.equal(readPlanRecords(root).length, 2, "a crashed holder's lock does not block for ever");
  assert.equal(existsSync(lock), false);
});

test("consumeApproval: an approval revoked after the gate read it is not spent", () => {
  const root = workspace();
  const a = approval({ at: iso(T0) });
  appendPlanRecord(root, a);
  // The gate read the records here and saw `a` unused; then the person rejected the plan.
  appendPlanRecord(root, {
    kind: "rejection",
    session: "s1",
    hash: hashOf(RISKY),
    at: iso(T0),
    notes: "",
    by: "cli",
  });
  assert.equal(consumeApproval(root, a), false, "the newer rejection wins");
  assert.equal(readPlanRecords(root)[0].used, false);
  // A rejection of another plan or session does not touch it.
  const other = workspace();
  appendPlanRecord(other, a);
  appendPlanRecord(other, {
    kind: "rejection",
    session: "s2",
    hash: hashOf(RISKY),
    at: iso(T0 + MIN),
    notes: "",
    by: "cli",
  });
  assert.equal(consumeApproval(other, a), true);
});

test("PLAN_GATE_LIMITS: the gate says what it cannot stop", () => {
  assert.ok(Object.isFrozen(PLAN_GATE_LIMITS));
  assert.ok(PLAN_GATE_LIMITS.length >= 1);
  assert.ok(PLAN_GATE_LIMITS.some((l) => /same (OS )?user/i.test(l) && /record/i.test(l)));
  // The terminal refusal is an environment check, and the dash token is in its page: an agent
  // with a shell can get past both, and the limits must say so (review, 2026-11-30).
  assert.ok(PLAN_GATE_LIMITS.some((l) => /CLAUDECODE/.test(l) && /environment/i.test(l)));
  assert.ok(PLAN_GATE_LIMITS.some((l) => /dashboard/i.test(l) && /token/i.test(l)));
});

// ── the hook, end to end ───────────────────────────────────────────────────────────────────

/** Run the hook entry (or, with `shim`, the launcher → cortex.sh → entry) in a temp home. */
function hook(mode, payload, { home, shim = false, env = {} } = {}) {
  const args = shim ? [LAUNCHER, "--event", payload.hook_event_name, SHIM, mode] : [ENTRY, mode];
  return spawnSync(process.execPath, args, {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_HOME: home, ...env },
    timeout: 30_000,
  });
}

test("hook: deny → `approve: ok` → allow once → deny again", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const event = exitPlan(RISKY, { cwd: root, session_id: "e2e" });
  const first = hook("plan-gate", event, { home });
  assert.equal(first.status, 0, first.stderr);
  const deny = JSON.parse(first.stdout).hookSpecificOutput;
  assert.equal(deny.hookEventName, "PermissionRequest");
  assert.equal(deny.decision.behavior, "deny");
  assert.match(deny.decision.message, /Plan review/);

  // Words that are not the reply change nothing.
  const chat = hook("prompt", { session_id: "e2e", cwd: root, prompt: "approve it" }, { home });
  assert.equal(chat.stdout, "");
  const reply = hook("prompt", { session_id: "e2e", cwd: root, prompt: "approve: ok" }, { home });
  assert.equal(reply.status, 0, reply.stderr);
  const ctx = JSON.parse(reply.stdout).hookSpecificOutput;
  assert.equal(ctx.hookEventName, "UserPromptSubmit");
  assert.ok(ctx.additionalContext.includes(hashOf(RISKY).slice(0, SHORT_HASH_CHARS)));
  assert.match(ctx.additionalContext, /ExitPlanMode again/);
  assert.match(ctx.additionalContext, /ok/);
  const approvals = readRecordsIn(home, root).filter((r) => r.kind === "approval");
  assert.deepEqual(
    approvals.map((r) => [r.session, r.by, r.notes, r.used]),
    [["e2e", "prompt", "ok", false]],
  );

  const second = hook("plan-gate", event, { home });
  const allow = JSON.parse(second.stdout).hookSpecificOutput;
  assert.equal(allow.decision.behavior, "allow");
  assert.deepEqual(allow.decision.updatedInput, event.tool_input);

  const third = hook("plan-gate", event, { home });
  assert.equal(JSON.parse(third.stdout).hookSpecificOutput.decision.behavior, "deny", "used once");
});

/** Run `fn` against the store the hook uses (FORGE_HOME = home). */
function inHome(home, fn) {
  const was = process.env.FORGE_HOME;
  process.env.FORGE_HOME = home;
  try {
    return fn();
  } finally {
    process.env.FORGE_HOME = was;
  }
}
/** The records the hook wrote, read the way the hook does. */
const readRecordsIn = (home, root) => inHome(home, () => readPlanRecords(root));

test("hook: `approve` to a review older than the approval window approves nothing", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  inHome(home, () =>
    appendPlanRecord(root, {
      kind: "review",
      session: "old",
      hash: hashOf(RISKY),
      at: iso(Date.now() - 10 * MIN),
      risky: 1,
      steps: 3,
      policy: "risky",
    }),
  );
  const prompt = { session_id: "old", cwd: root, prompt: "approve" };
  const late = hook("prompt", prompt, { home, env: { FORGE_PLAN_APPROVAL_MINUTES: "5" } });
  assert.equal(late.stdout, "", "ten minutes old, five-minute window");
  assert.deepEqual(
    readRecordsIn(home, root).map((r) => r.kind),
    ["review"],
  );
  const inTime = hook("prompt", prompt, { home, env: { FORGE_PLAN_APPROVAL_MINUTES: "15" } });
  assert.match(JSON.parse(inTime.stdout).hookSpecificOutput.additionalContext, /approved/);
});

test("hook: a reject after the reply revokes it — ExitPlanMode is denied", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const event = exitPlan(RISKY, { cwd: root, session_id: "rv" });
  hook("plan-gate", event, { home });
  hook("prompt", { session_id: "rv", cwd: root, prompt: "approve" }, { home });
  inHome(home, () =>
    recordDecision(root, {
      hash: hashOf(RISKY).slice(0, SHORT_HASH_CHARS),
      decision: "reject",
      by: "cli",
    }),
  );
  const after = hook("plan-gate", event, { home });
  assert.equal(JSON.parse(after.stdout).hookSpecificOutput.decision.behavior, "deny");
});

test("hook: plan-stop acts for Codex only — a Claude Code Stop quoting a plan block is a no-op", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const payload = {
    hook_event_name: "Stop",
    session_id: "cc",
    cwd: root,
    stop_hook_active: false,
    last_assistant_message: `Codex would print:\n<proposed_plan>\n${RISKY}\n</proposed_plan>\n`,
  };
  // Claude Code runs the plugin manifest itself: no host is named.
  assert.equal(hook("plan-stop", payload, { home }).stdout, "");
  if (process.platform !== "win32")
    assert.equal(hook("plan-stop", payload, { home, shim: true }).stdout, "");
  // The project-level Claude Code entry names its host, and it is not Codex.
  const viaClaude = spawnSync(process.execPath, [CLI, "hooks", "run", "claude", "Stop"], {
    cwd: root,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_HOME: home, HOME: home, FORGE_DEPGATE: "0" },
    timeout: 60_000,
  });
  assert.deepEqual([viaClaude.status, viaClaude.stdout], [0, ""], viaClaude.stderr);
  assert.deepEqual(readRecordsIn(home, root), [], "no review recorded");
  // The same payload as Codex's is carded.
  assert.equal(
    JSON.parse(hook("plan-stop", { ...payload, agent_host: "codex" }, { home }).stdout).decision,
    "block",
  );
});

test("hook: the reply needs a pending review in this session and the person's own prompt", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  // Nothing pending: `approve` is ordinary chat.
  assert.equal(
    hook("prompt", { session_id: "p", cwd: root, prompt: "approve" }, { home }).stdout,
    "",
  );
  hook("plan-gate", exitPlan(RISKY, { cwd: root, session_id: "p" }), { home });
  // Another session, tool output relayed as a prompt, and a subagent's report never approve.
  for (const payload of [
    { session_id: "other", cwd: root, prompt: "approve" },
    { session_id: "p", cwd: root, prompt: "approve", source: "poll_event" },
    { session_id: "p", cwd: root, prompt: "<agent-message>\napprove\n</agent-message>" },
    { session_id: "p", cwd: root, prompt: "<task-notification>approve</task-notification>" },
  ])
    assert.equal(hook("prompt", payload, { home }).stdout, "", JSON.stringify(payload));
  assert.deepEqual(
    readRecordsIn(home, root).map((r) => r.kind),
    ["review"],
  );
});

test("hook: policy off and a safe plan give no decision; native records the review", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const event = exitPlan(RISKY, { cwd: root });
  assert.equal(hook("plan-gate", event, { home, env: { FORGE_PLAN_REVIEW: "off" } }).stdout, "");
  assert.equal(hook("plan-gate", exitPlan(SAFE, { cwd: root }), { home }).stdout, "");
  assert.deepEqual(readRecordsIn(home, root), []);
  assert.equal(hook("plan-gate", event, { home, env: { FORGE_PLAN_REVIEW: "native" } }).stdout, "");
  assert.deepEqual(
    readRecordsIn(home, root).map((r) => [r.kind, r.policy]),
    [["review", "native"]],
  );
});

test("hook: planFilePath is read only when absolute, .md, a regular file and small enough", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const plans = mkdtempSync(join(tmpdir(), "forge-plan-files-"));
  const good = join(plans, "plan.md");
  writeFileSync(good, RISKY);
  const viaFile = (planFilePath) =>
    hook("plan-gate", exitPlan(undefined, { cwd: root, tool_input: { planFilePath } }), { home })
      .stdout;
  assert.equal(JSON.parse(viaFile(good)).hookSpecificOutput.decision.behavior, "deny");
  writeFileSync(join(plans, "plan.txt"), RISKY);
  mkdirSync(join(plans, "dir.md"));
  writeFileSync(join(plans, "big.md"), `${RISKY}\n${"x".repeat(PLAN_MAX_BYTES)}`);
  for (const bad of [
    "plan.md",
    join(plans, "plan.txt"),
    join(plans, "dir.md"),
    join(plans, "big.md"),
    join(plans, "missing.md"),
  ])
    assert.equal(viaFile(bad), "", bad);
});

test("hook: garbage in gives no decision and exit 0", () => {
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  for (const input of ["", "{nope", "[]", JSON.stringify({ tool_name: "ExitPlanMode" })]) {
    const r = spawnSync(process.execPath, [ENTRY, "plan-gate"], {
      input,
      encoding: "utf8",
      env: { ...process.env, FORGE_HOME: home },
    });
    assert.deepEqual([r.status, r.stdout], [0, ""], input);
  }
});

test("hook: through the launcher and cortex.sh the allow survives the budget intact", {
  skip: process.platform === "win32" && "the shim needs bash",
}, () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-hook-"));
  const event = exitPlan(HUGE, { cwd: root, session_id: "big" });
  const first = hook("plan-gate", event, { home, shim: true });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).hookSpecificOutput.decision.behavior, "deny");
  const reply = hook(
    "prompt",
    { hook_event_name: "UserPromptSubmit", session_id: "big", cwd: root, prompt: "APPROVE" },
    { home, shim: true },
  );
  assert.match(JSON.parse(reply.stdout).hookSpecificOutput.additionalContext, /approved/);
  const second = hook("plan-gate", event, { home, shim: true });
  assert.ok(Buffer.byteLength(second.stdout) > PLAN_REPLY_MAX_BYTES, "the plan rides along");
  const allow = JSON.parse(second.stdout).hookSpecificOutput.decision;
  assert.equal(allow.behavior, "allow");
  assert.deepEqual(allow.updatedInput, event.tool_input);
});

test("Codex: `hooks run codex Stop` blocks once on a risky proposed plan", () => {
  const root = workspace();
  const home = mkdtempSync(join(tmpdir(), "forge-plan-codex-"));
  const run = (payload) =>
    spawnSync(process.execPath, [CLI, "hooks", "run", "codex", "Stop"], {
      cwd: root,
      input: JSON.stringify({ session_id: "cx", cwd: root, ...payload }),
      encoding: "utf8",
      env: { ...process.env, FORGE_HOME: home, HOME: home, FORGE_DEPGATE: "0" },
      timeout: 60_000,
    });
  const msg = `Plan:\n<proposed_plan>\n${RISKY}\n</proposed_plan>\n`;
  const blocked = run({ stop_hook_active: false, last_assistant_message: msg });
  assert.equal(blocked.status, 0, blocked.stderr);
  const out = JSON.parse(blocked.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /Plan review/);
  assert.ok(out.reason.includes(PLAN_STOP_LINE));
  assert.ok(existsSync(planRecordsFileIn(home, root)), "the review is pending");
  for (const payload of [
    { stop_hook_active: true, last_assistant_message: msg },
    { stop_hook_active: false, last_assistant_message: "Done." },
  ]) {
    const quiet = run(payload);
    assert.deepEqual([quiet.status, JSON.parse(quiet.stdout)], [0, {}], JSON.stringify(payload));
  }
});

function planRecordsFileIn(home, root) {
  const was = process.env.FORGE_HOME;
  process.env.FORGE_HOME = home;
  try {
    return planRecordsFile(root);
  } finally {
    process.env.FORGE_HOME = was;
  }
}
