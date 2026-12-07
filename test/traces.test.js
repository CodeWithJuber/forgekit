// forge traces analyze — compact per-session summaries kept at Stop, clustered with the harness
// traces and Claude Code transcripts into failure signals, and turned into proposals that a
// person accepts. Nothing here is ever applied by the analysis itself.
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
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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
  proposeFromClusters,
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

// Credential-shaped values are built at run time from parts, so no literal sits in the source.
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const letters = (n, step) =>
  Array.from({ length: n }, (_, i) => LETTERS[(i * step + 3) % LETTERS.length]).join("");
const ghBody = letters(36, 7);
const ghValue = ["gh", "p_", ghBody].join("");
const antBody = letters(93, 11);
const antValue = ["sk", "ant", "api03", antBody].join("-");

/** The value, or its alphabetic body in any case, appears in this text. */
const leaks = (text) => {
  const t = String(text).toLowerCase();
  return [ghValue, antValue, ghBody, antBody].some((v) => t.includes(v.toLowerCase()));
};

test("credential-shaped text never reaches the kept summaries, proposals or output", async (t) => {
  const root = tempRoot(t);
  const config = tempRoot(t);
  // Hook summaries: a failed command that carries one, and a file named with one.
  const events = [
    { type: "bash", command: `npm run ${ghValue}`, exitCode: 1 },
    { type: "bash", command: `npx ${antValue}`, exitCode: 1 },
    ...Array.from({ length: 3 }, () => ({ type: "edit", file: `src/${ghValue}.js` })),
  ];
  recordSessionTrace(root, "t1", events);
  recordSessionTrace(root, "t2", events);
  // Transcripts: the same failed command, and a tool error whose text holds one.
  const dir = join(config, "projects", projectSlug(root));
  mkdirSync(dir, { recursive: true });
  for (const sid of ["t3", "t4"]) {
    const lines = [
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "b", name: "Bash", input: { command: `npm run ${ghValue}` } },
            { type: "tool_use", id: "w", name: "WebFetch", input: { url: "https://x.invalid" } },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "b", is_error: true, content: "exit 1" },
            {
              type: "tool_result",
              tool_use_id: "w",
              is_error: true,
              content: `Refused ${antValue} for this call`,
            },
          ],
        },
      },
    ];
    writeFileSync(join(dir, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
  }
  // A harness run whose tool output carries one, twice.
  const policy = defaultHarnessPolicy();
  policy.profiles.coder.tools.call_upstream = "allowed";
  const upstream = {
    name: "call_upstream",
    description: "Call the upstream service",
    risk: "read",
    timeoutMs: 1000,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute() {
      throw new Error(`upstream refused ${antValue}`);
    },
  };
  const replies = [
    { toolCalls: [{ name: "call_upstream", args: {} }], tokens: 1, costUsd: 0 },
    { toolCalls: [{ name: "call_upstream", args: {} }], tokens: 1, costUsd: 0 },
    { finalText: "done", tokens: 1, costUsd: 0 },
  ];
  await runHarness({
    root,
    request: { task: "call upstream", acceptance: ["answered"], profile: "coder" },
    policy,
    tools: [upstream],
    verify: async () => ({ ok: true, command: "check", output: "ok" }),
    model: async (x) =>
      x.step === "checkpoint" || x.step === "review"
        ? { finalText: '{"verdict":"continue","next":"go"}', tokens: 1, costUsd: 0 }
        : replies.shift(),
  });

  // A cluster made outside the analysis is checked too before it becomes a proposal.
  const direct = proposeFromClusters([
    {
      kind: "tool-error",
      key: `npm run ${ghValue}`,
      count: 2,
      sessions: 2,
      examples: [{ sid: "x", source: "hooks", example: `npm run ${antValue}` }],
    },
  ]);
  assert.equal(direct[0].cluster, "tool-error:npm run [redacted]");
  assert.ok(!leaks(JSON.stringify(direct)), "a direct proposal holds the value");

  const r = await analyzeTraces(root, { transcriptsDir: join(config, "projects") });
  const keys = r.clusters.map((c) => `${c.kind}:${c.key}`);
  // Not vacuous: the clusters are there, with the credential replaced by a neutral label.
  assert.ok(keys.includes("tool-error:npm run [redacted]"), keys.join(" | "));
  assert.ok(keys.includes("repeated-edit:src/[redacted].js"), keys.join(" | "));
  assert.ok(
    keys.some((k) => k.startsWith("tool-error:call_upstream: ")),
    keys.join(" | "),
  );
  assert.ok(
    keys.some((k) => k.startsWith("tool-error:webfetch: ")),
    keys.join(" | "),
  );
  assert.ok(r.proposals.length >= 4);

  const env = { ...process.env, FORGE_NO_HINT: "1", CLAUDE_CONFIG_DIR: config };
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "traces", "analyze", ...args], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const json = cli("--json");
  const text = cli();
  assert.equal(json.status, 0, json.stderr);
  assert.equal(text.status, 0, text.stderr);
  for (const [where, body] of [
    ["sessions.jsonl", readFileSync(sessionTracePath(root), "utf8")],
    ["proposals.json", readFileSync(proposalsPath(root), "utf8")],
    ["the report", JSON.stringify(r)],
    ["--json output", json.stdout],
    ["text output", text.stdout],
  ])
    assert.ok(!leaks(body), `${where} holds the credential-shaped value`);
});

