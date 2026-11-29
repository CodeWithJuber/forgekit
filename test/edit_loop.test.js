// The per-file edit-loop nudge (LangChain's LoopDetectionMiddleware, in the hooks): edits of one
// file counted from the session events, a model-visible nudge on every threshold crossing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyEvent, editLoopAdvisory, failureEvent, readSession } from "../src/cortex_hook.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const feed = (mode, payload, env = {}) =>
  spawnSync("node", [ENTRY, mode], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_EDIT_DIAGNOSTICS: "0", ...env },
  });
const context = (r) => {
  const text = r.stdout.trim();
  return text ? (JSON.parse(text).hookSpecificOutput?.additionalContext ?? "") : "";
};

const edit = (file) => ({ type: "edit", file });
const bash = (command) => ({ type: "bash", command, exitCode: 0 });

test("classifyEvent: NotebookEdit is an edit of its notebook path", () => {
  assert.deepEqual(
    classifyEvent({ tool_name: "NotebookEdit", tool_input: { notebook_path: "nb/a.ipynb" } }),
    { type: "edit", file: "nb/a.ipynb" },
  );
});

test("editLoopAdvisory: fires on the 4th edit of one file, then on the 8th, never between", () => {
  const events = [];
  const fired = [];
  for (let i = 1; i <= 9; i += 1) {
    events.push(edit("src/a.js"));
    if (editLoopAdvisory(events, "src/a.js", { threshold: 4 })) fired.push(i);
  }
  assert.deepEqual(fired, [4, 8], "once per threshold crossing");
  const text = editLoopAdvisory(events.slice(0, 4), "src/a.js", { threshold: 4 });
  assert.match(text, /You have edited src\/a\.js 4 times in this session\./);
  assert.match(text, /Consider reconsidering your approach: re-read the error and the task/);
  assert.match(text, /change approach rather than make another small variation/);
});

test("editLoopAdvisory: shell calls never dilute the count; other files never add to it", () => {
  const events = [
    edit("src/a.js"),
    bash("npm test"),
    edit("src/b.js"),
    bash("npm test"),
    edit("src/a.js"),
    bash("git diff"),
    bash("npm test"),
    edit("src/a.js"),
    bash("npm test"),
    edit("src/a.js"),
  ];
  assert.match(editLoopAdvisory(events, "src/a.js", { threshold: 4 }), /4 times/);
  assert.equal(editLoopAdvisory(events, "src/b.js", { threshold: 4 }), "");
});

test("editLoopAdvisory: Edit, MultiEdit, Write and NotebookEdit spellings of one path count together", () => {
  const root = "/repo";
  const events = [edit("/repo/src/a.js"), edit("src/a.js"), edit("./src/a.js")];
  const text = editLoopAdvisory([...events, edit("src/a.js")], "/repo/src/a.js", {
    threshold: 4,
    root,
  });
  assert.match(text, /src\/a\.js 4 times/, "absolute and relative spellings are one file");
});

test("editLoopAdvisory: threshold 0 turns it off; a bad value falls back to 4", () => {
  const four = [edit("a.js"), edit("a.js"), edit("a.js"), edit("a.js")];
  assert.equal(editLoopAdvisory(four, "a.js", { threshold: 0 }), "");
  assert.match(editLoopAdvisory(four, "a.js", { threshold: Number.NaN }), /4 times/);
});

test("capture: the 4th edit of one file reaches the model as PostToolUse additionalContext", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-loop-"));
  const cap = (payload) =>
    feed("capture", {
      session_id: "loop-1",
      cwd: root,
      hook_event_name: "PostToolUse",
      ...payload,
    });
  const outs = [];
  for (let i = 0; i < 4; i += 1) {
    cap({ tool_name: "Bash", tool_input: { command: "npm test" }, exitCode: 0 });
    const tool = ["Edit", "MultiEdit", "Write", "NotebookEdit"][i];
    const input =
      tool === "NotebookEdit"
        ? { notebook_path: join(root, "src", "a.js") }
        : { file_path: join(root, "src", "a.js") };
    outs.push(cap({ tool_name: tool, tool_input: input }));
  }
  assert.deepEqual(
    outs.slice(0, 3).map(context),
    ["", "", ""],
    "quiet before the threshold (no review: the file does not exist)",
  );
  const r = outs[3];
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(out.hookSpecificOutput.additionalContext, /edited src\/a\.js 4 times/);
  // The fifth edit says nothing: once per crossing.
  const fifth = cap({ tool_name: "Edit", tool_input: { file_path: join(root, "src", "a.js") } });
  assert.doesNotMatch(context(fifth), /times in this session/);
});

test("capture: FORGE_LOOP_THRESHOLD=0 silences the nudge; =2 moves it", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-loop-"));
  const cap = (sid, env) =>
    feed(
      "capture",
      { session_id: sid, cwd: root, tool_name: "Edit", tool_input: { file_path: "x.py" } },
      env,
    );
  cap("off", { FORGE_LOOP_THRESHOLD: "0" });
  assert.equal(context(cap("off", { FORGE_LOOP_THRESHOLD: "0" })), "");
  cap("two", { FORGE_LOOP_THRESHOLD: "2" });
  assert.match(context(cap("two", { FORGE_LOOP_THRESHOLD: "2" })), /x\.py 2 times/);
});

test("failureEvent: a failed shell call becomes a bash event with its exit code and signature", () => {
  const e = failureEvent({
    hook_event_name: "PostToolUseFailure",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    error: "Exit code 1\nAssertionError: expected 2 to equal 3\n    at test/a.test.js:4:9",
  });
  assert.equal(e?.type, "bash");
  assert.equal(e?.command, "npm test");
  assert.equal(e?.exitCode, 1);
  assert.match(String(e?.outputSig), /^[0-9a-f]{12}$/);
  assert.equal(
    failureEvent({
      tool_name: "Bash",
      tool_input: { command: "x" },
      error: "x",
      is_interrupt: true,
    }),
    null,
    "an interrupt is not a failure of the command",
  );
  assert.equal(failureEvent({ tool_name: "Edit", tool_input: {}, error: "no match" }), null);
});

test("failure mode logs the failed run, so the identical-failure check sees Claude Code failures", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-loop-"));
  const fail = {
    session_id: "fail-1",
    cwd: root,
    hook_event_name: "PostToolUseFailure",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    error: "Exit code 1\nAssertionError: expected 2 to equal 3",
  };
  for (let i = 0; i < 3; i += 1) feed("failure", fail, { FORGE_EVIDENCE_WEB: "0" });
  const events = readSession(root, "fail-1");
  assert.equal(events.filter((e) => e.type === "bash" && e.outputSig).length, 3);
  const r = feed("pre-edit", {
    session_id: "fail-1",
    cwd: root,
    tool_name: "Edit",
    tool_input: { file_path: join(root, "a.js") },
  });
  assert.match(context(r), /doom loop: the SAME test failure has recurred 3×/);
});
