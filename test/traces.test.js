// forge traces analyze — compact per-session summaries kept at Stop, clustered with the harness
// traces and Claude Code transcripts into failure signals, and turned into proposals that a
// person accepts. Nothing here is ever applied by the analysis itself.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { createHarnessTools } from "../src/harness_tools.js";
import {
  analyzeTraces,
  commandHead,
  proposalsPath,
  readSessionTraces,
  recordGateBlock,
  recordSessionTrace,
  sessionTracePath,
  summarizeSession,
} from "../src/traces.js";
import { projectSlug } from "../src/transcripts.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const feed = (mode, payload) =>
  spawnSync(process.execPath, [ENTRY, mode], { input: JSON.stringify(payload), encoding: "utf8" });

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-traces-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const sessionEvents = [
  { type: "bash", command: "git push origin main", exitCode: 1, outputSig: "aaa111" },
  { type: "edit", file: "src/a.js" },
  { type: "bash", command: "cd app && GIT_TRACE=1 git push", exitCode: 128, outputSig: "aaa111" },
  { type: "bash", command: "npm test", exitCode: 1, outputSig: "bbb222" },
  { type: "edit", file: "src/a.js" },
  { type: "edit", file: "src/a.js" },
  { type: "edit", file: "src/b.js" },
  { type: "bash", command: "npm test", exitCode: 0 },
  { type: "prompt", text: "no, that's wrong: keep the old retry count" },
  { type: "prompt", text: "thanks" },
];

test("summarizeSession keeps a compact record of one session's failure signals", () => {
  const s = summarizeSession(sessionEvents, { sid: "s1", at: "2026-12-01T00:00:00.000Z" });
  assert.equal(s.sid, "s1");
  assert.equal(s.events, sessionEvents.length);
  assert.deepEqual(
    s.failures.map((f) => [f.kind, f.key]),
    [
      ["tool", "git push"],
      ["tool", "git push"],
      ["verify", "npm test"],
    ],
    "a failed test run is a verification failure, not a tool error",
  );
  assert.deepEqual(s.edits, { "src/a.js": 3, "src/b.js": 1 });
  assert.deepEqual(
    s.corrections.map((c) => c.key),
    ["thats wrong"],
  );
  assert.equal(summarizeSession([], { sid: "empty" }), null, "nothing to keep");
  assert.equal(commandHead("FOO=1 ./node_modules/.bin/biome check ."), "biome check");
  assert.equal(commandHead("cd web && npm run build -- --prod"), "npm run build");
});

test("Stop keeps the session's summary after it clears the session log", (t) => {
  const root = tempRoot(t);
  const cap = (payload) => feed("capture", { session_id: "keep-1", cwd: root, ...payload });
  cap({ tool_name: "Bash", tool_input: { command: "npm test" }, exitCode: 1 });
  cap({ tool_name: "Edit", tool_input: { file_path: join(root, "src", "tax.js") } });
  feed("stop", { session_id: "keep-1", cwd: root });
  assert.ok(!existsSync(join(root, ".forge", "sessions", "keep-1.jsonl")), "the log is cleared");
  const kept = readSessionTraces(root);
  assert.equal(kept.length, 1, "one compact summary survives Stop");
  assert.equal(kept[0].sid, "keep-1");
  assert.deepEqual(
    kept[0].failures.map((f) => f.key),
    ["npm test"],
  );
  assert.deepEqual(kept[0].edits, { "src/tax.js": 1 }, "edited paths are kept relative");
});

test("a completion-gate block is kept with its session", (t) => {
  const root = tempRoot(t);
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "forge@test.invalid");
  git("config", "user.name", "forge-test");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "tax.js"), "export const rate = 0.2;\n");
  git("add", "-A");
  git("commit", "-qm", "fixture");
  feed("session-start", { session_id: "gate-1", cwd: root });
  writeFileSync(join(root, "src", "tax.js"), "export const rate = 0.21;\n");
  const out = JSON.parse(feed("stop-gate", { session_id: "gate-1", cwd: root }).stdout);
  assert.equal(out.decision, "block");
  const gate = readSessionTraces(root).filter((r) => r.gate);
  assert.equal(gate.length, 1);
  assert.equal(gate[0].sid, "gate-1");
  assert.match(gate[0].gate.row, /^code-without/);
  assert.deepEqual(gate[0].gate.files, ["src/tax.js"]);
});

