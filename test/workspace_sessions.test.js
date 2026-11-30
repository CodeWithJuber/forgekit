// The workspace sessions (FR-006, FR-008, FR-010): create, prompt, answer, cancel, close, budgets
// and the running cap, first with an injected fake `start` (unit), then end to end with a FAKE
// `claude` on a temporary PATH. The fake reads stream-json on stdin, prints a tool_use, calls
// the PermissionRequest hook command from the `--settings` file with the payload Claude Code
// sends, and prints the tool result and a `result` once the hook answers. The real CLI is never
// run. Directives in a prompt steer the fake: "[tool]" asks for a Bash call, "[silent]" never
// answers, "[write:<name>]" writes a file into its working directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  BROKER_SESSION_HEADER,
  BROKER_TOKEN_HEADER,
  brokerRoute,
} from "../src/workspace/broker.js";
import { canonicalArgsHash } from "../src/workspace/events.js";
import { hookTimeoutSeconds, runHook } from "../src/workspace/permission_hook.js";
import {
  createWorkspace,
  MAX_RUNNING,
  PROMPT_MAX,
  SHUTDOWN_KILL_MARGIN_MS,
  WorkspaceError,
} from "../src/workspace/sessions.js";
import { statusOf } from "../src/workspace/status.js";
import {
  appendEvent,
  createSession,
  getSession,
  listSessions,
  readEvents,
  sessionsDir,
} from "../src/workspace/store.js";
import { branchName, worktreePath } from "../src/workspace/worktrees.js";

// A private home for this file, outside every project root the tests create.
process.env.FORGE_HOME = realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-sessions-home-")));
// CI services export CI=true, which refuses the stream row's subscription mode whatever env a
// caller passes (FR-028, pinned in test/drivers_launch.test.js). These sessions run a fake CLI
// in subscription mode, as on a developer's machine, so this file's process starts without it.
delete process.env.CI;
const POSIX = process.platform !== "win32";
const posixOnly = { skip: !POSIX && "the fake claude is a shell script" };

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A temp git repo with one commit and a local identity. */
function repo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-sessions-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  writeFileSync(join(root, "README.md"), "hello\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}

async function waitFor(fn, what = "a condition", timeout = 15000) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await delay(15);
  }
}

const events = (root, id) => readEvents(root, id).events;
const kinds = (root, id) => events(root, id).map((e) => e.kind);
const ended = (root, id) => events(root, id).find((e) => e.kind === "session.ended");
const isStatus = (status) => (e) => e instanceof WorkspaceError && e.status === status;

const AGENTS = [
  {
    id: "claude",
    label: "Claude Code",
    available: true,
    binary: "/opt/fake/claude",
    version: "2.1.300",
    loginMode: "subscription",
    keyVar: null,
  },
  {
    id: "other",
    label: "Other",
    available: false,
    binary: null,
    version: null,
    loginMode: "subscription",
    keyVar: null,
    reason: "not found on PATH",
  },
];

/** A run the test drives: push drafts, end it; records send/end/cancel. */
function fakeRun() {
  const items = [];
  const waiting = [];
  let closed = false;
  let resolveDone = (_v) => {};
  const done = new Promise((r) => {
    resolveDone = r;
  });
  const run = {
    sent: [],
    endCalls: 0,
    cancelCalls: 0,
    endFinishes: true,
    push(d) {
      if (closed) return;
      const w = waiting.shift();
      if (w) w({ value: d, done: false });
      else items.push(d);
    },
    finish(reason = "completed", exitCode = 0) {
      if (closed) return;
      run.push({ v: 1, kind: "session.ended", reason, exitCode, vendorSession: null });
      closed = true;
      for (const w of waiting.splice(0)) w({ value: undefined, done: true });
      resolveDone({ exitCode, signal: null });
    },
    events: {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (items.length) return Promise.resolve({ value: items.shift(), done: false });
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise((r) => waiting.push(r));
          },
        };
      },
    },
    send(text, opts) {
      if (closed) throw new Error("The session has ended");
      run.sent.push([text, opts]);
    },
    end() {
      run.endCalls++;
      if (run.endFinishes) setImmediate(() => run.finish("completed", 0));
      return done;
    },
    cancel() {
      run.cancelCalls++;
      setImmediate(() => run.finish("cancelled", null));
      return done;
    },
    done,
  };
  return run;
}

/** A workspace on a fake `start`; `calls` holds every start's options and its run. */
function unitWorkspace(t, opts = {}) {
  const root = opts.root ?? repo(t);
  const calls = [];
  let detections = 0;
  const ws = createWorkspace({
    root,
    env: { PATH: "/usr/bin", KEEP_ME: "kept", FORGE_WS_APPROVAL_SECONDS: "30" },
    port: 4100,
    start: (o) => {
      const run = fakeRun();
      calls.push({ opts: o, run });
      opts.onStart?.(o, run);
      return run;
    },
    detect: async () => {
      detections++;
      return AGENTS;
    },
    ...opts.ws,
  });
  t.after(() => ws.shutdown());
  return { root, ws, calls, detections: () => detections };
}

const startedDraft = () => ({
  v: 1,
  kind: "session.started",
  agent: "claude",
  model: "sonnet",
  mode: "ask",
  cwd: "/w",
  loginMode: "subscription",
});
const usageDraft = (costUsd) => ({ v: 1, kind: "usage", inputTokens: 1, costUsd });
const ask = { agent: "claude", mode: "ask", prompt: "Summarize the repository" };

// --- unit: validation, wiring, the pump ------------------------------------------------------

