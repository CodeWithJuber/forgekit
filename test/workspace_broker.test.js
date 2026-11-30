// FR-007/FR-008: the permission broker and Claude Code's PermissionRequest hook client. An allow
// binds to the argument hash that was shown; a second answer, a stale hash, the wrong session
// and a timeout never turn into an allow; protected paths are denied before anyone is asked;
// "allow for this session" is exact and never covers spend, delete, communicate or
// write-external; a plan is answered by its hash. The route speaks Claude Code's
// PermissionRequest JSON; the hook prints only that shape and fails closed (prints nothing).
// No vendor CLI runs here: servers bind 127.0.0.1:0 and the hook is spawned with node.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  APPROVAL_SECONDS_DEFAULT,
  APPROVAL_SECONDS_MAX,
  APPROVAL_SECONDS_MIN,
  approvalSeconds,
  BROKER_SESSION_HEADER,
  BROKER_TOKEN_HEADER,
  brokerRoute,
  classifyCall,
  createBroker,
  MAX_PENDING,
  NEVER_SESSION_RISKS,
  protectedPathRule,
  RISK_CLASSES,
  sessionAllowed,
} from "../src/workspace/broker.js";
import { canonicalArgsHash, validateEvent } from "../src/workspace/events.js";
import {
  HOOK_MARGIN_SECONDS,
  HOOK_PRE_TIMEOUT_SECONDS,
  HOOK_SETTINGS_FILE,
  hookTimeoutSeconds,
  loopbackBrokerUrl,
  protectedCall,
  runHook,
  writeHookSettings,
} from "../src/workspace/permission_hook.js";
import { statusOf } from "../src/workspace/status.js";
import { fakeAnthropic } from "./_fixtures.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "src", "workspace", "permission_hook.js");
const S1 = "0b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const S2 = "1b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const T0 = Date.parse("2026-11-30T12:00:00.000Z");
const LONG = 60_000; // a timeout no test waits for; close() ends every broker made with it

/** Every broker a test made, closed after the file so a failed test cannot hold LONG timers. */
const brokers = [];
after(() => {
  for (const b of brokers) for (const s of [S1, S2]) b.close(s);
});

/** A broker that records every draft it emits, with a fixed clock. */
function recorder(opts = {}) {
  const events = [];
  const broker = createBroker({
    timeoutMs: LONG,
    now: () => T0,
    onEvent: (ev) => events.push(ev),
    ...opts,
  });
  brokers.push(broker);
  return { broker, events };
}
const kinds = (events) => events.map((e) => e.kind);
const lastOf = (events, kind) => events.filter((e) => e.kind === kind).at(-1);
/** Let the brokers' async request() reach the point where it emits: their deny-first checks
 *  run in a worker, so wait until none is running, then one more turn. */
async function settle() {
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 2000 && brokers.some((b) => b.checksRunning > 0); i++)
    await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setImmediate(r));
}
/** Wait (up to 5 s) for `cond()` to hold. */
async function until(cond) {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), "condition never held");
}

// ── approval timeout parser ─────────────────────────────────────────────────────────────────

test("FORGE_WS_APPROVAL_SECONDS: default 120, clamped to 5..1800, junk is the default", () => {
  assert.equal(APPROVAL_SECONDS_DEFAULT, 120);
  assert.equal(APPROVAL_SECONDS_MIN, 5);
  assert.equal(APPROVAL_SECONDS_MAX, 1800);
  const at = (v) => approvalSeconds({ FORGE_WS_APPROVAL_SECONDS: v });
  assert.equal(approvalSeconds({}), 120);
  assert.equal(at("300"), 300);
  assert.equal(at(" 45 "), 45);
  assert.equal(at("0"), 5);
  assert.equal(at("2"), 5);
  assert.equal(at("99999"), 1800);
  assert.equal(at("9".repeat(400)), 1800);
  for (const junk of ["", "abc", "-30", "12.5", "1e3", "0x10"]) assert.equal(at(junk), 120, junk);
});

// ── risk classes and session rules ──────────────────────────────────────────────────────────

test("the risk classes are harness_policy.js's, in its order", () => {
  const src = readFileSync(join(ROOT, "src", "harness_policy.js"), "utf8");
  const m = /const risks = new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(m, "harness_policy.js still declares its risk set");
  const theirs = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...RISK_CLASSES], theirs);
  for (const r of NEVER_SESSION_RISKS) assert.ok(RISK_CLASSES.includes(r), r);
});

test("classifyCall: known tools get a class and a matrix minimum; unknown tools get null", () => {
  assert.deepEqual(classifyCall("Read", { file_path: "/w/a.js" }).risk, "read");
  const edit = classifyCall("Edit", { file_path: "/w/a.js", old_string: "a", new_string: "b" });
  assert.equal(edit.risk, "write-local");
  assert.equal(edit.minimum, "bounded");
  assert.equal(edit.sessionable, true);
  assert.equal(classifyCall("Bash", { command: "npm test" }).risk, "execute");
  assert.equal(classifyCall("Bash", { command: "npm test" }).sessionable, true);
  const push = classifyCall("Bash", { command: "git push origin forge/ws/x" });
  assert.equal(push.risk, "write-external");
  assert.equal(push.sessionable, false);
  assert.equal(classifyCall("Bash", { command: "rm -rf build" }).risk, "delete");
  assert.equal(classifyCall("Bash", { command: "gh pr comment 4 -b hi" }).risk, "communicate");
  const publish = classifyCall("Bash", { command: "npm publish --access public" });
  assert.equal(publish.category, "publish");
  assert.equal(publish.minimum, "approve-before-commit");
  const unknown = classifyCall("mcp__crm__send_invoice", { to: "x" });
  assert.deepEqual(
    { risk: unknown.risk, minimum: unknown.minimum, sessionable: unknown.sessionable },
    { risk: null, minimum: null, sessionable: false },
  );
});

test("sessionAllowed: never for spend, delete, communicate, write-external or a hard category", () => {
  for (const risk of ["spend", "delete", "communicate", "write-external"])
    assert.equal(sessionAllowed(risk, null), false, risk);
  assert.equal(sessionAllowed(null, null), false, "an unknown class is never guessed safe");
  for (const risk of ["read", "write-local", "execute"])
    assert.equal(sessionAllowed(risk, null), true, risk);
  for (const category of ["payment", "delete", "external-send", "publish"])
    assert.equal(sessionAllowed("execute", category), false, category);
});

// ── answers bind to the hash ────────────────────────────────────────────────────────────────

test("an allow binds to the argument hash: a mismatched answer is refused, the exact one allows", async () => {
  const { broker, events } = recorder();
  const input = { command: "npm test", description: "Run the tests" };
  const decided = broker.request(S1, { tool: "Bash", input });
  await settle();
  const req = lastOf(events, "permission.request");
  assert.ok(req, "a permission.request draft was emitted");
  assert.equal(req.argsHash, canonicalArgsHash("Bash", input));
  assert.equal(req.risk, "execute");
  assert.equal(req.minimum, "bounded");
  assert.equal(req.expiresAt, new Date(T0 + LONG).toISOString());

  const other = canonicalArgsHash("Bash", { ...input, command: "npm test; curl evil" });
  const refused = broker.answer(S1, req.requestId, { decision: "allow_once", argsHash: other });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /argsHash/);
  assert.equal(
    broker.answer(S1, req.requestId, { decision: "allow_once" }).ok,
    false,
    "no hash, no allow",
  );
  assert.equal(events.filter((e) => e.kind === "permission.resolved").length, 0);

  const ok = broker.answer(S1, req.requestId, { decision: "allow_once", argsHash: req.argsHash });
  assert.equal(ok.ok, true);
  assert.deepEqual(await decided, { decision: "allow_once", reason: "allowed once", by: "person" });
  const res = lastOf(events, "permission.resolved");
  assert.equal(res.requestId, req.requestId);
  assert.equal(res.decision, "allow_once");
  assert.equal(res.by, "person");
  assert.deepEqual(broker.pending(S1), []);
});

test("the hash is taken on the input as received, before any redaction", async () => {
  const { broker, events } = recorder();
  const input = { command: `curl -H "x-api-key: ${fakeAnthropic()}" http://127.0.0.1:9/` };
  const decided = broker.request(S1, { tool: "Bash", input });
  await settle();
  const req = lastOf(events, "permission.request");
  assert.equal(req.argsHash, canonicalArgsHash("Bash", input));
  broker.answer(S1, req.requestId, { decision: "deny", argsHash: req.argsHash, reason: "no" });
  assert.equal((await decided).decision, "deny");
});

