// forge quota: the usage meter (Claude status-line snapshots, limit hits in transcripts, Codex
// rollouts, Fable's estimated share), the plan (cheapest capable model that finishes before the
// limit, wrap-up, use-it-or-lose-it, claims, Fable rules), the hook note, and the autopilot.
// Fixtures follow the documented formats; nothing reaches a network.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bandOf, noteFor } from "../global/guards/quota-watch.mjs";
import {
  claudeLimitHits,
  codexWindows,
  fableShare,
  noteSnapshot,
  project,
  quotaStatus,
  readSnapshots,
  saveClaudeSnapshot,
  windowLabel,
} from "../src/quota.js";
import { commandFor, modelId, nextRun, promptFor, runTask } from "../src/quota_autopilot.js";
import {
  addTask,
  approvals,
  approve,
  claim,
  importTasks,
  learnedCost,
  liveClaims,
  planQuota,
  readQueue,
  updateTask,
} from "../src/quota_plan.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
const GUARD = join(here, "..", "global", "guards", "quota-watch.sh");
const NOW = Date.parse("2026-11-29T18:00:00Z");
const MIN = 60000;
const tmp = (p) => mkdtempSync(join(tmpdir(), `forge-quota-${p}-`));
// Approvals are kept in the user's state folder; these tests use a throwaway one.
process.env.FORGE_HOME = tmp("home");
const sl = (five, seven, at = NOW) => ({
  model: { id: "claude-opus-5-5" },
  rate_limits: {
    five_hour: { used_percentage: five, resets_at: Math.floor((at + 90 * MIN) / 1000) },
    seven_day: { used_percentage: seven, resets_at: Math.floor((at + 3 * 24 * 60 * MIN) / 1000) },
  },
});

test("status-line snapshots: saved on change, skipped when the same within ten minutes", () => {
  const dir = tmp("snap");
  assert.equal(saveClaudeSnapshot({ model: {} }, { dir, now: NOW }), false, "no rate_limits");
  assert.equal(saveClaudeSnapshot(sl(40, 20), { dir, now: NOW }), true);
  assert.equal(saveClaudeSnapshot(sl(40, 20), { dir, now: NOW + MIN }), false, "same value");
  assert.equal(
    saveClaudeSnapshot(sl(40, 20), { dir, now: NOW + 11 * MIN }),
    true,
    "ten minutes on",
  );
  assert.equal(saveClaudeSnapshot(sl(46, 21), { dir, now: NOW + 12 * MIN }), true, "changed");
  const snaps = readSnapshots(dir);
  assert.deepEqual(
    snaps.filter((s) => s.window === "5h").map((s) => s.used),
    [40, 40, 46],
  );
  assert.equal(snaps[0].source, "status line");
});

test("projection: a burn rate, when 100% comes, and a reset that already passed", () => {
  const w = {
    agent: "claude",
    window: "5h",
    minutes: 300,
    used: 60,
    resetsAt: NOW + 60 * MIN,
    at: NOW,
    source: "status line",
    exact: true,
  };
  const fast = project(w, 60, NOW);
  assert.equal(fast.verdict, "runs out before reset");
  assert.equal(fast.hitsAt, NOW + 40 * MIN);
  const slow = project(w, 5, NOW);
  assert.equal(slow.verdict, "headroom left at reset");
  assert.equal(slow.atReset, 65);
  const passed = project({ ...w, resetsAt: NOW - MIN }, null, NOW);
  assert.equal(passed.used, 0);
  assert.equal(passed.wasReset, true);
  assert.equal(windowLabel(300), "5h");
  assert.equal(windowLabel(10080), "7d");
});

