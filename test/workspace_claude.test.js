// FR-004, FR-005, FR-028: agent detection and the Claude Code stream-json driver.
//
// Every `claude` here is a FAKE on a temporary PATH: a /bin/sh wrapper that execs this Node
// binary on a small script written next to it. The real CLI is never run, so no login is used.
//
// Fixture provenance: test/fixtures/workspace/claude-stream.jsonl is hand-written ("composed")
// from the documented shapes, read 2026-11-30, not recorded from a real run:
//   - code.claude.com/docs/en/headless.md: `system/init`, `stream_event` text deltas, the
//     `system/api_retry` field table, `permission_denied` system messages and the result's
//     `permission_denials` under `--permission-prompts none`;
//   - code.claude.com/docs/en/agent-sdk/typescript.md: SDKAssistantMessage, SDKUserMessage,
//     SDKPartialAssistantMessage, SDKPermissionDeniedMessage, SDKToolProgressMessage,
//     SDKCompactBoundaryMessage and SDKResultMessage; content blocks (text, thinking, tool_use,
//     tool_result) follow the Anthropic Messages API types those pages link.
// Ids, counts and costs are made up; `model` is the alias `sonnet`, not a model id. The file
// holds two turns: the fake prints the lines up to and including the first `result` for the
// first prompt and the rest for the second. The first run on a normal Claude login replaces it
// (spec FR-005).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { driver } from "../src/drivers/table.js";
import { CANCEL_GRACE_MS, createClaudeMapper, startClaude } from "../src/workspace/claude.js";
import { RAW_MAX, validateEvent } from "../src/workspace/events.js";
import {
  detectAgents,
  MIN_VERSION,
  PROVIDERS,
  parseVersion,
  VERSION_TIMEOUT_MS,
} from "../src/workspace/providers.js";
import { fakeAnthropic } from "./_fixtures.js";

// CI services export CI=true, which refuses the stream row's subscription mode whatever env a
// caller passes (FR-028). This file's own process starts without it; the tests that need it
// set it themselves.
delete process.env.CI;

const posixOnly = { skip: process.platform === "win32" && "the fake claude is a shell script" };
const FIXTURE = fileURLToPath(new URL("./fixtures/workspace/claude-stream.jsonl", import.meta.url));
const LINES = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
const S = "5e5510a1-0000-4000-8000-000000000001";
const key = (...parts) => parts.join("_");
const API_KEY = key("ANTHROPIC", "API", "KEY");
const AUTH_TOKEN = key("ANTHROPIC", "AUTH", "TOKEN");
const tmp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const STREAM_ARGV = driver("claude-code-stream").argv("");

// The fake CLI. `--version` prints FAKE_VERSION. Otherwise it records its argv, its environment
// variable NAMES and every stdin line, prints fixture turn N for the Nth stdin line, and exits
// FAKE_EXIT when stdin ends. FAKE_SIGINT=ignore records SIGINT and keeps running (only SIGTERM
// ends it); otherwise SIGINT exits 130.
const FAKE_SCRIPT = [
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  'import { createInterface } from "node:readline";',
  "const at = (name) => process.env.FAKE_OUT + '/' + name;",
  "const ignore = process.env.FAKE_SIGINT === 'ignore';",
  "const args = process.argv.slice(2);",
  "let alive = null;",
  "const stay = () => { alive ??= setInterval(() => {}, 1000); };",
  "process.on('SIGINT', () => {",
  "  appendFileSync(at('signals.txt'), 'SIGINT\\n');",
  "  if (ignore) stay(); else process.exit(130);",
  "});",
  "if (args[0] === '--version') {",
  "  writeFileSync(at('version-env.txt'), Object.keys(process.env).join('\\n'));",
  "  process.stdout.write((process.env.FAKE_VERSION ?? '2.1.300 (Claude Code)') + '\\n');",
  "  process.exit(Number(process.env.FAKE_VERSION_EXIT ?? 0));",
  "}",
  "writeFileSync(at('argv.json'), JSON.stringify(args));",
  "writeFileSync(at('env.txt'), Object.keys(process.env).join('\\n'));",
  "const turns = [[]];",
  "for (const l of readFileSync(process.env.FAKE_FIXTURE, 'utf8').split('\\n').filter(Boolean)) {",
  "  turns.at(-1).push(l);",
  "  if (JSON.parse(l).type === 'result') turns.push([]);",
  "}",
  "let n = 0;",
  "const rl = createInterface({ input: process.stdin });",
  "rl.on('line', (line) => {",
  "  appendFileSync(at('stdin.jsonl'), line + '\\n');",
  "  for (const l of turns[n++] ?? []) process.stdout.write(l + '\\n');",
  "});",
  "rl.on('close', () => {",
  "  if (ignore) stay(); else process.exitCode = Number(process.env.FAKE_EXIT ?? 0);",
  "});",
  "",
].join("\n");

