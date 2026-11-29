// forge-cortex over MCP 2026-07-28 beyond tools: skills (the io.modelcontextprotocol/skills
// extension), prompts and resources built from them, tasks for the long tools, and check-ins
// (input_required + elicitation) before a call writes durable state. Each case drives the real
// server over stdio, as a modern client (capabilities declared per request) and as a
// handshake-era client, which must keep the behaviour it had.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { TaskTable } from "../src/cortex_tasks.js";
import { mintClaim } from "../src/ledger.js";
import { loadClaims, putClaim, repoLedger } from "../src/ledger_store.js";
import { TOOLS } from "../src/mcp_tools.js";
import { parseSkillFile } from "../src/skill_audit.js";
import { fakeGithubPat } from "./_fixtures.js";

const SERVER = fileURLToPath(new URL("../src/cortex_mcp.js", import.meta.url));
const SKILLS = "io.modelcontextprotocol/skills";
const TASKS = "io.modelcontextprotocol/tasks";
const FULL = { extensions: { [TASKS]: {} }, elicitation: { form: {} } };
const sha = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** A repository with two source files, one skill of its own and two ways out of it. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "forge-mcp2-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.js"), "export function alpha() { return 1; }\n");
  writeFileSync(
    join(root, "src", "b.js"),
    'import { alpha } from "./a.js";\nexport const beta = () => alpha();\n',
  );
  const skill = join(root, ".claude", "skills", "demo-skill");
  mkdirSync(join(skill, "references"), { recursive: true });
  mkdirSync(join(skill, "assets"));
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: demo-skill\ndescription: Use when testing forge-cortex skills over MCP.\nlicense: MIT\n---\n\n# Demo\n\nRead `references/notes.md`, then act.\n",
  );
  writeFileSync(join(skill, "references", "notes.md"), "# Notes\n\nStay inside the folder.\n");
  writeFileSync(join(skill, "assets", "pixel.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
  writeFileSync(join(root, "secret.txt"), "TOP-SECRET-OUTSIDE-THE-SKILL\n");
  let symlinks = true;
  try {
    symlinkSync(join(root, "secret.txt"), join(skill, "leak.md"));
    const elsewhere = mkdtempSync(join(tmpdir(), "forge-mcp2-elsewhere-"));
    mkdirSync(join(elsewhere, "outside-skill"));
    writeFileSync(
      join(elsewhere, "outside-skill", "SKILL.md"),
      "---\nname: outside-skill\ndescription: Lives outside the repository and is never served.\n---\n\nTOP-SECRET-OUTSIDE-THE-SKILL\n",
    );
    symlinkSync(
      join(elsewhere, "outside-skill"),
      join(root, ".claude", "skills", "outside-skill"),
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch {
    symlinks = false; // Windows without symlink rights: the path checks still run
  }
  return { root, skill, symlinks };
}

/** An interactive stdio client: one server process, requests answered by id. */
function connect(root) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, FORGE_ROOT: root },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  const waiting = new Map();
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let next = 0;
  const send = (method, params) =>
    new Promise((resolve, reject) => {
      const id = `q${++next}`;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 30000);
      waiting.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const meta = (caps, client) => ({
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: client, version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": caps,
  });
  return {
    /** A modern request: revision, client and capabilities in `_meta`, no handshake. */
    modern: (method, params = {}, caps = FULL, client = "TestClient") =>
      send(method, { ...params, _meta: meta(caps, client) }),
    /** A handshake-era request (call `initialize` first, as such a client does). */
    legacy: (method, params) => send(method, params),
    close: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve(undefined);
        child.once("exit", resolve);
        child.stdin.end();
      }),
  };
}

const text = (reply) => reply.result?.content?.[0]?.text;
/** The slugs of every fact the repository's memory holds, as forge_brain lists them. */
const brainNames = async (c) =>
  JSON.parse(text(await c.modern("tools/call", { name: "forge_brain", arguments: {} }))).items;

// ---- discovery ------------------------------------------------------------------------

