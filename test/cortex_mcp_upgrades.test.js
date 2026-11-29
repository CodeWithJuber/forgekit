// What the Claude-upgrades work added to forge-cortex on top of MCP 2026-07-28: tool
// annotations, forge_batch, no check-in for Claude Code (its own permission prompt is the
// check), no skills-as-prompts for Claude Code (it loads them from the plugin), and
// forge_harness_run as a check-in and a task.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CHECKIN_TOOLS } from "../src/cortex_checkin.js";
import { isReadOnlyTool, TOOLS } from "../src/mcp_tools.js";

// The server reads its root once, on import: point it at an empty folder so the harness task
// and the tool calls below can never touch this checkout.
process.env.FORGE_ROOT = mkdtempSync(join(tmpdir(), "forge-mcp-upgrades-root-"));
const { handle, MODERN_VERSIONS } = await import("../src/cortex_mcp.js");

const TASKS = "io.modelcontextprotocol/tasks";
const meta = (caps = {}, client = "ExampleClient") => ({
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSIONS[0],
  "io.modelcontextprotocol/clientInfo": { name: client, version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": caps,
});
let id = 0;
const modern = (method, params = {}, caps = {}, client = undefined) =>
  handle({ jsonrpc: "2.0", id: ++id, method, params: { ...params, _meta: meta(caps, client) } });
const call = (name, args, caps = {}, client = undefined, extra = {}) =>
  modern("tools/call", { name, arguments: args, ...extra }, caps, client);
const FORMS = { elicitation: { form: {} } };

test("every tool carries complete annotations and a title", () => {
  for (const t of TOOLS) {
    assert.equal(typeof t.title, "string", t.name);
    assert.equal(t.annotations.title, t.title, t.name);
    for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"])
      assert.equal(typeof t.annotations[k], "boolean", `${t.name}.${k}`);
  }
});

test("tools/list carries the annotations to the client", async () => {
  const listed = await modern("tools/list");
  const remember = listed.result.tools.find((t) => t.name === "forge_remember");
  assert.equal(remember.annotations.readOnlyHint, false);
  const status = listed.result.tools.find((t) => t.name === "cortex_status");
  assert.equal(status.annotations.readOnlyHint, true);
});

test("a tool that asks before it runs is never read-only, and a batch can't nest a batch", () => {
  for (const name of CHECKIN_TOOLS) assert.equal(isReadOnlyTool(name), false, name);
  assert.equal(isReadOnlyTool("cortex_status"), true);
  assert.equal(isReadOnlyTool("forge_batch"), false);
  assert.equal(isReadOnlyTool("no_such_tool"), false);
});

test("forge_batch runs read-only tools together and refuses the rest", async () => {
  const r = await call("forge_batch", {
    calls: [
      { name: "assumption_gate", arguments: { task: "add a button" } },
      { name: "forge_remember", arguments: { name: "x", body: "y" } },
      { name: "forge_batch", arguments: { calls: [] } },
      { name: "no_such_tool" },
    ],
  });
  const { results } = JSON.parse(r.result.content[0].text);
  assert.equal(results.length, 4);
  assert.equal(results[0].ok, true);
  assert.match(results[0].output, /shouldAsk/);
  for (const refused of results.slice(1)) {
    assert.equal(refused.ok, false, refused.name);
    assert.match(refused.error, /not a read-only/);
  }
  for (const calls of [[], Array.from({ length: 11 }, () => ({ name: "cortex_status" }))]) {
    const bad = await call("forge_batch", { calls });
    assert.equal(bad.error.code, -32603, `${calls.length} calls`);
    assert.match(bad.error.message, /1 to 10 calls/);
  }
});

test("a client with forms is asked before forge_remember writes; Claude Code is not", async () => {
  const args = { name: "deploy-quirk", body: "testing the Claude Code check-in exemption" };
  const other = await call("forge_remember", args, FORMS);
  assert.equal(other.result.resultType, "input_required");
  // The same call from Claude Code, which declares forms in `claude -p` and refuses each one:
  // its own permission prompt already decided, so the write goes through.
  const claude = await call("forge_remember", args, FORMS, "claude-code");
  assert.equal(claude.result.resultType, "complete");
  assert.match(claude.result.content[0].text, /Remembered "deploy-quirk"/);
});

test("forge_harness_run asks first, showing the task and its acceptance checks", async () => {
  const args = { task: "rename the helper", acceptance: ["npm test passes"] };
  const asked = await call("forge_harness_run", args, FORMS);
  assert.equal(asked.result.resultType, "input_required");
  const message = asked.result.inputRequests.confirm.params.message;
  assert.match(message, /Run this task through the project harness\?/);
  assert.match(message, /Task: rename the helper/);
  assert.match(message, /Accepted when:\n- npm test passes/);
  const declined = await call("forge_harness_run", args, FORMS, undefined, {
    requestState: asked.result.requestState,
    inputResponses: { confirm: { action: "decline" } },
  });
  assert.equal(declined.result.isError, true);
  assert.match(declined.result.content[0].text, /declined forge_harness_run/);
  // Claude Code is not asked: the call goes straight to the harness.
  const claude = await call("forge_harness_run", args, FORMS, "claude-code");
  assert.notEqual(claude.result?.resultType, "input_required");
});

const settle = async (taskId, caps) => {
  for (let i = 0; i < 600; i++) {
    const r = await modern("tasks/get", { taskId }, caps);
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    if (r.result.status !== "working") return r.result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the task never finished");
};

test("forge_harness_run is a task only for a client that opted in, and can be cancelled", async () => {
  const caps = { extensions: { [TASKS]: {} } };
  const created = await call("forge_harness_run", { task: "noop" }, caps);
  assert.equal(created.result.resultType, "task");
  const last = await settle(created.result.taskId, caps);
  assert.ok(["completed", "failed"].includes(last.status), last.status);

  const second = await call("forge_harness_run", { task: "noop" }, caps);
  assert.equal(second.result.resultType, "task");
  const cancelled = await modern("tasks/cancel", { taskId: second.result.taskId }, caps);
  assert.equal(cancelled.error, undefined);
  const after = await modern("tasks/get", { taskId: second.result.taskId }, caps);
  assert.equal(after.result.status, "cancelled");

  // Without the extension the call answers at once, with no task handle.
  const sync = await call("forge_harness_run", { task: "noop" });
  assert.notEqual(sync.result?.resultType, "task");
  assert.equal(sync.result?.taskId, undefined);
});

test("Claude Code's handshake gets skills without prompts; other hosts get prompts too", async () => {
  const init = (name) =>
    handle(
      {
        jsonrpc: "2.0",
        id: ++id,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", clientInfo: { name, version: "1" } },
      },
      { host: undefined },
    );
  const claude = (await init("claude-code")).result.capabilities;
  assert.equal(claude.prompts, undefined);
  assert.ok(claude.tools && claude.resources, "tools and skill resources stay");
  const cursor = (await init("cursor")).result.capabilities;
  assert.deepEqual(cursor.prompts, { listChanged: false });
});
