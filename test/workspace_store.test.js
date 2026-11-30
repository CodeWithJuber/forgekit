// FR-002: the private session store. One folder per session outside the worktree, 0700/0600;
// every string redacted before it is written; seq gap-free across rotation and restarts; corrupt
// lines skipped and counted; ids that are not UUIDs refused before any path is built; a draft
// that breaks a limit is kept as a note, never lost; live subscribers see every stored event.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  appendEvent,
  closeSession,
  createSession,
  EVENTS_MAX_BYTES,
  getSession,
  listSessions,
  META_FLUSH_MS,
  newSessionId,
  readEvents,
  SESSION_ID_RE,
  SUBSCRIBERS_MAX,
  sessionsDir,
  subscribe,
} from "../src/workspace/store.js";
import { fakeAnthropic, fakeGithubPat } from "./_fixtures.js";

// A private home for this file, outside every project root the tests create.
const HOME = mkdtempSync(join(tmpdir(), "forge-ws-home-"));
process.env.FORGE_HOME = HOME;
const POSIX = process.platform !== "win32";

function project(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-ws-store-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return root;
}
const message = (text) => ({ v: 1, kind: "message", role: "user", text });
const mode = (p) => statSync(p).mode & 0o777;
/** A clock that moves one meta flush interval per call, so every append also updates meta. */
const clock = (start) => {
  let t = Date.parse(start);
  return () => (t += META_FLUSH_MS);
};
const STORE_URL = new URL("../src/workspace/store.js", import.meta.url).href;

test("sessions live under the private state dir, keyed by the workspace, never in the tree", (t) => {
  const root = project(t);
  const dir = sessionsDir(root);
  const key = createHash("sha256").update(realpathSync.native(root)).digest("hex");
  assert.equal(dir, join(realpathSync.native(HOME), "workspace", key, "sessions"));
  assert.ok(!dir.startsWith(realpathSync.native(root)));
  assert.ok(EVENTS_MAX_BYTES > 1024 * 1024, "the default cap holds a long session");
});

test("a FORGE_HOME inside the worktree is refused", (t) => {
  const root = project(t);
  const saved = process.env.FORGE_HOME;
  process.env.FORGE_HOME = join(root, ".state");
  try {
    assert.throws(() => createSession(root, {}), /outside/);
  } finally {
    process.env.FORGE_HOME = saved;
  }
});

test("create, append and read: seq, session and at are assigned; meta follows", (t) => {
  const root = project(t);
  const now = clock("2026-11-30T12:00:00.000Z");
  const id = createSession(root, { agent: "claude-code", title: "fix login" }, { now });
  assert.match(id, SESSION_ID_RE);
  assert.match(newSessionId(), SESSION_ID_RE);
  const meta = getSession(root, id);
  assert.equal(meta.id, id);
  assert.equal(meta.agent, "claude-code");
  assert.equal(meta.lastSeq, 0);
  assert.equal(meta.closedAt, null);

  const first = appendEvent(root, id, message("one"), { now });
  // Store fields in a draft are ignored: the store assigns them.
  const second = appendEvent(root, id, { ...message("two"), seq: 99, session: "x" }, { now });
  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.equal(second.session, id);
  assert.equal(
    second.at,
    new Date(Date.parse("2026-11-30T12:00:00.000Z") + 3 * META_FLUSH_MS).toISOString(),
  );
  assert.deepEqual(Object.keys(first).slice(0, 5), ["v", "session", "seq", "at", "kind"]);

  const read = readEvents(root, id);
  assert.deepEqual(read, { events: [first, second], skipped: 0, missing: false });
  assert.deepEqual(readEvents(root, id, 1).events, [second]);
  assert.equal(getSession(root, id).lastSeq, 2);
  assert.equal(getSession(root, id).updatedAt, second.at);
});

test("folders are 0700 and files 0600", { skip: !POSIX && "POSIX modes only" }, (t) => {
  const root = project(t);
  const id = createSession(root, {});
  const dir = join(sessionsDir(root), id);
  for (let i = 0; i < 12; i++) appendEvent(root, id, message(`m${i}`), { maxBytes: 600 });
  assert.equal(mode(sessionsDir(root)), 0o700);
  assert.equal(mode(join(sessionsDir(root), "..")), 0o700);
  assert.equal(mode(dir), 0o700);
  for (const f of ["meta.json", "events.ndjson", "events.1.ndjson"])
    assert.equal(mode(join(dir, f)), 0o600, f);
});