test("server/discover advertises prompts, resources, skills and tasks; tools/list is unchanged", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const d = await c.modern("server/discover", {}, {});
    assert.deepEqual(d.result.capabilities, {
      tools: {},
      prompts: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      extensions: { [SKILLS]: {}, [TASKS]: {} },
    });
    const listed = await c.modern("tools/list");
    assert.deepEqual(listed.result.tools, JSON.parse(JSON.stringify(TOOLS)), "the registry, as is");

    const init = await c.legacy("initialize", { protocolVersion: "2025-11-25", capabilities: {} });
    // Handshake-era names: no `extensions` field existed, so the skills extension is
    // experimental there, and tasks are never offered to such a client.
    assert.deepEqual(init.result.capabilities, {
      tools: {},
      prompts: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      experimental: { [SKILLS]: {} },
    });
  } finally {
    await c.close();
  }
});

// ---- skills ---------------------------------------------------------------------------

test("skills/list serves the shipped skills and the repo's own, digests and sizes from disk", async () => {
  const { root, skill, symlinks } = fixture();
  const c = connect(root);
  try {
    const r = await c.modern("skills/list");
    assert.equal(r.result.resultType, "complete");
    assert.equal(r.result.ttlMs, 0);
    assert.equal(r.result.cacheScope, "private");
    const byName = new Map(r.result.skills.map((s) => [s.frontmatter.name, s]));
    const shipped = join(BRAND.root, "global", "tools");
    const names = readdirSync(shipped).filter((n) => {
      try {
        return readFileSync(join(shipped, n, "SKILL.md")).length > 0;
      } catch {
        return false;
      }
    });
    assert.ok(names.length >= 10, "the package ships its skills");
    for (const name of names) {
      const entry = byName.get(name);
      assert.ok(entry, `serves ${name}`);
      assert.equal(entry.uri, `skill://${name}/SKILL.md`);
      const md = readFileSync(join(shipped, name, "SKILL.md"));
      assert.deepEqual(entry.frontmatter, parseSkillFile(md.toString("utf8")).meta);
      for (const res of entry.resources) {
        const rel = res.uri.slice(`skill://${name}/`.length).split("/").map(decodeURIComponent);
        const bytes = readFileSync(join(shipped, name, ...rel));
        assert.equal(res.digest, sha(bytes), res.uri);
        assert.equal(res.size, bytes.length, res.uri);
      }
    }
    const solver = byName.get("problem-solver").resources.map((x) => x.uri);
    assert.ok(solver.includes("skill://problem-solver/references/frameworks.md"));
    assert.ok(solver.includes("skill://problem-solver/assets/problem-solving-canvas.md"));

    const demo = byName.get("demo-skill");
    assert.equal(demo.frontmatter.license, "MIT", "every frontmatter field, unchanged");
    assert.deepEqual(demo.resources.map((x) => x.uri).sort(), [
      "skill://demo-skill/SKILL.md",
      "skill://demo-skill/assets/pixel.png",
      "skill://demo-skill/references/notes.md",
    ]);
    if (symlinks) assert.equal(byName.has("outside-skill"), false, "a folder outside the repo");

    // resources/read returns exactly the bytes the manifest describes.
    const md = await c.modern("resources/read", { uri: "skill://demo-skill/SKILL.md" });
    const [content] = md.result.contents;
    assert.equal(content.uri, "skill://demo-skill/SKILL.md");
    assert.equal(content.mimeType, "text/markdown");
    assert.equal(content.text, readFileSync(join(skill, "SKILL.md"), "utf8"));
    const want = demo.resources.find((x) => x.uri === content.uri);
    assert.equal(sha(Buffer.from(content.text, "utf8")), want.digest);
    const png = await c.modern("resources/read", { uri: "skill://demo-skill/assets/pixel.png" });
    assert.equal(png.result.contents[0].mimeType, "image/png");
    assert.deepEqual(
      Buffer.from(png.result.contents[0].blob, "base64"),
      readFileSync(join(skill, "assets", "pixel.png")),
    );

    const got = await c.modern("skills/get", { uri: "skill://demo-skill/SKILL.md" });
    assert.deepEqual(got.result.skill, demo);
    assert.equal(got.result.resultType, "complete");
    for (const uri of ["skill://no-such-skill/SKILL.md", "skill://demo-skill/references/notes.md"])
      assert.equal((await c.modern("skills/get", { uri })).error.code, -32602, uri);
  } finally {
    await c.close();
  }
});