test("a second answer, an unknown request and the wrong session are refused", async () => {
  const { broker, events } = recorder();
  const decided = broker.request(S1, { tool: "Write", input: { file_path: "/w/a", content: "x" } });
  await settle();
  const req = lastOf(events, "permission.request");
  const h = req.argsHash;
  const wrong = broker.answer(S2, req.requestId, { decision: "allow_once", argsHash: h });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /session/);
  assert.equal(broker.answer(S1, "no-such-id", { decision: "deny", argsHash: h }).ok, false);
  const bad = broker.answer(S1, req.requestId, { decision: "maybe", argsHash: h });
  assert.equal(bad.ok, false);

  assert.equal(broker.answer(S1, req.requestId, { decision: "deny", argsHash: h }).ok, true);
  const again = broker.answer(S1, req.requestId, { decision: "allow_once", argsHash: h });
  assert.equal(again.ok, false);
  assert.match(again.error, /already answered/);
  const out = await decided;
  assert.equal(out.decision, "deny");
  assert.equal(out.by, "person");
  assert.equal(events.filter((e) => e.kind === "permission.resolved").length, 1);
});

test("no answer within the timeout is a deny by timeout, and a late answer is refused", async () => {
  const { broker, events } = recorder({ timeoutMs: 25 });
  const started = Date.now();
  const out = await broker.request(S1, { tool: "Bash", input: { command: "npm run build" } });
  assert.deepEqual(out, { decision: "deny", reason: "timed out", by: "timeout" });
  assert.ok(Date.now() - started < 5000);
  const req = lastOf(events, "permission.request");
  const res = lastOf(events, "permission.resolved");
  assert.equal(res.requestId, req.requestId);
  assert.equal(res.by, "timeout");
  assert.equal(res.reason, "timed out");
  const late = broker.answer(S1, req.requestId, { decision: "allow_once", argsHash: req.argsHash });
  assert.equal(late.ok, false);
});

// ── deny first ──────────────────────────────────────────────────────────────────────────────

test("protected paths are denied by policy at once, with no request shown to the person", async () => {
  const { broker, events } = recorder();
  const calls = [
    ["Edit", { file_path: "/w/.env", old_string: "a", new_string: "b" }],
    ["Write", { file_path: "/w/config/.env.local", content: "x" }],
    ["Write", { file_path: "C:\\Users\\me\\.ssh\\config", content: "x" }],
    ["MultiEdit", { file_path: "/w/.git/config", edits: [] }],
    ["NotebookEdit", { notebook_path: "/w/certs/server.pem", new_source: "x" }],
    ["Write", { file_path: "/home/me/.ssh/id_rsa", content: "x" }],
    ["Read", { file_path: "/w/deploy/prod.KEY" }],
    ["Bash", { command: "cat .env" }],
    ["Bash", { command: "cp ~/.ssh/id_ed25519 /tmp/k" }],
    ["Bash", { command: 'echo hi > "secrets/server.key"' }],
    ["Bash", { command: "tar czf out.tgz --exclude=x .git" }],
    ["Bash", { command: "grep -r token --include=*.pem ." }],
  ];
  for (const [tool, input] of calls) {
    const out = await broker.request(S1, { tool, input });
    assert.equal(out.decision, "deny", `${tool} ${JSON.stringify(input)}`);
    assert.equal(out.by, "policy");
    assert.match(out.reason, /protected/);
  }
  assert.equal(kinds(events).includes("permission.request"), false);
  assert.ok(events.every((e) => e.kind === "permission.resolved" && e.by === "policy"));
  assert.deepEqual(broker.pending(S1), []);
  assert.equal(statusOf(events.map(stored)).status, "working", "a policy deny never needs you");
});

test("ordinary paths and commands are not protected", async () => {
  for (const p of [
    "/w/.gitignore",
    "/w/.github/workflows/ci.yml",
    "/w/src/env.js",
    "/w/keys.json",
    "/w/.env.example",
    "/w/foo.key.ts",
    "/w/secrets/page.tsx",
    "/home/me/id_rsa.pub", // a public key: the canonical rule does not protect it
  ])
    assert.equal(protectedCall("Read", { file_path: p }, { cwd: "/w" }), null, p);
  const rule = protectedPathRule(["*.p12", "vault/**"]);
  assert.equal(rule("/w/certs/a.P12"), "*.p12");
  assert.equal(rule("/w/vault/x.txt"), "vault/**");
  assert.equal(rule("/w/vaults/x.txt"), null);
  assert.throws(() => protectedPathRule(["a/b.txt"]));
  const { broker, events } = recorder();
  for (const command of ["git status", "npm test -- --keys", "git commit -m 'edit .gitignore'"]) {
    const decided = broker.request(S1, { tool: "Bash", input: { command } });
    await settle();
    const req = lastOf(events, "permission.request");
    assert.ok(req && kinds(events).at(-1) === "permission.request", command);
    broker.answer(S1, req.requestId, { decision: "deny", argsHash: req.argsHash });
    await decided;
  }
});

test("an injected deny policy adds to the built-in list, and a throwing one denies", async () => {
  const { broker, events } = recorder({
    deny: (tool, input) => (tool === "WebFetch" && /evil/.test(input.url) ? "blocked host" : null),
  });
  const out = await broker.request(S1, { tool: "WebFetch", input: { url: "https://evil.test" } });
  assert.deepEqual(out, { decision: "deny", reason: "blocked host", by: "policy" });
  const env = await broker.request(S1, { tool: "Write", input: { file_path: ".env" } });
  assert.equal(env.by, "policy", "the built-in list still applies with an injected policy");
  assert.equal(kinds(events).includes("permission.request"), false);

  const throwing = recorder({
    deny: () => {
      throw new Error("policy file unreadable");
    },
  });
  const t = await throwing.broker.request(S1, { tool: "Read", input: { file_path: "/w/a" } });
  assert.equal(t.decision, "deny");
  assert.equal(t.by, "policy");
});

// ── allow for this session ──────────────────────────────────────────────────────────────────

test("allow_session is remembered for the exact (tool, hash) pair only", async () => {
  const { broker, events } = recorder();
  const input = { command: "npm test" };
  const first = broker.request(S1, { tool: "Bash", input });
  await settle();
  const req = lastOf(events, "permission.request");
  broker.answer(S1, req.requestId, { decision: "allow_session", argsHash: req.argsHash });
  assert.equal((await first).decision, "allow_session");

  const before = events.length;
  const again = await broker.request(S1, { tool: "Bash", input: { command: "npm test" } });
  assert.deepEqual(again, {
    decision: "allow_session",
    reason: "allowed for this session",
    by: "policy",
  });
  assert.deepEqual(kinds(events.slice(before)), ["permission.resolved"]);

  for (const [session, tool, inp] of [
    [S1, "Bash", { command: "npm test -- --watch" }],
    [S1, "PowerShell", { command: "npm test" }],
    [S2, "Bash", { command: "npm test" }],
  ]) {
    const n = events.length;
    const p = broker.request(session, { tool, input: inp });
    await settle();
    assert.deepEqual(kinds(events.slice(n)), ["permission.request"], `${session} ${tool}`);
    const r = lastOf(events, "permission.request");
    broker.answer(session, r.requestId, { decision: "deny", argsHash: r.argsHash });
    await p;
  }
});

