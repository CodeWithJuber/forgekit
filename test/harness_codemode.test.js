// Code Mode (src/harness_codemode.js): a scripted model sends one run_script call; every call the
// script makes passes the same gate, budget and step log as a direct call, and only the returned
// value, logs and a ledger reach the model. Hermetic: fake provider, no network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  codeModePrompt,
  jsdocSignature,
  runCodeModeScript,
  SCRIPT_CONCURRENCY,
  scriptTokensSaved,
} from "../src/harness_codemode.js";
import { harnessBudget } from "../src/harness_config.js";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { SANDBOX_ENV_PRELUDE, spawnSandboxedNode } from "../src/harness_sandbox.js";
import { createHarnessTools } from "../src/harness_tools.js";
import { harnessRunStats, listHarnessSteps, readHarnessStep } from "../src/harness_trace.js";

function fixture(t, profile = "reviewer") {
  const base = mkdtempSync(join(tmpdir(), "forge-codemode-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return {
    root,
    request: { task: "inspect the workspace", acceptance: ["report what was found"], profile },
    policy: defaultHarnessPolicy(),
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "test fixture", output: "fixture passed" }),
    codeMode: true,
  };
}
const call = (name, args = {}) => ({ name, args });
const final = (finalText = "done") => ({ finalText, tokens: 5, costUsd: 0 });
const batch = (...toolCalls) => ({ toolCalls, tokens: 5, costUsd: 0 });
const script = (code, description = "test script") => call("run_script", { code, description });
/** A scripted model: each code step takes the next reply; it records what it was sent. */
function scripted(...replies) {
  const seen = [];
  const model = async (x) => {
    if (x.step === "checkpoint" || x.step === "review")
      return final('{"verdict":"continue","next":"carry on"}');
    seen.push(x);
    const reply = replies.shift();
    assert.ok(reply, "unexpected model call");
    return reply;
  };
  return { model, seen };
}
const scriptStepOf = (r) => r.events.find((e) => e.type === "codemode.script").data.step;
const reportOf = (o, r) => JSON.parse(readHarnessStep(o.root, r.id, scriptStepOf(r)).output);

const gateScript = (path) => `export default async (tools) => {
  const a = await tools.read_file({ path: "a.txt" });
  let refused = null;
  try {
    await tools.write_file({ path: ${JSON.stringify(path)}, content: "from a script", expectedSha256: null });
  } catch (e) {
    refused = { name: e.name, code: e.code, tool: e.tool, reason: e.reason, step: e.step };
  }
  const listed = await tools.list_files({ path: "." });
  tools.log("listed", listed.entries.length, "entries");
  return { first: a.content.trim(), refused, after: listed.entries.map((x) => x.name) };
}`;

test("inner calls pass the policy gate; a denied one is an error the script catches and carries on", async (t) => {
  // coder: write_file is offered (restricted), and the gate's validator refuses an outside path.
  const o = fixture(t, "coder");
  writeFileSync(join(o.root, "a.txt"), "alpha\n");
  const { model } = scripted(
    batch(script(gateScript("../escape.txt"), "read, try a write, list")),
    final(),
  );
  const r = await runHarness({ ...o, model });
  assert.equal(r.status, "done", r.reason);
  const S = scriptStepOf(r);
  const inner = r.events.filter((e) => e.data?.via === "run_script");
  const denied = inner.filter((e) => e.type === "gate.denied");
  assert.deepEqual(
    denied.map((e) => [e.data.tool, e.data.scriptStep]),
    [["write_file", S]],
    "the gate denied the write inside the script",
  );
  assert.equal(denied[0].data.reason, "Protected or non-workspace path");
  assert.deepEqual(
    inner.filter((e) => e.type === "tool.executed").map((e) => e.data.tool),
    ["read_file", "list_files"],
  );
  assert.deepEqual(
    inner.filter((e) => e.type.startsWith("gate.")).map((e) => `${e.type} ${e.data.tool}`),
    ["gate.allowed read_file", "gate.denied write_file", "gate.allowed list_files"],
    "every inner call passed the same gate",
  );
  assert.equal(
    existsSync(join(o.root, "..", "escape.txt")),
    false,
    "the denied write had no effect",
  );
  const report = reportOf(o, r);
  assert.equal(report.status, "ok");
  assert.equal(report.returned.first, "alpha");
  assert.deepEqual(report.returned.refused, {
    name: "ToolError",
    code: "denied",
    tool: "write_file",
    reason: "Protected or non-workspace path",
    step: S + 2,
  });
  assert.deepEqual(report.returned.after, ["a.txt"], "the script continued after the denial");
  assert.deepEqual(report.calls, { total: 3, ok: 2, denied: 1, errors: 0 });
  assert.match(
    report.ledger,
    /^#\d+ read_file ok \d+B; #\d+ write_file denied; #\d+ list_files ok/,
  );
  assert.deepEqual(report.logs, ["listed 1 entries"]);
  // Each inner call counts against toolCalls, as the run_script call itself does.
  assert.equal(r.usage.toolCalls, 4);
});

