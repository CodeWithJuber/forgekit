// forge harness replay --rerun: a recorded run re-run against the current harness, every tool
// output served from the trace. The safety tests are the point: a rerun of a run that wrote a
// file and ran a command writes nothing and runs nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { rerunHarnessRun } from "../src/harness_rerun.js";
import { createHarnessTools } from "../src/harness_tools.js";
import { pruneHarnessRuns } from "../src/harness_trace.js";
import { userStateDir } from "../src/util.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-rerun-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const policy = defaultHarnessPolicy();
  // Stage 5 lets an allow-listed execute tool run without an approval.
  policy.profiles.coder.stage = 5;
  policy.profiles.coder.tools.run_command = "allowed";
  return { root, policy };
}

/** A tool that really runs a command: it spawns node, which writes a marker file. */
function commandTool(root, counter) {
  return {
    name: "run_command",
    description: "Run the build command",
    risk: "execute",
    idempotency: "unknown",
    timeoutMs: 10000,
    outputCapBytes: 20000,
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    validate(args) {
      if (args.name !== "build") throw new Error("Only the build command");
    },
    execute() {
      counter.runs++;
      execFileSync(process.execPath, [
        "-e",
        "require('node:fs').writeFileSync(process.argv[1], 'ran')",
        join(root, "marker.txt"),
      ]);
      return { exitCode: 0, stdout: "built" };
    },
  };
}

const call = (name, args = {}) => ({ name, args });
const final = (finalText) => ({ finalText, tokens: 7, costUsd: 0 });
const batch = (...toolCalls) => ({ toolCalls, tokens: 11, costUsd: 0 });
function scripted(...replies) {
  return async (x) => {
    if (x.step === "checkpoint" || x.step === "review")
      return final('{"verdict":"continue","next":"repair it","summary":"so far"}');
    const reply = replies.shift();
    assert.ok(reply, "unexpected model call");
    return reply;
  };
}

/** Every file under a directory with its size and modification time. */
function snapshot(dir) {
  if (!existsSync(dir)) return {};
  const out = {};
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = join(dir, String(name));
    const st = statSync(path);
    if (st.isFile()) out[relative(dir, path)] = `${st.size}:${st.mtimeMs}`;
  }
  return out;
}

async function recordWriteAndCommand(o) {
  const counter = { runs: 0 };
  const tools = [...createHarnessTools(), commandTool(o.root, counter)];
  const recorded = await runHarness({
    root: o.root,
    request: { task: "write out.txt and build", acceptance: ["out.txt exists"], profile: "coder" },
    policy: o.policy,
    tools,
    verify: async () => ({ ok: true, command: "check out.txt", output: "out.txt present" }),
    model: scripted(
      batch(
        call("write_file", { path: "out.txt", content: "hello\n", expectedSha256: null }),
        call("run_command", { name: "build" }),
      ),
      final("wrote and built"),
    ),
  });
  assert.equal(recorded.status, "done", recorded.reason);
  assert.equal(counter.runs, 1, "the recorded run really ran the command");
  assert.equal(readFileSync(join(o.root, "out.txt"), "utf8"), "hello\n");
  assert.ok(existsSync(join(o.root, "marker.txt")));
  counter.runs = 0;
  return { recorded, tools, counter };
}

test("a rerun of a run that wrote a file and ran a command writes nothing and runs nothing", async (t) => {
  const o = fixture(t);
  const { recorded, tools, counter } = await recordWriteAndCommand(o);
  // Undo the recorded effects, then take the workspace and the private state as they stand.
  rmSync(join(o.root, "out.txt"));
  rmSync(join(o.root, "marker.txt"));
  const before = { project: snapshot(o.root), state: snapshot(userStateDir()) };

  const r = await rerunHarnessRun(o.root, recorded.id, { policy: o.policy, tools });

  assert.equal(counter.runs, 0, "the command tool was never called");
  assert.ok(!existsSync(join(o.root, "out.txt")), "write_file was served, not executed");
  assert.ok(!existsSync(join(o.root, "marker.txt")), "no command ran");
  assert.deepEqual(snapshot(o.root), before.project, "nothing in the workspace changed");
  assert.deepEqual(snapshot(userStateDir()), before.state, "no run record or state was written");
  assert.equal(r.rerun.status, "done", r.rerun.reason);
  assert.equal(r.recorded.status, "done");
  assert.deepEqual(r.rerun.calls, r.recorded.calls, "the same calls, served from the trace");
  assert.equal(r.served, 2, "both tool outputs came from the trace");
  assert.equal(r.same, true, JSON.stringify(r.differences));
  assert.deepEqual(r.differences, []);
});