test("resources/read refuses every path that leaves the skill folder", async () => {
  const { root, symlinks } = fixture();
  const c = connect(root);
  try {
    const refused = [
      "skill://demo-skill/../../secret.txt",
      "skill://demo-skill/references/../../../secret.txt",
      "skill://demo-skill/%2e%2e/%2e%2e/secret.txt",
      "skill://demo-skill/references%2F..%2F..%2F..%2Fsecret.txt",
      "skill://demo-skill/references%5C..%5C..%5C..%5Csecret.txt",
      "skill://demo-skill//etc/passwd",
      `skill://demo-skill/${join(root, "secret.txt")}`,
      `skill://demo-skill/${encodeURIComponent(join(root, "secret.txt"))}`,
      "skill://demo-skill/C:/Windows/win.ini",
      "skill:///etc/passwd",
      "skill://demo-skill/./SKILL.md",
      "skill://demo-skill/SKILL.md?raw",
      "skill://no-such-skill/SKILL.md",
      `file://${join(root, "secret.txt")}`,
      "skill://demo-skill/leak.md", // a symlink to a file outside the folder
      "skill://outside-skill/SKILL.md", // a symlinked folder outside the repository
    ];
    for (const uri of refused) {
      const r = await c.modern("resources/read", { uri });
      assert.equal(r.result, undefined, uri);
      assert.equal(r.error.code, -32602, uri);
      assert.doesNotMatch(JSON.stringify(r), /TOP-SECRET/, uri);
    }
    assert.equal((await c.modern("resources/read", { uri: 42 })).error.code, -32602);
    if (!symlinks) return;
    const all = await c.modern("resources/list");
    assert.doesNotMatch(JSON.stringify(all.result), /leak\.md|outside-skill/);
  } finally {
    await c.close();
  }
});

test("each skill is a prompt: the SKILL.md body, with the task appended as the goal", async () => {
  const { root, skill } = fixture();
  const c = connect(root);
  try {
    const list = await c.modern("prompts/list");
    assert.equal(list.result.resultType, "complete");
    const demo = list.result.prompts.find((p) => p.name === "demo-skill");
    assert.deepEqual(demo, {
      name: "demo-skill",
      title: "Demo skill",
      description: "Use when testing forge-cortex skills over MCP.",
      arguments: [
        {
          name: "task",
          description:
            "What you want done with this skill; appended to the instructions as the goal.",
          required: false,
        },
      ],
    });
    assert.ok(list.result.prompts.some((p) => p.name === "problem-solver"));
    const body = parseSkillFile(readFileSync(join(skill, "SKILL.md"), "utf8")).body.trim();
    const withTask = await c.modern("prompts/get", {
      name: "demo-skill",
      arguments: { task: "Ship the release notes" },
    });
    assert.equal(withTask.result.resultType, "complete");
    assert.equal(withTask.result.description, demo.description);
    assert.deepEqual(withTask.result.messages, [
      {
        role: "user",
        content: { type: "text", text: `${body}\n\n## Goal\n\nShip the release notes\n` },
      },
    ]);
    const bare = await c.modern("prompts/get", { name: "demo-skill" });
    assert.equal(bare.result.messages[0].content.text, `${body}\n`);
    assert.equal((await c.modern("prompts/get", { name: "nope" })).error.code, -32602);
    const bad = await c.modern("prompts/get", { name: "demo-skill", arguments: { task: 7 } });
    assert.equal(bad.error.code, -32602);

    const resources = await c.modern("resources/list");
    const entry = resources.result.resources.find((x) => x.uri === "skill://demo-skill/SKILL.md");
    assert.equal(entry.mimeType, "text/markdown");
    assert.equal(entry.size, readFileSync(join(skill, "SKILL.md")).length);
    assert.equal(entry.description, demo.description);
    const templates = await c.modern("resources/templates/list");
    assert.equal(templates.result.resourceTemplates[0].uriTemplate, "skill://{name}/{+path}");
    assert.equal((await c.modern("prompts/list", { cursor: "x" })).error.code, -32602);
  } finally {
    await c.close();
  }
});