test("a call that needs approval is refused inside a script instead of pausing the run", async (t) => {
  const o = fixture(t);
  o.policy.profiles.reviewer.tools.write_file = "restricted"; // stage 2: a local write needs approval
  writeFileSync(join(o.root, "a.txt"), "alpha\n");
  const { model } = scripted(batch(script(gateScript("b.txt"))), final());
  const r = await runHarness({ ...o, model });
  assert.equal(r.status, "done", r.reason);
  assert.equal(r.approval, null, "no approval was requested");
  const report = reportOf(o, r);
  assert.equal(report.returned.refused.code, "denied");
  assert.match(report.returned.refused.reason, /needs human approval: call it directly/);
  assert.equal(existsSync(join(o.root, "b.txt")), false);
});

test("every inner call has a step file with via and scriptStep, numbered after the script's own", async (t) => {
  const o = fixture(t, "coder");
  writeFileSync(join(o.root, "a.txt"), "alpha\n");
  const { model } = scripted(
    batch(script(gateScript("../escape.txt"), "read, try a write, list")),
    final(),
  );
  const r = await runHarness({ ...o, model });
  const S = scriptStepOf(r);
  assert.deepEqual(
    listHarnessSteps(o.root, r.id).map((x) => [x.n, x.tool, x.failed]),
    [
      [S, "run_script", false],
      [S + 1, "read_file", false],
      [S + 2, "write_file", true],
      [S + 3, "list_files", false],
    ],
  );
  for (const n of [S + 1, S + 2, S + 3]) {
    const step = readHarnessStep(o.root, r.id, n);
    assert.equal(step.via, "run_script");
    assert.equal(step.scriptStep, S);
    assert.ok(step.startedAt <= step.at);
  }
  assert.match(readHarnessStep(o.root, r.id, S + 1).output, /alpha/, "the full output is stored");
  assert.equal(readHarnessStep(o.root, r.id, S + 2).denied, true);
  assert.equal(
    readHarnessStep(o.root, r.id, S).note.startsWith("run_script read, try a write, list:"),
    true,
  );
});

test("scriptMaxCalls is enforced: calls past the cap are refused, not executed or counted", async (t) => {
  const o = fixture(t);
  for (let k = 1; k <= 5; k++) writeFileSync(join(o.root, `f${k}.txt`), `file ${k}\n`);
  const code = `export default async (tools) => {
    const out = [];
    for (let k = 1; k <= 5; k++) {
      try { out.push((await tools.read_file({ path: "f" + k + ".txt" })).content.trim()); }
      catch (e) { out.push(e.code + ": " + e.reason); }
    }
    return out;
  }`;
  const { model } = scripted(batch(script(code)), final());
  const r = await runHarness({ ...o, model, budget: { scriptMaxCalls: 3 } });
  assert.equal(r.status, "done", r.reason);
  const report = reportOf(o, r);
  assert.deepEqual(report.returned, [
    "file 1",
    "file 2",
    "file 3",
    "denied: scriptMaxCalls (3) reached",
    "denied: scriptMaxCalls (3) reached",
  ]);
  assert.deepEqual(report.calls, { total: 5, ok: 3, denied: 2, errors: 0 });
  assert.equal(r.usage.toolCalls, 4, "run_script and its three admitted calls");
  assert.equal(r.budget.scriptMaxCalls, 3);
});

