import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSummary, dejaAdvisory, isHarnessPrompt, recordSessionSummary } from "../src/deja.js";
import { isWrapperPrompt, promptTask, slashCommand } from "../src/prompt_wrappers.js";
import { readFirstRequest } from "../src/session.js";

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

const tmp = () => mkdtempSync(join(tmpdir(), "forge-wrap-"));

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

test("an exact wrapper tag name is required", () => {
  assert.equal(isWrapperPrompt("<wake-up-banner>hi</wake-up-banner>"), false);
  assert.equal(isWrapperPrompt("<wakeful>"), false);
  assert.equal(isWrapperPrompt("<wake>"), true);
  assert.equal(isWrapperPrompt("<wake reason=x>"), true);
  const banner = "<wake-up-banner>fix the css</wake-up-banner>";
  assert.equal(promptTask(banner), banner);
});

test("FR-002: raw slash commands parse to a name and arguments", () => {
  assert.deepEqual(slashCommand("/clear"), { name: "/clear", args: "" });
  assert.deepEqual(slashCommand("  /forgekit:ai-limits  "), {
    name: "/forgekit:ai-limits",
    args: "",
  });
  assert.deepEqual(slashCommand("/plugin:name do it"), { name: "/plugin:name", args: "do it" });
  assert.deepEqual(slashCommand("/my_plugin-2:run-it  x y"), {
    name: "/my_plugin-2:run-it",
    args: "x y",
  });
  assert.deepEqual(slashCommand("/etc"), { name: "/etc", args: "" });
});

test("a bare word followed by text is a command only when the user has it", () => {
  const known = (n) => n === "deploy";
  assert.deepEqual(slashCommand("/deploy staging", known), { name: "/deploy", args: "staging" });
  assert.deepEqual(slashCommand("/deploy\nstaging now", known), {
    name: "/deploy",
    args: "staging now",
  });
  assert.equal(slashCommand("/deploy staging"), null);
  assert.equal(slashCommand("/health should return 200, not 503", known), null);
  const login = "/login returns 500 after deploy";
  assert.equal(promptTask(login, known), login);
  assert.equal(promptTask(login), login);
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
  assert.equal(promptTask("/forgekit:go staging now"), "staging now");
  assert.equal(promptTask(expanded("/deploy", "staging now")), "staging now");
  assert.equal(promptTask("<task-notification>x</task-notification>"), "");
  assert.equal(promptTask("  fix the login bug  "), "fix the login bug");
  assert.equal(promptTask("/ is the root"), "/ is the root");
  assert.equal(promptTask("/src/x.js is broken"), "/src/x.js is broken");
  assert.equal(promptTask(undefined), "");
});

// A temp repo whose ledger holds one finished session about `text`.
function repoWithSession(text) {
  const root = tmp();
  const r = recordSessionSummary(root, "old", [{ type: "prompt", text }], 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  return root;
}

test("FR-002: dejaAdvisory says nothing for a bare command, though the ledger matches it", () => {
  const root = repoWithSession("forgekit spec-driven workflow");
  assert.match(dejaAdvisory(root, "forgekit spec-driven workflow", 1), /déjà vu/, "control");
  assert.equal(dejaAdvisory(root, "/forgekit:spec-driven", 1), "");
  assert.equal(dejaAdvisory(root, expanded("/forgekit:spec-driven"), 1), "");
});

test("a command with arguments is matched on its arguments, parsed once", () => {
  const root = repoWithSession("deploy");
  assert.match(dejaAdvisory(root, expanded("/forgekit:go", "deploy"), 1), /déjà vu/);
  // The hook passes the arguments already reduced: "/deploy" there is text, not a bare command.
  assert.match(dejaAdvisory(root, "/deploy", 1, { parsed: true }), /déjà vu/);
  assert.equal(dejaAdvisory(root, "/deploy", 1), "");
});

test("buildSummary records a command by its arguments, never the raw tag text", () => {
  const prompt = (text) => [{ type: "prompt", text }];
  assert.equal(
    buildSummary(prompt(expanded("/forgekit:go", "fix the invoice rounding")))?.text,
    "fix the invoice rounding",
  );
  assert.equal(buildSummary(prompt(expanded("/forgekit:go"))), null);
  assert.equal(buildSummary(prompt("/forgekit:go fix it"))?.text, "fix it");
  assert.equal(buildSummary(prompt("/login returns 500"))?.text, "/login returns 500");
  assert.equal(buildSummary(prompt("/cmd /login is broken"))?.text, "/cmd /login is broken");
});

function preflight(prompt, root = tmp()) {
  const home = tmp();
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
      CLAUDE_CONFIG_DIR: join(home, "claude"),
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

test("FR-002: a namespaced command with arguments is advised on the arguments only", () => {
  const out = preflight("/forgekit:ai-limits add a retry to the upload function");
  assert.notEqual(out, "");
  assert.doesNotMatch(out, /ai-limits/);
});

test("FR-003: wrapper prompts get no advisory from the real preflight hook", () => {
  for (const tag of WRAPPER_TAGS) assert.equal(preflight(`<${tag}>x</${tag}>`), "", tag);
  assert.equal(preflight("[SYSTEM NOTIFICATION] done"), "");
});

const FALSE_SKIPS = [
  "/health should return 200, not 503",
  "/etc is wrong, fix the config",
  "/home was deleted, restore it",
  "/login returns 500 after deploy",
];

test("a path or route that starts a sentence is advised, as before", () => {
  for (const p of FALSE_SKIPS) assert.notEqual(preflight(p), "", p);
});

test("a prompt is a command when the project has that skill, and not without it", () => {
  const withSkill = tmp();
  mkdirSync(join(withSkill, ".claude", "skills", "health"), { recursive: true });
  writeFileSync(join(withSkill, ".claude", "skills", "health", "SKILL.md"), "# health\n");
  const withCommand = tmp();
  mkdirSync(join(withCommand, ".claude", "commands"), { recursive: true });
  writeFileSync(join(withCommand, ".claude", "commands", "health.md"), "# health\n");
  const prompt = "/health should return 200, not 503";
  // Its arguments alone read as conversation, so a recognised command gets no advice. Using the
  // raw prompt instead would advise here.
  assert.equal(preflight(prompt, withSkill), "");
  assert.equal(preflight(prompt, withCommand), "");
  // The same prompt without the skill is an ordinary prompt, advised on its full text.
  assert.notEqual(preflight(prompt), "");
});

test("the prompt hook records a command's arguments as the first request, a prompt in full", () => {
  const record = (prompt) => {
    const root = tmp();
    const r = spawnSync("node", [ENTRY, "prompt"], {
      input: JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "first-1",
        cwd: root,
        prompt,
      }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_CONFIG_DIR: join(root, "claude") },
    });
    assert.equal(r.status, 0, r.stderr);
    return readFirstRequest(root, "first-1");
  };
  const task = "refactor the invoice rounding code";
  assert.equal(record(expanded("/forgekit:go", task)), task);
  assert.equal(record("/forgekit:go"), "");
  assert.equal(record(expanded("/forgekit:go")), "");
  const route = "/health should return 200 after the deploy of the api";
  assert.equal(record(route), route);
  assert.equal(record("<task-notification>x</task-notification>"), "");
});