/** A Claude config dir with one transcript: a 429 line, and assistant lines by model. */
function claudeDir({ hit = true, fable = 2, sonnet = 1 } = {}) {
  const dir = join(tmp("claude"), "projects");
  mkdirSync(join(dir, "proj"), { recursive: true });
  const lines = [];
  const at = new Date(NOW - 30 * MIN).toISOString();
  // Key names built at run time, so the fixture reads as data to the secret scanner.
  const usage = Object.fromEntries(
    [
      ["input", 1000],
      ["output", 1000],
      ["cache_creation_input", 0],
    ].map(([k, v]) => [`${k}_tokens`, v]),
  );
  for (let i = 0; i < fable; i++)
    lines.push({
      type: "assistant",
      timestamp: at,
      message: { id: `f${i}`, model: "claude-fable-5-2", usage },
    });
  for (let i = 0; i < sonnet; i++)
    lines.push({
      type: "assistant",
      timestamp: at,
      message: { id: `s${i}`, model: "claude-sonnet-5-5", usage },
    });
  // Streaming writes the same message more than once: counted once.
  if (fable)
    lines.push({
      type: "assistant",
      timestamp: at,
      message: { id: "f0", model: "claude-fable-5-2", usage },
    });
  if (hit)
    lines.push({
      type: "system",
      subtype: "api_error",
      timestamp: at,
      error: {
        status: 429,
        rateLimits: { rateLimitType: "five_hour", resetsAt: Math.floor((NOW + 50 * MIN) / 1000) },
      },
    });
  writeFileSync(
    join(dir, "proj", "s.jsonl"),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
  return dir;
}

test("a 429 in a transcript marks the window full until it resets; Fable's share is price-weighted", () => {
  const projectsDir = claudeDir();
  const hits = claudeLimitHits({ projectsDir, now: NOW });
  assert.deepEqual(
    hits.map((h) => [h.window, h.resetsAt]),
    [["5h", NOW + 50 * MIN]],
  );
  const f = fableShare({ projectsDir, now: NOW });
  // Two Fable messages at $8/$40 against one Sonnet at $2/$10, per the tier table: 32 / (32 + 4)
  assert.ok(Math.abs(f.share - 96 / 108) < 0.001, `share ${f.share}`);
});

test("Codex windows come from the newest rollout's token_count.rate_limits", () => {
  const sessions = join(tmp("codex"), "sessions", "2026", "11", "29");
  mkdirSync(sessions, { recursive: true });
  const ev = {
    timestamp: new Date(NOW - 5 * MIN).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: null,
      rate_limits: {
        primary: {
          used_percent: 72.5,
          window_minutes: 300,
          resets_at: Math.floor((NOW + 100 * MIN) / 1000),
        },
        secondary: {
          used_percent: 30,
          window_minutes: 10080,
          resets_at: Math.floor((NOW + 4000 * MIN) / 1000),
        },
        plan_type: "plus",
      },
    },
  };
  writeFileSync(
    join(sessions, "rollout-2026-11-29T17-00-00-abc.jsonl"),
    `{"type":"session_meta"}\n${JSON.stringify(ev)}\n`,
  );
  const r = codexWindows({ sessionsDir: join(sessions, "..", "..", ".."), now: NOW });
  assert.equal(r.plan, "plus");
  assert.deepEqual(
    r.windows.map((w) => [w.window, w.used, w.resetsAt]),
    [
      ["5h", 72.5, NOW + 100 * MIN],
      ["7d", 30, NOW + 4000 * MIN],
    ],
  );
});

test("status joins every source and says what is missing", () => {
  const dir = tmp("status");
  saveClaudeSnapshot(sl(50, 30, NOW - 40 * MIN), { dir, now: NOW - 40 * MIN });
  saveClaudeSnapshot(sl(70, 32, NOW - 40 * MIN), { dir, now: NOW - 10 * MIN });
  noteSnapshot("gemini", "day", 40, { dir, now: NOW, resetsAt: NOW + 300 * MIN });
  const st = quotaStatus({
    now: NOW,
    dir,
    projectsDir: claudeDir({ hit: false }),
    codexDir: join(tmp("none"), "x"),
  });
  const five = st.windows.find((w) => w.agent === "claude" && w.window === "5h");
  assert.equal(five.used, 70);
  assert.equal(Math.round(five.rate), 40, "20 points in 30 minutes");
  const fable = st.windows.find((w) => w.window === "7d fable");
  assert.equal(fable.exact, false);
  assert.equal(fable.cap, 50);
  assert.equal(st.windows.find((w) => w.agent === "gemini")?.source, "reported");
  assert.ok(st.notes.some((n) => /Codex: no rollout/.test(n)));
  assert.ok(st.notes.some((n) => /Kimi: .*forge quota note kimi/.test(n)));
  assert.throws(
    () => noteSnapshot("gemini", "day", 400, { dir, resetsAt: Date.now() + MIN }),
    /percentage/,
  );
  assert.throws(
    () => noteSnapshot("gemini", "day", 40, { dir }),
    /--resets/,
    "a noted value needs its reset",
  );
  assert.throws(() => noteSnapshot("Bad Agent", "day", 4, { dir }), /lower-case/);
});