/** A fake `claude` in a fresh bin folder; `out` receives what it records. */
function fakeClaude(binRoot = tmp("forge-ws-bin-")) {
  const out = tmp("forge-ws-out-");
  mkdirSync(binRoot, { recursive: true });
  const script = join(out, "fake-claude.mjs");
  writeFileSync(script, FAKE_SCRIPT);
  writeFileSync(
    join(binRoot, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(join(binRoot, "claude"), 0o755);
  return { bin: binRoot, out };
}

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const userLine = (text) => ({
  type: "user",
  message: { role: "user", content: text },
  parent_tool_use_id: null,
});

/** The drafts the fixture maps to, in order (`raw` drafts compared by their source line). */
function expectedDrafts({ mode, cwd }) {
  const todos = JSON.parse(LINES[8]).message.content[0].input.todos;
  const text = (t) => [{ type: "text", text: t }];
  return [
    {
      v: 1,
      kind: "session.started",
      agent: "claude",
      model: "sonnet",
      mode,
      cwd,
      loginMode: "subscription",
      vendorSession: S,
      cliVersion: null,
    },
    { v: 1, kind: "error", message: "API retry 1 of 10: overloaded (HTTP 529)", code: "api_retry" },
    { v: 1, kind: "message.delta", role: "assistant", text: "Let me look" },
    { v: 1, kind: "message.delta", role: "assistant", text: " at the files." },
    { v: 1, kind: "thought", text: "The user wants a summary of the repository." },
    { v: 1, kind: "message", role: "assistant", text: "Let me look at the files." },
    { v: 1, kind: "tool.call", toolCallId: "toolu_01", tool: "TodoWrite", input: { todos } },
    {
      v: 1,
      kind: "plan",
      entries: [
        { text: "Read the README", status: "in_progress" },
        { text: "Summarize the repository", status: "pending" },
      ],
    },
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_01",
      status: "done",
      content: text("Todos have been modified successfully."),
    },
    {
      v: 1,
      kind: "tool.call",
      toolCallId: "toolu_02",
      tool: "Bash",
      input: { command: "ls", description: "List files" },
    },
    { v: 1, kind: "tool.update", toolCallId: "toolu_02", status: "running" },
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_02",
      status: "done",
      content: text("README.md\nsrc"),
    },
    {
      v: 1,
      kind: "tool.call",
      toolCallId: "toolu_03",
      tool: "Bash",
      input: { command: "rm -rf build" },
    },
    // The broker owns permission events; Claude's own denial shows on the tool call.
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_03",
      status: "failed",
      content: text("denied: Nobody can approve this request"),
    },
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_03",
      status: "failed",
      content: text("Permission to use Bash has been denied."),
    },
    { v: 1, kind: "raw", source: "claude", text: LINES[16] },
    {
      v: 1,
      kind: "message",
      role: "assistant",
      text: "The repository has a README and a src folder.",
    },
    {
      v: 1,
      kind: "usage",
      inputTokens: 1200,
      outputTokens: 80,
      cacheReadTokens: 300,
      costUsd: 0.25,
    },
    // turn 2
    { v: 1, kind: "message.delta", role: "assistant", text: "Writing the notes." },
    {
      v: 1,
      kind: "tool.call",
      toolCallId: "toolu_04",
      tool: "Write",
      input: { file_path: "/repo/NOTES.md", content: "notes" },
    },
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_04",
      status: "failed",
      content: text("Permission to use Write has been denied."),
    },
    { v: 1, kind: "message", role: "assistant", text: "I could not write the notes file." },
    // The result's permission_denials repeats toolu_03 (already shown): only toolu_04 is new.
    {
      v: 1,
      kind: "tool.update",
      toolCallId: "toolu_04",
      status: "failed",
      content: text("denied: no reason reported"),
    },
    // The running total went 0.25 -> 0.75: this turn cost 0.5. Tokens are per turn.
    { v: 1, kind: "usage", inputTokens: 400, outputTokens: 20, cacheReadTokens: 0, costUsd: 0.5 },
  ];
}

const mapAll = (mapper, lines) => lines.flatMap((l) => mapper.map(l));
const resultLine = (fields) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: S, ...fields });

// --- providers ------------------------------------------------------------------------------

test("PROVIDERS lists claude on the stream row and is frozen", () => {
  assert.ok(Object.isFrozen(PROVIDERS));
  assert.deepEqual(
    PROVIDERS.map((p) => [p.id, p.driver]),
    [["claude", "claude-code-stream"]],
  );
  assert.ok(PROVIDERS.every((p) => Object.isFrozen(p) && typeof p.label === "string"));
  assert.ok(VERSION_TIMEOUT_MS > 0 && VERSION_TIMEOUT_MS <= 30000);
});

test("parseVersion keeps the version number and nothing else", () => {
  assert.equal(parseVersion("2.1.300 (Claude Code)\n"), "2.1.300");
  assert.equal(parseVersion("claude 2.1.259-beta.1"), "2.1.259-beta.1");
  assert.equal(parseVersion(""), null);
  assert.equal(parseVersion("v10"), null);
  assert.equal(parseVersion(undefined), null);
});

