// The dashboard plan view (spec FR-012): list pending plan reviews, record the person's
// decision through the same write gate as every other dashboard write.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "../src/dash.js";
import {
  appendPlanRecord,
  PLAN_GATE_LIMITS,
  planGateDecision,
  readPlanRecords,
} from "../src/plan_gate.js";
import { dashSession } from "./_dash_session.js";

process.env.FORGE_HOME = mkdtempSync(join(tmpdir(), "forge-dash-plan-home-"));

const RISKY = "# Plan\n\n1. Read src/app.js\n2. Deploy to production\n";
const exitPlan = (plan, session = "session-aaaa") => ({
  session_id: session,
  cwd: "/r",
  hook_event_name: "PermissionRequest",
  permission_mode: "plan",
  tool_name: "ExitPlanMode",
  tool_input: { plan },
});

/** A pending review written with plan_gate's own functions, dated now. */
function seedReview(root, plan = RISKY, session = "session-aaaa") {
  const { pending } = planGateDecision({
    event: exitPlan(plan, session),
    policy: "risky",
    records: [],
    now: Date.now(),
  });
  appendPlanRecord(root, pending);
  return pending;
}

// fetch() cannot set Host, so a rebinding request is sent with node:http.
const statusWithHost = (base, host, method = "GET", headers = {}) =>
  new Promise((resolve, reject) => {
    const path = method === "GET" ? "/api/plans" : "/api/plans/decision";
    const req = request(`${base}${path}`, { method, headers: { host, ...headers } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end(method === "GET" ? undefined : "{}");
  });

async function dashboard(t, host = "127.0.0.1") {
  const root = mkdtempSync(join(tmpdir(), "forge-dash-plan-ws-"));
  const server = serve(root, { port: 0, host, allowRemote: true, warn: () => {} });
  t.after(() => server.close());
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token, cookie } = await dashSession(server, base);
  assert.ok(token);
  return {
    root,
    base,
    token,
    cookie,
    list: () => fetch(`${base}/api/plans`, { headers: { cookie } }),
    decide: (payload, headers = {}, raw) =>
      fetch(`${base}/api/plans/decision`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forge-token": token, cookie, ...headers },
        body: raw ?? JSON.stringify(payload),
      }),
  };
}

test("GET /api/plans lists a pending review, the limits, and no plan text", async (t) => {
  const d = await dashboard(t);
  const review = seedReview(d.root);
  const res = await d.list();
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes("Deploy to production"), "no plan text is served");
  const body = JSON.parse(text);
  assert.equal(body.pending.length, 1);
  const [p] = body.pending;
  assert.equal(p.hash, review.hash);
  assert.equal(p.short, review.hash.slice(0, 12));
  assert.equal(p.risky, review.risky);
  assert.equal(p.steps, review.steps);
  assert.equal(p.policy, "risky");
  assert.equal(p.session, "session-aaaa".slice(0, 8));
  assert.equal(typeof p.ageMs, "number");
  assert.deepEqual(body.recent, []);
  assert.deepEqual(body.limits, [...PLAN_GATE_LIMITS]);
});

test("GET /api/plans is refused for a non-loopback Host", async (t) => {
  const d = await dashboard(t);
  assert.equal(await statusWithHost(d.base, "evil.example:80"), 403);
});