test("create: bad input is refused with 400 before anything is made", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const bad = [
    null,
    "text",
    { ...ask, extra: 1 },
    { ...ask, agent: undefined },
    { ...ask, agent: "nope" },
    { ...ask, agent: "other" },
    { ...ask, mode: "yolo" },
    { ...ask, mode: undefined },
    { ...ask, mode: "accept-edits" },
    { ...ask, mode: "accept-edits", worktree: false },
    { ...ask, prompt: "" },
    { ...ask, prompt: "   " },
    { ...ask, prompt: 5 },
    { ...ask, prompt: "x".repeat(PROMPT_MAX + 1) },
    { ...ask, prompt: "--dangerously-skip-permissions" },
    { ...ask, model: 42 },
    { ...ask, model: "--bad" },
    { ...ask, model: "a b" },
    { ...ask, worktree: "yes" },
    { ...ask, base: "main" },
    { ...ask, worktree: true, base: "no-such-branch" },
    { ...ask, budget: 5 },
    { ...ask, budget: { turns: 0 } },
    { ...ask, budget: { turns: 1.5 } },
    { ...ask, budget: { usd: -1 } },
    { ...ask, budget: { minutes: "5" } },
    { ...ask, budget: { minutes: 1e9 } },
    { ...ask, budget: { seconds: 5 } },
  ];
  for (const input of bad)
    await assert.rejects(
      ws.create(/** @type {any} */ (input)),
      isStatus(400),
      JSON.stringify(input),
    );
  assert.equal(calls.length, 0, "nothing was started");
  assert.deepEqual(listSessions(root), [], "no session was made");
  assert.equal(existsSync(join(root, ".forge")), false, "no worktree was made");
});

test("create: the prompt is recorded before the agent starts; the child gets the hook wiring", async (t) => {
  let seenAtStart = null;
  const { root, ws, calls } = unitWorkspace(t, {
    onStart: (o) => {
      seenAtStart = events(root, o.env.FORGE_WS_SESSION).map((e) => [e.kind, e.role, e.text]);
    },
  });
  const id = await ws.create({ ...ask, model: "sonnet", budget: { turns: 5 } });
  assert.deepEqual(seenAtStart, [["message", "user", "Summarize the repository"]]);
  const [{ opts }] = calls;
  assert.equal(opts.cwd, root, "an ask session runs in place");
  assert.equal(opts.projectRoot, root);
  assert.equal(opts.prompt, "Summarize the repository");
  assert.equal(opts.mode, "ask");
  assert.equal(opts.model, "sonnet");
  assert.equal(opts.loginMode, "subscription");

  // The caller's environment is kept whole; the hook variables are added.
  assert.equal(opts.env.KEEP_ME, "kept");
  assert.equal(opts.env.PATH, "/usr/bin");
  assert.equal(opts.env.FORGE_WS_BROKER_URL, "http://127.0.0.1:4100/api/ws/hook/permission");
  assert.match(opts.env.FORGE_WS_TOKEN, /^[0-9a-f]{64}$/);
  assert.equal(opts.env.FORGE_WS_SESSION, id);
  assert.equal(opts.env.FORGE_WS_APPROVAL_SECONDS, "30");
  assert.equal(ws.hookToken(id), opts.env.FORGE_WS_TOKEN);
  assert.equal(ws.hookToken("0b6c8f2e-1111-4a2b-8c3d-00000000ffff"), null);

  // The settings file: private, outside the checkout, one PermissionRequest hook.
  const { settingsPath } = opts;
  assert.ok(relative(root, settingsPath).startsWith(".."), "outside the project");
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  const hook = settings.hooks.PermissionRequest[0].hooks[0];
  assert.equal(hook.timeout, hookTimeoutSeconds(30));
  if (POSIX) {
    assert.equal(statSync(settingsPath).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(settingsPath)).mode & 0o777, 0o700);
    assert.equal(statSync(dirname(dirname(settingsPath))).mode & 0o777, 0o700);
  }

  // The token lives in memory only: never in meta, the log or the settings file.
  const token = opts.env.FORGE_WS_TOKEN;
  const dir = join(sessionsDir(root), id);
  for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f), "utf8").includes(token));
  assert.ok(!readFileSync(settingsPath, "utf8").includes(token));

  const meta = getSession(root, id);
  assert.equal(meta.agent, "claude");
  assert.equal(meta.mode, "ask");
  assert.equal(meta.model, "sonnet");
  assert.equal(meta.worktree, false);
  assert.deepEqual(meta.budget, { turns: 5 });
});

test("the private hooks folder: a wider one is tightened to 0700, a symlink is refused", {
  skip: !POSIX && "POSIX modes",
}, async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  await ws.create(ask); // makes the workspace's state folder
  const hooks = dirname(dirname(calls[0].opts.settingsPath));
  assert.equal(hooks, join(dirname(sessionsDir(root)), "hooks"));
  chmodSync(hooks, 0o755); // as a 022 umask, or an older version, would leave it
  await ws.create(ask);
  assert.equal(statSync(hooks).mode & 0o777, 0o700);

  rmSync(hooks, { recursive: true, force: true });
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-elsewhere-")));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  symlinkSync(elsewhere, hooks);
  await assert.rejects(ws.create(ask), (e) => isStatus(500)(e) && /symlink/.test(e.message));
  assert.deepEqual(readdirSync(elsewhere), [], "nothing was written through the link");
});

test("driver drafts are stored in order; list and get show status and summary", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const { run } = calls[0];
  run.push(startedDraft());
  run.push({ v: 1, kind: "message.delta", role: "assistant", text: "Hel" });
  run.push({ v: 1, kind: "message", role: "assistant", text: "Hello" });
  run.push(usageDraft(0.25));
  await waitFor(() => kinds(root, id).includes("usage"), "usage");
  assert.deepEqual(kinds(root, id), [
    "message",
    "session.started",
    "message.delta",
    "message",
    "usage",
  ]);
  const seqs = events(root, id).map((e) => e.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5]);

  const [card] = ws.list();
  assert.equal(card.id, id);
  assert.equal(card.agent, "claude");
  assert.equal(card.mode, "ask");
  assert.equal(card.status.status, "working");
  assert.equal(card.summary.costUsd, 0.25);
  assert.equal(card.live, true);
  assert.equal(ws.get(id).status.status, "working");
  assert.deepEqual(ws.get(id).pending, []);
  assert.equal(ws.get("0b6c8f2e-1111-4a2b-8c3d-00000000ffff"), null);
  assert.equal(ws.get("../x"), null);

  // A completed run is done only after a verify PASS.
  run.finish("completed");
  await waitFor(() => ended(root, id), "the end");
  await waitFor(() => !ws.get(id).live, "the run to stop");
  assert.equal(ws.get(id).status.status, "finished_unverified");
  appendEvent(root, id, { v: 1, kind: "verify", verdict: "INCOMPLETE", summary: "no tests ran" });
  assert.equal(ws.get(id).status.status, "finished_unverified");
  appendEvent(root, id, { v: 1, kind: "verify", verdict: "PASS", summary: "all green" });
  assert.equal(ws.get(id).status.status, "done");
  assert.equal(ws.hookToken(id), null, "an ended run has no hook to serve");
  assert.throws(() => ws.prompt(id, "more"), isStatus(409));
});

