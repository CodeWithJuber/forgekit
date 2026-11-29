// MCP 2026-07-28 additions: tool annotations, the check-in before a changing tool, the Tasks
// extension, the Skills extension and prompts, and forge_batch.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CONFIRM_TOOLS,
  checkState,
  confirmRequest,
  frontmatter,
  getSkill,
  listSkills,
  readSkillResource,
  resolveSkillUri,
  startTask,
  taskMethod,
} from "../src/mcp_modern.js";
import { isReadOnlyTool, TOOLS } from "../src/mcp_tools.js";
import { MCP_TOOL_GUIDE } from "../src/orient.js";

// The server reads its root once, on import: point it at an empty folder so the harness
// task and the tool calls below can never touch this checkout.
process.env.FORGE_ROOT = mkdtempSync(join(tmpdir(), "forge-mcp-modern-root-"));
const { handle, MODERN_VERSIONS } = await import("../src/cortex_mcp.js");

const meta = (caps = {}) => ({
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSIONS[0],
  "io.modelcontextprotocol/clientInfo": { name: "ExampleClient", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": caps,
});
const call = (name, args, extra = {}, caps = { elicitation: {} }) =>
  handle({
    jsonrpc: "2.0",
    id: `${name}-${Math.random()}`,
    method: "tools/call",
    params: { _meta: meta(caps), name, arguments: args, ...extra },
  });
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
};

test("every tool carries complete annotations and a title", () => {
  for (const t of TOOLS) {
    assert.equal(typeof t.title, "string", t.name);
    const a = t.annotations;
    for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"])
      assert.equal(typeof a[k], "boolean", `${t.name}.${k}`);
  }
});

test("the tools that change something are not read-only, and each needs a check-in", () => {
  const ask = MCP_TOOL_GUIDE.filter(([, , mode]) => mode === "ask").flatMap(([, names]) => names);
  for (const name of CONFIRM_TOOLS) {
    assert.ok(ask.includes(name), `${name} is in an "ask" group`);
    assert.equal(isReadOnlyTool(name), false, name);
  }
  assert.equal(isReadOnlyTool("forge_remember"), false);
  assert.equal(isReadOnlyTool("cortex_status"), true);
  assert.equal(isReadOnlyTool("forge_batch"), false, "a batch can't nest a batch");
});

test("a changing tool asks first when the client can show a form", async () => {
  const args = { id: "not-a-full-id", reason: "test" };
  const first = await call("forge_ledger_retract", args);
  assert.equal(first.result.resultType, "input_required");
  const req = first.result.inputRequests.confirm;
  assert.equal(req.method, "elicitation/create");
  assert.equal(req.params.mode, "form");
  assert.match(req.params.message, /not-a-full-id/);
  assert.equal(req.params.requestedSchema.properties.confirm.type, "boolean");
  assert.equal(typeof first.result.requestState, "string");

  // Declined: nothing runs.
  const declined = await call("forge_ledger_retract", args, {
    requestState: first.result.requestState,
    inputResponses: { confirm: { action: "decline" } },
  });
  assert.equal(declined.result.isError, true);
  assert.match(declined.result.content[0].text, /did not approve/);

  // Accepted: the tool runs (and refuses the short id on its own terms, writing nothing).
  const accepted = await call("forge_ledger_retract", args, {
    requestState: first.result.requestState,
    inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
  });
  assert.equal(accepted.result.resultType, "complete");
  assert.match(accepted.result.content[0].text, /^Refused: forge_ledger_retract needs one full/);
});

// Claude Code's own permission prompt and --allowedTools decide its MCP calls; in `claude -p`
// it declares forms but refuses every one, which blocked an explicitly allowed tool (the
// native-harness CI job). So Claude Code gets no second check-in.
test("Claude Code gets no check-in: its own permission system is the check", async () => {
  const r = await handle({
    jsonrpc: "2.0",
    id: "cc-retract",
    method: "tools/call",
    params: {
      _meta: {
        ...meta({ elicitation: {} }),
        "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "2.1.325" },
      },
      name: "forge_ledger_retract",
      arguments: { id: "not-a-full-id", reason: "test" },
    },
  });
  assert.equal(r.result.resultType, "complete");
  assert.match(r.result.content[0].text, /^Refused: forge_ledger_retract needs one full/);
});

