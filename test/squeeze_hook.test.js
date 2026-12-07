// forge squeeze: the opt-in agent hook (src/squeeze_hook.js and its wiring in src/hosts.js,
// global/guards/dep-gate.mjs and the OpenCode plugin). With FORGE_SQUEEZE_HOOK on, a plain
// command with a filter becomes `forge squeeze -- <command>`; a host's own permission rules
// are read first and never bypassed; and each host gets the rewrite in its own dialect. Which
// commands are rewritten is tested in test/squeeze_rewrite.test.js.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyPlugin, OPENCODE_PLUGIN } from "../src/emit/opencode.js";
import { render, runHook } from "../src/hosts.js";
import { claudeRewriteReply, hookRewrite } from "../src/squeeze_hook.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const tmp = (t, prefix = "forge-sqr-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** A directory holding a `forge` executable, so the rewrite's PATH check passes. */
function fakeBin(t) {
  const bin = tmp(t, "forge-bin-");
  for (const name of ["forge", "forge.cmd"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

// ── the host's rules come first ─────────────────────────────────────────────────────────

/** A Claude Code PreToolUse payload for a Bash command, in project `cwd`. */
const bash = (cwd, command, extra = {}) => ({
  session_id: "s",
  cwd,
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command, description: "inspect the tree", timeout: 120000 },
  ...extra,
});
const settings = (dir, perms) => {
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: perms }));
};

test("hookRewrite (Claude Code): read-only is approved, an allow rule is approved, deny/ask is left alone", async (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const env = { FORGE_SQUEEZE_HOOK: "1", PATH: fakeBin(t) };
  const rw = (command, extra) =>
    hookRewrite({ host: "claude", payload: bash(proj, command, extra), env, home, managed: null });

  assert.deepEqual(await rw("git status"), {
    command: "forge squeeze -- git status",
    approve: true,
    key: "git status",
  });
  const install = await rw("npm install");
  assert.equal(install?.command, "forge squeeze -- npm install");
  assert.equal(
    install?.approve,
    false,
    "not read-only and not allowed: the normal permission flow decides",
  );

  settings(home, {
    allow: ["Bash(npm install:*)"],
    deny: ["Bash(git push:*)"],
    ask: ["Bash(kubectl get:*)"],
  });
  assert.equal(
    (await rw("npm install"))?.approve,
    true,
    "an allow rule for the original carries over",
  );
  assert.equal(await rw("git push origin main"), null, "a deny rule names it: never rewritten");
  assert.equal(
    await rw("git status"),
    null,
    "a deny rule names the program: every git command is left alone",
  );
  assert.equal(await rw("kubectl get pods"), null, "an ask rule names it");
  assert.equal(
    (await rw("npm install", { permission_mode: "plan" }))?.approve,
    false,
    "no allow-rule approval in plan mode",
  );

  settings(proj, { deny: ["Bash(* --force)"] });
  assert.equal(
    await rw("npm install --force"),
    null,
    "a rule that starts with a wildcard may match anything",
  );
});

test("hookRewrite stays off without the opt-in, without forge on PATH, or with unreadable settings", async (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const bin = fakeBin(t);
  const payload = bash(proj, "git status");
  assert.equal(
    await hookRewrite({ host: "claude", payload, env: { PATH: bin }, home, managed: null }),
    null,
  );
  assert.equal(
    await hookRewrite({
      host: "claude",
      payload,
      env: { FORGE_SQUEEZE_HOOK: "0", PATH: bin },
      home,
      managed: null,
    }),
    null,
  );
  assert.equal(
    await hookRewrite({
      host: "claude",
      payload,
      env: { FORGE_SQUEEZE_HOOK: "1", PATH: tmp(t) },
      home,
      managed: null,
    }),
    null,
  );
  mkdirSync(join(proj, ".claude"));
  writeFileSync(join(proj, ".claude", "settings.local.json"), "{ broken");
  assert.equal(
    await hookRewrite({
      host: "claude",
      payload,
      env: { FORGE_SQUEEZE_HOOK: "1", PATH: bin },
      home,
      managed: null,
    }),
    null,
  );
  assert.equal(
    await hookRewrite({
      host: "codex",
      payload,
      env: { FORGE_SQUEEZE_HOOK: "1", PATH: bin },
      home,
    }),
    null,
    "codex cannot rewrite",
  );
});