test("prompt records the user message then sends it; cancel stops the run", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const { run } = calls[0];
  ws.prompt(id, "Now the tests", { when: "next" });
  ws.prompt(id, "Stop and look here", { when: "now" });
  ws.prompt(id, "plain");
  assert.deepEqual(run.sent, [
    ["Now the tests", { when: "next" }],
    ["Stop and look here", { when: "now" }],
    ["plain", {}],
  ]);
  const users = events(root, id).filter((e) => e.kind === "message" && e.role === "user");
  assert.deepEqual(
    users.map((e) => e.text),
    ["Summarize the repository", "Now the tests", "Stop and look here", "plain"],
  );
  assert.throws(() => ws.prompt(id, ""), isStatus(400));
  assert.throws(() => ws.prompt(id, "x".repeat(PROMPT_MAX + 1)), isStatus(400));
  assert.throws(() => ws.prompt(id, "ok", /** @type {any} */ ({ when: "later" })), isStatus(400));
  assert.throws(() => ws.prompt("0b6c8f2e-1111-4a2b-8c3d-00000000ffff", "x"), isStatus(404));
  assert.throws(() => ws.prompt("not-an-id", "x"), isStatus(404));

  ws.cancel(id);
  assert.equal(run.cancelCalls, 1);
  await waitFor(() => ended(root, id), "the end");
  assert.equal(ended(root, id).reason, "cancelled");
  assert.equal(ws.get(id).status.status, "cancelled");
  assert.throws(() => ws.prompt(id, "too late"), isStatus(409));
  assert.throws(() => ws.cancel(id), isStatus(409));
});

test(`MAX_RUNNING (${MAX_RUNNING}) sessions run at once`, async (t) => {
  assert.ok(Number.isInteger(MAX_RUNNING) && MAX_RUNNING >= 1 && MAX_RUNNING <= 16);
  const { root, ws, calls } = unitWorkspace(t);
  // Concurrent creates race for the slots: exactly MAX_RUNNING win.
  const results = await Promise.allSettled(
    Array.from({ length: MAX_RUNNING + 2 }, () => ws.create(ask)),
  );
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, MAX_RUNNING);
  assert.equal(lost.length, 2);
  for (const r of lost) assert.ok(isStatus(429)(/** @type {any} */ (r).reason));
  assert.equal(listSessions(root).length, MAX_RUNNING, "a refused create makes no session");
  await assert.rejects(ws.create(ask), isStatus(429));
  // A run that ends frees its slot.
  calls[0].run.finish("completed");
  await waitFor(() => !ws.get(calls[0].opts.env.FORGE_WS_SESSION).live, "the slot to free");
  await ws.create(ask);
});

test("budget: turns, USD and minutes each cancel the run with reason budget", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const turns = await ws.create({ ...ask, budget: { turns: 2 } });
  const usd = await ws.create({ ...ask, budget: { usd: 0.5 } });
  const unknown = await ws.create({ ...ask, budget: { usd: 0.0001 } });
  const minutes = await ws.create({ ...ask, budget: { minutes: 0.002 } });
  const [rTurns, rUsd, rUnknown] = calls.map((c) => c.run);

  rTurns.push(usageDraft(null));
  await waitFor(() => kinds(root, turns).includes("usage"), "turn 1");
  assert.equal(rTurns.cancelCalls, 0, "one turn of two is within the budget");
  rTurns.push(usageDraft(null));
  await waitFor(() => ended(root, turns), "the turns budget");
  assert.equal(rTurns.cancelCalls, 1);

  rUsd.push(usageDraft(null));
  rUsd.push(usageDraft(0.25));
  await waitFor(() => kinds(root, usd).filter((k) => k === "usage").length === 2, "usd turns");
  assert.equal(rUsd.cancelCalls, 0, "0.25 of 0.5");
  rUsd.push(usageDraft(0.25));
  await waitFor(() => ended(root, usd), "the usd budget");

  // An unknown cost (null) never counts as zero spend toward, or past, a USD budget.
  for (let i = 0; i < 3; i++) rUnknown.push(usageDraft(null));
  await waitFor(() => kinds(root, unknown).filter((k) => k === "usage").length === 3, "unknown");
  assert.equal(rUnknown.cancelCalls, 0);

  await waitFor(() => ended(root, minutes), "the minutes budget", 5000);

  for (const [id, why] of [
    [turns, "budget: turns 2"],
    [usd, "budget: usd 0.5"],
    [minutes, "budget: minutes 0.002"],
  ]) {
    const list = events(root, id);
    const note = list.find((e) => e.kind === "status");
    assert.deepEqual([note.status, note.reason], ["cancelled", why]);
    assert.equal(ended(root, id).reason, "budget", "the driver's 'cancelled' is rewritten");
    assert.deepEqual(statusOf(list), { status: "cancelled", reason: "budget", pending: [] });
  }
  assert.equal(ended(root, unknown), undefined);
});

// --- unit: permissions ---------------------------------------------------------------------