test("rotation keeps one old file and seq stays gap-free", (t) => {
  const root = project(t);
  const id = createSession(root, {});
  const dir = join(sessionsDir(root), id);
  for (let i = 1; i <= 30; i++) appendEvent(root, id, message(`message ${i}`), { maxBytes: 700 });
  assert.ok(existsSync(join(dir, "events.1.ndjson")));
  assert.ok(statSync(join(dir, "events.ndjson")).size <= 700);
  const { events, skipped } = readEvents(root, id);
  assert.equal(skipped, 0);
  assert.equal(events.at(-1).seq, 30);
  assert.ok(events[0].seq > 1, "older rotations are dropped");
  events.forEach((e, i) => {
    if (i) assert.equal(e.seq, events[i - 1].seq + 1, "no gap");
  });
  assert.equal(appendEvent(root, id, message("next"), { maxBytes: 700 }).seq, 31);
});

test("a corrupt line is skipped and counted; the next append continues the seq", (t) => {
  const root = project(t);
  const id = createSession(root, {});
  const file = join(sessionsDir(root), id, "events.ndjson");
  appendEvent(root, id, message("a"));
  appendEvent(root, id, message("b"));
  appendFileSync(file, '{"v":1,"kind":"message","oops\n');
  appendFileSync(file, `${JSON.stringify({ v: 1, kind: "telemetry" })}\n`);
  // A torn last line with no newline must not swallow the next event.
  appendFileSync(file, '{"half":');
  const c = appendEvent(root, id, message("c"));
  assert.equal(c.seq, 3);
  const { events, skipped } = readEvents(root, id);
  assert.deepEqual(
    events.map((e) => e.text),
    ["a", "b", "c"],
  );
  assert.equal(skipped, 3);
});

test("a missing session reads as empty; a missing session cannot be appended to", (t) => {
  const root = project(t);
  const ghost = newSessionId();
  assert.deepEqual(readEvents(root, ghost), { events: [], skipped: 0, missing: true });
  assert.equal(getSession(root, ghost), null);
  assert.equal(closeSession(root, ghost), null);
  assert.throws(() => appendEvent(root, ghost, message("x")), /unknown/);
});

test("ids that are not UUIDs are refused before a path is built", (t) => {
  const root = project(t);
  for (const bad of ["../x", "..", "", "a/b", 42, null])
    for (const call of [
      () => readEvents(root, bad),
      () => appendEvent(root, bad, message("x")),
      () => getSession(root, bad),
      () => closeSession(root, bad),
    ])
      assert.throws(call, /invalid session id/, String(bad));
  const id = createSession(root, {});
  assert.throws(() => readEvents(root, id, -1), /afterSeq/);
});

test("every string is redacted before it is written, deep inside tool input too", (t) => {
  const root = project(t);
  const pat = fakeGithubPat();
  const key = fakeAnthropic();
  const id = createSession(root, { title: `token ${pat}` });
  appendEvent(root, id, {
    v: 1,
    kind: "tool.call",
    toolCallId: "t1",
    tool: "Bash",
    input: {
      argv: ["curl", { header: `Bearer ${key}` }],
      // Values that only their key marks as secret: masked whole, not just a first word.
      env: { [["API", "TOKEN"].join("_")]: "s3cr3tvalue" },
      login: { [["pass", "word"].join("")]: "correct horse battery" },
      max_tokens: "100",
    },
    title: `run with ${pat}`,
  });
  appendEvent(root, id, message(`my key is ${key}`));
  const dir = join(sessionsDir(root), id);
  const onDisk =
    readFileSync(join(dir, "events.ndjson"), "utf8") + readFileSync(join(dir, "meta.json"), "utf8");
  for (const secret of [pat, key, "s3cr3tvalue", "horse battery"])
    assert.ok(!onDisk.includes(secret), "secret on disk");
  const [call] = readEvents(root, id).events;
  assert.equal(call.input.argv[0], "curl", "ordinary values survive");
  assert.equal(call.input.max_tokens, "100", "a key that only mentions tokens is not masked");
});