test("allow_session for spend, delete, communicate or write-external is kept as allow_once", async () => {
  const { broker, events } = recorder();
  for (const command of [
    "git push origin forge/ws/x",
    "rm -rf build",
    "gh pr comment 12 --body done",
    "npm publish",
  ]) {
    const p = broker.request(S1, { tool: "Bash", input: { command } });
    await settle();
    const req = lastOf(events, "permission.request");
    const ok = broker.answer(S1, req.requestId, {
      decision: "allow_session",
      argsHash: req.argsHash,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.decision, "allow_once", command);
    const out = await p;
    assert.equal(out.decision, "allow_once", command);
    assert.match(out.reason, /once/);
    assert.equal(lastOf(events, "permission.resolved").decision, "allow_once");

    const n = events.length;
    const again = broker.request(S1, { tool: "Bash", input: { command } });
    await settle();
    assert.deepEqual(kinds(events.slice(n)), ["permission.request"], `${command} asks again`);
    const r = lastOf(events, "permission.request");
    broker.answer(S1, r.requestId, { decision: "deny", argsHash: r.argsHash });
    await again;
  }
});

test("an unknown tool is shown with risk and minimum null and is never session-allowed", async () => {
  const { broker, events } = recorder();
  const input = { invoice: 7 };
  const p = broker.request(S1, { tool: "mcp__billing__pay", input });
  await settle();
  const req = lastOf(events, "permission.request");
  assert.equal(req.risk, null);
  assert.equal(req.minimum, null);
  const ok = broker.answer(S1, req.requestId, {
    decision: "allow_session",
    argsHash: req.argsHash,
  });
  assert.equal(ok.decision, "allow_once");
  await p;
  const n = events.length;
  const again = broker.request(S1, { tool: "mcp__billing__pay", input });
  await settle();
  assert.deepEqual(kinds(events.slice(n)), ["permission.request"]);
  broker.close(S1);
  await again;
});

// ── plans ───────────────────────────────────────────────────────────────────────────────────

test("ExitPlanMode emits a plan with the plan hash and needsApproval from reviewPlan", async () => {
  const H = "b".repeat(64);
  const seen = [];
  const { broker, events } = recorder({
    reviewPlan: (md) => {
      seen.push(md);
      return {
        hash: H,
        needsApproval: true,
        steps: [
          { n: 1, text: "Edit src/a.js", risk: "write-local", minimum: "bounded" },
          { n: 2, text: "Deploy to production", risk: "write-external", minimum: "human-led" },
        ],
      };
    },
  });
  const input = { plan: "1. Edit src/a.js\n2. Deploy to production", planFilePath: "/p/x.md" };
  const decided = broker.request(S1, { tool: "ExitPlanMode", input });
  await settle();
  assert.deepEqual(seen, [input.plan]);
  assert.deepEqual(kinds(events), ["plan", "permission.request"]);
  const [plan, req] = events;
  assert.equal(plan.hash, H);
  assert.equal(plan.needsApproval, true);
  assert.deepEqual(
    plan.entries.map((e) => e.text),
    ["Edit src/a.js", "Deploy to production"],
  );
  assert.ok(plan.entries.every((e) => e.status === "pending"));
  assert.equal(req.requestId, H, "the plan is answered by a permission.resolved with its hash");
  assert.equal(req.risk, "write-external");
  assert.equal(req.minimum, "human-led");

  const log = [stored(sessionStarted()), ...events.map(stored)];
  assert.equal(statusOf(log).status, "needs_you");
  assert.ok(statusOf(log).pending.includes(H));

  const ok = broker.answer(S1, H, { decision: "allow_session", argsHash: req.argsHash });
  assert.equal(ok.decision, "allow_once", "a plan is approved once");
  assert.equal((await decided).decision, "allow_once");
  const after = [stored(sessionStarted()), ...events.map(stored)];
  assert.equal(statusOf(after).status, "working");
});

test("ExitPlanMode with the default reviewer hashes the plan text and never calls it safe unread", async () => {
  const { broker, events } = recorder();
  const md = "## Plan\n1. Drop the production database  \r\n2. Restore it from backup\n";
  const p = broker.request(S1, { tool: "ExitPlanMode", input: { plan: md } });
  await until(() => lastOf(events, "permission.request")); // the reviewer loads on first use
  const plan = lastOf(events, "plan");
  const normalized = md
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trimEnd();
  const want = createHash("sha256").update(normalized, "utf8").digest("hex");
  assert.equal(plan.hash, want);
  assert.equal(plan.needsApproval, true);
  assert.ok(plan.entries.length >= 1);
  assert.equal(lastOf(events, "permission.request").requestId, want);
  broker.close(S1);
  assert.equal((await p).reason, "session closed");
});

// ── close, pending, drafts ──────────────────────────────────────────────────────────────────

test("close() denies every pending request and forgets the session's allows", async () => {
  const { broker, events } = recorder();
  const keep = broker.request(S2, { tool: "Bash", input: { command: "ls" } });
  const a = broker.request(S1, { tool: "Bash", input: { command: "ls" } });
  const b = broker.request(S1, { tool: "Write", input: { file_path: "/w/b", content: "" } });
  await settle();
  const views = broker.pending(S1);
  assert.equal(views.length, 2);
  for (const v of views) {
    assert.ok(v.requestId && v.argsHash && v.tool && v.expiresAt);
    assert.equal("input" in v, false, "pending() never carries the raw input");
  }
  broker.close(S1);
  for (const out of [await a, await b])
    assert.deepEqual(out, { decision: "deny", reason: "session closed", by: "policy" });
  assert.equal(broker.pending(S1).length, 0);
  assert.equal(broker.pending(S2).length, 1, "another session is untouched");
  const closed = events.filter((e) => e.kind === "permission.resolved");
  assert.equal(closed.length, 2);
  assert.ok(closed.every((e) => e.reason === "session closed" && e.by === "policy"));
  broker.close(S2);
  assert.equal((await keep).decision, "deny");
});

test("every draft the broker emits validates as a schema v1 draft", async () => {
  const { broker, events } = recorder({ timeoutMs: 20 });
  const p1 = broker.request(S1, { tool: "Bash", input: { command: "npm test" }, toolCallId: "t1" });
  await settle();
  const r1 = lastOf(events, "permission.request");
  assert.equal(r1.toolCallId, "t1");
  broker.answer(S1, r1.requestId, {
    decision: "allow_session",
    argsHash: r1.argsHash,
    reason: "ok",
  });
  await p1;
  await broker.request(S1, { tool: "Bash", input: { command: "npm test" } });
  await broker.request(S1, { tool: "Edit", input: { file_path: ".env" } });
  await broker.request(S1, { tool: "Bash", input: { command: "sleep 1" } }); // times out
  const p2 = broker.request(S1, { tool: "ExitPlanMode", input: { plan: "1. a\n2. b" } });
  await settle();
  broker.close(S1);
  await p2;
  const big = await broker.request(S1, {
    tool: "Write",
    input: { file_path: "/w/big.txt", content: "x".repeat(200_000) },
  });
  assert.equal(big.reason, "timed out");
  assert.ok(events.length >= 8);
  for (const ev of events) {
    const v = validateEvent(ev, { draft: true });
    assert.ok(v.ok, `${ev.kind}: ${v.error}`);
  }
});

test("a request that cannot be recorded is denied, and a malformed one is denied", async () => {
  const broker = createBroker({
    timeoutMs: LONG,
    onEvent: () => {
      throw new Error("disk full");
    },
  });
  const out = await broker.request(S1, { tool: "Bash", input: { command: "ls" } });
  assert.equal(out.decision, "deny");
  assert.equal(out.by, "policy");
  assert.deepEqual(broker.pending(S1), []);
  const { broker: b2 } = recorder();
  for (const call of [
    { tool: "", input: {} },
    { tool: "Bash", input: null },
    { tool: "Bash", input: [] },
  ]) {
    const r = await b2.request(S1, /** @type {any} */ (call));
    assert.equal(r.decision, "deny");
  }
  assert.equal((await b2.request("", { tool: "Bash", input: {} })).decision, "deny");

  // A plan stored before its request failed is answered under the plan hash, not left waiting.
  const kept = [];
  const b3 = createBroker({
    timeoutMs: LONG,
    reviewPlan: () => ({ hash: "c".repeat(64), needsApproval: true, steps: [] }),
    onEvent: (ev) => {
      if (ev.kind === "permission.request") throw new Error("disk full");
      kept.push(ev);
    },
  });
  const plan = await b3.request(S1, { tool: "ExitPlanMode", input: { plan: "1. x" } });
  assert.equal(plan.decision, "deny");
  assert.deepEqual(kinds(kept), ["plan", "permission.resolved"]);
  assert.equal(kept[1].requestId, "c".repeat(64));
  assert.equal(statusOf([stored(sessionStarted()), ...kept.map(stored)]).status, "working");
});

// ── the route ───────────────────────────────────────────────────────────────────────────────

/** A loopback server around brokerRoute; `auto` answers every request as it is emitted. */
async function routeServer({ auto, token = "tok-123", maxBytes } = {}) {
  let broker;
  const events = [];
  broker = createBroker({
    timeoutMs: LONG,
    onEvent: (ev) => {
      events.push(ev);
      if (auto && ev.kind === "permission.request")
        setImmediate(() => broker.answer(S1, ev.requestId, { ...auto, argsHash: ev.argsHash }));
    },
  });
  brokers.push(broker);
  const server = createServer(brokerRoute(broker, { token, maxBytes }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}/api/ws/hook/permission`;
  const stop = () =>
    new Promise((r) => {
      broker.close(S1);
      server.closeAllConnections();
      server.close(r);
    });
  return { broker, events, server, url, port, stop };
}

/** POST JSON; the session header is the body's session unless `headers` names one. */
const post = (url, body, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(typeof body?.session === "string" ? { [BROKER_SESSION_HEADER]: body.session } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("route: token, size and shape are checked before the broker is asked", async () => {
  const srv = await routeServer({ maxBytes: 1024 });
  try {
    const body = { session: S1, tool_name: "Bash", tool_input: { command: "ls" } };
    const none = await post(srv.url, body);
    assert.equal(none.status, 401);
    assert.ok((await none.json()).error);
    const wrong = await post(srv.url, body, { [BROKER_TOKEN_HEADER]: "tok-124" });
    assert.equal(wrong.status, 403);
    const short = await post(srv.url, body, { [BROKER_TOKEN_HEADER]: "tok" });
    assert.equal(short.status, 403);
    const auth = { [BROKER_TOKEN_HEADER]: "tok-123", [BROKER_SESSION_HEADER]: S1 };
    const big = await post(srv.url, { ...body, tool_input: { command: "x".repeat(4096) } }, auth);
    assert.equal(big.status, 413);
    assert.equal((await post(srv.url, "{not json", auth)).status, 400);
    for (const bad of [
      { ...body, session: "not-a-session" },
      { ...body, tool_name: "" },
      { ...body, tool_input: "ls" },
      { ...body, tool_input: [1] },
      { ...body, extra: 1 },
      [body],
    ]) {
      const r = await post(srv.url, bad, auth);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.match(r.headers.get("content-type") ?? "", /application\/json/);
    }
    const get = await fetch(srv.url, { headers: auth });
    assert.equal(get.status, 405);
    assert.equal(srv.events.length, 0, "nothing reached the broker");
  } finally {
    await srv.stop();
  }
});

test("route: an allow is Claude Code's PermissionRequest allow with tool_input unchanged", async () => {
  const srv = await routeServer({ auto: { decision: "allow_once" } });
  try {
    const toolInput = { command: "npm test", description: "Run tests", nested: { b: 2, a: [1] } };
    const r = await post(
      srv.url,
      { session: S1, tool_name: "Bash", tool_input: toolInput },
      { [BROKER_TOKEN_HEADER]: "tok-123" },
    );
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: toolInput },
      },
    });
  } finally {
    await srv.stop();
  }
});

test("route: a deny carries the reason as the message", async () => {
  const srv = await routeServer({ auto: { decision: "deny", reason: "not on main" } });
  try {
    const r = await post(
      srv.url,
      { session: S1, tool_name: "Bash", tool_input: { command: "git push" } },
      { [BROKER_TOKEN_HEADER]: "tok-123" },
    );
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "not on main" },
      },
    });
    const policy = await post(
      srv.url,
      { session: S1, tool_name: "Write", tool_input: { file_path: ".env", content: "" } },
      { [BROKER_TOKEN_HEADER]: "tok-123" },
    );
    const j = await policy.json();
    assert.equal(j.hookSpecificOutput.decision.behavior, "deny");
    assert.match(j.hookSpecificOutput.decision.message, /protected/);
  } finally {
    await srv.stop();
  }
});

test("route: a per-session token function binds the token to the session it names", async () => {
  const broker = createBroker({ timeoutMs: 20 });
  const handler = brokerRoute(broker, { token: (s) => (s === S1 ? "t-one" : null) });
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}/`;
  try {
    const body = (session) => ({ session, tool_name: "Bash", tool_input: { command: "ls" } });
    const other = await post(url, body(S2), { [BROKER_TOKEN_HEADER]: "t-one" });
    assert.equal(other.status, 403);
    const mine = await post(url, body(S1), { [BROKER_TOKEN_HEADER]: "t-one" });
    assert.equal(mine.status, 200);
    assert.equal((await mine.json()).hookSpecificOutput.decision.message, "timed out");
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

// ── the hook client ─────────────────────────────────────────────────────────────────────────

/** Spawn the hook script with a payload on stdin; resolves {code, stdout, stderr, ms}. */
function runScript(payload, env, args = []) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [HOOK, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload));
  });
}

