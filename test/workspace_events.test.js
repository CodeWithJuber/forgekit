// FR-001: the workspace event schema v1. Every kind accepts a valid example and refuses a wrong
// type; caps truncate without leaving half a secret; the argument hash ignores key order; driver
// events from src/drivers/parsers.js map onto this schema, and anything unknown becomes `raw`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClaudeCode } from "../src/drivers/parsers.js";
import {
  CONTENT_MAX,
  canonicalArgsHash,
  EVENT_KINDS,
  EVENT_VERSION,
  fromDriverEvent,
  INPUT_MAX_BYTES,
  INPUT_MAX_DEPTH,
  makeEvent,
  OUTPUT_MAX,
  RAW_MAX,
  rawEvent,
  SESSION_ID_RE,
  TEXT_MAX,
  validateEvent,
} from "../src/workspace/events.js";
import { fakeAnthropic, fakeGithubPat } from "./_fixtures.js";

const SESSION = "0b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const HASH = "a".repeat(64);
const base = (seq = 1) => ({ v: 1, session: SESSION, seq, at: "2026-11-30T12:00:00.000Z" });

/** One valid event body per kind, and one field set to a wrong type. */
const EXAMPLES = {
  "session.started": [
    {
      agent: "claude-code",
      model: null,
      mode: "plan",
      cwd: "/tmp/project",
      worktree: "/tmp/project/.forge/worktrees/ws/x",
      branch: "forge/ws/x",
      loginMode: "api-key",
      keyVar: "DEEPSEEK_API_KEY",
      vendorSession: null,
      cliVersion: "2.1.0",
    },
    { mode: "yolo" },
  ],
  "message.delta": [{ role: "assistant", text: "Hel" }, { role: "user" }],
  message: [{ role: "user", text: "Fix the login bug" }, { text: 42 }],
  thought: [{ text: "The redirect loops because…" }, { text: ["a"] }],
  "tool.call": [
    { toolCallId: "t1", tool: "Bash", input: { command: "npm test" }, title: "Run tests" },
    { input: "npm test" },
  ],
  "tool.update": [
    {
      toolCallId: "t1",
      status: "done",
      content: [
        { type: "text", text: "ok" },
        { type: "diff", path: "src/a.js", patch: "@@ -1 +1 @@\n-a\n+b\n" },
        { type: "terminal", output: "1 passed" },
      ],
    },
    { status: "finished" },
  ],
  plan: [
    {
      entries: [
        { text: "Read the code", status: "done" },
        { text: "Write a test", status: "in_progress" },
      ],
      hash: "plan-1",
      needsApproval: true,
    },
    { needsApproval: "yes" },
  ],
  "permission.request": [
    {
      requestId: "r1",
      toolCallId: "t1",
      tool: "Bash",
      input: { command: "rm -rf build" },
      argsHash: HASH,
      risk: "execute",
      minimum: null,
      expiresAt: "2026-11-30T12:02:00.000Z",
    },
    { argsHash: "xyz" },
  ],
  "permission.resolved": [
    { requestId: "r1", decision: "deny", reason: "not now", by: "person" },
    { by: "robot" },
  ],
  usage: [
    { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 900, costUsd: 0.0123 },
    { costUsd: "0.01" },
  ],
  status: [{ status: "needs_you", reason: "permission" }, { status: "busy" }],
  verify: [{ verdict: "PASS", summary: "212 tests passed" }, { verdict: "pass" }],
  error: [{ message: "rate limited", code: "429" }, { message: null }],
  "session.ended": [{ reason: "completed", exitCode: 0, vendorSession: "abc" }, { exitCode: 1.5 }],
  raw: [{ source: "claude-code", text: "something odd" }, { source: 7 }],
};

test("version and kinds are fixed and frozen", () => {
  assert.equal(EVENT_VERSION, 1);
  assert.ok(Object.isFrozen(EVENT_KINDS));
  assert.deepEqual([...EVENT_KINDS].sort(), Object.keys(EXAMPLES).sort());
});