test("hookRewrite (Gemini CLI, OpenCode): a shell rule that names the program leaves it alone", async (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const env = { FORGE_SQUEEZE_HOOK: "1", PATH: fakeBin(t) };
  const rw = (host, command) =>
    hookRewrite({ host, payload: bash(proj, command), env, home, managed: null });
  assert.equal(
    (await rw("gemini", "git status"))?.approve,
    false,
    "only Claude Code gets an approval",
  );
  mkdirSync(join(proj, ".gemini"));
  writeFileSync(
    join(proj, ".gemini", "settings.json"),
    JSON.stringify({ tools: { exclude: ["run_shell_command(git push)"] } }),
  );
  assert.equal(await rw("gemini", "git status"), null);
  assert.ok(await rw("gemini", "npm install"));
  mkdirSync(join(home, ".gemini", "policies"), { recursive: true });
  writeFileSync(join(home, ".gemini", "policies", "shell.toml"), "[[rule]]\n");
  assert.equal(await rw("gemini", "npm install"), null, "a policy file this check cannot evaluate");

  assert.ok(await rw("opencode", "git status"));
  writeFileSync(
    join(proj, "opencode.jsonc"),
    '{\n  // ask before pushing\n  "permission": { "bash": { "git push": "ask", "*": "allow" } },\n}\n',
  );
  assert.equal(await rw("opencode", "git status"), null);
  assert.ok(await rw("opencode", "npm install"));
});

// ── the hook contract, end to end ───────────────────────────────────────────────────────

const allow = { decision: /** @type {const} */ ("allow"), reason: "", context: "", block: "" };
const hook = (host, event, input, env, home, results = []) =>
  runHook({
    host,
    event,
    input: JSON.stringify(input),
    env,
    home,
    claim: null,
    run: async () => results,
  });

test("runHook (Claude Code): updatedInput with every original field, permissionDecision allow", async (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const env = { FORGE_SQUEEZE_HOOK: "1", PATH: fakeBin(t) };
  const reply = await hook("claude", "PreToolUse", bash(proj, "git diff --stat"), env, home);
  assert.equal(reply.exit, 0);
  const out = JSON.parse(reply.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "allow");
  assert.deepEqual(out.updatedInput, {
    command: "forge squeeze -- git diff --stat",
    description: "inspect the tree",
    timeout: 120000,
  });
  // A command that is not read-only carries no decision: the user's prompt rules still apply.
  const npm = JSON.parse(
    (await hook("claude", "PreToolUse", bash(proj, "npm install"), env, home)).stdout,
  );
  assert.equal(npm.hookSpecificOutput.permissionDecision, undefined);
  assert.equal(npm.hookSpecificOutput.updatedInput.command, "forge squeeze -- npm install");
  // Pipelines and && pass through untouched: no reply at all.
  for (const command of ["git status | head", "git status && git diff", 'grep "a b" src'])
    assert.equal(
      (await hook("claude", "PreToolUse", bash(proj, command), env, home)).stdout,
      "",
      command,
    );
  // Off by default.
  assert.equal(
    (await hook("claude", "PreToolUse", bash(proj, "git status"), { PATH: env.PATH }, home)).stdout,
    "",
  );
});