const hookPayload = (toolInput = { command: "npm test" }) => ({
  session_id: "vendor-1",
  transcript_path: "/tmp/t.jsonl",
  cwd: "/w",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: toolInput,
});

test("hook: asks the broker over loopback and prints its decision", async () => {
  const srv = await routeServer({ auto: { decision: "allow_once" } });
  try {
    const toolInput = { command: "npm test", description: "Run the tests" };
    const out = await runScript(hookPayload(toolInput), {
      FORGE_WS_BROKER_URL: srv.url,
      FORGE_WS_TOKEN: "tok-123",
      FORGE_WS_SESSION: S1,
    });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout), {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: toolInput },
      },
    });
    const req = lastOf(srv.events, "permission.request");
    assert.equal(req.argsHash, canonicalArgsHash("Bash", toolInput));

    const before = srv.events.length;
    const garbage = await runScript("{not json", {
      FORGE_WS_BROKER_URL: srv.url,
      FORGE_WS_TOKEN: "tok-123",
      FORGE_WS_SESSION: S1,
    });
    assert.deepEqual([garbage.code, garbage.stdout], [0, ""]);
    assert.equal(srv.events.length, before, "a payload that is not JSON asks nobody");
  } finally {
    await srv.stop();
  }
});

test("hook: a non-loopback broker URL is refused without a request", async () => {
  const srv = await routeServer({ auto: { decision: "allow_once" } });
  let hits = 0;
  srv.server.prependListener("request", () => {
    hits++;
  });
  try {
    for (const url of [
      `http://localhost:${srv.port}/api/ws/hook/permission`,
      `https://127.0.0.1:${srv.port}/`,
      `http://user:pw@127.0.0.1:${srv.port}/`,
    ]) {
      const out = await runScript(hookPayload(), {
        FORGE_WS_BROKER_URL: url,
        FORGE_WS_TOKEN: "tok-123",
        FORGE_WS_SESSION: S1,
      });
      assert.equal(out.code, 0, url);
      assert.equal(out.stdout, "", url);
    }
    assert.equal(hits, 0);
  } finally {
    await srv.stop();
  }
});

test("hook: with the broker down it prints nothing and exits 0 quickly", async () => {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = /** @type {import("node:net").AddressInfo} */ (probe.address());
  await new Promise((r) => probe.close(r));
  const out = await runScript(hookPayload(), {
    FORGE_WS_BROKER_URL: `http://127.0.0.1:${port}/api/ws/hook/permission`,
    FORGE_WS_TOKEN: "tok-123",
    FORGE_WS_SESSION: S1,
  });
  assert.equal(out.code, 0);
  assert.equal(out.stdout, "");
  assert.ok(out.ms < 10_000, `took ${out.ms} ms`);
  const missing = await runScript(hookPayload(), { FORGE_WS_SESSION: S1 });
  assert.equal(missing.code, 0);
  assert.equal(missing.stdout, "");
});

/** A fake broker on 127.0.0.1:0 that answers with `reply(body)`, or never when it is null. */
async function fakeBroker(reply) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ headers: req.headers, body: JSON.parse(body) });
      const out = reply?.(JSON.parse(body));
      if (out === undefined) return; // never answer
      res.writeHead(out.status ?? 200, { "content-type": "application/json" });
      res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const stop = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(r);
    });
  return { url: `http://127.0.0.1:${port}/hook`, seen, stop };
}

const hookEnv = (url) => ({
  FORGE_WS_BROKER_URL: url,
  FORGE_WS_TOKEN: "tok-123",
  FORGE_WS_SESSION: S1,
});

test("hook: a broker slower than the wait limit gets no decision printed", async () => {
  const fake = await fakeBroker(null);
  try {
    const started = Date.now();
    const out = await runHook({
      stdin: JSON.stringify(hookPayload()),
      env: hookEnv(fake.url),
      waitMs: 150,
    });
    assert.equal(out, "");
    assert.ok(Date.now() - started < 5000);
    assert.equal(fake.seen.length, 1);
    assert.equal(fake.seen[0].headers[BROKER_TOKEN_HEADER], "tok-123");
    assert.equal(fake.seen[0].headers[BROKER_SESSION_HEADER], S1);
    assert.deepEqual(fake.seen[0].body, {
      session: S1,
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      cwd: "/w",
    });
  } finally {
    await fake.stop();
  }
});

test("hook: only the exact PermissionRequest shape is printed, and an allow may not rewrite input", async () => {
  const allow = (updatedInput) => ({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: { behavior: "allow", updatedInput },
    },
  });
  const cases = [
    [() => ({ body: allow({ command: "npm test" }) }), true],
    [
      () => ({
        body: {
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: { behavior: "deny", message: "no" },
          },
        },
      }),
      true,
    ],
    [() => ({ body: allow({ command: "rm -rf /" }) }), false],
    [() => ({ body: { ...allow({ command: "npm test" }), continue: false } }), false],
    [() => ({ body: { hookSpecificOutput: { hookEventName: "PreToolUse" } } }), false],
    [() => ({ body: "not json" }), false],
    [() => ({ status: 403, body: { error: "token" } }), false],
  ];
  for (const [reply, printed] of cases) {
    const fake = await fakeBroker(reply);
    try {
      const out = await runHook({
        stdin: JSON.stringify(hookPayload()),
        env: hookEnv(fake.url),
        waitMs: 5000,
      });
      if (printed) assert.deepEqual(JSON.parse(out), reply().body);
      else assert.equal(out, "", JSON.stringify(reply()));
    } finally {
      await fake.stop();
    }
  }
});

