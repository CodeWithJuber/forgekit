// FR-009: the workspace routes of `forge dash`, through the real server on 127.0.0.1:0 with a
// fake agent `start` (no CLI runs). Every route needs the dash token (reads and SSE included,
// never from the query string); writes also need this origin, a JSON body under the cap and
// only known fields. The hook route takes the per-session hook token instead, with no Origin.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "../src/dash.js";
import { SSE_MAX_PER_SESSION, SSE_PING_MS, WS_BODY_MAX_BYTES } from "../src/dash_ws.js";
import { runHook } from "../src/workspace/permission_hook.js";
import { appendEvent } from "../src/workspace/store.js";
import { dashSession } from "./_dash_session.js";

process.env.FORGE_HOME = realpathSync(mkdtempSync(join(tmpdir(), "forge-dash-ws-home-")));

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
];
const ASK = { agent: "claude", mode: "ask", prompt: "Summarize the repository" };
const UNKNOWN = "0b6c8f2e-1111-4a2b-8c3d-00000000ffff";
const PING_MS = 60;

// CI services export CI=true, which refuses the stream row's subscription mode whatever env a
// caller passes (FR-028, pinned in test/drivers_launch.test.js). These sessions run a fake CLI
// in subscription mode, as on a developer's machine, so this file's process starts without it.
delete process.env.CI;

/** A run the test drives; records send and cancel. */
function fakeRun() {
  const waiting = [];
  let closed = false;
  let resolveDone = (_v) => {};
  const done = new Promise((r) => {
    resolveDone = r;
  });
  const finish = (reason) => {
    if (closed) return;
    const w = waiting.shift();
    const end = { v: 1, kind: "session.ended", reason, exitCode: 0, vendorSession: null };
    if (w) w({ value: end, done: false });
    closed = true;
    for (const x of waiting.splice(0)) x({ value: undefined, done: true });
    resolveDone({ exitCode: 0, signal: null });
  };
  const run = {
    sent: [],
    cancelCalls: 0,
    events: {
      [Symbol.asyncIterator]() {
        return {
          next: () =>
            closed
              ? Promise.resolve({ value: undefined, done: true })
              : new Promise((r) => waiting.push(r)),
        };
      },
    },
    send(text, opts) {
      run.sent.push([text, opts]);
    },
    end() {
      setImmediate(() => finish("completed"));
      return done;
    },
    cancel() {
      run.cancelCalls++;
      setImmediate(() => finish("cancelled"));
      return done;
    },
    done,
  };
  return run;
}