test("a handshake-era client gets prompts, resources and skills in the shapes it knows", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    await c.legacy("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    const prompt = await c.legacy("prompts/get", { name: "demo-skill" });
    assert.deepEqual(Object.keys(prompt.result).sort(), ["description", "messages"]);
    const read = await c.legacy("resources/read", { uri: "skill://demo-skill/SKILL.md" });
    assert.deepEqual(Object.keys(read.result), ["contents"]);
    const skills = await c.legacy("skills/list", {});
    assert.deepEqual(Object.keys(skills.result), ["skills"]);
    assert.ok(skills.result.skills.some((s) => s.uri === "skill://demo-skill/SKILL.md"));
  } finally {
    await c.close();
  }
});

// ---- tasks ----------------------------------------------------------------------------

const taskFiles = (root) => {
  const dir = join(root, ".forge", "mcp-tasks");
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
};

const settle = async (c, taskId) => {
  const seen = [];
  for (let i = 0; i < 600; i++) {
    const r = await c.modern("tasks/get", { taskId });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    seen.push(r.result.status);
    if (r.result.status !== "working") return { last: r.result, seen };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the task never finished");
};

test("a long tool is a task for a client that declared the extension: working → completed", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const created = await c.modern("tools/call", {
      name: "predict_impact",
      arguments: { target: "alpha" },
    });
    const task = created.result;
    assert.equal(task.resultType, "task");
    assert.equal(task.status, "working");
    assert.match(task.taskId, /^[0-9a-f-]{36}$/);
    assert.ok(task.ttlMs > 0 && task.pollIntervalMs > 0);
    assert.ok(Date.parse(task.createdAt) <= Date.parse(task.lastUpdatedAt));
    // Durably created before the handle was sent: the record is already on disk.
    const record = taskFiles(root)
      .flatMap((f) => f.tasks)
      .find((t) => t.taskId === task.taskId);
    assert.equal(record.tool, "predict_impact");
    assert.equal("arguments" in record || "args" in record, false, "no arguments on disk");

    const { last, seen } = await settle(c, task.taskId);
    assert.equal(seen[0], "working", "the first poll finds it still running");
    assert.equal(last.status, "completed");
    assert.equal(last.resultType, "complete");
    assert.equal(last.result.resultType, "complete");
    // What the synchronous call answers, for a client without the extension.
    const sync = await c.modern(
      "tools/call",
      { name: "predict_impact", arguments: { target: "alpha" } },
      {},
    );
    assert.equal(sync.result.resultType, "complete");
    assert.equal(sync.result.taskId, undefined);
    assert.deepEqual(JSON.parse(last.result.content[0].text), JSON.parse(text(sync)));
    assert.ok(JSON.parse(text(sync)).found, "the fixture's symbol was found");
    const done = taskFiles(root)
      .flatMap((f) => f.tasks)
      .find((t) => t.taskId === task.taskId);
    assert.equal(done.status, "completed");
    // A quick tool stays synchronous even for a client that allows tasks.
    const quick = await c.modern("tools/call", { name: "cortex_status", arguments: {} });
    assert.equal(quick.result.resultType, "complete");
  } finally {
    await c.close();
  }
});

test("tasks can be cancelled; unknown ids are -32602; tasks/update acknowledges", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const { result: task } = await c.modern("tools/call", { name: "rank_code", arguments: {} });
    assert.equal(task.resultType, "task");
    const cancel = await c.modern("tasks/cancel", { taskId: task.taskId });
    assert.deepEqual(cancel.result, { resultType: "complete" });
    const after = await c.modern("tasks/get", { taskId: task.taskId });
    assert.equal(after.result.status, "cancelled");
    assert.equal(after.result.result, undefined);
    // Cancelling again acknowledges and changes nothing: the status is terminal.
    assert.deepEqual((await c.modern("tasks/cancel", { taskId: task.taskId })).result, {
      resultType: "complete",
    });
    assert.equal((await c.modern("tasks/get", { taskId: task.taskId })).result.status, "cancelled");
    const update = await c.modern("tasks/update", { taskId: task.taskId, inputResponses: {} });
    assert.deepEqual(update.result, { resultType: "complete" });

    const ghost = randomUUID();
    for (const method of ["tasks/get", "tasks/cancel", "tasks/update"]) {
      const r = await c.modern(method, { taskId: ghost, inputResponses: {} });
      assert.equal(r.error.code, -32602, method);
    }
    assert.equal((await c.modern("tasks/get", {})).error.code, -32602, "no taskId");
  } finally {
    await c.close();
  }
});