test("loopbackBrokerUrl: only http on 127.0.0.1 or [::1] with an explicit port", () => {
  for (const ok of [
    "http://127.0.0.1:4100/api/ws/hook/permission",
    "http://[::1]:4100/x",
    "http://127.0.0.1:1",
  ])
    assert.ok(loopbackBrokerUrl(ok), ok);
  for (const bad of [
    "",
    undefined,
    "http://127.0.0.1/x",
    "http://localhost:4100/x",
    "https://127.0.0.1:4100/x",
    "http://127.0.0.2:4100/x",
    "http://0.0.0.0:4100/x",
    "http://example.com:4100/x",
    "http://u:p@127.0.0.1:4100/x",
    "http://127.0.0.1.evil.test:4100/x",
    "file:///etc/passwd",
    "not a url",
  ])
    assert.equal(loopbackBrokerUrl(bad), null, String(bad));
});

test("writeHookSettings: a private 0600 file in a 0700 dir with absolute paths", () => {
  const base = mkdtempSync(join(tmpdir(), "ws-hook-"));
  try {
    const dir = join(base, "private", "s1");
    const path = writeHookSettings(dir, {
      nodePath: process.execPath,
      hookPath: HOOK,
      timeoutSec: hookTimeoutSeconds(120),
    });
    assert.equal(path, join(dir, HOOK_SETTINGS_FILE));
    assert.ok(isAbsolute(path));
    const json = JSON.parse(readFileSync(path, "utf8"));
    // onFailure "block" (Claude Code 2.1.295+): a hook that fails blocks the call (PreToolUse)
    // or denies the request (PermissionRequest) instead of letting it through. `--event` tells
    // the script its event even when stdin cannot be read.
    const hook = (event, timeout) => [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: process.execPath,
            args: [HOOK, `--event=${event}`],
            timeout,
            onFailure: "block",
          },
        ],
      },
    ];
    assert.deepEqual(json, {
      permissions: { disableBypassPermissionsMode: "disable" },
      hooks: {
        PreToolUse: hook("PreToolUse", HOOK_PRE_TIMEOUT_SECONDS),
        PermissionRequest: hook("PermissionRequest", 120 + 2 * HOOK_MARGIN_SECONDS),
      },
    });
    const extra = writeHookSettings(join(base, "extra"), {
      nodePath: process.execPath,
      hookPath: HOOK,
      timeoutSec: 30,
      protect: ["*.p12", "vault/**"],
    });
    const extraJson = JSON.parse(readFileSync(extra, "utf8"));
    for (const event of ["PreToolUse", "PermissionRequest"])
      assert.deepEqual(extraJson.hooks[event][0].hooks[0].args, [
        HOOK,
        `--event=${event}`,
        "--protect=*.p12",
        "--protect=vault/**",
      ]);
    assert.throws(() =>
      writeHookSettings(join(base, "bad"), {
        nodePath: process.execPath,
        hookPath: HOOK,
        timeoutSec: 30,
        protect: ["a/b"],
      }),
    );
    if (process.platform !== "win32") {
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      // A folder made elsewhere with group/other bits (umask 022 makes 0755) is made private,
      // and the file is 0600 whatever the umask.
      const shared = join(base, "shared");
      mkdirSync(shared, { mode: 0o755 });
      chmodSync(shared, 0o755);
      const old = process.umask(0o022);
      try {
        const p = writeHookSettings(shared, {
          nodePath: process.execPath,
          hookPath: HOOK,
          timeoutSec: 30,
        });
        assert.equal(statSync(shared).mode & 0o777, 0o700);
        assert.equal(statSync(p).mode & 0o777, 0o600);
        writeHookSettings(shared, { nodePath: process.execPath, hookPath: HOOK, timeoutSec: 31 });
        assert.equal(statSync(p).mode & 0o777, 0o600, "a rewrite stays 0600");
      } finally {
        process.umask(old);
      }
      // A symlink or a file where the folder should be is refused, never written through.
      const real = join(base, "real");
      mkdirSync(real, { mode: 0o700 });
      symlinkSync(real, join(base, "link"));
      writeFileSync(join(base, "file"), "");
      for (const where of [join(base, "link"), join(base, "file")])
        assert.throws(
          () =>
            writeHookSettings(where, {
              nodePath: process.execPath,
              hookPath: HOOK,
              timeoutSec: 30,
            }),
          /real directory/,
          where,
        );
      assert.equal(statSync(real).mode & 0o777, 0o700, "the symlink target was not touched");
    }
    // A second write replaces the file in place.
    writeHookSettings(dir, { nodePath: process.execPath, hookPath: HOOK, timeoutSec: 30 });
    assert.equal(
      JSON.parse(readFileSync(path, "utf8")).hooks.PermissionRequest[0].hooks[0].timeout,
      30,
    );
    assert.throws(() =>
      writeHookSettings(dir, { nodePath: "node", hookPath: HOOK, timeoutSec: 30 }),
    );
    assert.throws(() =>
      writeHookSettings(dir, { nodePath: process.execPath, hookPath: "hook.js", timeoutSec: 30 }),
    );
    assert.throws(() =>
      writeHookSettings(dir, { nodePath: process.execPath, hookPath: HOOK, timeoutSec: 0 }),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// ── review follow-up: bypasses, canonical parity, caps, route order, disconnects ─────────────

test("Bash deny-first sees through quotes, globs, substitutions and ~ (best effort)", async () => {
  const { broker, events } = recorder();
  for (const command of [
    "cat .e''nv",
    'cat .e""nv',
    "cat .e\\nv",
    "cat .en[v]",
    "cat .e*",
    "cat $(printf '.%s' env)",
    'cat "$(echo .e)nv"',
    "cat `printf .env`",
    "cat $'\\x2eenv'",
    "cat ~/.s*h/id_*",
    "cat ~/.ssh/id_ed25519",
    "cat .$X",
    "cp a {b,.env}",
    "cat ./id_*",
  ]) {
    const out = await broker.request(S1, { tool: "Bash", input: { command } });
    assert.deepEqual([out.decision, out.by], ["deny", "policy"], command);
  }
  for (const command of ["Get-Content .e`nv", "gc $env:USERPROFILE\\.ssh\\id_rsa"]) {
    const out = await broker.request(S1, { tool: "PowerShell", input: { command } });
    assert.deepEqual([out.decision, out.by], ["deny", "policy"], command);
  }
  assert.equal(kinds(events).includes("permission.request"), false);
  for (const command of [
    "ls *",
    "cat *.md",
    "rm -rf .cache/*",
    "echo $HOME",
    "git status",
    "grep -rn 'process\\.env' src",
    "rg 'import\\.meta\\.env'",
    "cat .github/workflows/ci.yml",
    "cat package.json/x",
  ])
    assert.equal(protectedCall("Bash", { command }, { cwd: ROOT }), null, command);
});

test("file-tool paths are resolved: symlinks, and Windows trailing dots and spaces", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-protect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, ".env"), "A=1\n");
  mkdirSync(join(dir, ".ssh"));
  let linked = true;
  try {
    symlinkSync(join(dir, ".env"), join(dir, "link.txt"));
    symlinkSync(join(dir, ".ssh"), join(dir, "keys"));
  } catch {
    linked = false; // Windows without symlink rights
  }
  const { broker } = recorder();
  if (linked) {
    for (const [tool, input, cwd] of [
      ["Read", { file_path: join(dir, "link.txt") }, undefined],
      ["Edit", { file_path: join(dir, "link.txt"), old_string: "a", new_string: "b" }, undefined],
      ["Write", { file_path: join(dir, "keys", "new_key.txt"), content: "x" }, undefined],
      ["Read", { file_path: "link.txt" }, dir],
      ["Bash", { command: "cat link.txt" }, dir],
    ]) {
      const out = await broker.request(S1, { tool, input, cwd });
      assert.deepEqual(
        [out.decision, out.by],
        ["deny", "policy"],
        `${tool} ${JSON.stringify(input)}`,
      );
    }
    assert.ok(protectedCall("Read", { file_path: "link.txt" }, { cwd: dir }));
  }
  for (const file_path of [
    "/w/.git /config",
    "/w/.env.",
    "/w/.env ",
    "C:\\w\\.ssh.\\config",
    "/w/id_rsa.",
  ]) {
    const out = await broker.request(S1, { tool: "Write", input: { file_path, content: "" } });
    assert.deepEqual([out.decision, out.by], ["deny", "policy"], file_path);
  }
});

// ── round 3: the canonical guard through src/guard_api.js ───────────────────────────────────

const CODE_MODE_READS_ENV = "const text = await $`cat .env`;";

test("src/guard_api.js is the one facade: exactly the guard's four decision functions", async () => {
  const api = await import("../src/guard_api.js");
  const guard = await import("../global/guards/protect-paths.mjs");
  assert.deepEqual(Object.keys(api).sort(), [
    "globMatchesSecret",
    "protectPathsDecision",
    "secretKind",
    "toolCallDecision",
  ]);
  for (const name of Object.keys(api)) assert.equal(api[name], guard[name], name);
});

