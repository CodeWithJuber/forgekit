import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const guard = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "global",
  "guards",
  "doom-loop.sh",
);

// Each test gets its own TMPDIR: the guard keys its history by session id under it.
const tmp = () => mkdtempSync(join(tmpdir(), "forge-doom-"));

function run(input, env = {}) {
  const r = spawnSync("bash", [guard], {
    input: JSON.stringify(input),
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  return { code: r.status ?? 1, out: r.stdout || "", err: r.stderr || "" };
}

/** What the MODEL sees: PreToolUse additionalContext on stdout (stderr on exit 0 reaches no one). */
const seen = (r) => {
  if (!r.out.trim()) return "";
  const json = JSON.parse(r.out);
  assert.equal(json.hookSpecificOutput.hookEventName, "PreToolUse");
  return json.hookSpecificOutput.additionalContext;
};

test("doom-loop: the 4th identical action reaches the model as additionalContext; never blocks", () => {
  const env = { TMPDIR: tmp() };
  const call = { session_id: "loop-warn", tool_name: "Bash", tool_input: { command: "npm test" } };
  const said = [];
  for (let i = 0; i < 4; i++) said.push(run(call, env));
  for (const r of said) assert.equal(r.code, 0, "never blocks");
  assert.deepEqual(said.slice(0, 3).map(seen), ["", "", ""]);
  assert.match(seen(said[3]), /same action repeated 4x/);
  assert.match(seen(said[3]), /nothing changed in between/);
});

test("doom-loop: once per crossing — the 5th repeat is quiet, the 8th speaks again", () => {
  const env = { TMPDIR: tmp() };
  const call = { session_id: "loop-cross", tool_name: "Bash", tool_input: { command: "make" } };
  const said = [];
  for (let i = 1; i <= 8; i++) if (seen(run(call, env))) said.push(i);
  assert.deepEqual(said, [4, 8]);
});

test("doom-loop: an edit in between makes the next run a new attempt (no TDD false alarm)", () => {
  const env = { TMPDIR: tmp() };
  const test1 = { session_id: "tdd", tool_name: "Bash", tool_input: { command: "npm test" } };
  const edit = { session_id: "tdd", tool_name: "Edit", tool_input: { file_path: "a.js" } };
  const said = [];
  for (let i = 0; i < 6; i++) {
    said.push(seen(run(test1, env)));
    // Edits are counted per file by the cortex capture, never here: no second nudge.
    said.push(seen(run(edit, env)));
  }
  assert.ok(
    said.every((s) => s === ""),
    "edit, test, edit, test… is progress, not a loop",
  );
});

test("doom-loop stays quiet for varied actions", () => {
  const env = { TMPDIR: tmp() };
  let last;
  for (let i = 0; i < 5; i++) {
    last = run(
      { session_id: "loop-quiet", tool_name: "Bash", tool_input: { command: `echo ${i}` } },
      env,
    );
  }
  assert.equal(last.code, 0);
  assert.equal(seen(last), "");
});

test("doom-loop: FORGE_LOOP_THRESHOLD=0 turns it off, a junk value falls back to 4", () => {
  const call = { session_id: "loop-off", tool_name: "Bash", tool_input: { command: "ls" } };
  const off = { TMPDIR: tmp(), FORGE_LOOP_THRESHOLD: "0" };
  for (let i = 0; i < 6; i++) assert.equal(seen(run(call, off)), "");
  const junk = { TMPDIR: tmp(), FORGE_LOOP_THRESHOLD: "lots" };
  const said = [];
  for (let i = 1; i <= 4; i++) if (seen(run(call, junk))) said.push(i);
  assert.deepEqual(said, [4]);
});

test("unwritable history produces one advisory and never enters the numeric comparison", () => {
  // guard is a regular file, so nothing can create a subdirectory even if tests run as root.
  const result = run({ session_id: "no-history", tool_name: "Read" }, { TMPDIR: guard });
  assert.equal(result.code, 0);
  assert.match(result.err, /repetition history unavailable/);
  assert.equal(result.err.trim().split("\n").length, 1);
  assert.doesNotMatch(result.err, /integer expression|thrashing/);
});
