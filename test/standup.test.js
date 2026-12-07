// forge standup: Claude Code, Codex and Mistral Vibe sessions on one board, from fixture
// session files. Statuses are inferred from the last entries and their age.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "../src/dash.js";
import { board, claudeState, codexState, history, parseSince } from "../src/standup.js";
import { dashSession } from "./_dash_session.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
// The fixture is dated from the real clock: the CLI test runs `standup` in a child process that
// reads Date.now(), so a pinned date fell outside its `--since 7d` window once it was a week old.
// Every other assertion here is relative to NOW, so the tests stay deterministic.
const NOW = Date.now();
const MIN = 60000;
const iso = (agoMin) => new Date(NOW - agoMin * MIN).toISOString();
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

const prompt = (text, ago) => ({
  type: "user",
  cwd: "/work/shop",
  timestamp: iso(ago),
  message: { role: "user", content: text },
});
const toolCall = (name, ago) => ({
  type: "assistant",
  timestamp: iso(ago),
  message: {
    role: "assistant",
    stop_reason: "tool_use",
    content: [{ type: "tool_use", name, input: {} }],
  },
});
const toolResult = (ago, isError = false) => ({
  type: "user",
  timestamp: iso(ago),
  message: {
    role: "user",
    content: [
      { type: "tool_result", is_error: isError, content: isError ? "command failed" : "ok" },
    ],
  },
});
const reply = (ago, extra = {}) => ({
  type: "assistant",
  timestamp: iso(ago),
  message: {
    role: "assistant",
    stop_reason: "end_turn",
    content: [{ type: "text", text: "Done." }],
  },
  ...extra,
});