test("no task for a client that did not declare the extension, modern or handshake-era", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const plain = await c.modern(
      "tools/call",
      { name: "scope_files", arguments: { files: ["src/a.js"] } },
      { elicitation: {} },
    );
    assert.equal(plain.result.resultType, "complete");
    assert.ok(JSON.parse(text(plain)));
    const get = await c.modern("tasks/get", { taskId: randomUUID() }, {});
    assert.equal(get.error.code, -32021, "missing required client capability");

    await c.legacy("initialize", { protocolVersion: "2025-11-25", capabilities: { tasks: {} } });
    const legacy = await c.legacy("tools/call", {
      name: "scope_files",
      arguments: { files: ["src/a.js"] },
    });
    assert.deepEqual(Object.keys(legacy.result), ["content"]);
    assert.equal(
      (await c.legacy("tasks/get", { taskId: randomUUID() })).error.code,
      -32601,
      "no tasks for a handshake-era client",
    );
  } finally {
    await c.close();
  }
});

test("a task's record outlives its server: a restarted server reports it failed, not unknown", async () => {
  const { root } = fixture();
  const first = connect(root);
  const { result: task } = await first.modern("tools/call", { name: "rank_code", arguments: {} });
  assert.equal(task.resultType, "task");
  await first.close();
  const second = connect(root);
  try {
    const r = await second.modern("tasks/get", { taskId: task.taskId });
    assert.equal(r.result.status, "failed");
    assert.equal(r.result.error.code, -32603);
    assert.match(r.result.error.message, /rank_code|disconnected|restart/);
  } finally {
    await second.close();
  }
});

test("TaskTable: ttl expiry stops and drops a task; a third task waits for a free slot", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-mcp2-table-"));
  let now = 1_000_000;
  const runs = [];
  const table = new TaskTable({
    root,
    ttlMs: 1000,
    maxRunning: 2,
    now: () => now,
    run: () => {
      const run = { cancelled: 0 };
      run.promise = new Promise((resolve) => {
        run.resolve = resolve;
      });
      run.cancel = () => run.cancelled++;
      runs.push(run);
      return run;
    },
  });
  const a = table.create("rank_code", {}, undefined);
  const b = table.create("rank_code", {}, undefined);
  const third = table.create("scope_files", { files: [] }, undefined);
  assert.equal(runs.length, 2, "two run at once");
  assert.equal(table.get(third.taskId).statusMessage, "queued");
  runs[0].resolve("done");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(table.get(a.taskId).status, "completed");
  assert.deepEqual(table.get(a.taskId).result.content, [{ type: "text", text: "done" }]);
  assert.equal(runs.length, 3, "the queued task started once a slot was free");
  assert.equal(table.get(third.taskId).statusMessage, "running");
  now += 999;
  assert.equal(table.get(b.taskId).status, "working");
  now += 2;
  assert.equal(table.get(b.taskId), null, "expired: dropped");
  assert.equal(table.get(a.taskId), null, "a finished task expires too");
  assert.equal(runs[1].cancelled, 1, "the expired running task was stopped");
  assert.equal(table.cancel(b.taskId), false);
  // A task that cannot be recorded durably is never handed out.
  const blocked = mkdtempSync(join(tmpdir(), "forge-mcp2-ro-"));
  writeFileSync(join(blocked, ".forge"), "a file, not a directory");
  assert.equal(new TaskTable({ root: blocked }).create("rank_code", {}, undefined), null);
});

// ---- check-ins ------------------------------------------------------------------------

const remember = (c, args, extra = {}, caps = FULL, client = "TestClient") =>
  c.modern("tools/call", { name: "forge_remember", arguments: args, ...extra }, caps, client);