test("a draft past a limit is kept degraded, never lost; only programming errors throw", (t) => {
  const root = project(t);
  const id = createSession(root, {});
  // A huge input AHEAD of the required fields: the input is cut, the call itself is kept.
  const call = appendEvent(root, id, {
    kind: "tool.call",
    input: { many: Array.from({ length: 150000 }, () => 1) },
    toolCallId: "t1",
    tool: "Bash",
  });
  assert.equal(call.kind, "tool.call");
  assert.equal(call.toolCallId, "t1");
  assert.equal(call.input.truncated, "size");
  // A field nested past the redaction walk's depth: stored as a raw note with its own seq.
  let deep = "x";
  for (let i = 0; i < 100; i++) deep = { deep };
  const note = appendEvent(root, id, { kind: "message", role: "user", text: deep });
  assert.equal(note.kind, "raw");
  assert.equal(note.source, "store");
  assert.equal(note.seq, 2);
  assert.match(note.text, /message/);
  assert.match(note.text, /depth/);
  // A field of the wrong type is kept the same way, naming the field.
  const robot = appendEvent(root, id, { v: 1, kind: "message", role: "robot", text: "x" });
  assert.equal(robot.kind, "raw");
  assert.match(robot.text, /role/);
  // Programming errors still throw and use up no seq.
  assert.throws(() => appendEvent(root, id, { v: 1, kind: "nope" }), /unknown event kind/);
  assert.throws(() => appendEvent(root, id, "message"), /object/);
  assert.equal(appendEvent(root, id, message("ok")).seq, 4);
  assert.deepEqual(
    readEvents(root, id).events.map((e) => e.kind),
    ["tool.call", "raw", "raw", "message"],
  );
});

test("subscribers get every stored event live, in order; a failing one is dropped", async (t) => {
  const root = project(t);
  const id = createSession(root, {});
  const seen = [];
  const off = subscribe(root, id, (ev) => seen.push(ev));
  const a = appendEvent(root, id, message("a"));
  assert.equal(seen[0], a, "the same object appendEvent returns");

  let thrown = 0;
  subscribe(root, id, () => {
    thrown++;
    throw new Error("boom");
  });
  let rejected = 0;
  subscribe(root, id, async () => {
    rejected++;
    throw new Error("async boom");
  });
  appendEvent(root, id, message("b"));
  await new Promise((resolve) => setImmediate(resolve));
  appendEvent(root, id, message("c"));
  assert.equal(thrown, 1, "a throwing subscriber is removed");
  assert.equal(rejected, 1, "a rejecting subscriber is removed");

  // A subscriber that appends: everyone still sees events in seq order.
  const order = [];
  const offEcho = subscribe(root, id, (ev) => {
    if (ev.text === "ping") appendEvent(root, id, message("pong"));
  });
  const offOrder = subscribe(root, id, (ev) => order.push(ev.text));
  appendEvent(root, id, message("ping"));
  assert.deepEqual(order, ["ping", "pong"]);
  offEcho();
  offOrder();
  off();
  off();
  appendEvent(root, id, message("after"));
  assert.deepEqual(
    seen.map((e) => e.seq),
    [1, 2, 3, 4, 5],
  );
});

test("subscriptions are bounded per session and need a real session", (t) => {
  const root = project(t);
  const id = createSession(root, {});
  const offs = [];
  for (let i = 0; i < SUBSCRIBERS_MAX; i++) offs.push(subscribe(root, id, () => {}));
  assert.throws(() => subscribe(root, id, () => {}), RangeError);
  offs.pop()();
  offs.push(subscribe(root, id, () => {}));
  for (const off of offs) off();
  assert.throws(() => subscribe(root, "../x", () => {}), /invalid session id/);
  assert.throws(() => subscribe(root, newSessionId(), () => {}), /unknown/);
  assert.throws(() => subscribe(root, id, "fn"), TypeError);
});