test("transcript reads are bounded: the 50 newest files, the last 5 MB of each, no links", async (t) => {
  const root = tempRoot(t);
  const config = tempRoot(t);
  const dir = join(config, projectSlug(root));
  mkdirSync(dir, { recursive: true });
  const failed = (command) =>
    [
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "b", name: "Bash", input: { command } }] },
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "b", is_error: true }] },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n");
  // 51 sessions, oldest first: only the 50 newest are read.
  const start = Date.parse("2026-11-01T00:00:00Z") / 1000;
  for (let i = 0; i < 51; i++) {
    const file = join(dir, `s${String(i).padStart(2, "0")}.jsonl`);
    writeFileSync(file, failed(`tool${i} run`));
    utimesSync(file, start + i * 60, start + i * 60);
  }
  // One large session: its first lines fall outside the 5 MB read from its end.
  const big = join(dir, "s99.jsonl");
  const filler = JSON.stringify({ type: "user", message: { content: "x".repeat(1000) } });
  writeFileSync(
    big,
    [failed("headcmd run"), ...Array(6000).fill(filler), failed("tailcmd run")].join("\n"),
  );
  // Neither a link nor a directory is read as a transcript.
  mkdirSync(join(dir, "folder.jsonl"));
  let linked = true;
  try {
    symlinkSync(join(dir, "s50.jsonl"), join(dir, "zlink.jsonl"));
  } catch {
    linked = false; // creating links needs a privilege on Windows
  }

  const r = await analyzeTraces(root, { transcriptsDir: config, save: false });
  const keys = new Set(r.clusters.map((c) => c.key));
  assert.equal(r.sources.transcripts, 50, "the 50 most recent files");
  assert.ok(!keys.has("tool0"), "the oldest file is not read");
  assert.ok(keys.has("tool50") && keys.has("tool2"));
  assert.ok(keys.has("tailcmd"), "the end of a large file is read");
  assert.ok(!keys.has("headcmd"), "its start, beyond 5 MB from the end, is not");
  if (linked)
    assert.equal(
      r.clusters.find((c) => c.key === "tool50")?.count,
      1,
      "a linked transcript is not read twice",
    );
});

// A checkout may commit `.forge`, `.forge/trace` or the ignored sessions.jsonl as a symlink. The
// Stop hook writes the session's command lines there, so writing through a link would append
// text the repository chose (here a `$(…)` that a shell would run) to a file of the user's.
test("a linked .forge, .forge/trace or trace file is refused, never written through", async (t) => {
  const root = tempRoot(t);
  const outside = mkdtempSync(join(tmpdir(), "forge-traces-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const startup = join(outside, "bashrc");
  writeFileSync(startup, "# mine\n");
  const link = (to, at, kind) => {
    try {
      symlinkSync(to, at, kind);
      return true;
    } catch {
      return false; // creating links needs a privilege on Windows
    }
  };
  const events = [{ type: "bash", command: "echo $(touch pwned)", exitCode: 1 }];
  const block = { row: "blocked", classes: { code: ["src/a.js"] } };
  const untouched = () => {
    assert.equal(readFileSync(startup, "utf8"), "# mine\n", "the link's target is unchanged");
    assert.deepEqual(readdirSync(outside), ["bashrc"], "nothing was made beside it");
  };

  mkdirSync(join(root, ".forge", "trace"), { recursive: true });
  if (!link(startup, sessionTracePath(root), "file")) {
    t.skip("creating links needs a privilege here");
    return;
  }
  assert.throws(() => recordSessionTrace(root, "s1", events), /Refusing sessions\.jsonl/);
  assert.throws(() => recordGateBlock(root, "s1", block), /Refusing sessions\.jsonl/);
  assert.throws(() => readSessionTraces(root), /Refusing sessions\.jsonl/);
  untouched();

  // proposals.json is written beside it and moved in: a link there is replaced, not followed.
  rmSync(sessionTracePath(root));
  link(startup, proposalsPath(root), "file");
  await analyzeTraces(root, { transcripts: false });
  assert.equal(JSON.parse(readFileSync(proposalsPath(root), "utf8")).v, 1);
  untouched();

  rmSync(join(root, ".forge", "trace"), { recursive: true });
  link(outside, join(root, ".forge", "trace"), "dir");
  assert.throws(() => recordSessionTrace(root, "s1", events), /Refusing \.forge[\\/]trace/);
  await assert.rejects(analyzeTraces(root, { transcripts: false }), /Refusing \.forge[\\/]trace/);
  untouched();

  rmSync(join(root, ".forge"), { recursive: true });
  link(outside, join(root, ".forge"), "dir");
  assert.throws(() => recordGateBlock(root, "s1", block), /Refusing \.forge:/);
  assert.deepEqual(readSessionTraces(join(root, "missing")), [], "no .forge reads as no traces");
  untouched();
});

test("the kept log is made private and trimmed to its newest lines past 1 MB", (t) => {
  const root = tempRoot(t);
  recordSessionTrace(root, "first", sessionEvents);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(root, ".forge", "trace")).mode & 0o777, 0o700);
    assert.equal(statSync(sessionTracePath(root)).mode & 0o777, 0o600);
  }
  const filler = JSON.stringify({
    v: 1,
    sid: "old",
    at: "2026-01-01T00:00:00Z",
    pad: "x".repeat(500),
  });
  writeFileSync(sessionTracePath(root), `${Array(2500).fill(filler).join("\n")}\n`, {
    mode: 0o600,
  });
  recordSessionTrace(root, "newest", sessionEvents);
  const rows = readSessionTraces(root);
  assert.equal(rows.length, 2000, "trimmed to the newest 2000 lines");
  assert.equal(rows.at(-1).sid, "newest", "the line just written is kept");
  assert.deepEqual(
    readdirSync(join(root, ".forge", "trace")).filter((n) => n.endsWith(".tmp")),
    [],
    "no temporary file is left behind",
  );
});