function home() {
  const h = mkdtempSync(join(tmpdir(), "forge-standup-"));
  const proj = join(h, ".claude", "projects", "-work-shop");
  mkdirSync(join(proj, "s-main", "subagents"), { recursive: true });
  const write = (rel, text, agoMin) => {
    const f = join(h, rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
    const t = (NOW - agoMin * MIN) / 1000;
    utimesSync(f, t, t);
  };
  const p = ".claude/projects/-work-shop";
  write(`${p}/s-main.jsonl`, jsonl([prompt("Add a checkout page", 30), toolCall("Bash", 1)]), 1);
  write(`${p}/s-perm.jsonl`, jsonl([prompt("Deploy the preview", 40), toolCall("Bash", 12)]), 12);
  write(`${p}/s-done.jsonl`, jsonl([prompt("Explain the cart", 50), reply(20)]), 20);
  write(
    `${p}/s-error.jsonl`,
    jsonl([
      prompt("Refactor auth", 60),
      reply(15, {
        isApiErrorMessage: true,
        message: { role: "assistant", content: [{ type: "text", text: "Overloaded" }] },
      }),
    ]),
    15,
  );
  write(`${p}/s-old.jsonl`, jsonl([prompt("Old idea", 2100), reply(2000)]), 2000);
  write(`${p}/s-main/subagents/agent-a1.jsonl`, jsonl([toolCall("Grep", 2)]), 2);
  write(
    `${p}/s-main/subagents/agent-a1.meta.json`,
    JSON.stringify({ agentType: "Explore", description: "Find the cart code" }),
    2,
  );
  write(`${p}/s-main/subagents/agent-a2.jsonl`, jsonl([toolResult(25)]), 25);
  write(
    `${p}/s-main/subagents/agent-a2.meta.json`,
    JSON.stringify({ agentType: "verifier", description: "Review", finished: true }),
    25,
  );
  write(
    ".codex/sessions/2026/11/29/rollout-1.jsonl",
    jsonl([
      { timestamp: iso(30), type: "session_meta", payload: { id: "cx-1", cwd: "/work/api" } },
      {
        timestamp: iso(29),
        type: "event_msg",
        payload: { type: "user_message", message: "Fix the flaky test" },
      },
      { timestamp: iso(5), type: "event_msg", payload: { type: "exec_approval_request" } },
    ]),
    5,
  );
  write(
    ".codex/sessions/2026/11/29/rollout-2.jsonl",
    jsonl([
      { timestamp: iso(8), type: "session_meta", payload: { id: "cx-2", cwd: "/work/api" } },
      { timestamp: iso(1), type: "response_item", payload: { type: "function_call" } },
    ]),
    1,
  );
  write(".vibe/logs/session/v-1/meta.json", JSON.stringify({ title: "Write the README" }), 3);
  return h;
}

test("the board: each agent, each status, most urgent first, with reasons", () => {
  const b = board({ now: NOW, home: home(), env: {} });
  const by = Object.fromEntries(b.sessions.map((s) => [s.id, s]));
  assert.deepEqual(
    [by["s-main"].status, by["s-perm"].status, by["s-done"].status, by["s-error"].status],
    ["working", "waiting", "waiting", "blocked"],
  );
  assert.match(by["s-perm"].reason, /Bash has waited 12 min: likely a permission prompt/);
  assert.match(by["s-error"].reason, /API error: Overloaded/);
  assert.equal(by["s-main"].title, "Add a checkout page");
  assert.equal(by["s-main"].project, "/work/shop");
  assert.equal(by["cx-1"].status, "waiting");
  assert.match(by["cx-1"].reason, /approval/);
  assert.equal(by["cx-1"].title, "Fix the flaky test");
  assert.equal(by["cx-2"].status, "working");
  assert.equal(by["v-1"].title, "Write the README");
  assert.equal(by["s-old"], undefined, "older than 24 h is left off the board");
  assert.equal(b.sessions[0].status, "blocked", "blocked and waiting come first");
  assert.deepEqual(b.summary, { needsYou: 4, working: 2, stalled: 0, idle: 1 });
  // Sub-agents: one running a tool, one whose metadata says it finished.
  assert.deepEqual(
    by["s-main"].subagents.map((a) => [a.type, a.title, a.status]),
    [
      ["Explore", "Find the cart code", "working"],
      ["verifier", "Review", "done"],
    ],
  );
  assert.equal(b.inferred, true);
});

test("states: a failed tool, a stall, an idle turn; Codex errors; filters and history", () => {
  assert.equal(claudeState([toolResult(5, true)], NOW, NOW).status, "blocked");
  assert.equal(claudeState([toolResult(30)], NOW, NOW).status, "stalled");
  assert.equal(claudeState([reply(60 * 7)], NOW, NOW).status, "idle");
  assert.equal(
    claudeState([reply(3)], NOW, NOW, true).status,
    "done",
    "a sub-agent's ended turn is done",
  );
  assert.equal(
    codexState(
      [
        {
          timestamp: iso(2),
          type: "event_msg",
          payload: { type: "error", message: "rate limited" },
        },
      ],
      NOW,
      NOW,
    ).status,
    "blocked",
  );
  assert.equal(
    codexState(
      [{ timestamp: iso(3), type: "event_msg", payload: { type: "task_complete" } }],
      NOW,
      NOW,
    ).status,
    "waiting",
  );

  const h = home();
  assert.deepEqual(
    board({ now: NOW, home: h, env: {}, agents: ["codex"] }).sessions.map((s) => s.agent),
    ["codex", "codex"],
  );
  assert.equal(board({ now: NOW, home: h, env: {}, sinceMs: 10 * MIN }).sessions.length, 4);
  const past = history({ now: NOW, home: h, env: {}, days: 1 });
  assert.equal(past.find((s) => s.id === "s-main")?.durationMin, 29);
  assert.equal(parseSince("90m"), 90 * MIN);
  assert.throws(() => parseSince("soon"), /m, h or d/);
  const empty = board({ now: NOW, home: mkdtempSync(join(tmpdir(), "forge-standup-")), env: {} });
  assert.deepEqual(
    [empty.sessions, empty.sources],
    [[], { claude: false, codex: false, vibe: false }],
  );
});

test("forge standup through the CLI, and the dashboard's Standup route", async () => {
  const h = home();
  const env = {
    ...process.env,
    HOME: h,
    CLAUDE_CONFIG_DIR: join(h, ".claude"),
    CODEX_HOME: join(h, ".codex"),
    VIBE_HOME: join(h, ".vibe"),
  };
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "standup", ...args], { encoding: "utf8", env });
  const j = cli("--json", "--since", "7d");
  assert.equal(j.status, 0, j.stderr);
  assert.ok(JSON.parse(j.stdout).sessions.length >= 7);
  assert.match(cli("--since", "7d").stdout, /needs you|blocked/);
  assert.equal(cli("history", "--days", "2").status, 0);
  for (const [args, want] of [
    [["--agent", "copilot"], /--agent is one of claude, codex, vibe/],
    [["--since", "soon"], /m, h or d/],
    [["history", "--days", "0"], /whole number from 1 to 365/],
    [["standup-now"], /unknown subcommand standup-now/],
  ]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, want);
  }

  const root = mkdtempSync(join(tmpdir(), "forge-standup-dash-"));
  const server = serve(root, { port: 0 });
  await new Promise((done) => server.on("listening", done));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  try {
    const base = `http://127.0.0.1:${addr.port}`;
    const { cookie } = await dashSession(server, base); // the data routes need a session
    const res = await fetch(`${base}/api/standup`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.sessions) && body.inferred === true);
    const page = await (await fetch(`http://127.0.0.1:${addr.port}/`)).text();
    assert.match(page, /id="view-standup"/);
  } finally {
    server.close();
  }
});