test("inner calls spend the run's toolCalls budget, and the run stops when it is gone", async (t) => {
  const o = fixture(t);
  for (let k = 1; k <= 4; k++) writeFileSync(join(o.root, `f${k}.txt`), `file ${k}\n`);
  const code = `export default async (tools) => {
    const out = [];
    for (let k = 1; k <= 4; k++)
      out.push(await tools.read_file({ path: "f" + k + ".txt" }).then(() => "ok", (e) => e.reason));
    return out;
  }`;
  const { model } = scripted(batch(script(code)));
  const r = await runHarness({ ...o, model, budget: { toolCalls: 3 } });
  assert.equal(r.status, "budget_exhausted");
  assert.equal(r.reason, "toolCalls");
  const report = reportOf(o, r);
  assert.deepEqual(report.returned, [
    "ok",
    "ok",
    "toolCalls budget exhausted",
    "toolCalls budget exhausted",
  ]);
  assert.equal(r.usage.toolCalls, 3);
});

test("a script stuck in while(true) is killed at scriptTimeoutMs and the run carries on", async (t) => {
  const o = fixture(t);
  const { model, seen } = scripted(
    batch(script("export default async () => { while (true) {} }", "spin")),
    final(),
  );
  const started = Date.now();
  const r = await runHarness({ ...o, model, budget: { scriptTimeoutMs: 1000 } });
  assert.equal(r.status, "done", r.reason);
  assert.ok(Date.now() - started < 15000, "the script did not run on");
  const report = reportOf(o, r);
  assert.equal(report.status, "failed");
  assert.match(report.error, /exceeded its 1000 ms time limit/);
  assert.ok(report.ms >= 1000);
  const event = r.events.find((e) => e.type === "codemode.script");
  assert.equal(event.data.status, "failed");
  assert.match(seen.at(-1).messages.at(-1).content, /run_script, failed, step \d+/);
});

test("the sandbox refuses a write, child_process and the network; the result records each refusal", async (t) => {
  const o = fixture(t);
  const target = join(o.root, "ESCAPED");
  const code = `export default async (tools) => {
    const tried = {};
    const attempt = async (name, fn) => {
      try { tried[name] = "allowed: " + (await fn()); }
      catch (e) { tried[name] = "refused: " + (e && e.message); }
    };
    await attempt("write", async () => {
      const fs = await import("node:fs");
      fs.writeFileSync(${JSON.stringify(target)}, "x");
      return "wrote";
    });
    await attempt("child_process", async () => {
      const cp = await import("node:child_process");
      return cp.execSync("echo hi").toString();
    });
    await attempt("network", async () => (await fetch("http://127.0.0.1:9/")).status);
    await attempt("socket", async () => (await import("node:net")).connect(9, "127.0.0.1") && "open");
    await attempt("escape", async () => tools.read_file.constructor.constructor("return process")().pid);
    await attempt("eval", async () => eval("1 + 1"));
    tried.globals = [typeof process, typeof require, typeof Buffer, typeof setTimeout].join(",");
    return tried;
  }`;
  const { model } = scripted(batch(script(code, "try to break out")), final());
  const r = await runHarness({ ...o, model });
  assert.equal(r.status, "done", r.reason);
  const tried = reportOf(o, r).returned;
  assert.match(tried.write, /^refused: Scripts cannot import modules \(node:fs\)/);
  assert.match(
    tried.child_process,
    /^refused: Scripts cannot import modules \(node:child_process\)/,
  );
  assert.match(tried.network, /^refused: fetch is not defined/);
  assert.match(tried.socket, /^refused: Scripts cannot import modules \(node:net\)/);
  assert.match(tried.escape, /^refused: Code generation from strings disallowed/);
  assert.match(tried.eval, /^refused: Code generation from strings disallowed/);
  assert.equal(tried.globals, "undefined,undefined,undefined,undefined");
  assert.equal(existsSync(target), false);
  // A static import fails the script before any of its code runs.
  const again = scripted(
    batch(script('import fs from "node:fs";\nexport default async () => 1')),
    final(),
  );
  const s = await runHarness({
    ...o,
    request: { ...o.request, id: "static-import" },
    model: again.model,
  });
  const report = reportOf(o, s);
  assert.equal(report.status, "failed");
  assert.match(report.error, /Scripts cannot import modules \(node:fs\)/);
});