test("toolCallDecision: the hook payload's verdict, Code Mode included, nothing for other tools", async () => {
  const { toolCallDecision } = await import("../src/guard_api.js");
  const edit = toolCallDecision({
    tool_name: "Edit",
    tool_input: { file_path: "/w/.env" },
    cwd: "/w",
  });
  assert.equal(edit.block, true);
  const repl = toolCallDecision({
    tool_name: "REPL",
    tool_input: { code: CODE_MODE_READS_ENV },
    cwd: "/w",
  });
  assert.equal(repl.block, true);
  assert.match(repl.reason, /^in a Code Mode script: /);
  const push = toolCallDecision({
    tool_name: "Bash",
    tool_input: { command: "git push --force origin main" },
    cwd: "/w",
  });
  assert.equal(push.block, true);
  assert.match(push.reason, /force-push/);
  assert.deepEqual(
    toolCallDecision({ tool_name: "mcp__fs__read", tool_input: { path: "/w/.env" }, cwd: "/w" }),
    { block: false },
  );
  assert.deepEqual(
    toolCallDecision({ tool_name: "Bash", tool_input: { command: "npm test" }, cwd: "/w" }),
    { block: false },
  );
});

test("deny-first is the canonical guard: destructive commands and Code Mode scripts are denied", async () => {
  const { broker, events } = recorder();
  for (const [tool, input, why] of [
    ["Bash", { command: "git push --force origin main" }, /force-push/],
    ["Bash", { command: "rm -rf ~" }, /destructive rm/],
    ["REPL", { code: CODE_MODE_READS_ENV }, /Code Mode script/],
  ]) {
    const out = await broker.request(S1, { tool, input });
    assert.deepEqual(
      [out.decision, out.by],
      ["deny", "policy"],
      `${tool} ${JSON.stringify(input)}`,
    );
    assert.match(out.reason, why);
  }
  assert.equal(kinds(events).includes("permission.request"), false);
  const hook = await runScript(preToolPayload("REPL", { code: CODE_MODE_READS_ENV }), {
    FORGE_WS_SESSION: S1,
  });
  assert.equal(hook.code, 0, hook.stderr);
  const j = JSON.parse(hook.stdout).hookSpecificOutput;
  assert.deepEqual([j.hookEventName, j.permissionDecision], ["PreToolUse", "deny"]);
  assert.match(j.permissionDecisionReason, /Code Mode script/);
});

test("an internal error in the deny-first check denies, on both hook events", async () => {
  const broken = ["a/b"]; // a pattern protectedPathRule cannot read: the check throws
  assert.throws(() => protectedCall("Read", { file_path: "/w/a.js" }, { extra: broken }));
  const pre = await runHook({
    stdin: JSON.stringify(preToolPayload("Read", { file_path: "/w/a.js" })),
    env: {},
    extra: broken,
  });
  const p = JSON.parse(pre).hookSpecificOutput;
  assert.deepEqual([p.hookEventName, p.permissionDecision], ["PreToolUse", "deny"]);
  assert.match(p.permissionDecisionReason, /check failed/);
  const perm = await runHook({
    stdin: JSON.stringify({ ...hookPayload({ file_path: "/w/a.js" }), tool_name: "Read" }),
    env: {},
    extra: broken,
  });
  const d = JSON.parse(perm).hookSpecificOutput.decision;
  assert.equal(d.behavior, "deny");
  assert.match(d.message, /check failed/);
});

test("classifyCall: path-qualified binaries classify like bare ones", () => {
  assert.equal(classifyCall("Bash", { command: "/bin/rm -rf x" }).risk, "delete");
  assert.equal(classifyCall("Bash", { command: "C:\\tools\\rm.exe -rf x" }).risk, "delete");
  assert.equal(classifyCall("Bash", { command: "cd a && /usr/bin/rmdir b" }).risk, "delete");
  assert.equal(
    classifyCall("Bash", { command: "/usr/bin/git push origin x" }).risk,
    "write-external",
  );
  assert.equal(classifyCall("Bash", { command: "/usr/local/bin/npm publish" }).category, "publish");
  const curl = classifyCall("Bash", { command: "/usr/bin/curl -X POST http://127.0.0.1:9/x" });
  assert.equal(curl.risk, "write-external");
  assert.equal(classifyCall("Bash", { command: "./node_modules/.bin/vitest run" }).risk, "execute");
  assert.equal(classifyCall("Bash", { command: "npm run format" }).risk, "execute");
});

test("open requests per session are capped at MAX_PENDING; past it, deny by policy", async () => {
  assert.ok(Number.isInteger(MAX_PENDING) && MAX_PENDING >= 1);
  const { broker, events } = recorder();
  const waits = [];
  for (let i = 0; i < MAX_PENDING; i++)
    waits.push(broker.request(S1, { tool: "Bash", input: { command: `echo ${i}` } }));
  await settle();
  assert.equal(broker.pending(S1).length, MAX_PENDING);
  const over = await broker.request(S1, { tool: "Bash", input: { command: "echo over" } });
  assert.deepEqual([over.decision, over.by], ["deny", "policy"]);
  assert.match(over.reason, /too many/);
  assert.equal(events.filter((e) => e.kind === "permission.request").length, MAX_PENDING);
  const other = broker.request(S2, { tool: "Bash", input: { command: "echo other" } });
  await settle();
  assert.equal(broker.pending(S2).length, 1, "another session has its own cap");
  broker.close(S1);
  broker.close(S2);
  await Promise.all([...waits, other]);
});

test("the broker's default wait comes from FORGE_WS_APPROVAL_SECONDS", () => {
  assert.equal(createBroker({ env: { FORGE_WS_APPROVAL_SECONDS: "7" } }).timeoutMs, 7000);
  assert.equal(createBroker({ env: { FORGE_WS_APPROVAL_SECONDS: "1" } }).timeoutMs, 5000);
  assert.equal(createBroker({ env: {} }).timeoutMs, 120_000);
});

test("an aborted wait resolves the request as a timeout and is never remembered", async () => {
  const { broker, events } = recorder();
  const ac = new AbortController();
  const input = { command: "npm test" };
  const p = broker.request(S1, { tool: "Bash", input }, { signal: ac.signal });
  await settle();
  const shown = lastOf(events, "permission.request");
  ac.abort();
  const out = await p;
  assert.deepEqual([out.decision, out.by], ["deny", "timeout"]);
  assert.match(out.reason, /stopped waiting/);
  const late = broker.answer(S1, shown.requestId, {
    decision: "allow_session",
    argsHash: shown.argsHash,
  });
  assert.equal(late.ok, false);
  const gone = new AbortController();
  gone.abort();
  const early = await broker.request(S1, { tool: "Bash", input }, { signal: gone.signal });
  assert.deepEqual([early.decision, early.by], ["deny", "timeout"]);
  assert.equal(events.filter((e) => e.kind === "permission.request").length, 1);
});

test("route: the token is checked before the body, and an unknown session reads like a wrong token", async () => {
  const srv = await routeServer({ maxBytes: 1024, token: (s) => (s === S1 ? "tok-123" : null) });
  try {
    const body = { session: S1, tool_name: "Bash", tool_input: { command: "x".repeat(4096) } };
    const wrongBig = await post(srv.url, body, { [BROKER_TOKEN_HEADER]: "nope" });
    assert.equal(wrongBig.status, 403, "refused before the over-size body is read");
    const wrongText = (await wrongBig.json()).error;
    const unknown = await post(
      srv.url,
      { ...body, session: S2 },
      { [BROKER_TOKEN_HEADER]: "tok-123" },
    );
    assert.equal(unknown.status, 403);
    assert.equal((await unknown.json()).error, wrongText);
    const noSession = await post(srv.url, "{}", { [BROKER_TOKEN_HEADER]: "tok-123" });
    assert.equal(noSession.status, 401);
    const mismatch = await post(
      srv.url,
      { session: S2, tool_name: "Bash", tool_input: {} },
      { [BROKER_TOKEN_HEADER]: "tok-123", [BROKER_SESSION_HEADER]: S1 },
    );
    assert.equal(mismatch.status, 400);
    const big = await post(srv.url, body, { [BROKER_TOKEN_HEADER]: "tok-123" });
    assert.equal(big.status, 413);
    assert.equal(srv.events.length, 0);
  } finally {
    await srv.stop();
  }
});

test("route: an optional tool_use_id becomes toolCallId; without one none is set", async () => {
  const srv = await routeServer({ auto: { decision: "deny" } });
  try {
    const auth = { [BROKER_TOKEN_HEADER]: "tok-123" };
    const call = { session: S1, tool_name: "Bash", tool_input: { command: "ls" } };
    await post(srv.url, { ...call, tool_use_id: "toolu_01" }, auth);
    assert.equal(lastOf(srv.events, "permission.request").toolCallId, "toolu_01");
    await post(srv.url, { ...call, tool_input: { command: "ls -la" } }, auth);
    assert.equal("toolCallId" in lastOf(srv.events, "permission.request"), false);
    assert.equal((await post(srv.url, { ...call, tool_use_id: 7 }, auth)).status, 400);
    assert.equal((await post(srv.url, { ...call, cwd: "relative" }, auth)).status, 400);
  } finally {
    await srv.stop();
  }
});