test("every kind accepts a valid example and refuses a wrong type", () => {
  for (const kind of EVENT_KINDS) {
    const [good, bad] = EXAMPLES[kind];
    const ok = validateEvent({ ...base(), kind, ...good });
    assert.deepEqual(ok, { ok: true }, `${kind}: ${ok.ok ? "" : ok.error}`);
    const wrong = validateEvent({ ...base(), kind, ...good, ...bad });
    assert.equal(wrong.ok, false, `${kind} accepted ${JSON.stringify(bad)}`);
    assert.equal(typeof wrong.error, "string");
  }
});

test("unknown kinds, unknown fields and bad common fields are refused", () => {
  const msg = { ...base(), kind: "message", role: "user", text: "hi" };
  assert.equal(validateEvent(msg).ok, true);
  assert.equal(validateEvent({ ...msg, kind: "telemetry" }).ok, false);
  assert.match(validateEvent({ ...msg, extra: 1 }).error, /unknown field extra/);
  assert.equal(validateEvent({ ...msg, v: 2 }).ok, false);
  assert.equal(validateEvent({ ...msg, seq: 0 }).ok, false);
  assert.equal(validateEvent({ ...msg, seq: 1.5 }).ok, false);
  assert.equal(validateEvent({ ...msg, at: "yesterday" }).ok, false);
  assert.equal(validateEvent({ ...msg, session: "../x" }).ok, false);
  assert.equal(validateEvent(null).ok, false);
  assert.equal(validateEvent([msg]).ok, false);
  // Nested shapes are closed too.
  const update = { ...base(), kind: "tool.update", toolCallId: "t1", status: "done" };
  assert.equal(validateEvent(update).ok, true, "content is optional");
  assert.equal(
    validateEvent({ ...update, content: [{ type: "text", text: "a", color: "red" }] }).ok,
    false,
  );
  assert.equal(validateEvent({ ...update, content: [{ type: "image", data: "" }] }).ok, false);
  const plan = { ...base(), kind: "plan", entries: [{ text: "a", status: "todo" }] };
  assert.equal(validateEvent(plan).ok, false);
});

test("cross-field rules: keyVar only with an api key and only a NAME; an approvable plan has a hash", () => {
  const started = { ...base(), kind: "session.started", ...EXAMPLES["session.started"][0] };
  assert.equal(validateEvent({ ...started, loginMode: "subscription" }).ok, false);
  const { keyVar: _drop, ...subscription } = { ...started, loginMode: "subscription" };
  assert.equal(validateEvent(subscription).ok, true);
  assert.equal(validateEvent({ ...started, keyVar: fakeAnthropic() }).ok, false);
  const plan = { ...base(), kind: "plan", entries: [], needsApproval: true };
  assert.equal(validateEvent(plan).ok, false);
  assert.equal(validateEvent({ ...plan, hash: "p1" }).ok, true);
  assert.equal(validateEvent({ ...plan, needsApproval: false }).ok, true);
});

test("makeEvent builds a draft the store completes; draft mode refuses store fields", () => {
  const draft = makeEvent("message", { role: "user", text: "hi" });
  assert.deepEqual(draft, { v: 1, kind: "message", role: "user", text: "hi" });
  assert.deepEqual(validateEvent(draft, { draft: true }), { ok: true });
  assert.equal(validateEvent(draft).ok, false, "a draft is not a stored event");
  assert.equal(validateEvent({ ...draft, seq: 1 }, { draft: true }).ok, false);
  // Unknown fields are kept, so validation refuses them instead of a silent drop.
  assert.equal(
    validateEvent(makeEvent("thought", { text: "a", mood: 1 }), { draft: true }).ok,
    false,
  );
  assert.equal(validateEvent(makeEvent("nope", {}), { draft: true }).ok, false);
});

