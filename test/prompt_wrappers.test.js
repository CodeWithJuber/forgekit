import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dejaAdvisory, isHarnessPrompt } from "../src/deja.js";
import { isWrapperPrompt, promptTask, slashCommand } from "../src/prompt_wrappers.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const MODULE = fileURLToPath(new URL("../src/prompt_wrappers.js", import.meta.url));

const WRAPPER_TAGS = [
  "task-notification",
  "system-reminder",
  "wake",
  "agent-message",
  "local-command-stdout",
  "local-command-stderr",
  "command-name",
  "command-message",
];

const expanded = (name, args) =>
  `<command-message>${name.replace(/^\//, "")}</command-message>\n<command-name>${name}</command-name>${
    args === undefined ? "" : `\n<command-args>${args}</command-args>`
  }`;

test("FR-001: the module is a leaf and both producers share its wrapper list", () => {
  assert.doesNotMatch(readFileSync(MODULE, "utf8"), /^\s*import\b|\bimport\s*\(/m);
  for (const tag of WRAPPER_TAGS) {
    assert.equal(isWrapperPrompt(`<${tag}>x</${tag}>`), true, tag);
    assert.equal(isHarnessPrompt(`<${tag}>x</${tag}>`), true, `deja ${tag}`);
  }
  assert.equal(isWrapperPrompt("[SYSTEM NOTIFICATION] build done"), true);
  assert.equal(isHarnessPrompt("[SYSTEM NOTIFICATION] build done"), true);
  assert.equal(isWrapperPrompt("  \n<agent-message from=x>done"), true);
});

test("FR-003: ordinary prompts are not wrappers", () => {
  for (const p of [
    "fix the login bug",
    "/src/x.js is broken",
    "/ is the root",
    "use <wake> as a word",
    "",
  ]) {
    assert.equal(isWrapperPrompt(p), false, p);
    assert.equal(isHarnessPrompt(p), false, p);
  }
});

test("FR-002: raw slash commands parse to a name and arguments", () => {
  assert.deepEqual(slashCommand("/clear"), { name: "/clear", args: "" });
  assert.deepEqual(slashCommand("  /forgekit:ai-limits  "), {
    name: "/forgekit:ai-limits",
    args: "",
  });
  assert.deepEqual(slashCommand("/deploy staging now"), {
    name: "/deploy",
    args: "staging now",
  });
  assert.deepEqual(slashCommand("/review\nthe diff on main"), {
    name: "/review",
    args: "the diff on main",
  });
});

test("FR-002: expanded slash commands parse to a name and arguments", () => {
  assert.deepEqual(slashCommand(expanded("/forgekit:spec-driven")), {
    name: "/forgekit:spec-driven",
    args: "",
  });
  assert.deepEqual(slashCommand(expanded("/deploy", "staging")), {
    name: "/deploy",
    args: "staging",
  });
  assert.deepEqual(slashCommand(expanded("/deploy", "")), { name: "/deploy", args: "" });
});

test("FR-003: paths and sentences that start with a slash are not commands", () => {
  for (const p of [
    "/src/x.js",
    "/src/x.js is broken",
    "/ is the root",
    "/",
    "//comment",
    "/etc/passwd",
    "fix /deploy",
    "",
  ]) {
    assert.equal(slashCommand(p), null, p);
  }
});

test("FR-002: promptTask gives the text to advise on", () => {
  assert.equal(promptTask("/forgekit:ai-limits"), "");
  assert.equal(promptTask(expanded("/forgekit:ai-limits")), "");
  assert.equal(promptTask("/deploy staging now"), "staging now");
  assert.equal(promptTask(expanded("/deploy", "staging now")), "staging now");
  assert.equal(promptTask("<task-notification>x</task-notification>"), "");
  assert.equal(promptTask("  fix the login bug  "), "fix the login bug");
  assert.equal(promptTask("/ is the root"), "/ is the root");
  assert.equal(promptTask("/src/x.js is broken"), "/src/x.js is broken");
  assert.equal(promptTask(undefined), "");
});

test("FR-002: dejaAdvisory says nothing for a bare slash command", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-wrap-"));
  assert.equal(dejaAdvisory(root, "/forgekit:spec-driven", 1), "");
  assert.equal(dejaAdvisory(root, expanded("/forgekit:spec-driven"), 1), "");
});

function preflight(prompt) {
  const root = mkdtempSync(join(tmpdir(), "forge-wrap-"));
  const home = mkdtempSync(join(tmpdir(), "forge-wrap-home-"));
  const r = spawnSync("node", [ENTRY, "preflight"], {
    input: JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: "wrap-1",
      cwd: root,
      prompt,
    }),
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      FORGE_HOME: join(home, "forge"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_CONFIG_HOME: join(home, "config"),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test("FR-002: the real preflight hook prints nothing for a bare slash command", () => {
  assert.equal(preflight("/forgekit:ai-limits"), "");
  assert.equal(preflight("/forgekit:spec-driven"), "");
  assert.equal(preflight(expanded("/forgekit:spec-driven")), "");
  assert.equal(preflight(expanded("/forgekit:ai-limits", "")), "");
});

test("FR-003: the real preflight hook still advises an ordinary prompt", () => {
  const out = preflight("add a retry to the upload function in /src/x.js");
  assert.notEqual(out, "", "an ordinary prompt keeps its advisory");
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /\S/);
});

test("FR-002: a slash command with arguments is advised on the arguments only", () => {
  const out = preflight("/forgekit:ai-limits add a retry to the upload function");
  assert.notEqual(out, "");
  assert.doesNotMatch(out, /ai-limits/);
});

test("FR-003: wrapper prompts get no advisory from the real preflight hook", () => {
  for (const tag of WRAPPER_TAGS) assert.equal(preflight(`<${tag}>x</${tag}>`), "", tag);
  assert.equal(preflight("[SYSTEM NOTIFICATION] done"), "");
});