test("a permission request is linked to its tool call and answered by argsHash", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const other = await ws.create(ask);
  const { run } = calls[0];
  const input = { command: "npm test" };
  run.push({ v: 1, kind: "tool.call", toolCallId: "toolu_1", tool: "Bash", input });
  await waitFor(() => kinds(root, id).includes("tool.call"), "the call");

  const decision = ws.broker.request(id, { tool: "Bash", input });
  // The broker registers a request after its async deny-first check, so wait for it.
  const [req] = await waitFor(() => ws.get(id).pending.length && ws.get(id).pending, "the request");
  assert.equal(req.tool, "Bash");
  assert.equal(req.argsHash, canonicalArgsHash("Bash", input));
  assert.equal(req.toolCallId, "toolu_1", "linked by tool name and argument hash");
  const stored = events(root, id).find((e) => e.kind === "permission.request");
  assert.equal(stored.toolCallId, "toolu_1");
  assert.equal(ws.get(id).status.status, "needs_you");

  const answer = (sid, rid, reply) => () => ws.answer(sid, rid, reply);
  assert.throws(
    answer(id, req.requestId, { decision: "allow_once", argsHash: "0".repeat(64) }),
    isStatus(409),
  );
  assert.throws(
    answer(id, req.requestId, { decision: "maybe", argsHash: req.argsHash }),
    isStatus(400),
  );
  assert.throws(
    answer(id, "no-such-request", { decision: "deny", argsHash: req.argsHash }),
    isStatus(404),
  );
  assert.throws(
    answer(other, req.requestId, { decision: "allow_once", argsHash: req.argsHash }),
    isStatus(404),
  );
  assert.throws(answer("0b6c8f2e-1111-4a2b-8c3d-00000000ffff", req.requestId, {}), isStatus(404));
  assert.equal(ws.get(id).pending.length, 1, "refused answers change nothing");

  assert.deepEqual(
    ws.answer(id, req.requestId, { decision: "allow_once", argsHash: req.argsHash }),
    {
      ok: true,
      decision: "allow_once",
    },
  );
  assert.equal((await decision).decision, "allow_once");
  assert.throws(
    answer(id, req.requestId, { decision: "deny", argsHash: req.argsHash }),
    isStatus(409),
  );
  assert.deepEqual(ws.get(id).pending, []);

  // A request that arrives before its tool call is linked when the call lands.
  const early = { file_path: "/x/notes.md" };
  const second = ws.broker.request(id, { tool: "Read", input: early });
  await waitFor(() => ws.get(id).pending.length === 1, "the early request");
  assert.equal(ws.get(id).pending[0].toolCallId, undefined);
  run.push({ v: 1, kind: "tool.call", toolCallId: "toolu_2", tool: "Read", input: early });
  await waitFor(() => ws.get(id).pending[0]?.toolCallId === "toolu_2", "the late link");
  const p = ws.get(id).pending[0];
  ws.answer(id, p.requestId, { decision: "deny", argsHash: p.argsHash, reason: "not now" });
  assert.deepEqual(await second, { decision: "deny", reason: "not now", by: "person" });
});

test("hook route: one session's token cannot ask for another session", async (t) => {
  const { ws } = unitWorkspace(t);
  const a = await ws.create(ask);
  const b = await ws.create(ask);
  const server = createServer(brokerRoute(ws.broker, { token: (s) => ws.hookToken(s) }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/ws/hook/permission`;
  const payload = JSON.stringify({
    session_id: "vendor",
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  const hook = (token, session) =>
    runHook({
      stdin: payload,
      env: { FORGE_WS_BROKER_URL: url, FORGE_WS_TOKEN: token, FORGE_WS_SESSION: session },
      waitMs: 5000,
    });
  assert.notEqual(ws.hookToken(a), ws.hookToken(b));
  assert.equal(await hook(ws.hookToken(a), b), "", "A's token is refused for B");
  assert.equal(await hook("0".repeat(64), a), "", "a made-up token is refused");
  assert.deepEqual(ws.get(a).pending, []);
  assert.deepEqual(ws.get(b).pending, []);

  const pending = hook(ws.hookToken(a), a);
  const [req] = await waitFor(() => ws.get(a).pending.length && ws.get(a).pending, "A's request");
  ws.answer(a, req.requestId, { decision: "allow_once", argsHash: req.argsHash });
  const out = JSON.parse(await pending);
  assert.deepEqual(out.hookSpecificOutput.decision, {
    behavior: "allow",
    updatedInput: { command: "npm test" },
  });
});

// --- unit: close, shutdown, a start that fails ---------------------------------------------

test("close: ends the run, denies what waits, closes the session, removes the hook folder", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const settingsDir = dirname(calls[0].opts.settingsPath);
  const waiting = ws.broker.request(id, { tool: "Bash", input: { command: "ls" } });
  await waitFor(() => ws.get(id).pending.length === 1, "the request to wait");
  const result = await ws.close(id);
  assert.deepEqual(result, { id, closed: true, worktree: null });
  assert.equal(calls[0].run.endCalls, 1);
  assert.equal(calls[0].run.cancelCalls, 0, "it ended within the grace");
  assert.equal((await waiting).decision, "deny");
  assert.ok(getSession(root, id).closedAt);
  assert.equal(existsSync(settingsDir), false);
  assert.equal(ws.hookToken(id), null);
  assert.equal(ws.get(id).live, false);
  assert.equal(ended(root, id).reason, "completed");
  assert.deepEqual(await ws.close(id), { id, closed: true, worktree: null }, "idempotent");
  await assert.rejects(ws.close("0b6c8f2e-1111-4a2b-8c3d-00000000ffff"), isStatus(404));
  await assert.rejects(ws.close("../x"), isStatus(404));
});

test("close: a run that does not stop within the grace is cancelled", async (t) => {
  const { root, ws, calls } = unitWorkspace(t, { ws: { closeGraceMs: 50 } });
  const id = await ws.create(ask);
  calls[0].run.endFinishes = false;
  await ws.close(id);
  assert.equal(calls[0].run.endCalls, 1);
  assert.equal(calls[0].run.cancelCalls, 1);
  assert.equal(ended(root, id).reason, "cancelled");
});

test("close: a clean worktree is removed, a dirty one kept with a status note", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const clean = await ws.create({ ...ask, mode: "accept-edits", worktree: true });
  const dirty = await ws.create({ ...ask, mode: "accept-edits", worktree: true, base: "main" });
  assert.equal(
    calls[0].opts.cwd,
    worktreePath(root, clean),
    "an editing session runs in its worktree",
  );
  assert.equal(calls[0].opts.projectRoot, root);
  // session.started is enriched with the worktree and branch the driver does not know.
  calls[0].run.push(startedDraft());
  await waitFor(() => kinds(root, clean).includes("session.started"), "the start");
  const started = events(root, clean).find((e) => e.kind === "session.started");
  assert.equal(started.worktree, worktreePath(root, clean));
  assert.equal(started.branch, branchName(clean));
  assert.equal(ws.get(clean).summary.branch, branchName(clean));

  writeFileSync(join(worktreePath(root, dirty), "wip.txt"), "unsaved work\n");
  const a = await ws.close(clean);
  assert.equal(a.worktree.removed, true);
  assert.equal(existsSync(worktreePath(root, clean)), false);
  assert.match(git(root, "branch", "--list", branchName(clean)), /ws/, "the branch stays");
  const b = await ws.close(dirty);
  assert.equal(b.worktree.removed, false);
  assert.match(b.worktree.reason, /wip\.txt/);
  assert.ok(existsSync(join(worktreePath(root, dirty), "wip.txt")));
  const note = events(root, dirty).findLast((e) => e.kind === "status");
  assert.match(note.reason, /worktree kept/);
  assert.match(note.reason, /wip\.txt/);
});

test("shutdown cancels running sessions and denies what waits", async (t) => {
  const { ws, calls } = unitWorkspace(t);
  const a = await ws.create(ask);
  await ws.create(ask);
  const waiting = ws.broker.request(a, { tool: "Bash", input: { command: "ls" } });
  await waitFor(() => ws.get(a).pending.length === 1, "the request to wait");
  await ws.shutdown();
  assert.deepEqual(
    calls.map((c) => c.run.cancelCalls),
    [1, 1],
  );
  assert.equal((await waiting).decision, "deny");
  assert.equal(ws.hookToken(a), null);
  await assert.rejects(ws.create(ask), isStatus(503));
});

test("a start that throws leaves a failed, closed session and no worktree", async (t) => {
  const root = repo(t);
  const ws = createWorkspace({
    root,
    env: { PATH: "/usr/bin" },
    port: 4100,
    start: () => {
      throw new Error("Refusing claude-code-stream: CI=true refuses subscription mode");
    },
    detect: async () => AGENTS,
  });
  t.after(() => ws.shutdown());
  let id = null;
  await assert.rejects(ws.create({ ...ask, mode: "accept-edits", worktree: true }), (e) => {
    assert.ok(isStatus(500)(e));
    assert.match(e.message, /CI=true/);
    id = e.extra.id;
    return true;
  });
  assert.deepEqual(kinds(root, id), ["message", "error", "session.ended"]);
  assert.equal(ended(root, id).reason, "failed");
  assert.equal(ws.get(id).status.status, "failed");
  assert.ok(getSession(root, id).closedAt);
  assert.equal(existsSync(worktreePath(root, id)), false);
  assert.equal(ws.get(id).live, false);
});

test("agents are detected once a minute", async (t) => {
  let clock = 1_000_000;
  const { ws, detections } = unitWorkspace(t, { ws: { now: () => clock } });
  assert.deepEqual(await ws.agents(), AGENTS);
  await ws.agents();
  await ws.create(ask);
  assert.equal(detections(), 1);
  clock += 60_000;
  await ws.agents();
  assert.equal(detections(), 2);
});

// --- round 2: the hook route's notes and aborts, bounded shutdown, close retry, orphans ----

/** A loopback brokerRoute over `ws.broker`, as src/dash_ws.js mounts it; returns its URL. */
async function hookServer(t, ws) {
  const server = createServer(brokerRoute(ws.broker, { token: (s) => ws.hookToken(s) }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/ws/hook/permission`;
}

test("the hook route's policy notes and early hang-ups reach the session's broker", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const url = await hookServer(t, ws);
  const env = { ...calls[0].opts.env, FORGE_WS_BROKER_URL: url };

  // PreToolUse on a protected path: denied locally, and the deny is noted in the session's log.
  const out = await runHook({
    stdin: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: join(root, ".env") },
      cwd: root,
    }),
    env,
    waitMs: 5000,
  });
  assert.notEqual(out, "", "the hook denies");
  const noted = await waitFor(
    () => events(root, id).find((e) => e.kind === "permission.resolved"),
    "the policy note",
  );
  assert.deepEqual([noted.decision, noted.by], ["deny", "policy"]);
  assert.match(noted.reason, /Read/);

  // A hook that stops waiting: its request resolves at once instead of at the timeout.
  const body = JSON.stringify({ session: id, tool_name: "Bash", tool_input: { command: "ls" } });
  const req = httpRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BROKER_TOKEN_HEADER]: env.FORGE_WS_TOKEN,
      [BROKER_SESSION_HEADER]: id,
    },
  });
  req.on("error", () => {});
  req.end(body);
  await waitFor(() => ws.get(id).pending.length === 1, "the request");
  req.destroy();
  await waitFor(() => ws.get(id).pending.length === 0, "the hang-up to resolve it", 5000);
  const resolved = events(root, id)
    .filter((e) => e.kind === "permission.resolved")
    .at(-1);
  assert.deepEqual([resolved.decision, resolved.by], ["deny", "timeout"]);
});