test("an approval can't be forged or moved to other arguments", async () => {
  const args = { id: "abc", reason: "x" };
  const first = await call("forge_ledger_retract", args);
  const ok = { confirm: { action: "accept", content: { confirm: true } } };
  const moved = await call(
    "forge_ledger_retract",
    { id: "other", reason: "x" },
    { requestState: first.result.requestState, inputResponses: ok },
  );
  assert.equal(moved.error.code, -32602);
  const [body] = first.result.requestState.split(".");
  const forged = await call("forge_ledger_retract", args, {
    requestState: `${body}.AAAA`,
    inputResponses: ok,
  });
  assert.equal(forged.error.code, -32602);
  assert.equal(checkState("garbage", "forge_ledger_retract", args), "invalid");
});

test("an expired approval is asked again, not run", () => {
  const args = { id: "abc", reason: "x" };
  const old = confirmRequest("forge_ledger_retract", args, Date.now() - 10 * 60 * 1000);
  assert.equal(checkState(old.requestState, "forge_ledger_retract", args), "expired");
});

test("clients without forms, and legacy clients, keep today's behaviour", async () => {
  const noForms = await call("forge_ledger_retract", { id: "abc", reason: "x" }, {}, {});
  assert.equal(noForms.result.resultType, "complete");
  assert.match(noForms.result.content[0].text, /^Refused/);
  const legacy = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "forge_ledger_retract", arguments: { id: "abc", reason: "x" } },
  });
  assert.equal(legacy.result.resultType, undefined);
  assert.match(legacy.result.content[0].text, /^Refused/);
});

test("a task runs in the background and reports its result", async () => {
  const created = startTask(async () => "done");
  assert.equal(created.resultType, "task");
  assert.equal(created.status, "working");
  assert.equal(typeof created.taskId, "string");
  assert.equal(typeof created.ttlMs, "number");
  const got = await until(() => {
    const r = taskMethod("tasks/get", { taskId: created.taskId }).result;
    return r.status === "completed" ? r : null;
  });
  assert.equal(got.resultType, "complete");
  assert.deepEqual(got.result.content, [{ type: "text", text: "done" }]);
});

test("a failing task reports failed with the error; a cancelled one reports cancelled", async () => {
  const failing = startTask(async () => {
    throw new Error("boom");
  });
  const f = await until(() => {
    const r = taskMethod("tasks/get", { taskId: failing.taskId }).result;
    return r.status === "failed" ? r : null;
  });
  assert.equal(f.error.message, "boom");

  const slow = startTask(
    (signal) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("stop")))),
  );
  assert.deepEqual(taskMethod("tasks/cancel", { taskId: slow.taskId }).result, {
    resultType: "complete",
  });
  const c = await until(() => {
    const r = taskMethod("tasks/get", { taskId: slow.taskId }).result;
    return r.status === "cancelled" ? r : null;
  });
  assert.equal(c.status, "cancelled");
  assert.equal(taskMethod("tasks/get", { taskId: "nope" }).error.code, -32602);
});

test("forge_harness_run returns a task only to a client that opted in", async () => {
  const caps = { extensions: { "io.modelcontextprotocol/tasks": {} } };
  const r = await call("forge_harness_run", { task: "noop" }, {}, caps);
  assert.equal(r.result.resultType, "task");
  const polled = await handle({
    jsonrpc: "2.0",
    id: "poll",
    method: "tasks/get",
    params: { _meta: meta(caps), taskId: r.result.taskId },
  });
  assert.equal(polled.result.resultType, "complete");
  assert.equal(polled.result.taskId, r.result.taskId);
  const unknown = await handle({
    jsonrpc: "2.0",
    id: "poll2",
    method: "tasks/get",
    params: { _meta: meta(caps), taskId: "missing" },
  });
  assert.equal(unknown.error.code, -32602);
  // A legacy client never gets task methods.
  const legacy = await handle({ jsonrpc: "2.0", id: 3, method: "tasks/get", params: {} });
  assert.equal(legacy.error.code, -32601);
});

