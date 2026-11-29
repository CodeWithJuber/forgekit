// The PreCompact snapshot: before the context is compacted, what the session knows that a
// summary may drop (goal, files edited, the last failure, decisions, open todos) is written into
// .forge/state.md, which SessionStart(compact) re-injects.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { openTodos, snapshotFacts, writeCompactSnapshot } from "../src/compact_snapshot.js";
import { appendSessionEvent } from "../src/cortex_hook.js";
import { appendDecision } from "../src/decide.js";
import { setGoal } from "../src/goal.js";
import { mergeAutoSnapshot, readState, stateBlock, statePath, writeState } from "../src/handoff.js";
import { fakeGithubPat } from "./_fixtures.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const feed = (mode, payload, env = {}) =>
  spawnSync("node", [ENTRY, mode], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_EDIT_DIAGNOSTICS: "0", ...env },
  });

function gitRepo() {
  const root = mkdtempSync(join(tmpdir(), "forge-compact-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "forge@test.invalid");
  git("config", "user.name", "forge-test");
  writeFileSync(join(root, "a.js"), "export const one = 1;\n");
  writeFileSync(join(root, "README.md"), "# app\n");
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return root;
}

function transcript(dir, todos) {
  const p = join(dir, "transcript.jsonl");
  const line = (o) => `${JSON.stringify(o)}\n`;
  writeFileSync(
    p,
    line({ type: "user", message: { content: "start" } }) +
      line({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "TodoWrite",
              input: { todos: [{ content: "old", status: "pending" }] },
            },
          ],
        },
      }) +
      line({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "TodoWrite", input: { todos } }] },
      }),
  );
  return p;
}

test("openTodos: the latest TodoWrite's unfinished items, from the transcript tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-compact-"));
  const p = transcript(dir, [
    { content: "write the parser", status: "completed" },
    { content: "add the edge-case tests", status: "in_progress" },
    { content: `ship it ${fakeGithubPat()}`, status: "pending" },
  ]);
  const todos = openTodos(p);
  assert.equal(todos.length, 2);
  assert.match(todos[0], /add the edge-case tests \(in_progress\)/);
  assert.doesNotMatch(todos.join(" "), new RegExp(fakeGithubPat()), "redacted");
  assert.deepEqual(openTodos(join(dir, "missing.jsonl")), []);
  assert.deepEqual(openTodos(undefined), []);
});

test("snapshotFacts: goal, files edited, the last failing command and the latest decisions", () => {
  const root = gitRepo();
  setGoal(root, "make the importer resumable");
  appendDecision(root, "keep the cursor in the job row — a restart resumes from it");
  appendSessionEvent(root, "s1", { type: "edit", file: join(root, "src", "import.js") });
  appendSessionEvent(root, "s1", {
    type: "bash",
    command: "npm test",
    exitCode: 1,
    outputSig: "x",
  });
  appendSessionEvent(root, "s1", { type: "edit", file: "src/import.js" });
  appendSessionEvent(root, "s1", { type: "edit", file: "test/import.test.js" });
  const f = snapshotFacts(root, "s1", {});
  assert.equal(f.goal, "make the importer resumable");
  assert.deepEqual(f.edited, ["src/import.js", "test/import.test.js"]);
  assert.match(f.failing, /npm test.*exit 1/);
  assert.match(f.decisions[0], /keep the cursor in the job row/);
});

// The test above failed about once in 150 runs: the entropy rule masked a random mkdtemp
// folder name inside the edited path, and a masked path cannot be shown relative to the repo.
test("snapshotFacts: an edited path under a random-looking folder stays whole; key formats are still masked", () => {
  const root = gitRepo();
  const folder = ["build", "Kq7Zp2Xw9Lm4Rt8"].join("-");
  appendSessionEvent(root, "s2", { type: "edit", file: join(root, folder, "out.js") });
  appendSessionEvent(root, "s2", { type: "edit", file: join(root, `${fakeGithubPat()}.txt`) });
  const f = snapshotFacts(root, "s2", {});
  assert.equal(f.edited[0], `${folder}/out.js`);
  assert.equal(f.edited[1].includes(fakeGithubPat()), false, "a token-shaped name is still masked");
});