test("shutdown is bounded even when a run never ends", async (t) => {
  const graceMs = 50;
  const { ws, calls } = unitWorkspace(t, { ws: { cancelGraceMs: graceMs } });
  await ws.create(ask);
  calls[0].run.cancel = () => {
    calls[0].run.cancelCalls++;
    return calls[0].run.done; // ignores the cancel: never finishes
  };
  assert.equal(calls[0].opts.graceMs, graceMs, "the driver gets the cancel grace");
  const t0 = Date.now();
  await ws.shutdown();
  const took = Date.now() - t0;
  assert.equal(calls[0].run.cancelCalls, 1);
  assert.ok(took >= graceMs, `${took} ms`);
  assert.ok(took < graceMs + 2 * SHUTDOWN_KILL_MARGIN_MS + 1000, `${took} ms`);
});

test("close: a failed close can be retried", async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const id = await ws.create(ask);
  const { run } = calls[0];
  const end = run.end;
  run.end = () => {
    throw new Error("stdin broke");
  };
  await assert.rejects(ws.close(id), /stdin broke/);
  run.end = end;
  assert.deepEqual(await ws.close(id), { id, closed: true, worktree: null });
  assert.equal(ws.get(id).live, false);
  assert.ok(getSession(root, id).closedAt);
  assert.equal(ended(root, id).reason, "completed");
});