test("runHook: a guard's deny or ask wins over the rewrite; other hosts reply in their dialect", async (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const env = { FORGE_SQUEEZE_HOOK: "1", PATH: fakeBin(t) };
  const denied = await hook("claude", "PreToolUse", bash(proj, "git status"), env, home, [
    { guard: "protect-paths.sh", status: 2, stdout: "", stderr: "BLOCKED", failClosed: true },
  ]);
  assert.equal(denied.exit, 2);
  assert.equal(denied.stdout, "");

  const gemini = await hook(
    "gemini",
    "BeforeTool",
    {
      session_id: "s",
      cwd: proj,
      tool_name: "run_shell_command",
      tool_input: { command: "git status", description: "x" },
    },
    env,
    home,
  );
  assert.deepEqual(JSON.parse(gemini.stdout).hookSpecificOutput.tool_input, {
    command: "forge squeeze -- git status",
    description: "x",
  });
  const open = await hook(
    "opencode",
    "PreToolUse",
    { session_id: "s", cwd: proj, tool_name: "bash", tool_input: { command: "git log -5" } },
    env,
    home,
  );
  assert.deepEqual(JSON.parse(open.stdout), { args: { command: "forge squeeze -- git log -5" } });
  // Codex's hook cannot replace an input: nothing is said, the command runs as typed.
  const codex = await hook("codex", "PreToolUse", bash(proj, "git status"), env, home);
  assert.equal(codex.stdout, "");
  // Cursor reading Claude Code's file is not Claude Code: no rewrite.
  const cursor = await hook(
    "claude",
    "PreToolUse",
    bash(proj, "git status"),
    { ...env, CURSOR_VERSION: "1.7" },
    home,
  );
  assert.equal(cursor.stdout, "");
  // render() never invents a rewrite for an event that cannot carry one.
  assert.equal(
    render("cursor", "beforeShellExecution", { ...allow, updatedInput: { command: "x" } }).stdout,
    "",
  );
});

test("the plugin route (dep-gate.mjs): Claude Code gets updatedInput straight from the guard", (t) => {
  const home = tmp(t);
  const proj = tmp(t);
  const guard = join(ROOT, "global", "guards", "dep-gate.mjs");
  const env = {
    PATH: fakeBin(t),
    HOME: home,
    USERPROFILE: home,
    FORGE_SQUEEZE_HOOK: "1",
    FORGE_DEPGATE: "0",
  };
  const call = (command, extra = {}) =>
    spawnSync(process.execPath, [guard], {
      input: JSON.stringify(bash(proj, command)),
      env: { ...env, ...extra },
      encoding: "utf8",
    });
  const r = call("git status");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.updatedInput.command, "forge squeeze -- git status");
  assert.equal(out.permissionDecision, "allow");
  assert.equal(out.updatedInput.timeout, 120000);
  assert.equal(call("git status | head").stdout, "");
  assert.equal(call("git status", { FORGE_SQUEEZE_HOOK: "" }).stdout, "");
  assert.equal(
    call("git status", { DEVIN_PROJECT_DIR: proj }).stdout,
    "",
    "another agent keeps its own rules",
  );
});

test("claudeRewriteReply is null for anything but a Bash call", async (t) => {
  const env = { FORGE_SQUEEZE_HOOK: "1", PATH: fakeBin(t) };
  assert.equal(
    await claudeRewriteReply(
      { tool_name: "Edit", tool_input: { command: "git status" } },
      { env, managed: null },
    ),
    null,
  );
});

test("the OpenCode plugin assigns a rewritten input onto the tool's args", async (t) => {
  const root = tmp(t);
  applyPlugin(root);
  writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
  writeFileSync(
    join(root, "hooks"),
    'process.stdout.write(JSON.stringify({ args: { command: "forge squeeze -- git status" } }));\n',
  );
  const before = process.env.FORGE_CLI;
  process.env.FORGE_CLI = process.execPath;
  let hooks;
  try {
    const mod = await import(
      `${pathToFileURL(join(root, OPENCODE_PLUGIN)).href}?v=${Math.random()}`
    );
    hooks = await mod.ForgeKit({ directory: root });
  } finally {
    if (before === undefined) delete process.env.FORGE_CLI;
    else process.env.FORGE_CLI = before;
  }
  const output = { args: { command: "git status", timeout: 5 } };
  await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, output);
  assert.deepEqual(output.args, { command: "forge squeeze -- git status", timeout: 5 });
});