test("mergeAutoSnapshot: a hand-written handoff stays byte for byte; a second snapshot replaces the first", () => {
  const hand =
    "# Session state\n\n## Next steps\n- wire the retry\n\n<!-- written 2026-11-01T00:00:00.000Z — forge handoff -->\n";
  const once = mergeAutoSnapshot(hand, ["- Goal: g"], { t: Date.parse("2026-11-29T10:00:00Z") });
  assert.ok(once.startsWith(hand), "the hand-written part is untouched");
  assert.match(once, /Auto snapshot before compaction \(2026-11-29T10:00:00\.000Z\)/);
  const twice = mergeAutoSnapshot(once, ["- Goal: h"], { t: Date.parse("2026-11-29T11:00:00Z") });
  assert.ok(twice.startsWith(hand));
  assert.equal(twice.match(/Auto snapshot before compaction/g)?.length, 1, "one auto section");
  assert.match(twice, /- Goal: h/);
  assert.doesNotMatch(twice, /- Goal: g/);
  const fresh = mergeAutoSnapshot(null, ["- Goal: g"], { t: 0 });
  assert.match(fresh, /^# Session state\n/);
});

test("pre-compact writes the snapshot, prints nothing (no summary instructions, never a block)", () => {
  const root = gitRepo();
  feed("session-start", { session_id: "pc-1", cwd: root });
  setGoal(root, "make the importer resumable");
  mkdirSync(join(root, ".forge"), { recursive: true });
  const hand = "# Session state\n\n## Next steps\n- wire the retry\n";
  writeFileSync(statePath(root), hand);
  feed("capture", {
    session_id: "pc-1",
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: join(root, "a.js") },
  });
  const t = transcript(root, [{ content: "add the edge-case tests", status: "pending" }]);
  const r = feed("pre-compact", {
    session_id: "pc-1",
    cwd: root,
    hook_event_name: "PreCompact",
    trigger: "auto",
    transcript_path: t,
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "Claude Code would read stdout as compaction instructions");
  const state = readFileSync(statePath(root), "utf8");
  assert.ok(state.startsWith(hand), "the handoff's sections are kept");
  assert.match(state, /Auto snapshot before compaction \(\d{4}-\d{2}-\d{2}T/);
  assert.match(state, /make the importer resumable/);
  assert.match(state, /a\.js/);
  assert.match(state, /add the edge-case tests/);
  // SessionStart(compact) re-injects it, without the markers.
  const after = feed("session-start", { session_id: "pc-1", cwd: root, source: "compact" });
  const ctx = JSON.parse(after.stdout).hookSpecificOutput.additionalContext;
  assert.match(ctx, /Auto snapshot before compaction/);
  assert.match(ctx, /add the edge-case tests/);
  assert.match(ctx, /wire the retry/);
  assert.doesNotMatch(ctx, new RegExp(`${BRAND.cli}:auto-snapshot`), "markers stay out of context");
  assert.match(stateBlock(root), /Auto snapshot before compaction/);
  assert.doesNotMatch(readState(root) ?? "", /auto-snapshot -->/);
});

test("FORGE_COMPACT_SNAPSHOT=0 writes nothing; a handoff afterwards replaces the auto section", () => {
  const root = gitRepo();
  feed(
    "pre-compact",
    { session_id: "pc-2", cwd: root, trigger: "manual" },
    { FORGE_COMPACT_SNAPSHOT: "0" },
  );
  assert.equal(existsSync(statePath(root)), false);
  feed("pre-compact", { session_id: "pc-2", cwd: root, trigger: "manual" });
  assert.match(readFileSync(statePath(root), "utf8"), /Auto snapshot/);
  writeState(root, { done: "the importer resumes", next: "load test" });
  assert.doesNotMatch(readFileSync(statePath(root), "utf8"), /Auto snapshot/);
});

test("the auto snapshot is not the agent's state record: the completion gate still asks for one", async () => {
  const root = gitRepo();
  feed("session-start", { session_id: "pc-3", cwd: root });
  writeFileSync(join(root, "a.js"), "export const one = 2;\n");
  writeFileSync(join(root, "a.test.js"), "import './a.js';\nconsole.log(1);\n");
  writeCompactSnapshot(root, "pc-3", {});
  const blocked = feed("stop-gate", { session_id: "pc-3", cwd: root });
  const out = JSON.parse(blocked.stdout || "{}");
  assert.equal(out.decision, "block", "an auto snapshot alone is not a doc/state record");
  assert.match(out.reason, /no doc or state artifact/);
  // A real handoff (after the snapshot) is.
  const root2 = gitRepo();
  feed("session-start", { session_id: "pc-4", cwd: root2 });
  writeFileSync(join(root2, "a.js"), "export const one = 3;\n");
  writeFileSync(join(root2, "a.test.js"), "import './a.js';\nconsole.log(1);\n");
  writeCompactSnapshot(root2, "pc-4", {});
  writeState(root2, { done: "changed a.js", next: "nothing" });
  assert.equal(feed("stop-gate", { session_id: "pc-4", cwd: root2 }).stdout.trim(), "");
  // …and so is a handoff written BEFORE the snapshot: the session's own record still counts.
  const root3 = gitRepo();
  feed("session-start", { session_id: "pc-5", cwd: root3 });
  writeFileSync(join(root3, "a.js"), "export const one = 4;\n");
  writeFileSync(join(root3, "a.test.js"), "import './a.js';\nconsole.log(1);\n");
  const later = Date.now() + 1000;
  writeState(root3, { done: "changed a.js", next: "nothing" });
  const { utimesSync } = await import("node:fs");
  utimesSync(statePath(root3), new Date(later), new Date(later));
  writeCompactSnapshot(root3, "pc-5", {});
  assert.equal(feed("stop-gate", { session_id: "pc-5", cwd: root3 }).stdout.trim(), "");
});

test("forge hooks run: Claude's PreCompact and Gemini's PreCompress write the snapshot, answer nothing", async () => {
  const { runHook } = await import("../src/hosts.js");
  const env = { ...process.env, FORGE_EDIT_DIAGNOSTICS: "0" };
  for (const k of ["FORGE_HOOKS", "CURSOR_VERSION", "DEVIN_PROJECT_DIR"]) delete env[k];
  for (const [host, event] of [
    ["claude", "PreCompact"],
    ["gemini", "PreCompress"],
  ]) {
    const root = gitRepo();
    const reply = await runHook({
      host,
      event,
      input: JSON.stringify({
        session_id: `h-${host}`,
        cwd: root,
        hook_event_name: event,
        trigger: "auto",
      }),
      env,
      home: mkdtempSync(join(tmpdir(), "forge-home-")),
      claim: null,
    });
    assert.deepEqual(reply, { stdout: "", stderr: "", exit: 0 }, `${host} ${event}: no verdict`);
    assert.match(readFileSync(statePath(root), "utf8"), /Auto snapshot before compaction/, host);
  }
});

test("two compactions with no agent edit stay automatic; an agent's edit between them counts", async () => {
  const { appendFileSync } = await import("node:fs");
  const { autoSnapshotOnly } = await import("../src/compact_snapshot.js");
  const root = gitRepo();
  feed("session-start", { session_id: "pc-6", cwd: root });
  writeFileSync(join(root, "a.js"), "export const one = 5;\n");
  writeFileSync(join(root, "a.test.js"), "import './a.js';\nconsole.log(1);\n");
  writeCompactSnapshot(root, "pc-6", { t: Date.now() });
  writeCompactSnapshot(root, "pc-6", { t: Date.now() + 60000 });
  writeCompactSnapshot(root, "pc-6", { t: Date.now() + 120000 });
  assert.equal(autoSnapshotOnly(root, "pc-6"), true, "still only the hook's own writing");
  const out = JSON.parse(feed("stop-gate", { session_id: "pc-6", cwd: root }).stdout || "{}");
  assert.equal(out.decision, "block", "repeated compactions do not satisfy the state obligation");
  // An agent edit between two compactions is its own record, and stays one.
  const root2 = gitRepo();
  feed("session-start", { session_id: "pc-7", cwd: root2 });
  writeFileSync(join(root2, "a.js"), "export const one = 6;\n");
  writeFileSync(join(root2, "a.test.js"), "import './a.js';\nconsole.log(1);\n");
  writeCompactSnapshot(root2, "pc-7", { t: Date.now() });
  appendFileSync(statePath(root2), "\n## Next steps\n- wire the retry (written by the agent)\n");
  writeCompactSnapshot(root2, "pc-7", { t: Date.now() + 60000 });
  assert.equal(autoSnapshotOnly(root2, "pc-7"), false);
  writeCompactSnapshot(root2, "pc-7", { t: Date.now() + 120000 });
  assert.equal(autoSnapshotOnly(root2, "pc-7"), false, "a later compaction does not undo it");
  assert.match(readFileSync(statePath(root2), "utf8"), /written by the agent/);
  assert.equal(feed("stop-gate", { session_id: "pc-7", cwd: root2 }).stdout.trim(), "");
});