test("the context's own global leads nowhere: no host Function, no process, no socket", async () => {
  // Regression: the context was once created from a host `{}`, so globalThis.constructor was
  // the HOST Object and its constructor the host Function, where code generation is allowed:
  // a script reached `process`, loaded node:net and connected to this test's server.
  let connected = 0;
  const server = createServer((s) => {
    connected++;
    s.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const code = `export default async () => {
    const tried = {};
    const routes = {
      globalCtor: () => globalThis.constructor.constructor("return process")(),
      protoCtor: () => Object.getPrototypeOf(globalThis).constructor.constructor("return process")(),
      objectCtor: () => ({}).constructor.constructor("return process")(),
      arrowCtor: () => (() => {}).constructor("return process")(),
    };
    for (const [name, route] of Object.entries(routes)) {
      try {
        const p = route();
        const net = p.getBuiltinModule("node:net");
        await new Promise((res) => { const c = net.connect(${port}, "127.0.0.1", () => { c.end(); res(); }); c.on("error", res); });
        tried[name] = "ESCAPED";
      } catch (e) { tried[name] = "refused: " + (e && e.message); }
    }
    return tried;
  }`;
  try {
    const r = await runCodeModeScript({
      code,
      tools: [],
      call: async () => ({ status: "ok" }),
      limits: { timeoutMs: 15000 },
    });
    assert.equal(r.status, "ok", r.error);
    const tried = JSON.parse(r.json ?? "{}");
    for (const [name, outcome] of Object.entries(tried))
      assert.match(outcome, /^refused: Code generation from strings disallowed/, name);
    assert.equal(Object.keys(tried).length, 4);
    assert.equal(connected, 0, "no socket reached the test server");
  } finally {
    server.close();
  }
});

test("the process around a script runs under the permission model: no writes, reads or processes", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "forge-codemode-box-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  writeFileSync(join(base, "secretless.txt"), "x");
  const runner = `${SANDBOX_ENV_PRELUDE}
const out = {};
const probes = {
  write: async () => (await import("node:fs")).writeFileSync(${JSON.stringify(join(base, "w"))}, "x"),
  read: async () => (await import("node:fs")).readFileSync(${JSON.stringify(join(base, "secretless.txt"))}),
  child_process: async () => (await import("node:child_process")).spawnSync(process.execPath, ["-v"]),
  worker: async () => new (await import("node:worker_threads")).Worker("1", { eval: true }),
};
for (const [k, f] of Object.entries(probes)) {
  try { await f(); out[k] = "allowed"; } catch (e) { out[k] = e.code ?? e.message; }
}
out.env = Object.keys(process.env).filter((k) => k.toLowerCase() !== "systemroot");
process.stdout.write(JSON.stringify(out));`;
  const child = spawnSandboxedNode(runner, { memoryMb: 64, flags: ["--no-warnings"] });
  let text = "";
  child.stdout.on("data", (b) => {
    text += b;
  });
  await new Promise((resolve) => child.on("close", resolve));
  const out = JSON.parse(text);
  assert.deepEqual(out, {
    write: "ERR_ACCESS_DENIED",
    read: "ERR_ACCESS_DENIED",
    child_process: "ERR_ACCESS_DENIED",
    worker: "ERR_ACCESS_DENIED",
    env: [],
  });
  assert.equal(existsSync(join(base, "w")), false);
});

test("no recursion: run_script is not among the functions a script receives", async (t) => {
  const o = fixture(t);
  const code = `export default async (tools) => {
    let nested;
    try { await tools.run_script({ code: "export default async () => 1", description: "nested" }); nested = "ran"; }
    catch (e) { nested = e.name + ": " + e.message; }
    return { names: Object.keys(tools).sort(), nested, frozen: Object.isFrozen(tools) };
  }`;
  const { model } = scripted(batch(script(code)), final());
  const r = await runHarness({ ...o, model });
  const out = reportOf(o, r).returned;
  assert.deepEqual(out.names, ["list_files", "log", "read_file", "read_step"]);
  assert.match(out.nested, /^TypeError: tools\.run_script is not a function/);
  assert.equal(out.frozen, true);
  assert.equal(r.events.filter((e) => e.type === "codemode.script").length, 1);
});

test("concurrency cap: with 10 parallel calls no more than 4 run at once, steps in start order", async (t) => {
  const o = fixture(t);
  let active = 0,
    peak = 0;
  const order = [];
  const probe = {
    name: "probe",
    description: "A slow read for the concurrency test.",
    risk: "read",
    idempotency: "safe",
    timeoutMs: 5000,
    inputSchema: {
      type: "object",
      properties: { i: { type: "integer", minimum: 0, maximum: 100 } },
      required: ["i"],
      additionalProperties: false,
    },
    async execute(args) {
      order.push(args.i);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 40));
      active--;
      return { i: args.i };
    },
  };
  const code = `export default async (tools) => {
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => tools.probe({ i })));
    return all.map((x) => x.i);
  }`;
  const { model } = scripted(batch(script(code, "ten probes")), final());
  const r = await runHarness({ ...o, tools: [...o.tools, probe], model });
  assert.equal(r.status, "done", r.reason);
  assert.deepEqual(reportOf(o, r).returned, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(peak, SCRIPT_CONCURRENCY, `at most ${SCRIPT_CONCURRENCY} at once (saw ${peak})`);
  const S = scriptStepOf(r);
  const inner = listHarnessSteps(o.root, r.id)
    .filter((x) => x.n > S)
    .map((x) => readHarnessStep(o.root, r.id, x.n));
  assert.equal(inner.length, 10);
  assert.deepEqual(
    inner.map((x) => JSON.parse(x.args).i),
    order,
    "step numbers follow the order the calls started",
  );
  const starts = inner.map((x) => x.startedAt);
  assert.deepEqual(starts, [...starts].sort());
});