test(
  "detectAgents finds the fake claude outside the project and runs --version",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin, out } = fakeClaude();
    const [claude] = await detectAgents({ env: { PATH: bin, FAKE_OUT: out }, projectRoot: root });
    assert.deepEqual(claude, {
      id: "claude",
      label: "Claude Code",
      available: true,
      binary: join(bin, "claude"),
      version: "2.1.300",
      loginMode: "subscription",
      keyVar: null,
    });
  },
);

test(
  "an api-key login is reported by the variable's NAME, never its value",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin, out } = fakeClaude();
    const secret = fakeAnthropic();
    for (const name of [API_KEY, AUTH_TOKEN]) {
      const env = { PATH: bin, FAKE_OUT: out, [name]: secret };
      const [claude] = await detectAgents({ env, projectRoot: root });
      assert.equal(claude.loginMode, "api-key");
      assert.equal(claude.keyVar, name);
      assert.equal(claude.available, true);
      assert.ok(!JSON.stringify(claude).includes(secret), "the value is never reported");
      // `--version` never needs a key: it runs with the key variables scrubbed.
      const names = read(join(out, "version-env.txt")).split("\n");
      assert.ok(names.includes("FAKE_OUT") && !names.includes(name));
    }
    const [empty] = await detectAgents({
      env: { PATH: bin, FAKE_OUT: out, [API_KEY]: "" },
      projectRoot: root,
    });
    assert.equal(empty.loginMode, "subscription", "an empty variable is not a login");
  },
);

test(
  "a missing binary or one inside the project is unavailable, with the reason",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const never = () => assert.fail("--version must not run when no binary resolves");
    const [missing] = await detectAgents({
      env: { PATH: tmp("forge-ws-empty-") },
      projectRoot: root,
      run: never,
    });
    assert.equal(missing.available, false);
    assert.equal(missing.binary, null);
    assert.equal(missing.version, null);
    assert.match(missing.reason, /not found on PATH/);

    const planted = fakeClaude(join(root, "node_modules", ".bin"));
    const [inside] = await detectAgents({
      env: { PATH: planted.bin, FAKE_OUT: planted.out },
      projectRoot: root,
      run: never,
    });
    assert.equal(inside.available, false);
    assert.equal(inside.binary, null);
    assert.match(inside.reason, /inside the project/);
  },
);

test("a custom endpoint or cloud provider is never labelled subscription", posixOnly, async () => {
  const root = tmp("forge-ws-project-");
  const { bin } = fakeClaude();
  const run = async () => "2.1.300";
  const detect = async (extra) =>
    (await detectAgents({ env: { PATH: bin, ...extra }, projectRoot: root, run }))[0];
  for (const name of [
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_MANTLE",
  ]) {
    // A marker inside the value: if any part of the value were reported, the marker would be.
    const marker = "forge-value-marker-7f3a";
    const value = name === "ANTHROPIC_BASE_URL" ? `https://gateway.example.invalid/${marker}` : "1";
    const agent = await detect({ [name]: value });
    assert.equal(agent.loginMode, "api-key", name);
    assert.equal(agent.keyVar, name);
    if (name === "ANTHROPIC_BASE_URL")
      assert.ok(!JSON.stringify(agent).includes(marker), "the value is never reported");
  }
  // The routing variable is the one to name: with Bedrock on, an Anthropic key is not used.
  const both = await detect({ CLAUDE_CODE_USE_BEDROCK: "1", [API_KEY]: "placeholder" });
  assert.equal(both.keyVar, "CLAUDE_CODE_USE_BEDROCK");
  // A switch turned off is not a login.
  for (const off of ["0", "false", ""])
    assert.equal((await detect({ CLAUDE_CODE_USE_VERTEX: off })).loginMode, "subscription", off);
  // The OAuth token of `claude setup-token` is the subscription login itself.
  const oauth = key("CLAUDE", "CODE", "OAUTH", "TOKEN");
  assert.equal((await detect({ [oauth]: "placeholder" })).loginMode, "subscription");
});

test(
  "FR-028: CI set in the process environment counts even when the env passed lacks it",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin } = fakeClaude();
    const run = async () => "2.1.300";
    process.env.CI = "true";
    try {
      const [sub] = await detectAgents({ env: { PATH: bin }, projectRoot: root, run });
      assert.equal(sub.available, false);
      assert.match(sub.reason, /CI/);
      const { spawn, calls } = fakeSpawn();
      assert.throws(
        () =>
          startClaude({ cwd: root, projectRoot: root, prompt: "hi", env: { PATH: bin }, spawn }),
        /CI/,
      );
      assert.equal(calls.length, 0);
    } finally {
      delete process.env.CI;
    }
  },
);

