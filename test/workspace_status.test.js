// FR-003: a session's status is a pure function of its event list and a given `now`. Done needs
// a PASS from verify after the last tool call; a pending permission or plan needs the person;
// silence past the stall limit is stalled.
import assert from "node:assert/strict";
import { test } from "node:test";
import { STALL_SECONDS, STATUSES, statusOf, summarize } from "../src/workspace/status.js";

const T0 = Date.parse("2026-11-30T12:00:00.000Z");
const SESSION = "0b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";

/** Build a log: each entry is [kind, fields, secondsAfterT0]. */
function log(...entries) {
  return entries.map(([kind, fields = {}, sec = 0], i) => ({
    v: 1,
    session: SESSION,
    seq: i + 1,
    at: new Date(T0 + sec * 1000).toISOString(),
    kind,
    ...fields,
  }));
}
const started = (sec = 0) => [
  "session.started",
  {
    agent: "claude-code",
    model: "opus",
    mode: "plan",
    cwd: "/w",
    worktree: "/w/.forge/worktrees/ws/1",
    branch: "forge/ws/1",
    loginMode: "subscription",
  },
  sec,
];
const call = (id, sec = 1) => ["tool.call", { toolCallId: id, tool: "Edit", input: {} }, sec];
const verify = (verdict, sec = 2) => ["verify", { verdict, summary: verdict }, sec];
const ended = (reason, sec = 3) => ["session.ended", { reason, exitCode: 0 }, sec];
const at = (sec) => ({ now: T0 + sec * 1000 });

test("statuses are the FR-003 names, frozen; the stall limit is a hand-set positive number", () => {
  assert.deepEqual(
    [...STATUSES],
    ["needs_you", "working", "stalled", "done", "finished_unverified", "failed", "cancelled"],
  );
  assert.ok(Object.isFrozen(STATUSES));
  assert.ok(Number.isInteger(STALL_SECONDS) && STALL_SECONDS > 0);
});

test("completed is done only with a PASS after the last tool call", () => {
  const done = statusOf(log(started(), call("a"), verify("PASS"), ended("completed")), at(4));
  assert.deepEqual(done, { status: "done", reason: "verify PASS", pending: [] });

  // A tool call after the PASS invalidates it.
  const later = statusOf(
    log(started(), call("a"), verify("PASS", 2), call("b", 3), ended("completed", 4)),
    at(5),
  );
  assert.equal(later.status, "finished_unverified");
  assert.match(later.reason, /no verify/);

  // The LAST verify after the last call decides: an earlier PASS does not rescue a FAIL.
  const failed = statusOf(
    log(started(), call("a"), verify("PASS", 2), verify("FAIL", 3), ended("completed", 4)),
    at(5),
  );
  assert.equal(failed.status, "finished_unverified");
  assert.match(failed.reason, /FAIL/);

  for (const verdict of ["INCOMPLETE", "NOT_CONFIGURED"]) {
    const s = statusOf(log(started(), call("a"), verify(verdict), ended("completed")), at(4));
    assert.equal(s.status, "finished_unverified", verdict);
    assert.match(s.reason, new RegExp(verdict));
  }

  const none = statusOf(log(started(), call("a"), ended("completed")), at(4));
  assert.deepEqual(none, { status: "finished_unverified", reason: "no verify", pending: [] });
});

test("verify may arrive after the run ends; with no tool call it counts from the start", () => {
  const after = statusOf(
    log(started(), call("a"), ended("completed", 2), verify("PASS", 3)),
    at(4),
  );
  assert.equal(after.status, "done");
  const noCalls = statusOf(log(started(), verify("PASS", 1), ended("completed", 2)), at(3));
  assert.equal(noCalls.status, "done");
});

test("cancelled and budget stops are cancelled; failed and crashed are failed", () => {
  for (const [reason, status] of [
    ["cancelled", "cancelled"],
    ["budget", "cancelled"],
    ["failed", "failed"],
    ["crashed", "failed"],
  ]) {
    const s = statusOf(log(started(), call("a"), verify("PASS"), ended(reason)), at(4));
    assert.deepEqual(s, { status, reason, pending: [] }, reason);
  }
});

test("an unanswered permission request needs you until it is resolved", () => {
  const request = [
    "permission.request",
    {
      requestId: "r1",
      tool: "Bash",
      input: {},
      argsHash: "a".repeat(64),
      expiresAt: "2026-11-30T12:02:00.000Z",
    },
    1,
  ];
  const waiting = statusOf(log(started(), request), at(2));
  assert.equal(waiting.status, "needs_you");
  assert.deepEqual(waiting.pending, ["r1"]);
  const resolved = [
    "permission.resolved",
    { requestId: "r1", decision: "allow_once", by: "person" },
    2,
  ];
  assert.deepEqual(statusOf(log(started(), request, resolved), at(3)), {
    status: "working",
    reason: "running",
    pending: [],
  });
  // Needing the person outranks silence.
  assert.equal(statusOf(log(started(), request), at(STALL_SECONDS * 10)).status, "needs_you");
  // Once the run has ended, nobody can answer: the end rules apply and nothing is pending.
  const over = statusOf(log(started(), request, ended("cancelled", 2)), at(3));
  assert.deepEqual(over, { status: "cancelled", reason: "cancelled", pending: [] });
});