test("caps truncate strings, tool content and oversized or over-deep input", () => {
  const long = makeEvent("message", { role: "assistant", text: "x".repeat(TEXT_MAX + 50) });
  assert.equal(long.text.length, TEXT_MAX);
  assert.ok(long.text.endsWith("…"));
  assert.equal(validateEvent(long, { draft: true }).ok, true);

  const big = makeEvent("tool.call", {
    toolCallId: "t",
    tool: "Write",
    input: { content: "y".repeat(INPUT_MAX_BYTES) },
  });
  assert.equal(big.input.truncated, "size");
  assert.ok(big.input.bytes > INPUT_MAX_BYTES);
  assert.equal(typeof big.input.preview, "string");
  assert.equal(validateEvent(big, { draft: true }).ok, true);

  let deep = { leaf: 1 };
  for (let i = 0; i < INPUT_MAX_DEPTH + 2; i++) deep = { deep };
  const nested = makeEvent("tool.call", { toolCallId: "t", tool: "X", input: deep });
  assert.equal(nested.input.truncated, "depth");
  assert.equal(validateEvent(nested, { draft: true }).ok, true);
  assert.equal(
    validateEvent({ ...base(), kind: "tool.call", toolCallId: "t", tool: "X", input: deep }).ok,
    false,
  );

  const items = Array.from({ length: CONTENT_MAX + 5 }, () => ({
    type: "terminal",
    output: "z".repeat(OUTPUT_MAX + 1),
  }));
  const update = makeEvent("tool.update", { toolCallId: "t", status: "done", content: items });
  assert.equal(update.content.length, CONTENT_MAX);
  assert.equal(update.content[0].output.length, OUTPUT_MAX);
  assert.match(update.content.at(-1).text, /more/);
  assert.equal(validateEvent(update, { draft: true }).ok, true);
});

test("an input whose shared subtrees would expand past the cap is cut without serializing it", () => {
  // Ten levels of ten references to one object: 10^10 paths, a few hundred bytes of objects.
  let shared = { leaf: 1 };
  for (let level = 0; level < 10; level++)
    shared = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`k${k}`, shared]));
  const started = Date.now();
  const draft = makeEvent("tool.call", { toolCallId: "t", tool: "X", input: shared });
  assert.ok(Date.now() - started < 1000, "bounded walk");
  assert.equal(draft.input.truncated, "size");
  assert.equal(validateEvent(draft, { draft: true }).ok, true);
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.equal(
    makeEvent("tool.call", { toolCallId: "t", tool: "X", input: cyclic }).input.truncated,
    "depth",
  );
});

test("a cap never keeps the front half of a secret", () => {
  const key = fakeAnthropic();
  const text = `${"a".repeat(TEXT_MAX - 12)} ${key}`;
  const capped = makeEvent("message", { role: "assistant", text }).text;
  assert.equal(capped.length <= TEXT_MAX, true);
  assert.ok(!capped.includes(key.slice(0, 10)), "the key prefix leaked through the cut");
});

test("canonicalArgsHash ignores key order and changes with any value", () => {
  const a = canonicalArgsHash("Bash", { command: "ls", opts: { a: 1, b: [1, 2] } });
  const b = canonicalArgsHash("Bash", { opts: { b: [1, 2], a: 1 }, command: "ls" });
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, b);
  assert.notEqual(a, canonicalArgsHash("Bash", { command: "ls", opts: { a: 2, b: [1, 2] } }));
  assert.notEqual(a, canonicalArgsHash("Bash", { command: "ls", opts: { a: 1, b: [2, 1] } }));
  assert.notEqual(a, canonicalArgsHash("Shell", { command: "ls", opts: { a: 1, b: [1, 2] } }));
  assert.notEqual(a, canonicalArgsHash("Bash", { command: "ls ", opts: { a: 1, b: [1, 2] } }));
});