/** Two hook-recorded sessions, a gate block, one harness run and one transcript session. */
async function corpus(root, transcripts) {
  for (const sid of ["s1", "s2"]) {
    recordSessionTrace(root, sid, sessionEvents, { now: Date.parse("2026-12-01T00:00:00Z") });
    recordGateBlock(
      root,
      sid,
      { row: "code-without-test-evidence", classes: { code: ["src/a.js"] } },
      { now: Date.parse("2026-12-01T00:01:00Z") },
    );
  }
  // s2 also has a Claude Code transcript: it is authoritative for what it holds, so the hook
  // summary's tool errors and corrections for s2 are not counted twice.
  const dir = join(transcripts, projectSlug(root));
  mkdirSync(dir, { recursive: true });
  const line = (o) => `${JSON.stringify(o)}\n`;
  writeFileSync(
    join(dir, "s2.jsonl"),
    line({
      type: "assistant",
      sessionId: "s2",
      message: {
        content: [
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "git push" } },
          {
            type: "tool_use",
            id: "t2",
            name: "Edit",
            input: { file_path: join(root, "src", "c.js") },
          },
        ],
      },
    }) +
      line({
        type: "user",
        sessionId: "s2",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "t1", is_error: true, content: "rejected" },
            {
              type: "tool_result",
              tool_use_id: "t2",
              is_error: true,
              content: "<tool_use_error>String to replace not found in file.</tool_use_error>",
            },
          ],
        },
      }) +
      line({ type: "user", sessionId: "s2", message: { content: "undo that, you broke it" } }),
  );
  // A harness run whose tool failed and whose first verification failed.
  const tools = [
    ...createHarnessTools(),
    {
      name: "fetch_status",
      description: "Read the build status",
      risk: "read",
      timeoutMs: 1000,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute() {
        throw new Error("Status service unreachable at port 8080");
      },
    },
  ];
  const policy = defaultHarnessPolicy();
  policy.profiles.coder.tools.fetch_status = "allowed";
  const verdicts = [
    { ok: false, command: "npm test", output: "1 failing\nexpected ready" },
    { ok: true, command: "npm test", output: "ok" },
  ];
  const replies = [
    { toolCalls: [{ name: "fetch_status", args: {} }], tokens: 3, costUsd: 0 },
    { finalText: "draft", tokens: 3, costUsd: 0 },
    { finalText: "fixed", tokens: 3, costUsd: 0 },
  ];
  const run = await runHarness({
    root,
    request: { task: "check the build", acceptance: ["passes"], profile: "coder" },
    policy,
    tools,
    verify: async () => verdicts.shift(),
    model: async (x) =>
      x.step === "checkpoint" || x.step === "review"
        ? { finalText: '{"verdict":"continue","next":"fix"}', tokens: 1, costUsd: 0 }
        : replies.shift(),
  });
  assert.equal(run.status, "done", run.reason);
}