test("version: an injected run, a failure, an old CLI and unknown output", posixOnly, async () => {
  const root = tmp("forge-ws-project-");
  const { bin } = fakeClaude();
  const detect = async (run, extra = {}) =>
    (await detectAgents({ env: { PATH: bin, ...extra }, projectRoot: root, run }))[0];

  let seen;
  const ok = await detect(
    async (file, args, opts) => {
      seen = { file, args, opts };
      return "claude 2.1.295\n";
    },
    { [API_KEY]: "placeholder" },
  );
  assert.equal(ok.version, "2.1.295");
  assert.equal(ok.available, true);
  assert.equal(seen.file, join(bin, "claude"));
  assert.deepEqual(seen.args, ["--version"]);
  assert.equal(seen.opts.timeoutMs, VERSION_TIMEOUT_MS);
  assert.ok(!(API_KEY in seen.opts.env), "the version run gets no key variable");

  const failed = await detect(async () => {
    throw new Error("timed out");
  });
  assert.equal(failed.available, false);
  assert.equal(failed.binary, join(bin, "claude"));
  assert.match(failed.reason, /--version/);

  const old = await detect(async () => "2.1.100 (Claude Code)");
  assert.equal(old.available, false);
  assert.equal(old.version, "2.1.100");
  assert.ok(old.reason.includes(MIN_VERSION), old.reason);

  // The hook settings set `onFailure: "block"`, which Claude Code honours from 2.1.295; on an
  // older CLI a crashed guard would let the call run, so the workspace refuses to start it.
  assert.equal(MIN_VERSION, "2.1.295");
  const beforeBlock = await detect(async () => "2.1.294 (Claude Code)");
  assert.equal(beforeBlock.available, false);

  const odd = await detect(async () => "something else");
  assert.equal(odd.available, true, "unknown output is not proof of an old CLI");
  assert.equal(odd.version, null);
});

test(
  "FR-028: with CI set, a subscription login is unavailable; an api-key login is not",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin } = fakeClaude();
    const run = async () => "2.1.300";
    const [sub] = await detectAgents({ env: { PATH: bin, CI: "true" }, projectRoot: root, run });
    assert.equal(sub.available, false);
    assert.match(sub.reason, /CI/);
    const [api] = await detectAgents({
      env: { PATH: bin, CI: "true", [API_KEY]: "placeholder" },
      projectRoot: root,
      run,
    });
    assert.equal(api.available, true);
    assert.equal(api.keyVar, API_KEY);
  },
);

// --- the stream-json mapping (pure) --------------------------------------------------------

test("the mapper turns the fixture into the expected drafts, in order", () => {
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/work/repo", loginMode: "subscription" });
  const drafts = mapAll(mapper, LINES);
  assert.deepEqual(drafts, expectedDrafts({ mode: "ask", cwd: "/work/repo" }));
  for (const d of drafts) assert.deepEqual(validateEvent(d, { draft: true }), { ok: true }, d.kind);
  assert.deepEqual(mapper.ended({ exitCode: 0, signal: null, cancelled: false }), {
    v: 1,
    kind: "session.ended",
    reason: "completed",
    exitCode: 0,
    vendorSession: S,
  });
});

test("unknown lines become raw and redacted; bad input never throws", () => {
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
  const secret = fakeAnthropic();
  const unknown = [
    `warning: token ${secret}`,
    JSON.stringify({ type: "mystery", token: secret }),
    JSON.stringify({ type: "system", subtype: "hook_started", note: secret }),
    JSON.stringify({ type: "stream_event", event: { type: "brand_new_event" } }),
    "[1,2]",
    "42",
    "{",
    "x".repeat(RAW_MAX * 3),
  ];
  for (const line of unknown) {
    const drafts = mapper.map(line);
    assert.equal(drafts.length, 1, line.slice(0, 40));
    assert.equal(drafts[0].kind, "raw");
    assert.equal(drafts[0].source, "claude");
    assert.ok(!drafts[0].text.includes(secret), "a raw line is redacted");
    assert.ok(drafts[0].text.length <= RAW_MAX);
  }
  const odd = [
    "",
    "   ",
    JSON.stringify({ type: "assistant" }),
    JSON.stringify({ type: "assistant", message: { content: "not a list" } }),
    JSON.stringify({ type: "assistant", message: { content: [null, 7, { type: "tool_use" }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } }),
    JSON.stringify({ type: "result", total_cost_usd: "x", usage: [] }),
    JSON.stringify({ type: "result", total_cost_usd: -1, usage: { input_tokens: Number.NaN } }),
    JSON.stringify({ type: "system", subtype: "permission_denied" }),
    JSON.stringify({ type: "tool_progress" }),
    JSON.stringify({ type: "stream_event", event: null }),
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t9", name: "TodoWrite", input: { todos: 5 } }],
      },
    }),
  ];
  for (const line of odd) {
    const drafts = mapper.map(line);
    assert.ok(Array.isArray(drafts));
    for (const d of drafts) assert.deepEqual(validateEvent(d, { draft: true }), { ok: true }, line);
  }
  assert.deepEqual(mapper.map(""), [], "a blank line carries nothing");
  for (const bad of [undefined, null, 5, {}])
    assert.doesNotThrow(() => mapper.map(/** @type {any} */ (bad)));
});