test("a changed harness shows up as a difference, and a denied call is still never run", async (t) => {
  const o = fixture(t);
  const { recorded, tools, counter } = await recordWriteAndCommand(o);
  rmSync(join(o.root, "out.txt"));
  rmSync(join(o.root, "marker.txt"));
  const stricter = structuredClone(o.policy);
  stricter.profiles.coder.tools.write_file = "denied";

  const r = await rerunHarnessRun(o.root, recorded.id, { policy: stricter, tools });

  assert.equal(counter.runs, 0);
  assert.ok(!existsSync(join(o.root, "out.txt")) && !existsSync(join(o.root, "marker.txt")));
  assert.equal(r.same, false);
  assert.deepEqual(
    r.rerun.denied.map((d) => d.tool),
    ["write_file"],
    "the current policy denies the write the recorded run made",
  );
  const fields = r.differences.map((d) => d.field);
  assert.ok(fields.includes("calls") && fields.includes("denied"), JSON.stringify(r.differences));

  // A smaller budget than the recorded run had stops the rerun early.
  const tight = await rerunHarnessRun(o.root, recorded.id, {
    policy: o.policy,
    tools,
    budget: { ...recorded.budget, toolCalls: 1 },
  });
  assert.equal(tight.rerun.status, "budget_exhausted");
  assert.ok(tight.differences.some((d) => d.field === "status"));
  assert.equal(counter.runs, 0);
});

test("a repaired run reruns through its failed verification and checkpoint", async (t) => {
  const o = fixture(t);
  writeFileSync(join(o.root, "notes.txt"), "draft\n");
  const verdicts = [
    { ok: false, command: "npm test", output: "1 failing: expected ready" },
    { ok: true, command: "npm test", output: "all passing" },
  ];
  const recorded = await runHarness({
    root: o.root,
    request: { task: "make notes ready", acceptance: ["tests pass"], profile: "coder" },
    policy: o.policy,
    tools: createHarnessTools(),
    verify: async () => verdicts.shift(),
    model: scripted(
      batch(call("read_file", { path: "notes.txt" })),
      final("first draft"),
      batch(call("list_files", {})),
      final("repaired"),
    ),
  });
  assert.equal(recorded.status, "done", recorded.reason);
  assert.equal(recorded.usage.repairs, 1);
  // The file the recorded run read has changed since: a rerun serves what the run saw.
  writeFileSync(join(o.root, "notes.txt"), "something else entirely\n");

  const r = await rerunHarnessRun(o.root, recorded.id, {
    policy: o.policy,
    tools: createHarnessTools(),
  });
  assert.equal(r.same, true, JSON.stringify(r.differences));
  assert.deepEqual(r.rerun.verifications, [false, true]);
  assert.equal(r.rerun.usage.repairs, 1);
  assert.equal(r.rerun.usage.turns, recorded.usage.turns, "checkpoint turns included");
});

test("a pruned run has no tool outputs left to serve and is refused", async (t) => {
  const o = fixture(t);
  writeFileSync(join(o.root, "a.txt"), "a\n");
  const recorded = await runHarness({
    root: o.root,
    request: { task: "read a.txt", acceptance: ["read"], profile: "coder" },
    policy: o.policy,
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "check", output: "ok" }),
    model: scripted(batch(call("read_file", { path: "a.txt" })), final("read it")),
  });
  pruneHarnessRuns(o.root, { now: Date.now() + 31 * 86400000 });
  await assert.rejects(
    rerunHarnessRun(o.root, recorded.id, { policy: o.policy, tools: createHarnessTools() }),
    /pruned/,
  );
});

test("forge harness replay --rerun compares a recorded run with the current harness", async (t) => {
  const o = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: o.root, stdio: "pipe" });
  git("init", "-q");
  const env = { ...process.env, FORGE_NO_HINT: "1" };
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: o.root, env });
  assert.equal(cli("harness", "init").status, 0);
  writeFileSync(join(o.root, "a.txt"), "a\n");
  const { loadHarnessConfig } = await import("../src/harness_config.js");
  const recorded = await runHarness({
    root: o.root,
    request: { task: "read a.txt", acceptance: ["read"], profile: "coder" },
    policy: loadHarnessConfig(o.root).policy,
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "check", output: "ok" }),
    model: scripted(batch(call("read_file", { path: "a.txt" })), final("read it")),
  });

  const r = cli("harness", "replay", "--rerun", recorded.id);
  assert.equal(r.status, 0, r.stderr.toString());
  const out = JSON.parse(r.stdout.toString());
  assert.equal(out.same, true, JSON.stringify(out.differences));
  assert.equal(out.rerun.status, "done");
  // Without --rerun, replay still only verifies the event chain.
  const chain = JSON.parse(cli("harness", "replay", recorded.id).stdout.toString());
  assert.equal(chain.verifiedChain, true);
});