test("the returned value is capped by scriptMaxOutputBytes, head and tail kept", async (t) => {
  const o = fixture(t);
  const code = `export default async () => "head-" + "x".repeat(100000) + "-tail"`;
  const { model, seen } = scripted(batch(script(code, "too much")), final());
  const r = await runHarness({ ...o, model, budget: { scriptMaxOutputBytes: 2048 } });
  assert.equal(r.status, "done", r.reason);
  const output = readHarnessStep(o.root, r.id, scriptStepOf(r)).output;
  assert.ok(Buffer.byteLength(output) <= 2048, `${Buffer.byteLength(output)} bytes`);
  const report = JSON.parse(output);
  assert.equal(report.truncated, true);
  assert.match(report.returned, /^"head-x+\n\[truncated from 100012 characters\]\nx+-tail"$/);
  assert.ok(seen.at(-1).messages.at(-1).content.length < 2300, "the window got the capped text");
  const event = r.events.find((e) => e.type === "codemode.script");
  assert.ok(event.data.returnedBytes <= 2048);
});

test("the token saving: inner outputs stay in steps; stats total ceil(inner/4) - ceil(returned/4)", async (t) => {
  const o = fixture(t);
  const FILES = 8;
  for (let k = 1; k <= FILES; k++)
    writeFileSync(
      join(o.root, `log${k}.txt`),
      `${"routine line of log output\n".repeat(120)}${k % 3 === 0 ? `ERROR disk ${k} failed\n` : ""}`,
    );
  const code = `export default async (tools) => {
    const { entries } = await tools.list_files({ path: "." });
    const files = entries.filter((e) => e.name.endsWith(".txt")).map((e) => e.name).sort();
    const pages = await Promise.all(files.map((path) => tools.read_file({ path })));
    const errors = pages.flatMap((p) => p.content.split("\\n").filter((l) => l.startsWith("ERROR")));
    return { files: files.length, errors };
  }`;
  const { model, seen } = scripted(batch(script(code, "find errors in logs")), final());
  const r = await runHarness({ ...o, model });
  assert.equal(r.status, "done", r.reason);
  const report = reportOf(o, r);
  assert.deepEqual(report.returned, {
    files: FILES,
    errors: ["ERROR disk 3 failed", "ERROR disk 6 failed"],
  });
  const event = r.events.find((e) => e.type === "codemode.script").data;
  assert.deepEqual(
    [event.calls, event.denied, event.errors],
    [FILES + 1, 0, 0],
    "list_files and eight reads",
  );
  // The inner outputs are exactly the step files' outputs; none of them reached the model.
  const S = scriptStepOf(r);
  const innerBytes = listHarnessSteps(o.root, r.id)
    .filter((x) => x.n > S)
    .reduce((n, x) => n + Buffer.byteLength(readHarnessStep(o.root, r.id, x.n).output), 0);
  assert.equal(event.innerOutputBytes, innerBytes);
  assert.equal(event.returnedBytes, Buffer.byteLength(readHarnessStep(o.root, r.id, S).output));
  const window = seen
    .at(-1)
    .messages.map((m) => m.content)
    .join("\n");
  assert.ok(!window.includes("routine line of log output"), "file contents stayed out");
  assert.ok(window.includes("ERROR disk 6 failed"), "the answer came back");
  const saved = scriptTokensSaved(event);
  assert.equal(saved, Math.ceil(event.innerOutputBytes / 4) - Math.ceil(event.returnedBytes / 4));
  const stats = harnessRunStats(o.root);
  assert.equal(stats.scripts, 1);
  assert.equal(stats.scriptTokensSaved, saved);
  assert.ok(
    saved > 0.9 * Math.ceil(event.innerOutputBytes / 4),
    "over 90% of the inner tokens saved",
  );
  t.diagnostic(
    `measured: ${event.calls} inner calls, ${event.innerOutputBytes} inner output bytes, ` +
      `${event.returnedBytes} returned bytes, ${saved} tokens saved ` +
      `(${Math.round((100 * saved) / Math.ceil(event.innerOutputBytes / 4))}%)`,
  );
});