test("a session another workspace runs is detached here; nothing is written at startup", async (t) => {
  const root = repo(t);
  // Workspace A runs an editing session (its own worktree and hook folder).
  const a = unitWorkspace(t, { root });
  const id = await a.ws.create({ ...ask, mode: "accept-edits", worktree: true });
  a.calls[0].run.push(startedDraft());
  await waitFor(() => kinds(root, id).includes("session.started"), "A's start");
  const hookDir = dirname(a.calls[0].opts.settingsPath);
  const settings = readFileSync(a.calls[0].opts.settingsPath, "utf8");
  // A second dashboard on the same repository (here, B in the same process).
  const before = events(root, id).length;
  const b = unitWorkspace(t, { root });
  assert.equal(events(root, id).length, before, "B's startup writes nothing");
  const [card] = b.ws.list();
  assert.equal(card.id, id);
  assert.equal(card.live, false);
  assert.equal(card.status.status, "detached");
  assert.match(card.status.reason, /not running in this dashboard/);
  assert.equal(b.ws.get(id).status.status, "detached");
  assert.deepEqual(b.ws.get(id).pending, []);
  assert.equal(a.ws.get(id).status.status, "working", "A still runs it");
  assert.equal(readFileSync(a.calls[0].opts.settingsPath, "utf8"), settings, "A's hook folder");

  // Closing it in B is the person's explicit "mark ended": a note and an end, nothing removed.
  const closed = await b.ws.close(id);
  assert.equal(closed.worktree.removed, false);
  assert.match(closed.worktree.reason, /not started by this dashboard/);
  const list = events(root, id);
  const [note, end] = list.slice(-2);
  assert.deepEqual(
    [note.kind, note.reason],
    ["status", "marked ended by you; it was not running in this dashboard"],
  );
  assert.deepEqual([end.kind, end.reason], ["session.ended", "cancelled"]);
  assert.equal(list.filter((e) => e.kind === "session.ended").length, 1);
  assert.ok(existsSync(hookDir), "the hook folder is left for the process that owns it");
  assert.ok(existsSync(join(worktreePath(root, id), "README.md")), "the worktree is left too");
  assert.equal(b.ws.get(id).status.status, "cancelled");
  // A session that ended under an earlier dashboard is not detached, and its close removes nothing.
  const old = createSession(root, { agent: "claude", mode: "ask", worktree: false });
  appendEvent(root, old, startedDraft());
  appendEvent(root, old, { v: 1, kind: "session.ended", reason: "completed", exitCode: 0 });
  assert.equal(b.ws.get(old).status.status, "finished_unverified");
  const count = events(root, old).length;
  assert.deepEqual(await b.ws.close(old), { id: old, closed: true, worktree: null });
  assert.equal(events(root, old).length, count, "an ended session gets no second end");
});