test("rawEvent redacts secrets and caps the line", () => {
  const key = fakeAnthropic();
  const pat = fakeGithubPat();
  const raw = rawEvent("claude-code", `odd line ${key} and ${pat}`);
  assert.equal(raw.kind, "raw");
  assert.equal(raw.source, "claude-code");
  assert.ok(raw.text.startsWith("odd line"));
  assert.ok(!raw.text.includes(key) && !raw.text.includes(pat));
  assert.deepEqual(validateEvent(raw, { draft: true }), { ok: true });
  const long = rawEvent("codex", "q".repeat(RAW_MAX * 3));
  assert.equal(long.text.length, RAW_MAX);
  assert.equal(rawEvent("", 5).source, "unknown");
});

const driver = (fields) => ({
  v: 1,
  run: "run-1",
  seq: 3,
  at: "2026-11-30T12:00:00.000Z",
  driver: "claude-code",
  kind: "raw",
  phase: null,
  tool: null,
  summary: "",
  usage: null,
  ...fields,
});
const usage = { inputTokens: 10, outputTokens: 5, cachedTokens: 2, costUsd: 0.01, turns: 1 };

test("fromDriverEvent maps every parser kind, and unknown input to raw", () => {
  const kinds = (e) => fromDriverEvent(e).map((d) => d.kind);
  const one = (e) => {
    const out = fromDriverEvent(e);
    for (const d of out) assert.deepEqual(validateEvent(d, { draft: true }), { ok: true }, d.kind);
    return out;
  };
  assert.deepEqual(one(driver({ kind: "init", summary: "session s-1" }))[0], {
    v: 1,
    kind: "status",
    status: "working",
    reason: "session s-1",
  });
  assert.deepEqual(one(driver({ kind: "text", summary: "Hello" }))[0], {
    v: 1,
    kind: "message",
    role: "assistant",
    text: "Hello",
  });
  const call = one(driver({ kind: "tool", phase: "start", tool: "Bash", summary: "Bash" }))[0];
  assert.equal(call.kind, "tool.call");
  assert.equal(call.tool, "Bash");
  assert.deepEqual(call.input, {});
  const end = one(driver({ kind: "tool", phase: "end", summary: "toolu_1" }))[0];
  assert.equal(end.kind, "tool.update");
  assert.equal(end.status, "done");
  assert.equal(one(driver({ kind: "tool", phase: null }))[0].status, "running");
  assert.deepEqual(one(driver({ kind: "usage", usage }))[0], {
    v: 1,
    kind: "usage",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    costUsd: 0.01,
  });
  // A failed result carries cost: the error and its usage both survive.
  assert.deepEqual(kinds(driver({ kind: "error", summary: "boom", usage })), ["error", "usage"]);
  assert.deepEqual(kinds(driver({ kind: "result", summary: "done", usage })), ["usage"]);
  assert.deepEqual(kinds(driver({ kind: "result", summary: "done" })), ["raw"]);
  assert.deepEqual(kinds(driver({ kind: "raw", summary: "?" })), ["raw"]);
  assert.deepEqual(kinds(driver({ kind: "telepathy", summary: "?" })), ["raw"]);
  for (const odd of [null, "line", 7, [], { kind: "text", usage: "lots" }]) {
    const out = one(odd);
    assert.ok(out.length >= 1, "never dropped");
  }
  assert.equal(fromDriverEvent(null)[0].kind, "raw");
});

test("fromDriverEvent takes real parser output and redacts what it passes on", () => {
  const line = JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "text", text: `here is ${fakeGithubPat()}` }] },
  });
  const [draft] = fromDriverEvent(
    parseClaudeCode(line, { run: "r", seq: 1, driver: "claude-code" }),
  );
  assert.equal(draft.kind, "message");
  const unknown = fromDriverEvent(parseClaudeCode(`not json ${fakeGithubPat()}`, {}));
  assert.equal(unknown[0].kind, "raw");
  assert.ok(!unknown[0].text.includes(fakeGithubPat()));
});

test("the session id pattern is a lowercase UUID and nothing path-like", () => {
  assert.ok(SESSION_ID_RE.test(SESSION));
  for (const bad of ["../x", "", "x/../../y", SESSION.toUpperCase(), `${SESSION}/..`])
    assert.equal(SESSION_ID_RE.test(bad), false, bad);
});