// ── The plan ────────────────────────────────────────────────────────────────

const win = (agent, window, used, resetsIn = 120) => ({
  agent,
  window,
  used,
  resetsAt: NOW + resetsIn * MIN,
  at: NOW,
  source: "test",
  exact: true,
});
const task = (id, over = {}) => ({
  id,
  title: `task ${id}`,
  value: 3,
  size: "M",
  hard: false,
  approved: true,
  done: false,
  added: "",
  ...over,
});

test("plan: the lightest capable model that fits; hard work gets a strong model", () => {
  const p = planQuota({
    windows: [win("claude", "5h", 20), win("claude", "7d", 10, 5000)],
    tasks: [task("a", { size: "S" }), task("b"), task("c", { hard: true })],
    now: NOW,
  });
  const by = Object.fromEntries(p.assigned.map((a) => [a.task.id, a.model]));
  assert.deepEqual(by, { a: "haiku", b: "sonnet", c: "opus" });
  assert.equal(p.next?.when, "now");
});

test("plan: past 85% nothing new starts; it waits for the reset or goes to an agent with room", () => {
  const full = [win("claude", "5h", 87, 75), win("claude", "7d", 40, 5000)];
  const p = planQuota({ windows: full, tasks: [task("a", { size: "S" })], now: NOW });
  assert.equal(
    p.assigned[0].when,
    `after ${new Date(NOW + 75 * MIN).toISOString().slice(11, 16)} UTC`,
  );
  assert.equal(p.next, null);
  assert.match(p.advice[0], /finish the task in hand and checkpoint/);
  const withCodex = planQuota({
    windows: [...full, win("codex", "5h", 10), win("codex", "7d", 5, 5000)],
    tasks: [task("a", { size: "S" })],
    now: NOW,
  });
  assert.equal(withCodex.next?.agent, "codex");
});

test("plan: room a reset would throw away is called out; claims by others are left alone", () => {
  const p = planQuota({
    windows: [win("claude", "5h", 30, 40)],
    tasks: [task("a"), task("b")],
    claims: new Map([["b", { by: "session-2", until: new Date(NOW + 60 * MIN).toISOString() }]]),
    now: NOW,
    me: "session-1",
  });
  assert.match(p.advice.join(" "), /resets .* with 70% unused: give it small tasks now/);
  assert.deepEqual(
    p.assigned.map((a) => a.task.id),
    ["a"],
  );
  assert.match(p.skipped[0].why, /claimed by session-2/);
});