test("codeMode off means run_script is absent; on, the prompt carries signatures from inputSchema", async (t) => {
  const o = fixture(t);
  const off = scripted(batch(script("export default async () => 1")), final());
  const r = await runHarness({ ...o, codeMode: false, model: off.model });
  assert.equal(r.status, "done", r.reason);
  assert.ok(!off.seen[0].tools.some((x) => x.name === "run_script"), "not offered");
  assert.ok(!off.seen[0].messages[0].content.includes("Code Mode"), "not described");
  assert.deepEqual(
    r.events.filter((e) => e.type === "gate.denied").map((e) => e.data.reason),
    ["Unknown tool"],
  );
  assert.equal(r.budget.scriptMaxCalls, undefined, "no script budget without Code Mode");
  const on = scripted(final());
  await runHarness({ ...o, request: { ...o.request, id: "code-mode-on" }, model: on.model });
  assert.ok(
    on.seen[0].tools.some((x) => x.name === "run_script"),
    "offered",
  );
  const system = on.seen[0].messages[0].content;
  assert.match(system, /Code Mode: to chain tool calls, call run_script once/);
  assert.match(
    system,
    /\/\*\* @param \{\{path: string, offset\?: number\}\} args \*\/ tools\.read_file\(args\)/,
  );
  assert.match(system, /tools\.read_step\(args\)/);
  assert.ok(!system.includes("tools.write_file"), "a tool the profile denies is not listed");
  assert.ok(!system.includes("tools.run_script"), "nor is run_script itself");
  // A profile can still turn Code Mode off by name.
  o.policy.profiles.reviewer.tools.run_script = "denied";
  const named = scripted(final());
  await runHarness({ ...o, request: { ...o.request, id: "code-mode-denied" }, model: named.model });
  assert.ok(!named.seen[0].tools.some((x) => x.name === "run_script"));
});