const answer = (action, confirm = true) => ({
  confirm: action === "accept" ? { action, content: { confirm } } : { action },
});

test("forge_remember asks first; accept writes exactly what was shown", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const args = { name: "deploy-quirk", body: "testing MCP write via a confirmed check-in" };
    const asked = await remember(c, args);
    const r = asked.result;
    assert.equal(r.resultType, "input_required");
    const req = r.inputRequests.confirm;
    assert.equal(req.method, "elicitation/create");
    assert.equal(req.params.mode, "form");
    assert.match(req.params.message, /Name: deploy-quirk/);
    assert.ok(req.params.message.includes(args.body), "shows exactly what will be written");
    assert.deepEqual(req.params.requestedSchema.required, ["confirm"]);
    assert.equal(req.params.requestedSchema.properties.confirm.type, "boolean");
    assert.equal(typeof r.requestState, "string");
    assert.deepEqual(await brainNames(c), [], "nothing is written before the answer");

    const done = await remember(c, args, {
      inputResponses: answer("accept"),
      requestState: r.requestState,
    });
    assert.equal(done.result.resultType, "complete");
    assert.equal(done.result.isError, undefined);
    assert.match(text(done), /Remembered "deploy-quirk"/);
    assert.deepEqual(await brainNames(c), ["deploy-quirk"]);

    // The same state once more is a replay, refused even for the same arguments.
    const again = await remember(c, args, {
      inputResponses: answer("accept"),
      requestState: r.requestState,
    });
    assert.equal(again.error.code, -32602);
    assert.match(again.error.message, /already used/);
  } finally {
    await c.close();
  }
});

test("decline, cancel or an unchecked box write nothing and say so", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    for (const [action, confirm, said] of [
      ["decline", true, /declined/],
      ["cancel", true, /cancelled/],
      ["accept", false, /declined/],
    ]) {
      const args = { name: `fact-${action}-${confirm}`, body: "testing MCP write that is refused" };
      const { result } = await remember(c, args);
      const r = await remember(c, args, {
        inputResponses: answer(action, confirm),
        requestState: result.requestState,
      });
      assert.equal(r.result.isError, true, action);
      assert.match(text(r), said, action);
      assert.match(text(r), /Nothing was changed/);
    }
    assert.deepEqual(await brainNames(c), []);
  } finally {
    await c.close();
  }
});

test("a forged, altered or replayed requestState is refused and nothing is written", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const args = { name: "real-fact", body: "testing MCP write the person saw" };
    const { result } = await remember(c, args);
    const state = result.requestState;
    const [payload, sig] = state.split(".");
    const flip = (s) => `${s.slice(0, -2)}${s.at(-2) === "A" ? "B" : "A"}${s.at(-1)}`;
    const otherArgs = { name: "other-fact", body: "testing MCP write nobody saw" };
    const forgedPayload = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url").toString()),
        a: "0".repeat(64),
      }),
    ).toString("base64url");
    const cases = [
      ["forged", args, "not-a-state", "TestClient", /not one this server issued/],
      ["bad signature", args, `${payload}.${flip(sig)}`, "TestClient", /not one this server/],
      ["altered payload", args, `${forgedPayload}.${sig}`, "TestClient", /not one this server/],
      ["other arguments", otherArgs, state, "TestClient", /other arguments/],
      ["other client", args, state, "OtherClient", /another client/],
    ];
    for (const [label, a, s, client, why] of cases) {
      const r = await remember(
        c,
        a,
        { inputResponses: answer("accept"), requestState: s },
        FULL,
        client,
      );
      assert.equal(r.error?.code, -32602, label);
      assert.match(r.error.message, why, label);
      assert.match(r.error.message, /Nothing was written/, label);
    }
    // An answer with no state is no confirmation: the server asks again.
    const unbound = await remember(c, otherArgs, { inputResponses: answer("accept") });
    assert.equal(unbound.result.resultType, "input_required");
    assert.deepEqual(await brainNames(c), [], "none of those wrote anything");
    // The genuine state was never spent by the refusals: it still works, once.
    const ok = await remember(c, args, { inputResponses: answer("accept"), requestState: state });
    assert.match(text(ok), /Remembered "real-fact"/);
  } finally {
    await c.close();
  }
});