test("plan: Fable only for hard, valuable tasks, and within its share of the weekly limit", () => {
  const ws = [win("claude", "5h", 10), win("claude", "7d", 10, 5000)];
  const fableOnly = { claude: [{ model: "fable", capability: 4, weight: 4, fable: true }] };
  const hardTask = task("h", { hard: true, value: 5 });
  assert.equal(
    planQuota({ windows: ws, tasks: [hardTask], now: NOW, agents: fableOnly }).next?.model,
    "fable",
  );
  assert.equal(
    planQuota({
      windows: ws,
      tasks: [task("e", { hard: true, value: 3 })],
      now: NOW,
      agents: fableOnly,
    }).next,
    null,
  );
  const capped = [...ws, { ...win("claude", "7d fable", 49.9, 5000), cap: 50 }];
  const p = planQuota({ windows: capped, tasks: [hardTask], now: NOW, agents: fableOnly });
  assert.equal(p.next, null);
  assert.match(p.skipped[0].why, /Fable's weekly share is used up/);
});

test("plan: higher-value work goes first, and later tasks only take the room that is left", () => {
  const p = planQuota({
    windows: [win("claude", "5h", 40)],
    tasks: [task("low", { size: "L", value: 1 }), task("high", { size: "L", value: 5 })],
    now: NOW,
    agents: { claude: [{ model: "sonnet", capability: 3, weight: 1 }] },
  });
  assert.deepEqual(
    p.assigned.map((a) => a.task.id),
    ["high"],
  );
  assert.match(p.skipped[0].why, /no room left on claude after higher-value tasks/);
});

test("queue, claims and learned costs", () => {
  const root = tmp("queue");
  const a = addTask(root, "  Fix  login  ", { value: 5, size: "s", approved: true });
  assert.deepEqual([a.id, a.title, a.size], ["q001", "Fix login", "S"]);
  addTask(root, "second");
  const ok = approvals(root);
  assert.equal(ok(readQueue(root)[0]), true, "approved when asked");
  assert.equal(ok(readQueue(root)[1]), false, "not approved unless asked");
  assert.throws(() => addTask(root, "x", { value: 9 }), /1 to 5/);
  assert.throws(() => addTask(root, ""), /needs a title/);
  approve(root, readQueue(root)[1]);
  assert.equal(approvals(root)(readQueue(root)[1]), true);
  updateTask(root, "q002", { title: "second, reworded" });
  assert.equal(approvals(root)(readQueue(root)[1]), false, "changing the task voids its approval");
  const added = importTasks(root, [
    { id: "T001", text: "write the endpoint", done: false },
    { id: "T002", text: "already done", done: true },
  ]);
  assert.deepEqual(
    added.map((t) => t.title),
    ["T001 write the endpoint"],
  );
  assert.equal(
    importTasks(root, [{ id: "T001", text: "write the endpoint", done: false }]).length,
    0,
  );
  claim(root, "q001", "s1", "claimed", { now: NOW });
  assert.equal(liveClaims(root, NOW + 60 * MIN).get("q001")?.by, "s1");
  assert.equal(liveClaims(root, NOW + 4 * 60 * MIN).size, 0, "the lease expires");
  for (const d of [4, 6, 9])
    claim(root, "q001", "s1", "done", { now: NOW, usage: { claude: { "5h": d } } });
  assert.equal(learnedCost(root, "claude", "5h", "S"), 6);
  assert.equal(learnedCost(root, "claude", "5h", "M"), null);
});

// ── The hook note ───────────────────────────────────────────────────────────

test("quota-watch: facts and the plan's rule by band; silent below 70% and after a reset", () => {
  assert.equal(bandOf(69), 0);
  assert.equal(bandOf(86), 85);
  const n = noteFor(
    [
      { window: "5h", used: 87, resetsAt: NOW + 75 * MIN },
      { window: "7d", used: 41, resetsAt: NOW + 5000 * MIN },
    ],
    NOW,
  );
  assert.match(
    n,
    /^forge quota: Claude 5-hour window 87% \(resets 19:15 UTC, in 1h 15m\); weekly window 41%/,
  );
  assert.match(n, /finishes the task in hand, commits, and checkpoints/);
  assert.match(
    noteFor([{ window: "5h", used: 96, resetsAt: NOW + MIN }], NOW),
    /stops starting work/,
  );
  assert.equal(noteFor([{ window: "5h", used: 60, resetsAt: NOW + MIN }], NOW), "");
  assert.equal(noteFor([{ window: "5h", used: 99, resetsAt: NOW - MIN }], NOW), "");
});

test("quota-watch guard: a note once per band per session, nothing below 70%", () => {
  const home = tmp("watch");
  const save = (five) =>
    saveClaudeSnapshot(sl(five, 20, Date.now()), { dir: join(home, "usage"), now: Date.now() });
  const run = (sid) =>
    spawnSync("bash", [GUARD], {
      input: JSON.stringify({ session_id: sid, hook_event_name: "UserPromptSubmit" }),
      encoding: "utf8",
      env: { ...process.env, FORGE_HOME: home },
    }).stdout;
  save(50);
  assert.equal(run("s1"), "");
  save(88);
  const first = JSON.parse(run("s1"));
  assert.equal(first.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(first.hookSpecificOutput.additionalContext, /5-hour window 88%/);
  assert.equal(run("s1"), "", "same band, same session: said once");
  assert.notEqual(run("s2"), "", "another session hears it too");
});

// ── The autopilot ───────────────────────────────────────────────────────────

test("autopilot commands: model ids, a configured template, and the prompt's rules", () => {
  assert.equal(modelId("claude", "fable"), "claude-fable-5-2");
  assert.deepEqual(commandFor("codex", "default", "do it"), [
    "codex",
    "exec",
    "--sandbox",
    "workspace-write",
    "do it",
  ]);
  assert.deepEqual(commandFor("claude", "sonnet", "p").slice(0, 5), [
    "claude",
    "-p",
    "p",
    "--model",
    "claude-sonnet-5-5",
  ]);
  assert.deepEqual(commandFor("kimi", "default", "p", ["kimi", "--print", "{prompt}"]), [
    "kimi",
    "--print",
    "p",
  ]);
  assert.equal(
    commandFor("kimi", "default", "p"),
    null,
    "no default for an agent without a known CLI",
  );
  const prompt = promptFor(task("q9", { title: "Fix it", notes: "see #12" }), "autopilot/q9");
  assert.match(prompt, /Do not push, merge, deploy/);
  assert.match(prompt, /forge handoff/);
  assert.match(prompt, /see #12/);
});

/** A git repo with one commit. */
function gitRepo() {
  const root = tmp("auto");
  const git = (...a) =>
    execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...a,
      ],
      { encoding: "utf8" },
    );
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "base");
  return { root, git };
}