test("signatures cover optional, nullable, enum, array and nested parameters", () => {
  const sig = jsdocSignature({
    name: "write_file",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        expectedSha256: { type: ["string", "null"] },
        mode: { enum: ["a", "b"] },
        tags: { type: "array", items: { type: "string" } },
        meta: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
      },
      required: ["path", "expectedSha256"],
    },
  });
  assert.equal(
    sig,
    '/** @param {{path: string, expectedSha256: string|null, mode?: "a"|"b", tags?: string[], meta?: {n: number}}} args */ tools.write_file(args)',
  );
  assert.equal(
    jsdocSignature({ name: "my-tool", inputSchema: { type: "object" } }),
    '/** @param {object} args */ tools["my-tool"](args)',
  );
  const prompt = codeModePrompt([], {
    scriptMaxCalls: 7,
    scriptTimeoutMs: 9000,
    scriptMaxOutputBytes: 3000,
  });
  assert.match(prompt, /Up to 7 calls run 4 at a time .* within 9 s\. .* within 3000 bytes/);
});

test("script budgets: class caps, request overrides and invalid values", () => {
  const config = (extra = {}) => ({
    budgets: {
      classes: {
        P1: {
          turns: 10,
          tokens: 1000,
          milliseconds: 60000,
          toolCalls: 20,
          costUsd: 0,
          repairs: 1,
          contextTokens: 8192,
          ...extra,
        },
      },
    },
  });
  assert.equal(harnessBudget(config(), "P1").scriptMaxCalls, undefined);
  assert.equal(harnessBudget(config(), "P1", { scriptMaxCalls: 500 }).scriptMaxCalls, 50);
  assert.equal(harnessBudget(config(), "P1", { scriptMaxCalls: 5 }).scriptMaxCalls, 5);
  assert.equal(harnessBudget(config({ scriptMaxCalls: 200 }), "P1").scriptMaxCalls, 200);
  assert.equal(
    harnessBudget(config({ scriptTimeoutMs: 60000 }), "P1", { scriptTimeoutMs: 90000 })
      .scriptTimeoutMs,
    60000,
  );
  assert.throws(
    () => harnessBudget(config(), "P1", { scriptMaxOutputBytes: 50000 }),
    /scriptMaxOutputBytes/,
  );
  assert.throws(() => harnessBudget(config(), "P1", { scriptTimeoutMs: 10 }), /scriptTimeoutMs/);
});

test("a run cancelled while a script waits on a call stops as killed", async (t) => {
  const o = fixture(t);
  const slow = {
    name: "slow",
    description: "Waits until cancelled.",
    risk: "read",
    idempotency: "safe",
    timeoutMs: 30000,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: (_args, ctx) =>
      new Promise((_resolve, reject) =>
        ctx.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      ),
  };
  const controller = new AbortController();
  const { model } = scripted(batch(script("export default async (tools) => tools.slow({})")));
  setTimeout(() => controller.abort(), 400);
  const r = await runHarness({ ...o, tools: [...o.tools, slow], model, signal: controller.signal });
  assert.equal(r.status, "killed");
  assert.ok(r.events.some((e) => e.type === "tool.interrupted" && e.data.tool === "run_script"));
});