test("the ledger writes ask too; a call that writes nothing is not asked about", async () => {
  const { root } = fixture();
  const dir = repoLedger(root);
  const claim = mintClaim({ kind: "fact", body: { name: "a", text: "the port is 8080" } }).claim;
  putClaim(dir, claim);
  const c = connect(root);
  try {
    const call = (name, args, extra = {}) =>
      c.modern("tools/call", { name, arguments: args, ...extra });
    const nothing = await call("forge_ledger_ratify", { id: "ffff" });
    assert.equal(nothing.result.resultType, "complete", "no such claim: answered directly");
    assert.match(text(nothing), /No claim matching/);
    const short = await call("forge_ledger_retract", { id: claim.id.slice(0, 8), reason: "x" });
    assert.match(text(short), /full 64-character claim id/);

    const retract = { id: claim.id, reason: "the port moved to 9090" };
    const asked = await call("forge_ledger_retract", retract);
    const message = asked.result.inputRequests.confirm.params.message;
    assert.ok(message.includes(claim.id) && message.includes(retract.reason));
    assert.match(message, /the port is 8080/);
    const declined = await call("forge_ledger_retract", retract, {
      inputResponses: answer("decline"),
      requestState: asked.result.requestState,
    });
    assert.equal(declined.result.isError, true);
    assert.equal(loadClaims(dir).length, 1, "declined: no proposal minted");
    const again = await call("forge_ledger_retract", retract);
    const accepted = await call("forge_ledger_retract", retract, {
      inputResponses: answer("accept"),
      requestState: again.result.requestState,
    });
    assert.match(text(accepted), /Proposed retraction/);
    assert.ok(loadClaims(dir).some((x) => x.body?.retracts === claim.id));

    const ratify = await call("forge_ledger_ratify", { id: claim.id.slice(0, 6) });
    assert.equal(ratify.result.resultType, "input_required");
    assert.match(ratify.result.inputRequests.confirm.params.message, /agent:mcp/);

    // Secret-shaped text is never echoed into a form: remember refuses it on its own…
    const secret = fakeGithubPat();
    const r = await remember(c, { name: "gh", body: `GITHUB_TOKEN=${secret}` });
    assert.equal(r.result.resultType, "complete");
    assert.match(text(r), /Not remembered/);
    assert.doesNotMatch(JSON.stringify(r), new RegExp(secret));
    // …and a retraction reason that looks like one is refused before any form.
    const leaky = await call("forge_ledger_retract", { id: claim.id, reason: `token ${secret}` });
    assert.equal(leaky.result.isError, true);
    assert.doesNotMatch(JSON.stringify(leaky), new RegExp(secret));
  } finally {
    await c.close();
  }
});

test("no check-in without declared elicitation: modern and handshake-era clients write as before", async () => {
  const { root } = fixture();
  const c = connect(root);
  try {
    const modern = await remember(
      c,
      { name: "no-form", body: "testing MCP write without a form" },
      {},
      { extensions: { [TASKS]: {} } },
    );
    assert.equal(modern.result.resultType, "complete");
    assert.match(text(modern), /Remembered "no-form"/);
    // An answer from a client that cannot be asked is never taken as a confirmation.
    const stray = await remember(
      c,
      { name: "stray", body: "testing MCP write with a stray answer" },
      { inputResponses: answer("decline") },
      {},
    );
    assert.equal(stray.result.isError, true);
    assert.match(text(stray), /nothing was written/);

    const init = await c.legacy("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: { elicitation: { form: {} } },
    });
    assert.equal(init.error, undefined);
    const legacy = await c.legacy("tools/call", {
      name: "forge_remember",
      arguments: { name: "legacy-fact", body: "testing MCP write from a handshake client" },
    });
    assert.deepEqual(Object.keys(legacy.result), ["content"]);
    assert.match(text(legacy), /Remembered "legacy-fact"/);
    assert.deepEqual((await brainNames(c)).sort(), ["legacy-fact", "no-form"]);
  } finally {
    await c.close();
  }
});