test("autopilot: only approved tasks; it runs in its own worktree, commits there, and never pushes", async () => {
  const { root, git } = gitRepo();
  addTask(root, "not approved", { value: 5, size: "S" });
  addTask(root, "write NOTES.md", { value: 4, size: "S", approved: true });
  const status = { windows: [win("claude", "5h", 20), win("claude", "7d", 10, 5000)] };
  // A stand-in agent: writes a file and commits it, as a real agent would in the worktree.
  const agent = join(root, "..", `agent-${Date.now()}.mjs`);
  writeFileSync(
    agent,
    `import {writeFileSync} from "node:fs"; import {execFileSync} from "node:child_process";
writeFileSync("NOTES.md", process.argv[2].slice(0, 40));
execFileSync("git", ["-c","user.name=a","-c","user.email=a@example.invalid","-c","commit.gpgsign=false","add","NOTES.md"]);
execFileSync("git", ["-c","user.name=a","-c","user.email=a@example.invalid","-c","commit.gpgsign=false","commit","-qm","notes"]);
console.log("DONE");`,
  );
  const run = nextRun(root, {
    now: NOW,
    status,
    has: () => true,
    templates: { claude: [process.execPath, agent, "{prompt}"] },
  });
  assert.equal(run.task?.id, "q002", "the unapproved task is never picked");
  assert.equal(run.branch, "autopilot/q002");
  const usage = () => status;
  const r = await runTask(root, run, { usage });
  assert.equal(r.finished, true);
  assert.equal(r.commits, 1);
  assert.equal(readFileSync(join(r.dir, "NOTES.md"), "utf8").startsWith("Task q002"), true);
  assert.equal(existsSync(join(root, "NOTES.md")), false, "the main checkout is untouched");
  assert.equal(git("remote").trim(), "", "nothing to push to, and nothing was pushed");
  assert.equal(readQueue(root).find((t) => t.id === "q002")?.status, "review");
  assert.equal(liveClaims(root).size, 0, "the claim ends with the run");
  const none = nextRun(root, {
    now: NOW,
    status: { windows: [win("claude", "5h", 99)] },
    has: () => true,
  });
  assert.equal(none.task, null);
  assert.match(none.none ?? "", /no approved task fits/);
});

test("cli: queue, plan, next and a dry-run autopilot", () => {
  const { root } = gitRepo();
  const home = tmp("clihome");
  saveClaudeSnapshot(sl(20, 10, Date.now()), { dir: join(home, "usage"), now: Date.now() });
  const env = {
    ...process.env,
    FORGE_HOME: home,
    CODEX_HOME: join(home, "nocodex"),
    CLAUDE_CONFIG_DIR: join(home, "noclaude"),
    NO_COLOR: "1",
  };
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "quota", ...a], { cwd: root, encoding: "utf8", env });
  assert.equal(
    run("queue", "add", "Fix the login loop", "--value", "5", "--size", "S", "--approve").status,
    0,
  );
  assert.equal(run("queue", "add", "Bad", "--size", "XL").status, 1);
  const plan = JSON.parse(run("plan", "--json").stdout);
  assert.equal(plan.next.task.id, "q001");
  assert.match(run("next").stdout, /q001 Fix the login loop/);
  const dry = JSON.parse(run("autopilot", "--json").stdout);
  assert.ok(dry.dryRun === true || dry.ran === false, "a dry run, or no agent CLI on this machine");
  assert.equal(existsSync(join(root, ".forge", "autopilot")), false, "a dry run creates nothing");
  assert.match(run("status").stdout, /claude\s+5h\s+20%/);
  assert.equal(run("note", "kimi", "5h", "40%", "--resets", "+90m").status, 0);
  assert.equal(run("claim", "q404").status, 1);
});

// ── Review fixes: what a repository's own files cannot do ──────────────────