test("cost is the delta of the running total, so two results never count it twice", () => {
  const costs = (opts, totals) => {
    const mapper = createClaudeMapper({
      mode: "ask",
      cwd: "/w",
      loginMode: "subscription",
      ...opts,
    });
    return totals.map((t) => mapper.map(resultLine({ total_cost_usd: t })).at(-1).costUsd);
  };
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  assert.deepEqual(costs({}, [0.25, 0.75, 0.75, 1]), [0.25, 0.5, 0, 0.25]);
  // A lower total in the same session (a crash result with zeroed fields) is not a reset: the
  // highest total seen holds, so nothing is counted twice and no delta is negative.
  assert.deepEqual(costs({}, [1, 0, 1.5]), [1, 0, 0.5]);
  assert.equal(sum(costs({}, [1, 0, 1.5])), 1.5);
  assert.deepEqual(costs({}, [0.5, 0.125, 0.25, 0.75]), [0.5, 0, 0, 0.25]);
  // A resumed session restores its earlier spend into the total; `priorCostUsd` is what was
  // already counted for it, so only the new spend is reported.
  assert.deepEqual(costs({ priorCostUsd: 0.25 }, [0.5, 0.75]), [0.25, 0.25]);
  assert.deepEqual(costs({ priorCostUsd: 0.25 }, [0.125, 0.5]), [0, 0.25]);
  // Tokens in a streaming-input session are per turn: each result's figures as they are.
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
  const usage = (u) => mapper.map(resultLine({ total_cost_usd: 0, usage: u })).at(-1);
  assert.equal(usage({ input_tokens: 10, output_tokens: 5 }).inputTokens, 10);
  assert.equal(usage({ input_tokens: 7, output_tokens: 5 }).inputTokens, 7);
  const none = mapper.map(resultLine({})).at(-1);
  assert.equal(none.kind, "usage");
  assert.equal(none.costUsd, null, "no total reported: no cost, not zero");
});

test("a new vendor session starts the running total over", () => {
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
  const cost = (fields) => mapper.map(resultLine(fields)).at(-1).costUsd;
  const init = (id) => JSON.stringify({ ...JSON.parse(LINES[0]), session_id: id });
  assert.deepEqual(mapper.map(init(S)).length, 1);
  assert.equal(cost({ total_cost_usd: 1 }), 1);
  // A later system/init naming another session: the CLI's totals restart at zero.
  assert.deepEqual(mapper.map(init("session-two")), []);
  assert.equal(cost({ total_cost_usd: 0.25, session_id: "session-two" }), 0.25);
  // `/clear` emits conversation_reset with the new conversation's id (SDKConversationResetMessage)
  // and its turn's result carries the new session_id.
  const reset = { type: "conversation_reset", new_conversation_id: "session-three" };
  assert.deepEqual(mapper.map(JSON.stringify({ ...reset, session_id: "session-two" })), []);
  assert.equal(
    mapper.ended({ exitCode: 0, cancelled: false }).vendorSession,
    "session-three",
    "the reset itself switches the session, before any result names it",
  );
  assert.equal(cost({ total_cost_usd: 0.5, session_id: "session-three" }), 0.5);
  assert.equal(cost({ total_cost_usd: 0.75, session_id: "session-three" }), 0.25);
  // An older CLI without conversation_reset: the result itself names the new session.
  assert.equal(cost({ total_cost_usd: 0.125, session_id: "session-four" }), 0.125);
  assert.equal(mapper.ended({ exitCode: 0, cancelled: false }).vendorSession, "session-four");

  // The session a resume starts with is not a change: priorCostUsd still holds.
  const resumed = createClaudeMapper({
    mode: "ask",
    cwd: "/w",
    loginMode: "subscription",
    priorCostUsd: 0.25,
  });
  resumed.map(LINES[0]);
  assert.equal(resumed.map(resultLine({ total_cost_usd: 0.75 })).at(-1).costUsd, 0.5);
});

test("Claude's own denials show on the tool call once; the broker owns permission events", () => {
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
  const denial = (id, fields = {}) =>
    JSON.stringify({ type: "system", subtype: "permission_denied", tool_use_id: id, ...fields });
  const failed = (id, text) => ({
    v: 1,
    kind: "tool.update",
    toolCallId: id,
    status: "failed",
    content: [{ type: "text", text }],
  });
  assert.deepEqual(mapper.map(denial("t1", { decision_reason: "rule: Bash(rm:*)" })), [
    failed("t1", "denied: rule: Bash(rm:*)"),
  ]);
  assert.deepEqual(mapper.map(denial("t1")), [], "the same call is not shown twice");
  assert.deepEqual(mapper.map(denial("t2", { message: "Permission to use Bash was denied." })), [
    failed("t2", "denied: Permission to use Bash was denied."),
  ]);
  const listed = (ids) =>
    resultLine({
      total_cost_usd: 0,
      permission_denials: ids.map((id) => ({ tool_name: "Bash", tool_use_id: id, tool_input: {} })),
    });
  const drafts = [...mapper.map(listed(["t1", "t2", "t3"])), ...mapper.map(listed(["t3", "t4"]))];
  assert.deepEqual(
    drafts.filter((d) => d.kind === "tool.update"),
    [failed("t3", "denied: no reason reported"), failed("t4", "denied: no reason reported")],
  );
  const all = mapAll(createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" }), [
    ...LINES,
    denial("toolu_04"),
  ]);
  assert.ok(!all.some((d) => d.kind.startsWith("permission.")), "no permission events from Claude");
});