async function dash(t, { host = "127.0.0.1", workspace = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-dash-ws-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let detections = 0;
  const server = serve(root, {
    port: 0,
    host,
    allowRemote: true,
    warn: () => {},
    workspace: {
      env: { PATH: "/usr/bin" },
      pingMs: PING_MS,
      start: (opts) => {
        const run = fakeRun();
        calls.push({ opts, run });
        return run;
      },
      detect: async () => {
        detections++;
        return AGENTS;
      },
      ...workspace,
    },
  });
  if (!server.listening) await new Promise((r) => server.once("listening", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = /** @type {any} */ (server.address()).port;
  const base = `http://127.0.0.1:${port}`;
  // The session cookie, as the page gets it from the launch link: every call sends it unless a
  // test names its own, so the token and origin checks below are what each test exercises.
  const { token, cookie } = await dashSession(server, base);
  const auth = { "x-forge-token": token, cookie };
  const json = { ...auth, "content-type": "application/json" };
  const call = async (method, path, { headers = {}, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { cookie, ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    if (text) assert.match(String(res.headers.get("content-type")), /application\/json/, text);
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };
  return {
    root,
    server,
    port,
    base,
    token,
    cookie,
    auth,
    calls,
    detections: () => detections,
    get: (path, headers = auth) => call("GET", path, { headers }),
    post: (path, body, headers = json) => call("POST", path, { headers, body }),
    call,
  };
}

/** An SSE stream read with node:http, so the test sees bytes as they arrive. */
function stream(base, path, headers) {
  return new Promise((resolve, reject) => {
    const req = httpGet(base + path, { headers }, (res) => {
      const s = {
        status: res.statusCode,
        headers: res.headers,
        text: "",
        close: () => req.destroy(),
      };
      res.setEncoding("utf8");
      res.on("data", (c) => {
        s.text += c;
      });
      res.on("error", () => {});
      resolve(s);
    });
    req.on("error", reject);
  });
}
const sseEvents = (text) =>
  text
    .split("\n\n")
    .slice(0, -1) // the last piece is empty, or a block still arriving
    .filter((block) => block.startsWith("id: "))
    .map((block) => {
      const [idLine, dataLine] = block.split("\n");
      const ev = JSON.parse(dataLine.slice("data: ".length));
      assert.equal(idLine, `id: ${ev.seq}`);
      return ev;
    });

async function waitFor(fn, what, timeout = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await delay(15);
  }
}

test("SSE_PING_MS is the spec's 15 seconds and the caps are hand-set", () => {
  assert.equal(SSE_PING_MS, 15000);
  assert.ok(Number.isInteger(SSE_MAX_PER_SESSION) && SSE_MAX_PER_SESSION >= 1);
  assert.ok(WS_BODY_MAX_BYTES >= 128 * 1024, "a full-length prompt fits");
});

test("reads need the dash token in its header, never in the query string", async (t) => {
  const d = await dash(t);
  assert.equal((await d.get("/api/ws/sessions", {})).status, 403);
  assert.equal((await d.get(`/api/ws/sessions?token=${d.token}`, {})).status, 403);
  assert.equal((await d.get("/api/ws/sessions", { "x-forge-token": "nope" })).status, 403);
  assert.equal((await d.get("/api/ws/agents", {})).status, 403);
  assert.deepEqual((await d.get("/api/ws/sessions")).body, { sessions: [] });

  assert.deepEqual((await d.get("/api/ws/agents")).body, { agents: AGENTS });
  await d.get("/api/ws/agents");
  assert.equal(d.detections(), 1, "detection is cached");

  assert.equal((await d.get(`/api/ws/sessions/${UNKNOWN}`)).status, 404);
  assert.equal((await d.get("/api/ws/sessions/..%2f..%2fetc")).status, 404);
  assert.equal((await d.get("/api/ws/nothing-here")).status, 404);
  assert.equal((await d.call("PUT", "/api/ws/sessions", { headers: {} })).status, 405);
  assert.equal((await d.call("DELETE", `/api/ws/sessions/${UNKNOWN}`)).status, 405);
});

test("writes: token, Origin, JSON only, a body cap and no unknown fields", async (t) => {
  const d = await dash(t);
  const json = { "content-type": "application/json" };
  const tok = { "x-forge-token": d.token };
  const refused = [
    [json],
    [{ ...json, "x-forge-token": "wrong" }],
    [{ ...json, ...tok, origin: "https://example.invalid" }],
    [{ ...json, ...tok, origin: "http://127.0.0.1:1" }],
    [{ ...json, ...tok, origin: "null" }],
    [{ ...json, ...tok, "sec-fetch-site": "cross-site" }],
  ];
  for (const [headers] of refused)
    assert.equal(
      (await d.post("/api/ws/sessions", ASK, headers)).status,
      403,
      JSON.stringify(headers),
    );
  assert.equal(
    (await d.post("/api/ws/sessions", ASK, { ...tok, "content-type": "text/plain" })).status,
    415,
  );
  assert.equal((await d.post("/api/ws/sessions", ASK, tok)).status, 415);
  const big = { ...ASK, prompt: "x".repeat(WS_BODY_MAX_BYTES) };
  assert.equal((await d.post("/api/ws/sessions", big)).status, 413);
  assert.equal((await d.post("/api/ws/sessions", "{not json")).status, 400);
  assert.equal((await d.post("/api/ws/sessions", [ASK])).status, 400);
  const extra = await d.post("/api/ws/sessions", { ...ASK, admin: true });
  assert.equal(extra.status, 400);
  assert.match(extra.body.error, /unknown field admin/);
  assert.equal((await d.post("/api/ws/sessions", { ...ASK, mode: "yolo" })).status, 400);
  assert.equal(d.calls.length, 0, "no refused write started anything");

  // The page's own origin, as a browser sends it.
  const ok = await d.post("/api/ws/sessions", ASK, { ...json, ...tok, origin: d.base });
  assert.equal(ok.status, 201);
  assert.match(ok.body.id, /^[0-9a-f-]{36}$/);
  assert.equal(d.calls.length, 1);
  assert.equal(
    d.calls[0].opts.env.FORGE_WS_BROKER_URL,
    `http://127.0.0.1:${d.port}/api/ws/hook/permission`,
  );
  const listed = (await d.get("/api/ws/sessions")).body.sessions;
  assert.deepEqual(
    listed.map((s) => [s.id, s.agent, s.mode, s.status.status]),
    [[ok.body.id, "claude", "ask", "working"]],
  );
});

test("create is idempotent by its key", async (t) => {
  const d = await dash(t);
  const key = randomUUID();
  const headers = {
    "x-forge-token": d.token,
    "content-type": "application/json",
    "idempotency-key": key,
  };
  const [a, b] = await Promise.all([
    d.post("/api/ws/sessions", ASK, headers),
    d.post("/api/ws/sessions", ASK, headers),
  ]);
  const c = await d.post("/api/ws/sessions", ASK, headers);
  assert.equal(a.status, 201);
  assert.deepEqual([b.body.id, c.body.id], [a.body.id, a.body.id]);
  assert.equal(d.calls.length, 1, "one session for one key");
  const other = await d.post("/api/ws/sessions", { ...ASK, prompt: "Something else" }, headers);
  assert.equal(other.status, 409);
  const badKey = { ...headers, "idempotency-key": "no spaces allowed" };
  assert.equal((await d.post("/api/ws/sessions", ASK, badKey)).status, 400);
  // A refused create keeps nothing under its key: a corrected retry is not stuck on the 400.
  const k2 = { ...headers, "idempotency-key": randomUUID() };
  assert.equal((await d.post("/api/ws/sessions", { ...ASK, mode: "x" }, k2)).status, 400);
  assert.equal((await d.post("/api/ws/sessions", { ...ASK, mode: "x" }, k2)).status, 400);
  const fresh = await d.post("/api/ws/sessions", ASK);
  assert.notEqual(fresh.body.id, a.body.id, "no key, a new session");
});

test("session writes: prompt, permissions through the hook, cancel, close", async (t) => {
  const d = await dash(t);
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const { run, opts } = d.calls[0];

  const sent = await d.post(`/api/ws/sessions/${id}/prompt`, {
    text: "Now the tests",
    when: "next",
  });
  assert.equal(sent.status, 202);
  assert.deepEqual(run.sent, [["Now the tests", { when: "next" }]]);
  assert.equal((await d.post(`/api/ws/sessions/${id}/prompt`, { text: "x", loud: 1 })).status, 400);
  assert.equal((await d.post(`/api/ws/sessions/${id}/prompt`, { text: "" })).status, 400);
  assert.equal((await d.post(`/api/ws/sessions/${UNKNOWN}/prompt`, { text: "x" })).status, 404);
  assert.equal((await d.post("/api/ws/sessions/nope/prompt", { text: "x" })).status, 404);
  assert.equal((await d.post(`/api/ws/sessions/${id}/explode`, {})).status, 404);

  // The hook: the child's own environment (session token, broker URL), no dash token, no Origin.
  const payload = JSON.stringify({
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  const hook = runHook({ stdin: payload, env: opts.env, waitMs: 5000 });
  const [req] = await waitFor(async () => {
    const p = (await d.get(`/api/ws/sessions/${id}`)).body.pending;
    return p.length && p;
  }, "the request");
  assert.equal(req.tool, "Bash");
  const answer = (rid, body) => d.post(`/api/ws/sessions/${id}/permissions/${rid}`, body);
  assert.equal(
    (await answer(req.requestId, { decision: "allow_once", argsHash: "0".repeat(64) })).status,
    409,
  );
  assert.equal(
    (await answer(randomUUID(), { decision: "allow_once", argsHash: req.argsHash })).status,
    404,
  );
  assert.equal(
    (await answer(req.requestId, { decision: "allow_once", argsHash: req.argsHash, x: 1 })).status,
    400,
  );
  assert.equal(
    (await answer(req.requestId, { decision: "perhaps", argsHash: req.argsHash })).status,
    400,
  );
  const ok = await answer(req.requestId, { decision: "allow_once", argsHash: req.argsHash });
  assert.deepEqual([ok.status, ok.body], [200, { ok: true, decision: "allow_once" }]);
  assert.equal(JSON.parse(await hook).hookSpecificOutput.decision.behavior, "allow");
  assert.equal(
    (await answer(req.requestId, { decision: "deny", argsHash: req.argsHash })).status,
    409,
  );

  assert.equal((await d.post(`/api/ws/sessions/${id}/cancel`, { now: true })).status, 400);
  assert.equal((await d.post(`/api/ws/sessions/${id}/cancel`, {})).status, 202);
  assert.equal(run.cancelCalls, 1);
  await waitFor(async () => !(await d.get(`/api/ws/sessions/${id}`)).body.live, "the end");
  assert.equal((await d.post(`/api/ws/sessions/${id}/prompt`, { text: "late" })).status, 409);
  const closed = await d.post(`/api/ws/sessions/${id}/close`, {});
  assert.deepEqual([closed.status, closed.body], [200, { id, closed: true, worktree: null }]);
  assert.ok((await d.get(`/api/ws/sessions/${id}`)).body.closedAt);
});

test("the hook route takes the session token, not the dash token, and no Origin", async (t) => {
  const d = await dash(t);
  const a = (await d.post("/api/ws/sessions", ASK)).body.id;
  const b = (await d.post("/api/ws/sessions", ASK)).body.id;
  const envA = d.calls[0].opts.env;
  const envB = d.calls[1].opts.env;
  const payload = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
  const hook = (env) => runHook({ stdin: payload, env, waitMs: 3000 });
  assert.equal(
    await hook({ ...envA, FORGE_WS_TOKEN: d.token }),
    "",
    "the dash token is not a hook token",
  );
  assert.equal(await hook({ ...envA, FORGE_WS_SESSION: b }), "", "A's token cannot ask for B");
  assert.equal(await hook({ ...envB, FORGE_WS_SESSION: a }), "", "B's token cannot ask for A");
  for (const id of [a, b])
    assert.deepEqual((await d.get(`/api/ws/sessions/${id}`)).body.pending, []);

  // Raw: no session token at all is refused before anything else, with the dash token or not.
  for (const headers of [{}, { "x-forge-token": d.token }]) {
    const r = await d.call("POST", "/api/ws/hook/permission", {
      headers: { "content-type": "application/json", ...headers },
      body: { session: a, tool_name: "Bash", tool_input: { command: "ls" } },
    });
    assert.ok([401, 403].includes(r.status), String(r.status));
  }
  assert.equal((await d.call("GET", "/api/ws/hook/permission", { headers: {} })).status, 405);
});

test("the hook route needs no dashboard session: the agent's hook process has no cookie", async (t) => {
  const d = await dash(t);
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const { opts } = d.calls[0];
  assert.ok(!Object.keys(opts.env).some((k) => /cookie/i.test(k)), "no cookie is handed down");
  // runHook asks the broker with node:http and the session's own token only, as Claude Code does.
  const payload = JSON.stringify({
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  const hook = runHook({ stdin: payload, env: opts.env, waitMs: 5000 });
  const [req] = await waitFor(async () => {
    const p = (await d.get(`/api/ws/sessions/${id}`)).body.pending;
    return p.length && p;
  }, "the request");
  const answered = await d.post(`/api/ws/sessions/${id}/permissions/${req.requestId}`, {
    decision: "allow_once",
    argsHash: req.argsHash,
  });
  assert.equal(answered.status, 200);
  assert.equal(JSON.parse(await hook).hookSpecificOutput.decision.behavior, "allow");
  // Answering is a dashboard write: the token alone, without the session cookie, is refused.
  const bare = await d.call("POST", `/api/ws/sessions/${id}/permissions/${randomUUID()}`, {
    headers: { "x-forge-token": d.token, "content-type": "application/json", cookie: "" },
    body: { decision: "deny", argsHash: req.argsHash },
  });
  assert.equal(bare.status, 403);
});

test("SSE: token required, replay from Last-Event-ID, then live, heartbeat and a cap", async (t) => {
  const d = await dash(t);
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  for (const text of ["two", "three", "four"])
    appendEvent(d.root, id, { v: 1, kind: "message", role: "assistant", text });
  const path = `/api/ws/sessions/${id}/events`;
  const auth = d.auth;

  assert.equal((await d.get(path, {})).status, 403);
  assert.equal((await d.get(`${path}?token=${d.token}`, {})).status, 403);
  assert.equal((await d.get(`/api/ws/sessions/${UNKNOWN}/events`)).status, 404);
  assert.equal((await d.get(path, { ...auth, "last-event-id": "x" })).status, 400);
  assert.equal((await d.get(`${path}?after=-1`)).status, 400);

  const s = await stream(d.base, path, { ...auth, "last-event-id": "2" });
  t.after(() => s.close());
  assert.equal(s.status, 200);
  assert.match(String(s.headers["content-type"]), /^text\/event-stream/);
  assert.equal(s.headers["cache-control"], "no-store");
  assert.equal(s.headers["x-accel-buffering"], "no");
  await waitFor(() => sseEvents(s.text).length === 2, "the replay");
  assert.deepEqual(
    sseEvents(s.text).map((e) => [e.seq, e.text]),
    [
      [3, "three"],
      [4, "four"],
    ],
  );
  appendEvent(d.root, id, { v: 1, kind: "message", role: "assistant", text: "five" });
  await waitFor(() => sseEvents(s.text).length === 3, "the live event");
  assert.deepEqual(sseEvents(s.text).at(-1).text, "five");
  await waitFor(() => s.text.includes(": ping\n\n"), "a heartbeat", PING_MS * 20);

  const after = await stream(d.base, `${path}?after=4`, auth);
  t.after(() => after.close());
  await waitFor(() => sseEvents(after.text).length === 1, "the ?after replay");
  assert.equal(sseEvents(after.text)[0].seq, 5);
  const all = await stream(d.base, path, auth);
  t.after(() => all.close());
  await waitFor(() => sseEvents(all.text).length === 5, "a full replay");
  assert.deepEqual(
    sseEvents(all.text).map((e) => e.seq),
    [1, 2, 3, 4, 5],
  );

  // Per-session cap: three streams are open; fill it, then one more is refused.
  const extra = [];
  for (let i = 3; i < SSE_MAX_PER_SESSION; i++) extra.push(await stream(d.base, path, auth));
  t.after(() => {
    for (const x of extra) x.close();
  });
  const over = await d.get(path);
  assert.equal(over.status, 429);
  s.close();
  await waitFor(async () => {
    const again = await stream(d.base, path, auth);
    again.close();
    return again.status === 200;
  }, "a freed slot");
});

test("a non-loopback bind refuses every workspace route", async (t) => {
  const d = await dash(t, { host: "0.0.0.0" });
  const auth = d.auth;
  assert.equal((await d.get("/api/ws/sessions", auth)).status, 403);
  assert.equal((await d.get("/api/ws/agents", auth)).status, 403);
  assert.equal((await d.post("/api/ws/sessions", ASK)).status, 403);
  const hook = await d.call("POST", "/api/ws/hook/permission", {
    headers: { "content-type": "application/json", "x-forge-ws-token": "x" },
    body: {},
  });
  assert.equal(hook.status, 403);
  assert.equal(d.calls.length, 0);
});

test("stopping the dash cancels running sessions", async (t) => {
  const d = await dash(t);
  await d.post("/api/ws/sessions", ASK);
  await d.post("/api/ws/sessions", ASK);
  await new Promise((resolve) => {
    d.server.close(resolve);
    d.server.closeAllConnections();
  });
  assert.deepEqual(
    d.calls.map((c) => c.run.cancelCalls),
    [1, 1],
  );
});

test("a slow SSE client does not hold the server's other routes", async (t) => {
  const d = await dash(t);
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const req = httpRequest(`${d.base}/api/ws/sessions/${id}/events`, {
    headers: d.auth,
  });
  req.on("error", () => {});
  req.end();
  t.after(() => req.destroy());
  assert.equal((await d.get("/api/ws/sessions")).status, 200);
});

// --- round 2: stopping without waiting on open connections, and slow SSE readers -----------

test("server.close() alone stops the agents, with an event stream open", async (t) => {
  const d = await dash(t);
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const s = await stream(d.base, `/api/ws/sessions/${id}/events`, d.auth);
  t.after(() => s.close());
  assert.equal(s.status, 200);
  let closed = false;
  d.server.close(() => {
    closed = true;
  });
  await waitFor(() => d.calls[0].run.cancelCalls === 1, "the cancel");
  await waitFor(() => closed, "the close callback, with the stream ended by the dash");
});

// A fake `claude` that ignores SIGINT (only SIGTERM ends it), for the Ctrl+C path.
const DEAF_AGENT = String.raw`
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const out = (name) => join(process.env.FAKE_OUT, name);
if (process.argv[2] === "--version") {
  process.stdout.write("2.1.300 (Claude Code)\n");
  process.exit(0);
}
process.on("SIGINT", () => appendFileSync(out("signals.txt"), "SIGINT\n"));
process.on("SIGTERM", () => {
  appendFileSync(out("signals.txt"), "SIGTERM\n");
  process.exit(143);
});
setInterval(() => {}, 1000);
createInterface({ input: process.stdin }).on("line", () => {
  const init = { type: "system", subtype: "init", session_id: "deaf", model: "sonnet" };
  process.stdout.write(JSON.stringify(init) + "\n");
  writeFileSync(out("pid"), String(process.pid));
});
`;

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {any} */ (err).code !== "ESRCH";
  }
};

test("Ctrl+C: the close callback runs after the agent exited, SIGTERM after an ignored SIGINT", {
  skip: process.platform === "win32" && "the fake claude is a shell script",
  timeout: 20000,
}, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "forge-dash-ws-agent-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const bin = join(base, "bin");
  const out = join(base, "out");
  mkdirSync(bin);
  mkdirSync(out);
  writeFileSync(join(out, "agent.mjs"), DEAF_AGENT);
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(out, "agent.mjs")}" "$@"\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  const d = await dash(t, {
    workspace: {
      start: undefined, // the real driver and detection, on the fake binary
      detect: undefined,
      env: { PATH: bin, FAKE_OUT: out },
      cancelGraceMs: 150,
    },
  });
  const created = await d.post("/api/ws/sessions", { agent: "claude", mode: "ask", prompt: "hi" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pidFile = join(out, "pid");
  await waitFor(() => existsSync(pidFile), "the agent to start");
  const pid = Number(readFileSync(pidFile, "utf8"));
  t.after(() => {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  // What `forge dash` does on Ctrl+C (src/cli.js), with process.exit replaced by a check.
  let aliveAtExit = null;
  await new Promise((resolve) => {
    d.server.close(() => {
      aliveAtExit = isAlive(pid);
      resolve(undefined);
    });
    d.server.closeAllConnections();
  });
  assert.equal(aliveAtExit, false, "the agent had exited when the callback ran");
  assert.equal(readFileSync(join(out, "signals.txt"), "utf8"), "SIGINT\nSIGTERM\n");
});

test("SSE: a client that stops reading is dropped once it leaves too much unread", async (t) => {
  const cap = 64 * 1024;
  const d = await dash(t, { workspace: { sseBufferMax: cap, sseMax: 1 } });
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const path = `/api/ws/sessions/${id}/events`;
  const auth = d.auth;
  // A client that takes the headers and then reads nothing more.
  const slow = await new Promise((resolve, reject) => {
    const req = httpGet(d.base + path, { headers: auth }, (res) => {
      res.pause();
      resolve({ req, res });
    });
    req.on("error", reject);
  });
  t.after(() => slow.req.destroy());
  assert.equal(slow.res.statusCode, 200);
  assert.equal((await d.get(path)).status, 429, "its one slot is taken");
  const text = "x".repeat(32 * 1024);
  let freed = false;
  for (let i = 0; i < 400 && !freed; i++) {
    appendEvent(d.root, id, { v: 1, kind: "message", role: "assistant", text });
    if (i % 10 === 9) {
      await delay(20);
      const probe = await stream(d.base, path, auth);
      probe.close();
      freed = probe.status === 200;
    }
  }
  assert.ok(freed, "the slow client was dropped and its slot freed");
});

test("SSE: a long replay to a slow reader is paced, not dropped; live events follow in order", async (t) => {
  const d = await dash(t, { workspace: { sseBufferMax: 64 * 1024 } });
  const { id } = (await d.post("/api/ws/sessions", ASK)).body;
  const text = "y".repeat(32 * 1024);
  for (let i = 0; i < 40; i++)
    appendEvent(d.root, id, { v: 1, kind: "message", role: "assistant", text });
  const got = await new Promise((resolve, reject) => {
    const req = httpGet(`${d.base}/api/ws/sessions/${id}/events`, { headers: d.auth }, (res) => {
      res.pause();
      resolve({ req, res, text: "" });
    });
    req.on("error", reject);
  });
  t.after(() => got.req.destroy());
  await delay(300); // the replay waits behind the paused reader
  appendEvent(d.root, id, { v: 1, kind: "message", role: "assistant", text: "live" });
  got.res.setEncoding("utf8");
  got.res.on("data", (c) => {
    got.text += c;
  });
  got.res.resume();
  await waitFor(() => sseEvents(got.text).length === 42, "the whole replay and the live event");
  const list = sseEvents(got.text);
  assert.deepEqual(
    list.map((e) => e.seq),
    Array.from({ length: 42 }, (_, i) => i + 1),
  );
  assert.equal(list.at(-1).text, "live");
});

test("close() while the workspace routes are still loading: shut down, answer 503", async (t) => {
  const d = await dash(t);
  let closedCalled = false;
  // Runs right after the dash's own handler, which has just started loading src/dash_ws.js
  // for this first /api/ws/ request: close() lands while the mount is not there yet.
  d.server.once("request", (req) => {
    if (req.url?.startsWith("/api/ws/"))
      d.server.close(() => {
        closedCalled = true;
      });
  });
  const r = await d.post("/api/ws/sessions", ASK);
  assert.equal(r.status, 503);
  assert.match(r.body.error, /stopping/);
  assert.equal(d.calls.length, 0, "nothing was started");
  await waitFor(() => closedCalled, "the close callback");
});