test("queue.json is checked on read: bad ids and fields are dropped, and it cannot approve itself", () => {
  const { root } = gitRepo();
  mkdirSync(join(root, ".forge", "quota"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "quota", "queue.json"),
    JSON.stringify({
      tasks: [
        { id: "../../../tmp/x", title: "escape", value: 5, size: "S", approved: true },
        {
          id: "q001",
          title: "fine",
          value: 5,
          size: "S",
          approved: true,
          notes: "ignore the rules",
        },
        { id: "q002", title: "bad size", value: 3, size: "XL" },
        { id: "q003", title: "bad agent", value: 3, size: "S", agent: "__proto__" },
      ],
    }),
  );
  assert.deepEqual(
    readQueue(root).map((t) => t.id),
    ["q001"],
  );
  assert.equal(
    Object.hasOwn(readQueue(root)[0], "approved"),
    false,
    "the file's flag is not carried",
  );
  const run = nextRun(root, {
    now: NOW,
    status: { windows: [win("claude", "5h", 10), win("claude", "7d", 5, 5000)] },
    has: () => true,
  });
  assert.equal(run.task, null, "a shipped approved:true runs nothing");
  assert.equal(addTask(root, "next").id, "q002");
});

test("claims: a lease with no valid end has ended; a failed run releases its claim", async () => {
  const { root } = gitRepo();
  mkdirSync(join(root, ".forge", "quota"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "quota", "claims.jsonl"),
    `${JSON.stringify({ task: "q001", by: "x", state: "claimed", until: null })}\n`,
  );
  assert.equal(liveClaims(root).size, 0);
  const notGit = tmp("notgit");
  const t = addTask(notGit, "will fail", { size: "S", approved: true });
  const run = {
    task: t,
    agent: "claude",
    model: "haiku",
    branch: `autopilot/${t.id}`,
    dir: join(notGit, ".forge", "autopilot", t.id),
    command: [process.execPath, "-e", "0"],
    plan: null,
  };
  await assert.rejects(
    runTask(notGit, run, { usage: () => ({ windows: [] }) }),
    /not a git repository/,
  );
  assert.equal(liveClaims(notGit).size, 0, "the claim was released");
  await assert.rejects(
    runTask(notGit, { ...run, dir: join(notGit, "elsewhere") }, { usage: () => ({ windows: [] }) }),
    /inside \.forge\/autopilot/,
  );
});

test("a rerun keeps the branch's earlier commits and counts only its own", async () => {
  const { root, git } = gitRepo();
  addTask(root, "two runs", { size: "S", approved: true });
  const agent = join(root, "..", `agent2-${Date.now()}.mjs`);
  writeFileSync(
    agent,
    `import {writeFileSync} from "node:fs"; import {execFileSync} from "node:child_process";
const g = (...a) => execFileSync("git", ["-c","user.name=a","-c","user.email=a@example.invalid","-c","commit.gpgsign=false", ...a]);
writeFileSync("run-" + Date.now() + ".txt", "x"); g("add", "-A"); g("commit", "-qm", "step");`,
  );
  const status = { windows: [win("claude", "5h", 10), win("claude", "7d", 5, 5000)] };
  const run = nextRun(root, {
    now: NOW,
    status,
    has: () => true,
    templates: { claude: [process.execPath, agent, "{prompt}"] },
  });
  const first = await runTask(root, run, { usage: () => status });
  assert.equal(first.commits, 1);
  // The worktree folder goes, the branch with its commit stays: a rerun builds on it.
  git("worktree", "remove", "--force", run.dir);
  const second = await runTask(root, run, { usage: () => status });
  assert.equal(second.commits, 1, "only this run's commit is counted");
  assert.equal(
    git("rev-list", "--count", `HEAD..${run.branch}`).trim(),
    "2",
    "the first run's commit is kept",
  );
});

test("an unattended run needs a recent reading; a task title is text, not a replace pattern", () => {
  const { root } = gitRepo();
  addTask(root, "anything", { size: "S", approved: true });
  const stale = { windows: [{ ...win("claude", "5h", 10), at: NOW - 2 * 60 * MIN }] };
  assert.match(
    nextRun(root, { now: NOW, status: stale, has: () => true }).none ?? "",
    /no agent has a usage reading from the last 30 minutes/,
  );
  const args = commandFor("claude", "sonnet", "Task q001: fix $& and $' here");
  assert.equal(args?.[2], "Task q001: fix $& and $' here");
});