test("an error result adds an error draft and ends the run failed", () => {
  const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
  const drafts = mapper.map(
    resultLine({
      subtype: "error_max_turns",
      is_error: true,
      errors: ["Reached the maximum number of turns"],
      total_cost_usd: 0.5,
    }),
  );
  assert.deepEqual(
    drafts.map((d) => d.kind),
    ["error", "usage"],
  );
  assert.deepEqual(drafts[0], {
    v: 1,
    kind: "error",
    message: "Reached the maximum number of turns",
    code: "error_max_turns",
  });
  assert.equal(mapper.ended({ exitCode: 1, signal: null, cancelled: false }).reason, "failed");
});

test("session.ended: completed, cancelled, failed or crashed", () => {
  const ended = (lines, how) => {
    const mapper = createClaudeMapper({ mode: "ask", cwd: "/w", loginMode: "subscription" });
    for (const l of lines) mapper.map(l);
    return mapper.ended(how);
  };
  const init = LINES[0];
  const ok = resultLine({ total_cost_usd: 0.1 });
  const exit0 = { exitCode: 0, signal: null, cancelled: false };
  assert.equal(ended([init, ok], exit0).reason, "completed");
  assert.equal(ended([init, ok], { ...exit0, cancelled: true }).reason, "cancelled");
  assert.equal(
    ended([init], { exitCode: null, signal: "SIGTERM", cancelled: true }).reason,
    "cancelled",
  );
  assert.deepEqual(ended([init], exit0), {
    v: 1,
    kind: "session.ended",
    reason: "crashed",
    exitCode: 0,
    vendorSession: S,
  });
  assert.equal(
    ended([init, ok], { exitCode: 1, signal: null, cancelled: false }).reason,
    "crashed",
  );
  assert.deepEqual(ended([], { exitCode: null, signal: "SIGKILL", cancelled: false }), {
    v: 1,
    kind: "session.ended",
    reason: "crashed",
    exitCode: null,
    vendorSession: null,
  });
  // A later turn that succeeds clears an earlier error result.
  const bad = resultLine({ subtype: "error_during_execution", is_error: true });
  assert.equal(ended([init, bad, ok], exit0).reason, "completed");
  assert.equal(ended([init, ok, bad], exit0).reason, "failed");
});

test("session.started carries the api-key variable NAME and later inits update the session id", () => {
  const mapper = createClaudeMapper({
    mode: "accept-edits",
    cwd: "/w",
    loginMode: "api-key",
    keyVar: API_KEY,
  });
  const [started] = mapper.map(LINES[0]);
  assert.equal(started.loginMode, "api-key");
  assert.equal(started.keyVar, API_KEY);
  assert.equal(started.mode, "accept-edits");
  const again = JSON.stringify({ ...JSON.parse(LINES[0]), session_id: "after-clear" });
  assert.deepEqual(mapper.map(again), [], "one session.started per process");
  assert.equal(
    mapper.ended({ exitCode: 0, signal: null, cancelled: true }).vendorSession,
    "after-clear",
  );
});

// --- the process (fake claude) -------------------------------------------------------------

/** Pull drafts from `run.events` until `pred` matches; returns them all. */
async function until(it, seen, pred) {
  for (;;) {
    const { value, done } = await it.next();
    if (done) throw new Error(`events ended before the expected draft; saw ${seen.length}`);
    seen.push(value);
    if (pred(value)) return value;
  }
}
async function drain(it, seen) {
  for (let r = await it.next(); !r.done; r = await it.next()) seen.push(r.value);
}

test(
  "startClaude: exact argv, prompts on stdin as stream-json lines, drafts in order",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin, out } = fakeClaude();
    const settingsPath = join(tmp("forge-ws-private-"), "settings.json");
    const run = startClaude({
      cwd: root,
      projectRoot: root,
      prompt: "Summarize the repository",
      mode: "plan",
      model: "sonnet",
      resume: S,
      settingsPath,
      loginMode: "subscription",
      env: {
        PATH: bin,
        FAKE_OUT: out,
        FAKE_FIXTURE: FIXTURE,
        [API_KEY]: "placeholder",
        [AUTH_TOKEN]: "placeholder",
      },
    });
    assert.deepEqual(Object.keys(run).sort(), ["cancel", "done", "end", "events", "send"]);
    const it = run.events[Symbol.asyncIterator]();
    const seen = [];
    await until(it, seen, (d) => d.kind === "usage");
    run.send("Now write the notes");
    await until(it, seen, (d) => d.kind === "usage");
    run.end();
    await drain(it, seen);
    assert.deepEqual(await run.done, { exitCode: 0, signal: null });

    assert.deepEqual(seen, [
      ...expectedDrafts({ mode: "plan", cwd: root }),
      { v: 1, kind: "session.ended", reason: "completed", exitCode: 0, vendorSession: S },
    ]);
    assert.deepEqual(JSON.parse(read(join(out, "argv.json"))), [
      ...STREAM_ARGV,
      "--model",
      "sonnet",
      "--resume",
      S,
      "--settings",
      settingsPath,
      "--permission-mode",
      "plan",
    ]);
    const stdin = read(join(out, "stdin.jsonl"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.deepEqual(stdin, [
      userLine("Summarize the repository"),
      userLine("Now write the notes"),
    ]);
    const names = read(join(out, "env.txt")).split("\n");
    assert.ok(names.includes("FAKE_OUT"));
    for (const k of [API_KEY, AUTH_TOKEN]) assert.ok(!names.includes(k), `${k} scrubbed`);
    assert.throws(() => run.send("too late"), /ended/);
  },
);