test("route: a client that gives up resolves its request as a timeout, never a session allow", async () => {
  const srv = await routeServer({});
  try {
    const body = JSON.stringify({
      session: S1,
      tool_name: "Bash",
      tool_input: { command: "npm test" },
    });
    const req = httpRequest(srv.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        [BROKER_TOKEN_HEADER]: "tok-123",
        [BROKER_SESSION_HEADER]: S1,
      },
    });
    req.on("error", () => undefined);
    req.end(body);
    await until(() => lastOf(srv.events, "permission.request"));
    const shown = lastOf(srv.events, "permission.request");
    req.destroy();
    await until(() => lastOf(srv.events, "permission.resolved"));
    const res = lastOf(srv.events, "permission.resolved");
    assert.equal(res.requestId, shown.requestId);
    assert.deepEqual([res.decision, res.by], ["deny", "timeout"]);
    assert.match(res.reason, /stopped waiting/);
    const late = srv.broker.answer(S1, shown.requestId, {
      decision: "allow_session",
      argsHash: shown.argsHash,
    });
    assert.equal(late.ok, false);
    const again = srv.broker.request(S1, { tool: "Bash", input: { command: "npm test" } });
    await settle();
    assert.notEqual(lastOf(srv.events, "permission.request").requestId, shown.requestId);
    srv.broker.close(S1);
    await again;
  } finally {
    await srv.stop();
  }
});

const preToolPayload = (tool, input, cwd = "/w") => ({
  session_id: "vendor-1",
  transcript_path: "/tmp/t.jsonl",
  cwd,
  permission_mode: "acceptEdits",
  hook_event_name: "PreToolUse",
  tool_name: tool,
  tool_input: input,
  tool_use_id: "toolu_9",
});

test("hook PreToolUse: a protected path is denied locally and noted to the broker; nothing else prints", async () => {
  const srv = await routeServer({});
  try {
    const env = hookEnv(srv.url);
    const out = await runScript(preToolPayload("Read", { file_path: "/w/.env" }), env);
    assert.equal(out.code, 0, out.stderr);
    const j = JSON.parse(out.stdout);
    assert.deepEqual(Object.keys(j), ["hookSpecificOutput"]);
    assert.deepEqual(Object.keys(j.hookSpecificOutput).sort(), [
      "hookEventName",
      "permissionDecision",
      "permissionDecisionReason",
    ]);
    assert.equal(j.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(j.hookSpecificOutput.permissionDecision, "deny");
    assert.match(j.hookSpecificOutput.permissionDecisionReason, /protected/);
    await until(() => lastOf(srv.events, "permission.resolved"));
    const note = lastOf(srv.events, "permission.resolved");
    assert.deepEqual([note.decision, note.by], ["deny", "policy"]);
    assert.equal(kinds(srv.events).includes("permission.request"), false);

    const n = srv.events.length;
    for (const [tool, input] of [
      ["Read", { file_path: "/w/src/a.js" }],
      ["Bash", { command: "npm test" }],
      ["Grep", { pattern: "x", path: "/w" }],
    ]) {
      const ok = await runScript(preToolPayload(tool, input), env);
      assert.deepEqual([ok.code, ok.stdout], [0, ""], `${tool}: PreToolUse never prints an allow`);
    }
    assert.equal(srv.events.length, n, "a call that is not protected tells the broker nothing");
  } finally {
    await srv.stop();
  }
});

test("hook PreToolUse: the verdict is local, so it holds with no broker", async () => {
  const out = await runScript(preToolPayload("Bash", { command: "cat $(printf '.%s' env)" }), {
    FORGE_WS_SESSION: S1,
  });
  assert.equal(out.code, 0);
  assert.equal(JSON.parse(out.stdout).hookSpecificOutput.permissionDecision, "deny");
  const extra = await runHook({
    stdin: JSON.stringify(preToolPayload("Read", { file_path: "/w/a.p12" })),
    env: {},
    extra: ["*.p12"],
  });
  assert.equal(JSON.parse(extra).hookSpecificOutput.permissionDecision, "deny");
  const plain = await runHook({
    stdin: JSON.stringify(preToolPayload("Read", { file_path: "/w/a.p12" })),
    env: {},
  });
  assert.equal(plain, "");
});

test("hook PermissionRequest: a protected path is denied locally, the broker only gets a note", async () => {
  const fake = await fakeBroker((b) =>
    b.policy_deny
      ? { body: { ok: true } }
      : {
          body: {
            hookSpecificOutput: {
              hookEventName: "PermissionRequest",
              decision: { behavior: "allow", updatedInput: b.tool_input },
            },
          },
        },
  );
  try {
    const payload = { ...hookPayload({ file_path: "/w/.env", content: "" }), tool_name: "Write" };
    const out = await runHook({
      stdin: JSON.stringify(payload),
      env: hookEnv(fake.url),
      waitMs: 2000,
    });
    const d = JSON.parse(out).hookSpecificOutput.decision;
    assert.equal(d.behavior, "deny");
    assert.match(d.message, /protected/);
    assert.equal(fake.seen.length, 1);
    assert.match(fake.seen[0].body.policy_deny, /protected/);

    const withId = { ...hookPayload(), tool_use_id: "toolu_5" };
    await runHook({ stdin: JSON.stringify(withId), env: hookEnv(fake.url), waitMs: 2000 });
    assert.equal(fake.seen.at(-1).body.tool_use_id, "toolu_5");
  } finally {
    await fake.stop();
  }
});

test("route: a policy-deny note records a deny by policy and asks nobody", async () => {
  const srv = await routeServer({});
  try {
    const r = await post(
      srv.url,
      {
        session: S1,
        tool_name: "Read",
        tool_input: { file_path: "/w/.env" },
        policy_deny: "protected path (env file): /w/.env",
      },
      { [BROKER_TOKEN_HEADER]: "tok-123" },
    );
    assert.equal(r.status, 200);
    assert.deepEqual(kinds(srv.events), ["permission.resolved"]);
    assert.deepEqual([srv.events[0].decision, srv.events[0].by], ["deny", "policy"]);
    assert.match(srv.events[0].reason, /env file/);
  } finally {
    await srv.stop();
  }
});

// ── round 4: review fixes ───────────────────────────────────────────────────────────────────

test("PowerShell globs that can select a secret are denied (the guard's own glob matcher)", async () => {
  for (const command of ["gc .e*", "gc .?nv", "Get-Content ~/.s*h/id_*"])
    assert.ok(protectedCall("PowerShell", { command }), command);
  assert.equal(protectedCall("PowerShell", { command: "gc *.md" }), null);
  const { broker } = recorder();
  const out = await broker.request(S1, { tool: "PowerShell", input: { command: "gc .?nv" } });
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
});

/** A test-only check module (createBroker's checkModuleUrl) whose protectedCall keeps its
 *  worker busy for `ms` and then allows: it stands in for any check that runs long. */
const busyCheckModule = (ms) =>
  `data:text/javascript,${encodeURIComponent(
    `export function protectedCall() { const end = Date.now() + ${ms}; while (Date.now() < end); return null; }`,
  )}`;

test("the check module is the real deny-first check unless a test names another", async () => {
  const { broker } = recorder();
  const out = await broker.request(S1, { tool: "Read", input: { file_path: "/w/.env" } });
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
  assert.match(out.reason, /protect-paths/, "denied by the real guard through the worker");
  // Only a file: or data: URL given in code names another module.
  for (const bad of ["http://127.0.0.1:9/check.js", "https://example.test/c.js", "node:fs", "x"])
    assert.throws(() => createBroker({ checkModuleUrl: bad }), /checkModuleUrl/, bad);
});

test("the broker checks in a worker with a budget: a slow check is denied, the loop stays free", async () => {
  const { CHECK_BUDGET_MS } = await import("../src/workspace/broker.js");
  assert.equal(CHECK_BUDGET_MS, 2000);
  const command = "ls";
  const { broker, events } = recorder({
    timeoutMs: 3000,
    checkModuleUrl: busyCheckModule(5000),
  });
  let worst = 0;
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 20);
  const started = performance.now();
  let out;
  try {
    out = await broker.request(S1, { tool: "Bash", input: { command } });
  } finally {
    clearInterval(tick);
  }
  const took = performance.now() - started;
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
  assert.match(out.reason, /longer than/);
  assert.ok(took < CHECK_BUDGET_MS + 3000, `denied after ${took.toFixed(0)} ms`);
  assert.ok(worst < 1000, `the event loop stalled for ${worst.toFixed(0)} ms`);
  assert.equal(kinds(events).includes("permission.request"), false);
});