test("list and get survive a session whose log cannot be read", {
  skip: !POSIX && "symlinks",
}, async (t) => {
  const { root, ws, calls } = unitWorkspace(t);
  const good = await ws.create(ask);
  const bad = await ws.create(ask);
  calls[1].run.finish("completed");
  await waitFor(() => ended(root, bad), "the end");
  const log = join(sessionsDir(root), bad, "events.ndjson");
  const elsewhere = join(realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-elsewhere-"))), "x");
  writeFileSync(elsewhere, "");
  rmSync(log);
  symlinkSync(elsewhere, log);
  const cards = ws.list();
  assert.equal(cards.length, 2);
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  assert.equal(byId[good].status.status, "working");
  assert.equal(byId[bad].status.status, "unreadable");
  assert.match(byId[bad].status.reason, /could not be read/);
  assert.equal(byId[bad].summary, null);
  assert.equal(ws.get(bad).status.status, "unreadable");
  assert.equal(ws.get(good).status.status, "working");
});

test("close: a session whose log cannot be read still closes, and nothing is appended", {
  skip: !POSIX && "symlinks",
}, async (t) => {
  const { root, ws } = unitWorkspace(t);
  // Not live here, its run never ended, and its log is a link: it reads as unreadable.
  const id = createSession(root, { agent: "claude", mode: "ask", worktree: false });
  appendEvent(root, id, startedDraft());
  const log = join(sessionsDir(root), id, "events.ndjson");
  const elsewhere = join(realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-elsewhere-"))), "x");
  writeFileSync(elsewhere, "");
  rmSync(log);
  symlinkSync(elsewhere, log);
  assert.equal(ws.get(id).status.status, "unreadable");
  const closed = await ws.close(id);
  assert.equal(closed.closed, true);
  assert.equal(closed.worktree, null);
  assert.match(closed.note, /could not be read/);
  assert.match(closed.note, /nothing was appended/);
  assert.ok(getSession(root, id).closedAt, "the person can take it off the board");
  assert.equal(readFileSync(elsewhere, "utf8"), "", "nothing was written through the link");
});

test("close: a repeat close of a session this workspace closed says so, with no second note", async (t) => {
  const { root, ws } = unitWorkspace(t);
  const edit = { ...ask, mode: "accept-edits", worktree: true };
  const clean = await ws.create(edit);
  const dirty = await ws.create(edit);
  writeFileSync(join(worktreePath(root, dirty), "wip.txt"), "unsaved work\n");
  assert.equal((await ws.close(clean)).worktree.removed, true);
  assert.equal((await ws.close(dirty)).worktree.removed, false);
  const notes = (id) => events(root, id).filter((e) => e.kind === "status").length;
  const before = { clean: notes(clean), dirty: notes(dirty) };
  for (const id of [clean, dirty]) {
    const again = await ws.close(id);
    assert.equal(again.closed, true);
    assert.equal(again.worktree.removed, false);
    assert.doesNotMatch(again.worktree.reason, /not started by this dashboard/, id);
    assert.equal(events(root, id).filter((e) => e.kind === "session.ended").length, 1);
  }
  assert.match((await ws.close(clean)).worktree.reason, /no worktree/, "already gone");
  assert.match((await ws.close(dirty)).worktree.reason, /wip\.txt/, "still kept, and why");
  assert.deepEqual({ clean: notes(clean), dirty: notes(dirty) }, before, "no second note");
});

test("a request still in its deny-first check when the session stops is denied at once", async (t) => {
  // The approval wait is 30 s here: a request left registered after the stop would hang that long.
  const { ws } = unitWorkspace(t);
  const a = await ws.create(ask);
  const b = await ws.create(ask);
  const t0 = Date.now();
  const closing = ws.broker.request(a, { tool: "Bash", input: { command: "ls" } });
  await ws.close(a);
  const stopping = ws.broker.request(b, { tool: "Bash", input: { command: "ls" } });
  await ws.shutdown();
  for (const decision of [await closing, await stopping]) assert.equal(decision.decision, "deny");
  assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ms`);
  assert.deepEqual(ws.get(a).pending, []);
  assert.deepEqual(ws.get(b).pending, []);
});

// --- end to end: a fake `claude` binary on PATH ---------------------------------------------

const FAKE_CLAUDE = String.raw`
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
const out = (name) => join(process.env.FAKE_OUT, name);
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("2.1.300 (Claude Code)\n");
  process.exit(0);
}
const S = "e2e00000-0000-4000-8000-" + String(process.pid).padStart(12, "0");
let ignoreInt = false;
let ignoreTerm = false;
process.on("SIGINT", () => {
  appendFileSync(out("signals.txt"), process.pid + " SIGINT\n");
  if (!ignoreInt) process.exit(130);
});
process.on("SIGTERM", () => {
  appendFileSync(out("signals.txt"), process.pid + " SIGTERM\n");
  if (!ignoreTerm) process.exit(143);
});
writeFileSync(out(process.pid + ".argv.json"), JSON.stringify({ args, cwd: process.cwd() }));
const print = (o) => process.stdout.write(JSON.stringify({ session_id: S, ...o }) + "\n");
const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
const hook = settings.hooks.PermissionRequest[0].hooks[0];
let total = 0;
let turn = 0;
let silent = null;
function askHook(tool_name, tool_input) {
  return new Promise((resolve) => {
    const child = spawn(hook.command, hook.args ?? [], {
      stdio: ["pipe", "pipe", "ignore"],
      env: process.env,
    });
    let text = "";
    child.stdout.on("data", (b) => (text += b));
    child.on("close", () => {
      writeFileSync(out(process.pid + ".hook.out"), text);
      resolve(text);
    });
    child.stdin.end(JSON.stringify({
      session_id: S,
      transcript_path: "/tmp/transcript.jsonl",
      cwd: process.cwd(),
      permission_mode: "default",
      hook_event_name: "PermissionRequest",
      tool_name,
      tool_input,
    }));
  });
}
const allowed = (text) => {
  try {
    return JSON.parse(text).hookSpecificOutput.decision.behavior === "allow";
  } catch {
    return false;
  }
};
async function runTurn(n, text) {
  if (n === 1)
    print({ type: "system", subtype: "init", model: "sonnet", cwd: process.cwd(), tools: [] });
  ignoreInt ||= text.includes("[nosigint]") || text.includes("[stubborn]");
  ignoreTerm ||= text.includes("[stubborn]");
  if (text.includes("[silent]") || ignoreInt) {
    // Hung: it ignores the end of its input, so only a signal stops it.
    silent = setInterval(() => {}, 1000);
    return;
  }
  const write = /\[write:([\w.-]+)\]/.exec(text);
  if (write) writeFileSync(join(process.cwd(), write[1]), "agent work\n");
  if (text.includes("[tool]")) {
    const input = { command: "npm test" };
    print({ type: "assistant", message: { role: "assistant", content: [
      { type: "tool_use", id: "toolu_e2e_" + n, name: "Bash", input },
    ] } });
    const ok = allowed(await askHook("Bash", input));
    print({ type: "user", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_e2e_" + n, is_error: !ok,
        content: ok ? "tests passed" : "Permission to use Bash has been denied." },
    ] } });
  }
  print({ type: "assistant", message: { role: "assistant", content: [
    { type: "text", text: "turn " + n + " done" },
  ] } });
  total += 0.25;
  print({ type: "result", subtype: "success", is_error: false, total_cost_usd: total,
    usage: { input_tokens: 10, output_tokens: 5 }, result: "ok" });
}
let queue = Promise.resolve();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  appendFileSync(out("stdin.jsonl"), line + "\n");
  const n = ++turn;
  const text = JSON.parse(line).message.content;
  queue = queue.then(() => runTurn(n, text));
});
rl.on("close", () => {
  queue.then(() => {
    if (!silent) process.exit(0);
  });
});
`;

/** A git repo, a fake `claude` outside it, a loopback hook route and a workspace on them. */
async function e2e(t, opts = {}) {
  const root = repo(t);
  const base = realpathSync(mkdtempSync(join(tmpdir(), "forge-ws-e2e-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const bin = join(base, "bin");
  const out = join(base, "out");
  mkdirSync(bin);
  mkdirSync(out);
  writeFileSync(join(out, "fake-claude.mjs"), FAKE_CLAUDE);
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(out, "fake-claude.mjs")}" "$@"\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  let route = null;
  const server = createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = /** @type {any} */ (server.address()).port;
  const ws = createWorkspace({ root, env: { PATH: bin, FAKE_OUT: out }, port, ...opts });
  route = brokerRoute(ws.broker, { token: (s) => ws.hookToken(s) });
  t.after(async () => {
    await ws.shutdown();
    server.close();
  });
  return { root, out, ws };
}

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const usages = (root, id) => kinds(root, id).filter((k) => k === "usage").length;

test("end to end: prompt, stream, permission, answer, follow-up, close", posixOnly, async (t) => {
  const { root, out, ws } = await e2e(t);
  const id = await ws.create({
    agent: "claude",
    mode: "accept-edits",
    prompt: "Run the tests [tool]",
    worktree: true,
  });
  const [req] = await waitFor(() => ws.get(id).pending.length && ws.get(id).pending, "a request");
  assert.equal(req.tool, "Bash");
  assert.equal(req.argsHash, canonicalArgsHash("Bash", { command: "npm test" }));
  assert.equal(req.toolCallId, "toolu_e2e_1");
  assert.equal(ws.get(id).status.status, "needs_you");
  assert.throws(
    () => ws.answer(id, req.requestId, { decision: "allow_once", argsHash: "f".repeat(64) }),
    isStatus(409),
  );
  assert.equal(ws.get(id).pending.length, 1, "a wrong hash answers nothing");
  ws.answer(id, req.requestId, { decision: "allow_once", argsHash: req.argsHash });
  await waitFor(() => usages(root, id) === 1, "turn 1");
  const hookOut = readdirSync(out).find((f) => f.endsWith(".hook.out"));
  assert.deepEqual(JSON.parse(read(join(out, hookOut))).hookSpecificOutput.decision, {
    behavior: "allow",
    updatedInput: { command: "npm test" },
  });

  ws.prompt(id, "Now lint it", { when: "next" });
  await waitFor(() => usages(root, id) === 2, "turn 2");
  assert.equal(ws.get(id).status.status, "working");
  const closed = await ws.close(id);
  assert.equal(closed.worktree.removed, true, "the agent left the worktree clean");

  const list = events(root, id);
  assert.deepEqual(
    list.map((e) => e.seq),
    list.map((_, i) => i + 1),
  );
  const shape = list
    .filter((e) => e.kind !== "message.delta" && e.kind !== "raw")
    .map((e) => (e.kind === "message" ? `message:${e.role}` : e.kind));
  assert.deepEqual(shape, [
    "message:user",
    "session.started",
    "tool.call",
    "permission.request",
    "permission.resolved",
    "tool.update",
    "message:assistant",
    "usage",
    "message:user",
    "message:assistant",
    "usage",
    "session.ended",
  ]);
  const by = (k) => list.find((e) => e.kind === k);
  assert.equal(list[0].text, "Run the tests [tool]");
  assert.equal(by("session.started").worktree, worktreePath(root, id));
  assert.equal(by("session.started").branch, branchName(id));
  assert.equal(by("permission.request").toolCallId, "toolu_e2e_1");
  assert.deepEqual(
    [by("permission.resolved").decision, by("permission.resolved").by],
    ["allow_once", "person"],
  );
  assert.equal(by("tool.update").status, "done");
  assert.equal(by("session.ended").reason, "completed");
  assert.equal(ws.get(id).summary.costUsd, 0.5);

  const argvFile = readdirSync(out).find((f) => f.endsWith(".argv.json"));
  const { args, cwd } = JSON.parse(read(join(out, argvFile)));
  assert.equal(cwd, worktreePath(root, id), "the agent ran in its worktree");
  assert.ok(args.includes("--settings"));
  assert.deepEqual(
    args.slice(args.indexOf("--permission-mode"), args.indexOf("--permission-mode") + 2),
    ["--permission-mode", "acceptEdits"],
  );
  const stdin = read(join(out, "stdin.jsonl"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    stdin.map((l) => [l.message.content, l.priority]),
    [
      ["Run the tests [tool]", undefined],
      ["Now lint it", "next"],
    ],
  );

  // Done needs a verify PASS after the last tool call.
  assert.equal(ws.get(id).status.status, "finished_unverified");
  appendEvent(root, id, { v: 1, kind: "verify", verdict: "FAIL", summary: "2 failing" });
  assert.equal(ws.get(id).status.status, "finished_unverified");
  appendEvent(root, id, { v: 1, kind: "verify", verdict: "PASS", summary: "green" });
  assert.equal(ws.get(id).status.status, "done");
});

test("end to end: a denied call, and a dirty worktree kept on close", posixOnly, async (t) => {
  const { root, ws } = await e2e(t);
  const id = await ws.create({
    agent: "claude",
    mode: "accept-edits",
    prompt: "Edit things [tool] [write:notes.txt]",
    worktree: true,
  });
  const [req] = await waitFor(() => ws.get(id).pending.length && ws.get(id).pending, "a request");
  ws.answer(id, req.requestId, { decision: "deny", argsHash: req.argsHash, reason: "not yet" });
  await waitFor(() => usages(root, id) === 1, "the turn");
  const update = events(root, id).find((e) => e.kind === "tool.update");
  assert.equal(update.status, "failed", "the agent saw the deny");
  const closed = await ws.close(id);
  assert.equal(closed.worktree.removed, false);
  assert.match(closed.worktree.reason, /notes\.txt/);
  assert.ok(existsSync(join(worktreePath(root, id), "notes.txt")));
  assert.match(git(root, "branch", "--list", branchName(id)), /ws/);
  assert.match(events(root, id).findLast((e) => e.kind === "status").reason, /worktree kept/);
});

test(
  "end to end: turns, USD and minutes budgets cancel the CLI with reason budget",
  posixOnly,
  async (t) => {
    const { root, out, ws } = await e2e(t);
    const turns = await ws.create({
      agent: "claude",
      mode: "ask",
      prompt: "hi",
      budget: { turns: 1 },
    });
    const usd = await ws.create({
      agent: "claude",
      mode: "plan",
      prompt: "hi",
      budget: { usd: 0.1 },
    });
    const minutes = await ws.create({
      agent: "claude",
      mode: "ask",
      prompt: "wait [silent]",
      budget: { minutes: 0.005 },
    });
    for (const [id, why] of [
      [turns, "budget: turns 1"],
      [usd, "budget: usd 0.1"],
      [minutes, "budget: minutes 0.005"],
    ]) {
      await waitFor(() => ended(root, id), `the end of ${why}`);
      const list = events(root, id);
      assert.equal(list.find((e) => e.kind === "status").reason, why);
      assert.equal(ended(root, id).reason, "budget");
      assert.equal(ws.get(id).status.status, "cancelled");
      assert.equal(ws.get(id).status.reason, "budget");
      assert.equal(ws.get(id).live, false);
    }
    // The hung run ignores the end of its input: only the cancel's SIGINT could end it.
    assert.match(read(join(out, "signals.txt")), /SIGINT/);
  },
);

test("end to end: shutdown escalates SIGINT, SIGTERM, SIGKILL and waits for the children", {
  ...posixOnly,
  timeout: 30000,
}, async (t) => {
  const cancelGraceMs = 150;
  const { root, out, ws } = await e2e(t, { cancelGraceMs });
  const pidsOf = () =>
    readdirSync(out)
      .filter((f) => f.endsWith(".argv.json"))
      .map((f) => Number(f.split(".")[0]));
  // Whatever happens, no fake outlives the test.
  let pids = [];
  t.after(() => {
    for (const pid of pids)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
  });
  const deaf = await ws.create({ agent: "claude", mode: "ask", prompt: "hang [nosigint]" });
  const stubborn = await ws.create({ agent: "claude", mode: "ask", prompt: "hang [stubborn]" });
  await waitFor(
    () => [deaf, stubborn].every((id) => kinds(root, id).includes("session.started")),
    "both runs to start",
  );
  pids = pidsOf();
  assert.equal(pids.length, 2);
  const t0 = Date.now();
  await ws.shutdown();
  const took = Date.now() - t0;
  assert.ok(took < cancelGraceMs + 2 * SHUTDOWN_KILL_MARGIN_MS + 1500, `${took} ms`);
  for (const pid of pids)
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `pid ${pid} is gone`);
  const signals = read(join(out, "signals.txt"));
  for (const pid of pids) {
    assert.match(signals, new RegExp(`${pid} SIGINT`));
    assert.match(signals, new RegExp(`${pid} SIGTERM`));
  }
  for (const id of [deaf, stubborn]) assert.equal(ended(root, id).reason, "cancelled");
});