/** A spawn that records its call and hands back a child the test drives. */
function fakeSpawn() {
  const calls = [];
  const spawn = (file, args, opts) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      pid: 4242,
      exitCode: null,
      signalCode: null,
      signals: [],
      kill(sig) {
        child.signals.push(sig);
        return true;
      },
      exit(code, signal = null) {
        child.exitCode = code;
        child.signalCode = signal;
        child.stdout.end();
        setImmediate(() => child.emit("close", code, signal));
      },
    });
    calls.push({ file, args, opts, child });
    return child;
  };
  return { spawn: /** @type {any} */ (spawn), calls };
}

test(
  "modes map to --permission-mode; api-key mode keeps the key and names it",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin } = fakeClaude();
    const base = { cwd: root, projectRoot: root, prompt: "hi" };
    for (const [mode, flag] of [
      ["plan", "plan"],
      ["ask", "default"],
      ["accept-edits", "acceptEdits"],
    ]) {
      const { spawn, calls } = fakeSpawn();
      const run = startClaude({ ...base, mode, env: { PATH: bin }, spawn });
      const { args, opts, child } = calls[0];
      assert.deepEqual(args, [...STREAM_ARGV, "--permission-mode", flag]);
      assert.deepEqual(opts.stdio, ["pipe", "pipe", "ignore"]);
      assert.equal(opts.cwd, root);
      child.exit(0);
      await run.done;
    }

    const { spawn, calls } = fakeSpawn();
    const secret = fakeAnthropic();
    const run = startClaude({
      ...base,
      mode: "ask",
      loginMode: "api-key",
      env: { PATH: bin, [AUTH_TOKEN]: secret },
      spawn,
    });
    const { opts, child } = calls[0];
    assert.equal(opts.env[AUTH_TOKEN], secret, "api-key mode leaves the key for the vendor");
    child.stdout.write(`${LINES[0]}\n`);
    const it = run.events[Symbol.asyncIterator]();
    const { value: started } = await it.next();
    assert.equal(started.kind, "session.started");
    assert.equal(started.loginMode, "api-key");
    assert.equal(started.keyVar, AUTH_TOKEN);
    assert.ok(!JSON.stringify(started).includes(secret));

    // `when` maps to the SDK's `priority`; the line is one JSON object per line.
    const sent = [];
    child.stdin.on("data", (b) => sent.push(String(b)));
    run.send("now please", { when: "now" });
    run.send("later is fine", { when: "next" });
    assert.throws(() => run.send(""), /text/);
    assert.throws(() => run.send("x", { when: "someday" }), /when/);
    await new Promise((r) => setImmediate(r));
    const lines = sent
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.deepEqual(lines.slice(-2), [
      { ...userLine("now please"), priority: "now" },
      { ...userLine("later is fine"), priority: "next" },
    ]);
    child.exit(0);
    await drain(it, []);
    await run.done;
  },
);

test("bad options are refused before anything is spawned", posixOnly, () => {
  const root = tmp("forge-ws-project-");
  const { bin } = fakeClaude();
  const { spawn, calls } = fakeSpawn();
  const base = { cwd: root, projectRoot: root, prompt: "hi", env: { PATH: bin }, spawn };
  const refuse = (opts, re) => assert.throws(() => startClaude({ ...base, ...opts }), re);
  refuse({ mode: "yolo" }, /mode/);
  refuse({ loginMode: "oauth" }, /loginMode/);
  refuse({ prompt: "" }, /prompt/);
  refuse({ model: 42 }, /model/);
  refuse({ settingsPath: "settings.json" }, /Refusing.*absolute/);
  refuse({ settingsPath: join(root, "settings.json") }, /Refusing.*inside the project/);
  refuse({ resume: "--bare" }, /Refusing/);
  refuse({ loginMode: "api-key" }, /api-key/);
  refuse({ env: { PATH: bin, CI: "true" } }, /CI/);
  refuse({ graceMs: -1 }, /graceMs/);
  assert.equal(calls.length, 0);
});