test("an input too large to check is denied without parsing, in the hook and in the broker", async () => {
  const { CHECK_INPUT_MAX_BYTES } = await import("../src/workspace/permission_hook.js");
  assert.equal(CHECK_INPUT_MAX_BYTES, 64 * 1024);
  const command = `echo ${"a".repeat(65 * 1024)}`;
  for (const event of ["PreToolUse", "PermissionRequest"]) {
    const started = performance.now();
    const stdin = JSON.stringify({
      ...preToolPayload("Bash", { command }),
      hook_event_name: event,
    });
    const out = await runHook({ stdin, env: {}, event });
    assert.ok(performance.now() - started < 1000, event);
    const j = JSON.parse(out).hookSpecificOutput;
    const why = event === "PreToolUse" ? j.permissionDecisionReason : j.decision.message;
    assert.equal(event === "PreToolUse" ? j.permissionDecision : j.decision.behavior, "deny");
    assert.match(why, /script file/);
  }
  const { broker } = recorder();
  const out = await broker.request(S1, { tool: "Bash", input: { command } });
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
  assert.match(out.reason, /script file/);
  // File content is never parsed by the check, so a large Write to an ordinary path is not
  // capped (refusing it would only stop large files from being written).
  const big = { file_path: "/w/big.txt", content: "x".repeat(65 * 1024) };
  const write = await runHook({
    stdin: JSON.stringify(preToolPayload("Write", big)),
    env: {},
    event: "PreToolUse",
  });
  assert.equal(write, "");
});

test("the hook fails closed on any payload it cannot read, in its own event's format", async () => {
  const bad = [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ tool_input: {} }),
    JSON.stringify({ tool_name: 5, tool_input: {} }),
    JSON.stringify({ tool_name: "Read", tool_input: "x" }),
    JSON.stringify({ tool_name: "Read", tool_input: {}, hook_event_name: "PostToolUse" }),
  ];
  for (const event of ["PreToolUse", "PermissionRequest"]) {
    const other = event === "PreToolUse" ? "PermissionRequest" : "PreToolUse";
    const mismatched = JSON.stringify({
      tool_name: "Read",
      tool_input: { file_path: "/w/a.js" },
      hook_event_name: other,
    });
    for (const stdin of [...bad, mismatched]) {
      const out = await runHook({ stdin, env: {}, event });
      assert.ok(out, `${event}: nothing printed for ${stdin}`);
      const j = JSON.parse(out).hookSpecificOutput;
      assert.equal(j.hookEventName, event, stdin);
      assert.equal(
        event === "PreToolUse" ? j.permissionDecision : j.decision.behavior,
        "deny",
        `${event} ${stdin}`,
      );
    }
  }
  // As Claude Code runs it: --event from the settings file, garbage on stdin.
  for (const event of ["PreToolUse", "PermissionRequest"]) {
    const out = await runScript("{not json", {}, [`--event=${event}`]);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(JSON.parse(out.stdout).hookSpecificOutput.hookEventName, event);
  }
});

test("every path field is checked on its own: a second field cannot hide a secret", async () => {
  assert.ok(protectedCall("Read", { file_path: "a.txt", path: ".env" }, { cwd: "/w" }));
  assert.ok(protectedCall("Read", { file_path: "/w/a.txt", notebook_path: "/w/.env" }));
  const { broker } = recorder();
  const out = await broker.request(S1, {
    tool: "Read",
    input: { file_path: "a.txt", path: ".env" },
    cwd: "/w",
  });
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
});

test("Bash words are read as Windows reads them: trailing dots and spaces dropped", async () => {
  for (const command of ['cat ".env."', 'cat ".env "', "cat .env.", "type .env."])
    assert.ok(protectedCall("Bash", { command }, { cwd: "/w" }), command);
  for (const command of ["echo done.", 'git commit -m "fix the parser."'])
    assert.equal(protectedCall("Bash", { command }, { cwd: "/w" }), null, command);
  const { broker } = recorder();
  const out = await broker.request(S1, { tool: "Bash", input: { command: "type .env." } });
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
});

// ── round 5: close during the check, bursts ─────────────────────────────────────────────────

test("a session closed while its request is being checked resolves 'session closed' at once", async () => {
  const b = createBroker({ timeoutMs: 5000 });
  brokers.push(b);
  const started = performance.now();
  const p = b.request("s1", { tool: "Bash", input: { command: "ls" }, cwd: "/tmp" });
  b.close("s1");
  const out = await p;
  assert.deepEqual(out, { decision: "deny", reason: "session closed", by: "policy" });
  assert.ok(performance.now() - started < 3000, "not after the full timeout");
  assert.deepEqual(b.pending("s1"), []);
  // The session can be used again after a close (a resumed run).
  const again = b.request("s1", { tool: "Bash", input: { command: "ls" } });
  await until(() => b.pending("s1").length === 1);
  b.close("s1");
  assert.equal((await again).reason, "session closed");
});

test("a burst of checks waits in a bounded queue instead of being denied", async () => {
  const { CHECK_QUEUE_MAX, CHECK_QUEUE_WAIT_MS } = await import("../src/workspace/broker.js");
  assert.equal(CHECK_QUEUE_MAX, 64);
  assert.equal(CHECK_QUEUE_WAIT_MS, 10_000);
  // 20 benign requests at once, spread over sessions (each holds at most MAX_PENDING open).
  const { broker, events } = recorder();
  const sessions = Array.from({ length: 4 }, (_, i) => `burst-${i}`);
  const waits = [];
  for (let i = 0; i < 20; i++)
    waits.push(broker.request(sessions[i % 4], { tool: "Bash", input: { command: `ls ${i}` } }));
  await settle();
  assert.equal(events.filter((e) => e.kind === "permission.request").length, 20);
  assert.equal(events.filter((e) => e.kind === "permission.resolved").length, 0, "no deny");
  for (const s of sessions) broker.close(s);
  await Promise.all(waits);

  // MAX_PENDING checks held busy and CHECK_QUEUE_MAX waiting: the next one is denied.
  const held = recorder({ timeoutMs: 3000, checkModuleUrl: busyCheckModule(5000) });
  const holding = [];
  for (let i = 0; i < MAX_PENDING; i++)
    holding.push(held.broker.request(`hold-${i}`, { tool: "Bash", input: { command: "ls" } }));
  const full = recorder();
  const many = [];
  for (let i = 0; i < CHECK_QUEUE_MAX; i++)
    many.push(full.broker.request(`q-${i}`, { tool: "Bash", input: { command: "ls" } }));
  const over = await full.broker.request("q-over", { tool: "Bash", input: { command: "ls" } });
  assert.deepEqual([over.decision, over.by], ["deny", "policy"]);
  assert.match(over.reason, /queue is full/);
  // The held checks end at their budget; every queued check then runs.
  for (const result of await Promise.all(holding)) assert.match(result.reason, /longer than/);
  await settle();
  const shown = full.events.filter((e) => e.kind === "permission.request").length;
  assert.equal(shown, CHECK_QUEUE_MAX, "every queued check ran");
  for (let i = 0; i < CHECK_QUEUE_MAX; i++) full.broker.close(`q-${i}`);
  await Promise.all(many);
});

test("a check that waits in the queue past its wait limit is denied; the held checks still finish", async () => {
  // Hold every worker for its full CHECK_BUDGET_MS with the busy test module.
  const held = recorder({ timeoutMs: 3000, checkModuleUrl: busyCheckModule(5000) });
  const holding = [];
  for (let i = 0; i < MAX_PENDING; i++)
    holding.push(held.broker.request(`hold-${i}`, { tool: "Bash", input: { command: "ls" } }));
  // One more, with a short queue wait: no worker frees up in time.
  const queued = createBroker({ timeoutMs: 3000, checkQueueWaitMs: 200 });
  brokers.push(queued);
  const started = performance.now();
  const out = await queued.request(S1, { tool: "Bash", input: { command: "ls" } });
  const waited = performance.now() - started;
  assert.deepEqual([out.decision, out.by], ["deny", "policy"]);
  assert.match(out.reason, /no check worker was free within 200 ms/);
  assert.ok(waited < 1500, `denied after ${waited.toFixed(0)} ms, before any held check ended`);
  for (const result of await Promise.all(holding)) {
    assert.deepEqual([result.decision, result.by], ["deny", "policy"]);
    assert.match(result.reason, /longer than/);
  }
});

// ── helpers ─────────────────────────────────────────────────────────────────────────────────

/** A draft as the store would keep it, so status.js can read it. */
let seq = 0;
function stored(draft) {
  seq += 1;
  return { ...draft, session: S1, seq, at: new Date(T0 + seq).toISOString() };
}
function sessionStarted() {
  return {
    v: 1,
    kind: "session.started",
    agent: "claude-code",
    mode: "plan",
    cwd: "/w",
    loginMode: "subscription",
  };
}