test("analyzeTraces clusters failure signals from summaries, harness runs and transcripts", async (t) => {
  const root = tempRoot(t);
  const transcripts = tempRoot(t);
  await corpus(root, transcripts);
  const opts = { transcriptsDir: transcripts, now: Date.parse("2026-12-02T00:00:00Z") };
  const r = await analyzeTraces(root, opts);

  assert.equal(r.sources.sessions, 2, "s1 and s2");
  assert.equal(r.sources.transcripts, 1);
  assert.equal(r.sources.harnessRuns, 1);
  const cluster = (kind, key) => r.clusters.find((c) => c.kind === kind && c.key === key);

  // s1's two failed pushes (hooks) plus s2's one (its transcript); s2's hook copy is not counted.
  const push = cluster("tool-error", "git push");
  assert.equal(push?.count, 3, JSON.stringify(r.clusters));
  assert.equal(push.sessions, 2);
  assert.deepEqual(push.sources, { hooks: 2, transcript: 1 });
  assert.ok(push.examples.length >= 1 && push.examples.length <= 3);

  assert.equal(cluster("tool-error", "edit: string to replace not found in file.")?.count, 1);
  assert.equal(
    cluster("tool-error", "fetch_status: status service unreachable at port n")?.count,
    1,
  );
  // s1's failed npm test (hooks) and the harness run's failed verification.
  assert.equal(cluster("verification-failure", "npm test")?.count, 2);
  // a.js was edited three times in s1 (s2's edits come from its transcript: c.js once).
  assert.equal(cluster("repeated-edit", "src/a.js")?.count, 1);
  assert.equal(cluster("repeated-edit", "src/c.js"), undefined, "one edit is no loop");
  assert.equal(cluster("stop-gate-block", "code-without-test-evidence")?.count, 2);
  assert.equal(cluster("human-correction", "thats wrong")?.count, 1, "s1 only");
  assert.equal(cluster("human-correction", "undo")?.count, 1, "s2's transcript");

  // Deterministic: the same traces give the same clusters, in the same order.
  assert.deepEqual((await analyzeTraces(root, opts)).clusters, r.clusters);
  const counts = r.clusters.map((c) => c.count);
  assert.deepEqual(
    counts,
    [...counts].sort((a, b) => b - a),
  );
});

test("proposals are printed and saved for a person to accept, never applied", async (t) => {
  const root = tempRoot(t);
  const transcripts = tempRoot(t);
  await corpus(root, transcripts);
  writeFileSync(join(root, "AGENTS.md"), "# rules\n");
  const r = await analyzeTraces(root, { transcriptsDir: transcripts, min: 2 });

  const kinds = r.proposals.map((p) => p.cluster);
  assert.ok(kinds.includes("tool-error:git push"), kinds.join(", "));
  assert.ok(kinds.includes("stop-gate-block:code-without-test-evidence"));
  assert.ok(!kinds.some((k) => k.startsWith("repeated-edit:")), "a count of 1 proposes nothing");
  for (const p of r.proposals) {
    assert.match(p.id, /^trc-[a-f0-9]{10}$/);
    assert.ok(["rule", "lesson"].includes(p.type));
    assert.ok(p.accept.startsWith(`${BRAND.cli} remember 'trace-`), p.accept);
  }
  const saved = JSON.parse(readFileSync(proposalsPath(root), "utf8"));
  assert.deepEqual(
    saved.proposals.map((p) => p.id),
    r.proposals.map((p) => p.id),
  );
  assert.match(saved.note, /not applied/i);
  // Nothing was applied: no brain fact, no lesson store, AGENTS.md untouched.
  assert.ok(!existsSync(join(root, ".forge", "brain")));
  assert.ok(!existsSync(join(root, ".forge", "lessons.json")));
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), "# rules\n");
});

test("forge traces analyze prints clusters and proposals; a bad call is a usage error", (t) => {
  const root = tempRoot(t);
  recordSessionTrace(root, "c1", sessionEvents);
  recordSessionTrace(root, "c2", sessionEvents);
  const env = { ...process.env, FORGE_NO_HINT: "1", CLAUDE_CONFIG_DIR: join(root, "none") };
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "traces", ...args], { cwd: root, env, encoding: "utf8" });

  const json = cli("analyze", "--json");
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.sources.sessions, 2);
  assert.ok(report.clusters.some((c) => c.kind === "tool-error" && c.key === "git push"));

  const text = cli("analyze");
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /git push/);
  assert.match(text.stdout, /nothing is applied/i);
  assert.ok(existsSync(sessionTracePath(root)));

  assert.equal(cli("bogus").status, 1);
  assert.equal(cli("analyze", "--min", "zero").status, 1);
});