test("meta.json is flushed on key events or once per interval; seq never comes from it", (t) => {
  const root = project(t);
  const T = Date.parse("2026-11-30T12:00:00.000Z");
  let ms = T;
  const now = () => ms;
  const id = createSession(root, {}, { now });
  const dir = join(sessionsDir(root), id);
  for (let i = 0; i < 5; i++) appendEvent(root, id, message(`m${i}`), { now });
  assert.equal(getSession(root, id).lastSeq, 1, "only the first append flushed");
  appendEvent(root, id, { v: 1, kind: "status", status: "working" }, { now });
  assert.equal(getSession(root, id).lastSeq, 6, "a status event flushes");
  for (let i = 0; i < 3; i++) appendEvent(root, id, message(`n${i}`), { now });
  assert.equal(getSession(root, id).lastSeq, 6, "lags inside the interval");
  ms += META_FLUSH_MS;
  appendEvent(root, id, message("later"), { now });
  assert.equal(getSession(root, id).lastSeq, 10);
  assert.equal(getSession(root, id).updatedAt, new Date(ms).toISOString());
  appendEvent(root, id, message("x"), { now });
  appendEvent(root, id, message("y"), { now });
  assert.equal(getSession(root, id).lastSeq, 10);
  if (POSIX) chmodSync(dir, 0o755);

  // A restart (a new process) between flushes takes the seq from the log, not the stale meta.
  const script = [
    `const { appendEvent } = await import(${JSON.stringify(STORE_URL)});`,
    `const ev = appendEvent(${JSON.stringify(root)}, ${JSON.stringify(id)}, ${JSON.stringify(message("restart"))});`,
    "process.stdout.write(String(ev.seq));",
  ].join("\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, FORGE_HOME: HOME },
    encoding: "utf8",
  });
  assert.equal(child.stderr, "");
  assert.equal(child.stdout, "13");
  if (POSIX) assert.equal(mode(dir), 0o700, "a wider session folder is tightened");
  // This process sees the log grew under it and re-derives too.
  assert.equal(appendEvent(root, id, message("back"), { now }).seq, 14);
  assert.deepEqual(
    readEvents(root, id).events.map((e) => e.seq),
    Array.from({ length: 14 }, (_, i) => i + 1),
  );
});

test("a wider sessions dir is tightened; symlinked state is refused, never followed", {
  skip: !POSIX && "POSIX modes and symlinks only",
}, (t) => {
  const root = project(t);
  createSession(root, {});
  chmodSync(sessionsDir(root), 0o755);
  createSession(root, {});
  assert.equal(mode(sessionsDir(root)), 0o700);

  const outside = join(dirname(root), "outside.txt");
  writeFileSync(outside, "keep\n");
  const id = createSession(root, {});
  symlinkSync(outside, join(sessionsDir(root), id, "events.ndjson"));
  assert.throws(() => appendEvent(root, id, message("x")), /symlink/);
  assert.throws(() => readEvents(root, id), /symlink/);
  assert.equal(readFileSync(outside, "utf8"), "keep\n");

  const m = createSession(root, {});
  const metaPath = join(sessionsDir(root), m, "meta.json");
  const realMeta = readFileSync(metaPath, "utf8");
  writeFileSync(outside, realMeta);
  rmSync(metaPath);
  symlinkSync(outside, metaPath);
  assert.equal(getSession(root, m), null, "a symlinked meta reads as corrupt");
  assert.ok(!listSessions(root).some((s) => s.id === m));
  assert.equal(closeSession(root, m), null);
  assert.equal(readFileSync(outside, "utf8"), realMeta, "never written through the link");

  const s = createSession(root, {});
  const sdir = join(sessionsDir(root), s);
  const moved = join(dirname(root), "moved");
  renameSync(sdir, moved);
  symlinkSync(moved, sdir);
  assert.throws(() => appendEvent(root, s, message("x")), /symlink/);
  assert.throws(() => readEvents(root, s), /symlink/);
});

test("listSessions sorts by last update and skips a corrupt meta; close marks closedAt once", (t) => {
  const root = project(t);
  assert.deepEqual(listSessions(root), []);
  const now = clock("2026-11-30T12:00:00.000Z");
  const a = createSession(root, { n: "a" }, { now });
  const b = createSession(root, { n: "b" }, { now });
  const broken = createSession(root, { n: "c" }, { now });
  writeFileSync(join(sessionsDir(root), broken, "meta.json"), "{not json");
  appendEvent(root, a, message("bump"), { now });
  assert.deepEqual(
    listSessions(root).map((m) => m.id),
    [a, b],
  );
  const closed = closeSession(root, b, { now });
  assert.equal(closed.closedAt, "2026-11-30T12:00:05.000Z");
  assert.equal(closeSession(root, b, { now }).closedAt, closed.closedAt, "idempotent");
  assert.deepEqual(
    listSessions(root).map((m) => m.id),
    [b, a],
  );
  // Reserved meta fields cannot be set by the caller.
  const c = createSession(root, { id: "../x", lastSeq: 7, closedAt: "never" });
  assert.equal(getSession(root, c).id, c);
  assert.equal(getSession(root, c).lastSeq, 0);
  assert.equal(getSession(root, c).closedAt, null);
});