test("startClaude reads process.env when no env is passed", posixOnly, async () => {
  const root = tmp("forge-ws-project-");
  const { bin } = fakeClaude();
  const saved = { PATH: process.env.PATH, MARK: process.env.FAKE_MARK };
  process.env.PATH = bin;
  process.env.FAKE_MARK = "from-process-env";
  try {
    const { spawn, calls } = fakeSpawn();
    const run = startClaude({ cwd: root, projectRoot: root, prompt: "hi", spawn });
    assert.equal(calls[0].file, join(bin, "claude"));
    assert.equal(calls[0].opts.env.FAKE_MARK, "from-process-env");
    calls[0].child.exit(0);
    await run.done;
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.MARK === undefined) delete process.env.FAKE_MARK;
    else process.env.FAKE_MARK = saved.MARK;
  }
});

test(
  "a routing variable is an api-key login: kept in api-key mode, removed in subscription mode",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin } = fakeClaude();
    const base = { cwd: root, projectRoot: root, prompt: "hi" };
    const env = { PATH: bin, ANTHROPIC_BASE_URL: "https://gateway.example.invalid" };

    const api = fakeSpawn();
    const run = startClaude({ ...base, loginMode: "api-key", env, spawn: api.spawn });
    const child = api.calls[0].child;
    assert.equal(api.calls[0].opts.env.ANTHROPIC_BASE_URL, env.ANTHROPIC_BASE_URL);
    child.stdout.write(`${LINES[0]}\n`);
    const it = run.events[Symbol.asyncIterator]();
    const { value: started } = await it.next();
    assert.equal(started.loginMode, "api-key");
    assert.equal(started.keyVar, "ANTHROPIC_BASE_URL");
    child.exit(0);
    await drain(it, []);

    const sub = fakeSpawn();
    const run2 = startClaude({ ...base, env, spawn: sub.spawn });
    assert.ok(
      !("ANTHROPIC_BASE_URL" in sub.calls[0].opts.env),
      "a subscription run uses the login",
    );
    sub.calls[0].child.exit(0);
    await run2.done;
  },
);

test("cancel(): SIGINT, then SIGTERM once the grace has passed", posixOnly, async () => {
  assert.ok(CANCEL_GRACE_MS >= 1000 && CANCEL_GRACE_MS <= 30000);
  const root = tmp("forge-ws-project-");
  const { bin, out } = fakeClaude();
  const graceMs = 300;
  const run = startClaude({
    cwd: root,
    projectRoot: root,
    prompt: "hi",
    env: { PATH: bin, FAKE_OUT: out, FAKE_FIXTURE: FIXTURE, FAKE_SIGINT: "ignore" },
    graceMs,
  });
  const it = run.events[Symbol.asyncIterator]();
  const seen = [];
  await until(it, seen, (d) => d.kind === "session.started");
  const t0 = Date.now();
  run.cancel();
  assert.throws(() => run.send("more"), /closed/);
  await drain(it, seen);
  const result = await run.done;
  assert.ok(Date.now() - t0 >= graceMs - 50, "SIGTERM waits for the grace");
  assert.deepEqual(result, { exitCode: null, signal: "SIGTERM" });
  assert.equal(read(join(out, "signals.txt")), "SIGINT\n");
  assert.deepEqual(seen.at(-1), {
    v: 1,
    kind: "session.ended",
    reason: "cancelled",
    exitCode: null,
    vendorSession: S,
  });
});

test("cancel(): a CLI that stops on SIGINT is not sent SIGTERM", posixOnly, async () => {
  const root = tmp("forge-ws-project-");
  const { bin, out } = fakeClaude();
  const run = startClaude({
    cwd: root,
    projectRoot: root,
    prompt: "hi",
    env: { PATH: bin, FAKE_OUT: out, FAKE_FIXTURE: FIXTURE },
    graceMs: 20000,
  });
  const it = run.events[Symbol.asyncIterator]();
  const seen = [];
  await until(it, seen, (d) => d.kind === "session.started");
  const t0 = Date.now();
  run.cancel();
  await drain(it, seen);
  const result = await run.done;
  assert.ok(Date.now() - t0 < 10000, "ended long before the grace");
  assert.equal(result.signal, null, "no SIGTERM was needed");
  assert.equal(seen.at(-1).kind, "session.ended");
  assert.equal(seen.at(-1).reason, "cancelled");
});

test(
  "the fake spawn: cancel() sends SIGINT, SIGTERM after the grace, nothing after exit",
  posixOnly,
  async () => {
    const root = tmp("forge-ws-project-");
    const { bin } = fakeClaude();
    const { spawn, calls } = fakeSpawn();
    const run = startClaude({
      cwd: root,
      projectRoot: root,
      prompt: "hi",
      env: { PATH: bin },
      spawn,
      graceMs: 30,
    });
    const { child } = calls[0];
    run.cancel();
    run.cancel();
    assert.deepEqual(child.signals, ["SIGINT"], "a second cancel() sends nothing new");
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(child.signals, ["SIGINT", "SIGTERM"]);
    child.exit(null, "SIGTERM");
    assert.deepEqual(await run.done, { exitCode: null, signal: "SIGTERM" });
    run.cancel();
    assert.deepEqual(child.signals, ["SIGINT", "SIGTERM"], "cancel() after exit is a no-op");
  },
);
