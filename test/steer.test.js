// forge steer: redirect a running agent from another terminal. The next tool event of that
// project carries the message as context, once.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addSteer, clearSteer, findSteerRoot, listSteer, takeSteer } from "../src/steer.js";
import { fakeGithubPat } from "./_fixtures.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const feed = (mode, payload, env = {}) =>
  spawnSync("node", [ENTRY, mode], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_EDIT_DIAGNOSTICS: "0", ...env },
  });
const context = (r) =>
  r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";
const project = () => mkdtempSync(join(tmpdir(), "forge-steer-"));

test("addSteer / listSteer / takeSteer: queued in order, taken once, then gone", () => {
  const root = project();
  assert.equal(addSteer(root, "use the v2 endpoint").ok, true);
  assert.equal(addSteer(root, "  and keep the old flag  ").ok, true);
  assert.deepEqual(
    listSteer(root).map((m) => m.text),
    ["use the v2 endpoint", "and keep the old flag"],
  );
  assert.deepEqual(
    takeSteer(root).map((m) => m.text),
    ["use the v2 endpoint", "and keep the old flag"],
  );
  assert.deepEqual(takeSteer(root), [], "once");
  assert.deepEqual(listSteer(root), []);
});

test("addSteer refuses an empty message and a secret; clearSteer empties the queue", () => {
  const root = project();
  assert.equal(addSteer(root, "   ").ok, false);
  const secret = addSteer(root, `deploy with ${fakeGithubPat()}`);
  assert.equal(secret.ok, false);
  assert.match(secret.reason ?? "", /secret/);
  addSteer(root, "stop after the parser");
  assert.equal(clearSteer(root), 1);
  assert.deepEqual(takeSteer(root), []);
});

test("findSteerRoot: a hook running in a subdirectory finds the project's queue", () => {
  const root = project();
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "pkg", "src"), { recursive: true });
  addSteer(root, "x");
  assert.equal(findSteerRoot(join(root, "pkg", "src")), root);
  assert.equal(findSteerRoot(project()), null, "no queue anywhere: nothing to read");
});

test("the next PostToolUse injects the message once, labelled as the person's", () => {
  const root = project();
  addSteer(root, "switch to the streaming parser");
  const call = {
    session_id: "st-1",
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Read",
    tool_input: { file_path: join(root, "a.js") },
  };
  assert.equal(
    context(feed("capture", call)),
    "[The person added while you worked]: switch to the streaming parser",
  );
  assert.equal(context(feed("capture", call)), "", "once, then cleared");
});

test("the next PreToolUse (an edit) carries it too; a host that cannot show context leaves it queued", () => {
  const root = project();
  addSteer(root, "rename it to fetchAll");
  const pre = {
    session_id: "st-2",
    cwd: root,
    hook_event_name: "PreToolUse",
    tool_name: "Edit",
    tool_input: { file_path: join(root, "a.js") },
  };
  assert.equal(context(feed("pre-edit", { ...pre, context_dropped: true })), "");
  assert.equal(listSteer(root).length, 1, "kept for an event whose context reaches the model");
  assert.match(
    context(feed("pre-edit", pre)),
    /^\[The person added while you worked\]: rename it to fetchAll/,
  );
  assert.deepEqual(listSteer(root), []);
});

test("FORGE_STEER=0 stops delivery; the queue waits", () => {
  const root = project();
  addSteer(root, "later");
  const call = { session_id: "st-3", cwd: root, tool_name: "Bash", tool_input: { command: "ls" } };
  assert.equal(context(feed("capture", call, { FORGE_STEER: "0" })), "");
  assert.equal(listSteer(root).length, 1);
});

test("forge steer CLI: add, --list, --clear", () => {
  const root = project();
  const run = (...args) =>
    spawnSync("node", [CLI, "steer", ...args], { cwd: root, encoding: "utf8" });
  const added = run("use", "the", "v2", "endpoint");
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /queued/);
  assert.match(run("--list").stdout, /use the v2 endpoint/);
  const json = JSON.parse(run("--list", "--json").stdout);
  assert.equal(json.messages[0].text, "use the v2 endpoint");
  assert.match(run("--clear").stdout, /cleared 1/);
  assert.match(run("--list").stdout, /no message queued/);
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /usage/);
});

test("forge hooks run marks a payload whose host event cannot carry context, so nothing is spent unseen", async () => {
  const { runHook } = await import("../src/hosts.js");
  const root = project();
  const env = { ...process.env };
  for (const k of ["FORGE_HOOKS", "CURSOR_VERSION", "DEVIN_PROJECT_DIR"]) delete env[k];
  const manifest = {
    PreToolUse: [{ hooks: [{ args: ["guard.sh"] }] }],
    PostToolUse: [{ hooks: [{ args: ["guard.sh"] }] }],
  };
  const seen = [];
  const run = async (_steps, payload) => {
    seen.push(payload);
    return [];
  };
  const fire = (event) =>
    runHook({
      host: "cursor",
      event,
      input: JSON.stringify({
        conversation_id: "c1",
        cwd: root,
        tool_name: "Read",
        tool_input: { file_path: join(root, "a.js") },
      }),
      env,
      home: project(),
      manifest,
      run,
      claim: null,
    });
  await fire("preToolUse");
  await fire("postToolUse");
  assert.equal(seen[0].context_dropped, true, "Cursor's preToolUse shows no context");
  assert.equal(seen[1].context_dropped, undefined, "its postToolUse does");
});