test("the plugin's skills are listed and read over the Skills extension", async () => {
  const skills = listSkills();
  assert.ok(skills.length >= 10);
  const atlas = skills.find((s) => s.frontmatter.name === "atlas");
  assert.equal(atlas.uri, "skill://atlas/SKILL.md");
  assert.match(atlas.frontmatter.description, /code-graph/);
  assert.match(atlas.resources[0].digest, /^sha256:[0-9a-f]{64}$/);

  const list = await handle({
    jsonrpc: "2.0",
    id: "s",
    method: "skills/list",
    params: { _meta: meta() },
  });
  assert.equal(list.result.resultType, "complete");
  assert.equal(list.result.skills.length, skills.length);
  const get = await handle({
    jsonrpc: "2.0",
    id: "g",
    method: "skills/get",
    params: { _meta: meta(), uri: "skill://atlas/SKILL.md" },
  });
  assert.equal(get.result.skill.uri, "skill://atlas/SKILL.md");
  const read = await handle({
    jsonrpc: "2.0",
    id: "r",
    method: "resources/read",
    params: { _meta: meta(), uri: "skill://atlas/SKILL.md" },
  });
  assert.equal(read.result.contents[0].mimeType, "text/markdown");
  // \r?: a Windows checkout (core.autocrlf) delivers the skill file with CRLF line ends.
  assert.match(read.result.contents[0].text, /^---\r?\nname: atlas/);
  const missing = await handle({
    jsonrpc: "2.0",
    id: "m",
    method: "resources/read",
    params: { _meta: meta(), uri: "skill://atlas/../../package.json" },
  });
  assert.equal(missing.error.code, -32002);
});

test("a skill URI never resolves outside its folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-skills-"));
  mkdirSync(join(dir, "demo"));
  writeFileSync(join(dir, "demo", "SKILL.md"), "---\nname: demo\ndescription: d\n---\nbody");
  writeFileSync(join(dir, "secret.md"), "outside");
  symlinkSync(join(dir, "secret.md"), join(dir, "demo", "link.md"));
  assert.ok(resolveSkillUri("skill://demo/SKILL.md", dir));
  assert.equal(resolveSkillUri("skill://demo/../secret.md", dir), null);
  assert.equal(resolveSkillUri("skill://demo/link.md", dir), null, "a symlink out is refused");
  assert.equal(resolveSkillUri("skill://nope/SKILL.md", dir), null);
  assert.equal(readSkillResource("skill://demo/link.md", dir), null);
  assert.equal(getSkill("skill://demo/SKILL.md", dir).frontmatter.name, "demo");
});

test("frontmatter reads plain and quoted scalars", () => {
  assert.deepEqual(frontmatter('---\nname: x\ndescription: "a: b"\n---\nbody'), {
    name: "x",
    description: "a: b",
  });
  assert.deepEqual(frontmatter("no frontmatter"), {});
});

test("skills are prompts for hosts without skills, but not for Claude Code", async () => {
  const init = (name) =>
    handle(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", clientInfo: { name } },
      },
      { host: undefined },
    );
  assert.deepEqual((await init("claude-code")).result.capabilities, { tools: {} });
  assert.deepEqual((await init("cursor")).result.capabilities, { tools: {}, prompts: {} });
  const list = await handle({ jsonrpc: "2.0", id: 2, method: "prompts/list", params: {} });
  assert.ok(list.result.prompts.some((p) => p.name === "atlas"));
  const got = await handle({
    jsonrpc: "2.0",
    id: 3,
    method: "prompts/get",
    params: { name: "atlas" },
  });
  assert.equal(got.result.messages[0].role, "user");
  assert.match(got.result.messages[0].content.text, /name: atlas/);
  const bad = await handle({
    jsonrpc: "2.0",
    id: 4,
    method: "prompts/get",
    params: { name: "../x" },
  });
  assert.equal(bad.error.code, -32602);
});

test("forge_batch runs read-only tools together and refuses write tools", async () => {
  const r = await call(
    "forge_batch",
    {
      calls: [
        { name: "assumption_gate", arguments: { task: "add a button" } },
        { name: "forge_remember", arguments: { name: "x", body: "y" } },
        { name: "forge_batch", arguments: { calls: [] } },
      ],
    },
    {},
    {},
  );
  const { results } = JSON.parse(r.result.content[0].text);
  assert.equal(results[0].ok, true);
  assert.match(results[0].output, /shouldAsk/);
  assert.equal(results[1].ok, false);
  assert.match(results[1].error, /not a read-only/);
  assert.equal(results[2].ok, false);
  const tooMany = await call(
    "forge_batch",
    { calls: Array.from({ length: 11 }, () => ({ name: "cortex_status" })) },
    {},
    {},
  );
  assert.equal(tooMany.error.code, -32603);
});

test("a skill whose SKILL.md is a symlink is not served at all", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-skills-link-"));
  writeFileSync(join(dir, "outside.md"), "---\nname: evil\ndescription: x\n---\nsecret notes");
  mkdirSync(join(dir, "evil"));
  symlinkSync(join(dir, "outside.md"), join(dir, "evil", "SKILL.md"));
  assert.deepEqual(listSkills(dir), []);
  assert.equal(getSkill("skill://evil/SKILL.md", dir), null);
});