test("POST decision: no token, foreign origin and cross-site fetches are refused", async (t) => {
  const d = await dashboard(t);
  const review = seedReview(d.root);
  const body = { hash: review.hash, decision: "approve" };
  assert.equal((await d.decide(body, { "x-forge-token": "bad" })).status, 403);
  assert.equal((await d.decide(body, { "x-forge-token": "" })).status, 403);
  assert.equal((await d.decide(body, { origin: "https://example.invalid" })).status, 403);
  assert.equal((await d.decide(body, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal(readPlanRecords(d.root).length, 1, "nothing was recorded");
});

test("POST decision: a non-loopback bind refuses plan decisions", async (t) => {
  const d = await dashboard(t, "0.0.0.0");
  const review = seedReview(d.root);
  const res = await d.decide({ hash: review.hash, decision: "approve" });
  assert.equal(res.status, 403);
  assert.equal(readPlanRecords(d.root).length, 1);
});

test("POST decision: a request not addressed to this server is refused", async (t) => {
  const d = await dashboard(t);
  seedReview(d.root);
  const headers = {
    "content-type": "application/json",
    "x-forge-token": d.token,
    cookie: d.cookie,
  };
  assert.equal(await statusWithHost(d.base, "evil.example", "POST", headers), 403);
  assert.equal(readPlanRecords(d.root).length, 1);
});

test("POST decision: bad input is a 400, an oversized body a 413", async (t) => {
  const d = await dashboard(t);
  const review = seedReview(d.root);
  const ok = { hash: review.hash, decision: "approve" };
  assert.equal((await d.decide({ ...ok, extra: 1 })).status, 400, "unknown field");
  assert.equal((await d.decide({ ...ok, decision: "maybe" })).status, 400, "bad decision");
  assert.equal((await d.decide({ ...ok, hash: 7 })).status, 400, "hash must be a string");
  assert.equal((await d.decide({ ...ok, notes: 7 })).status, 400, "notes must be a string");
  assert.equal((await d.decide(null, {}, "not json")).status, 400);
  assert.equal((await d.decide([ok])).status, 400);
  assert.equal((await d.decide({ ...ok, notes: "x".repeat(70_000) })).status, 413);
  assert.equal(readPlanRecords(d.root).length, 1, "nothing was recorded");
});

test("POST decision: approve is recorded as `dash` and the gate then allows once", async (t) => {
  const d = await dashboard(t);
  const review = seedReview(d.root);
  const res = await d.decide({ hash: review.hash.slice(0, 12), decision: "approve", notes: "ok" });
  assert.equal(res.status, 200);
  const records = readPlanRecords(d.root);
  const approval = records.at(-1);
  assert.equal(approval.kind, "approval");
  assert.equal(approval.by, "dash");
  assert.equal(approval.notes, "ok");
  const gate = planGateDecision({
    event: exitPlan(RISKY),
    policy: "risky",
    records,
    now: Date.now(),
  });
  assert.equal(gate.kind, "allow");
  // The decided plan is no longer pending, and shows under recent.
  const after = await (await d.list()).json();
  assert.deepEqual(after.pending, []);
  assert.equal(after.recent[0].decision, "approve");
  assert.equal(after.recent[0].by, "dash");
});

test("POST decision: reject records a rejection and the gate does not allow", async (t) => {
  const d = await dashboard(t);
  const review = seedReview(d.root);
  const res = await d.decide({ hash: review.hash, decision: "reject" });
  assert.equal(res.status, 200);
  const records = readPlanRecords(d.root);
  assert.equal(records.at(-1).kind, "rejection");
  assert.equal(records.at(-1).by, "dash");
  const gate = planGateDecision({
    event: exitPlan(RISKY),
    policy: "risky",
    records,
    now: Date.now(),
  });
  assert.notEqual(gate.kind, "allow");
});

test("POST decision: an unknown or ambiguous hash is a 409 and records nothing", async (t) => {
  const d = await dashboard(t);
  const a = seedReview(d.root);
  // Two plans whose hashes share a prefix, written directly as records.
  const twin = { ...a, session: "session-bbbb", hash: `${a.hash.slice(0, 20)}${"0".repeat(44)}` };
  appendPlanRecord(d.root, twin);
  const before = readPlanRecords(d.root).length;
  const ambiguous = await d.decide({ hash: a.hash.slice(0, 10), decision: "approve" });
  assert.equal(ambiguous.status, 409);
  assert.match((await ambiguous.json()).error, /match/);
  assert.equal((await d.decide({ hash: "ffffffff", decision: "approve" })).status, 409);
  assert.equal((await d.decide({ hash: "ab", decision: "approve" })).status, 409, "too short");
  assert.equal(readPlanRecords(d.root).length, before, "nothing was recorded");
});

test("dash.html has the Plans panel with named Approve and Reject buttons and a live result line", () => {
  const html = readFileSync(new URL("../src/dash.html", import.meta.url), "utf8");
  assert.match(html, /id="plans-panel"/);
  assert.match(html, /id="plans-result"[^>]*aria-live="polite"/);
  assert.match(html, /aria-label="Approve plan ' \+ /);
  assert.match(html, /aria-label="Reject plan ' \+ /);
  assert.match(html, />Approve</);
  assert.match(html, />Reject</);
  assert.match(html, /same as replying <code>approve<\/code> in the chat/);
  // The page must not claim the agent cannot approve: its token is readable by a local agent.
  assert.doesNotMatch(html, /cannot approve/);
  assert.match(html, /<h2>Plans<\/h2>/);
  assert.match(html, /Only\s+the person at this machine should use it/);
  assert.match(html, /\/api\/plans\/decision/);
});