test("a plan that needs approval waits for a resolution of its hash; a newer plan replaces it", () => {
  const plan = (hash, needsApproval, sec) => [
    "plan",
    { entries: [{ text: "step", status: "pending" }], hash, needsApproval },
    sec,
  ];
  const waiting = statusOf(log(started(), plan("p1", true, 1)), at(2));
  assert.deepEqual(waiting.pending, ["p1"]);
  assert.equal(waiting.status, "needs_you");
  const approve = (id, sec) => [
    "permission.resolved",
    { requestId: id, decision: "allow_once", by: "person" },
    sec,
  ];
  assert.equal(
    statusOf(log(started(), plan("p1", true, 1), approve("p1", 2)), at(3)).status,
    "working",
  );
  assert.equal(
    statusOf(log(started(), plan("p1", true, 1), approve("other", 2)), at(3)).status,
    "needs_you",
  );
  // A resolution that came before the plan does not answer it.
  assert.equal(
    statusOf(log(started(), approve("p1", 1), plan("p1", true, 2)), at(3)).status,
    "needs_you",
  );
  assert.equal(
    statusOf(log(started(), plan("p1", true, 1), plan("p2", false, 2)), at(3)).status,
    "working",
  );
});

test("no event for the stall limit is stalled; status events do not count as activity", () => {
  const events = log(started(), call("a", 10));
  assert.equal(statusOf(events, at(10 + STALL_SECONDS - 1)).status, "working");
  const stalled = statusOf(events, at(10 + STALL_SECONDS));
  assert.equal(stalled.status, "stalled");
  assert.match(stalled.reason, new RegExp(`${STALL_SECONDS}s`));
  assert.equal(statusOf(events, { ...at(70), stallSeconds: 60 }).status, "stalled");
  assert.equal(statusOf(events, { ...at(69), stallSeconds: 60 }).status, "working");
  const pinged = log(started(), call("a", 10), ["status", { status: "working" }, 500]);
  assert.equal(statusOf(pinged, { ...at(100), stallSeconds: 60 }).status, "stalled");
  // Without a clock there is no stall rule.
  assert.equal(statusOf(events).status, "working");
  assert.equal(statusOf([], at(0)).status, "working");
});

test("a resumed session runs again after an earlier end; the old run's requests are ignored", () => {
  const events = log(started(), ended("cancelled", 1), started(2), call("a", 3));
  assert.equal(statusOf(events, at(4)).status, "working");
  const request = [
    "permission.request",
    {
      requestId: "old",
      tool: "Bash",
      input: {},
      argsHash: "a".repeat(64),
      expiresAt: "2026-11-30T12:02:00.000Z",
    },
    1,
  ];
  const resumed = log(started(), request, ended("cancelled", 2), started(3));
  assert.deepEqual(statusOf(resumed, at(4)), { status: "working", reason: "running", pending: [] });
});

test("a `now` earlier than the last event (clock skew) is working, not stalled", () => {
  const events = log(started(), call("a", 600));
  assert.equal(statusOf(events, at(10)).status, "working");
});

test("summarize: card fields, turns, tool calls, cost and tokens", () => {
  const usage = (fields, sec) => ["usage", fields, sec];
  const events = log(
    started(),
    ["message", { role: "user", text: "go" }, 1],
    call("a", 2),
    usage({ inputTokens: 100, outputTokens: 20, costUsd: 0.1 }, 3),
    ["message", { role: "assistant", text: "done" }, 4],
    ["message", { role: "user", text: "again" }, 5],
    call("b", 6),
    usage({ inputTokens: 50, outputTokens: 5, costUsd: 0.2 }, 7),
    ["status", { status: "working" }, 9],
  );
  assert.deepEqual(summarize(events), {
    agent: "claude-code",
    model: "opus",
    mode: "plan",
    branch: "forge/ws/1",
    worktree: "/w/.forge/worktrees/ws/1",
    startedAt: "2026-11-30T12:00:00.000Z",
    lastEventAt: "2026-11-30T12:00:07.000Z",
    turns: 2,
    toolCalls: 2,
    costUsd: 0.3,
    tokens: { input: 150, output: 25 },
  });
  const noCost = summarize(log(started(), usage({ inputTokens: 5, costUsd: null }, 1)));
  assert.equal(noCost.costUsd, null);
  assert.deepEqual(noCost.tokens, { input: 5, output: 0 });
  const empty = summarize([]);
  assert.equal(empty.agent, null);
  assert.equal(empty.startedAt, null);
  assert.equal(empty.lastEventAt, null);
  assert.equal(empty.costUsd, null);
});
