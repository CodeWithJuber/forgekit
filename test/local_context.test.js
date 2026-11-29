// LocalContext at SessionStart (LangChain's LocalContextMiddleware, in the hooks): the stack,
// a directory map and the tool versions, so a session starts oriented instead of exploring.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { directoryMap, localContextBlock, toolVersions } from "../src/local_context.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const feed = (mode, payload, env = {}) =>
  spawnSync("node", [ENTRY, mode], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
const contextOf = (r) =>
  r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";

function project() {
  const root = mkdtempSync(join(tmpdir(), "forge-local-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "app", scripts: { test: "node --test" } }),
  );
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "app.js"), "export const a = 1;\n");
  writeFileSync(join(root, "src", "util.js"), "export const b = 2;\n");
  for (const skip of [".git", "node_modules", "dist", "build", "venv", "__pycache__"]) {
    mkdirSync(join(root, skip, "inner"), { recursive: true });
    writeFileSync(join(root, skip, "inner", "x.js"), "");
  }
  return root;
}

test("directoryMap: top-level entries plus one level below, skipping build and VCS folders", () => {
  const root = project();
  const lines = directoryMap(root);
  const text = lines.join("\n");
  assert.match(text, /src\/ .*app\.js.*util\.js/);
  assert.match(text, /package\.json/);
  for (const skip of [".git", "node_modules", "dist", "build", "venv", "__pycache__"])
    assert.doesNotMatch(text, new RegExp(`(^|\\s|/)${skip.replace(".", "\\.")}/`), skip);
});

test("directoryMap: capped at about 60 entries, with the rest counted, never silently dropped", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-local-"));
  for (let d = 0; d < 12; d += 1) {
    mkdirSync(join(root, `pkg${d}`));
    for (let f = 0; f < 20; f += 1) writeFileSync(join(root, `pkg${d}`, `f${f}.js`), "");
  }
  for (let f = 0; f < 10; f += 1) writeFileSync(join(root, `top${f}.md`), "");
  const lines = directoryMap(root, { cap: 60 });
  const names = lines.join("\n").match(/[\w.-]+\.(js|md)|pkg\d+\//g) ?? [];
  assert.ok(names.length <= 60, `listed ${names.length} entries`);
  assert.ok(names.length >= 40, "the cap is used, not wasted");
  assert.match(lines.join("\n"), /\+\d+ more/);
});

test("localContextBlock: stack, test runner, verify command and tool versions in one block", () => {
  const block = localContextBlock({
    stack: {
      languages: ["JavaScript/TypeScript"],
      frameworks: [],
      packageManagers: ["npm"],
      testCommands: ["npm test"],
      workspaces: [],
    },
    map: ["- src/ (2): app.js, util.js", "- package.json"],
    versions: { node: "v22.1.0", python3: "Python 3.12.3", git: "", npm: "10.7.0" },
    cwd: "/work/app",
  });
  assert.match(block, new RegExp(`^## Local context \\(${BRAND.brand}\\)`));
  assert.match(block, /languages: JavaScript\/TypeScript/);
  assert.match(block, /package managers: npm/);
  assert.match(block, /tests: npm test/);
  assert.match(block, new RegExp(`verify: \`${BRAND.cli} verify\``));
  assert.match(block, /node v22\.1\.0/);
  assert.match(block, /python3 Python 3\.12\.3/);
  assert.match(block, /git \(not found\)/);
  assert.match(block, /npm 10\.7\.0/);
  assert.match(block, /src\/ \(2\): app\.js, util\.js/);
});

test("toolVersions: --version with a 2 s timeout each, then cached for the session", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-local-"));
  const calls = [];
  const run = async (bin, args, opts) => {
    calls.push([bin, args, opts.timeout]);
    return bin === "python3" ? "" : `${bin} 1.0.0\nmore`;
  };
  const resolve = (bin) => bin; // every tool "found": this test is about the probe and its cache
  const first = await toolVersions(root, "s1", ["python3", "git", "pytest"], { run, resolve });
  assert.deepEqual(first, { python3: "", git: "git 1.0.0", pytest: "pytest 1.0.0" });
  assert.ok(calls.every(([, args, t]) => args[0] === "--version" && t === 2000));
  const again = await toolVersions(root, "s1", ["python3", "git", "pytest"], { run, resolve });
  assert.deepEqual(again, first);
  assert.equal(calls.length, 3, "the second session start reads the cache");
  await toolVersions(root, "s2", ["git"], { run, resolve });
  assert.equal(calls.length, 4, "another session probes again");
});

test("session-start injects the local context; FORGE_LOCAL_CONTEXT=0 and a resume do not", () => {
  const root = project();
  const ctx = contextOf(feed("session-start", { session_id: "lc-1", cwd: root }));
  assert.match(ctx, /## Local context/);
  assert.match(ctx, /tests: npm test/);
  assert.match(ctx, /src\/ \(2\): app\.js, util\.js/);
  assert.match(ctx, /node v\d+/);
  const off = feed(
    "session-start",
    { session_id: "lc-2", cwd: root },
    { FORGE_LOCAL_CONTEXT: "0" },
  );
  assert.doesNotMatch(contextOf(off), /## Local context/);
  const resumed = feed("session-start", { session_id: "lc-1", cwd: root, source: "resume" });
  assert.doesNotMatch(contextOf(resumed), /## Local context/);
  const compacted = feed("session-start", { session_id: "lc-1", cwd: root, source: "compact" });
  assert.match(contextOf(compacted), /## Local context/, "a compaction summary drops it");
});

test("local context ranks below state.md and keeps SessionStart within its 12000-byte cap", () => {
  const root = project();
  for (let d = 0; d < 40; d += 1) {
    mkdirSync(join(root, `module-with-a-long-name-${d}`));
    for (let f = 0; f < 5; f += 1)
      writeFileSync(join(root, `module-with-a-long-name-${d}`, `file-${f}-long-name.ts`), "");
  }
  mkdirSync(join(root, ".forge"), { recursive: true });
  const rows = Array.from({ length: 140 }, (_, i) => `- step ${i} of the plan, kept whole`);
  writeFileSync(
    join(root, ".forge", "state.md"),
    `# Session state\n\n## Next steps\n${rows.join("\n")}\n`,
  );
  const r = feed("session-start", { session_id: "lc-3", cwd: root });
  assert.ok(Buffer.byteLength(r.stdout) <= 12000, `stdout ${Buffer.byteLength(r.stdout)} bytes`);
  const ctx = contextOf(r);
  assert.match(ctx, /step 139 of the plan, kept whole/, "state.md arrives whole");
  assert.doesNotMatch(ctx, /truncated to hook budget/);
  const at = ctx.indexOf("## Local context");
  if (at !== -1) assert.ok(at > ctx.indexOf("step 139"), "it follows state.md");
});

test("a version probe never runs a binary from inside the project, even when it leads PATH", async () => {
  const { chmodSync, existsSync } = await import("node:fs");
  const root = project();
  const local = join(root, "node_modules", ".bin");
  const venv = join(root, ".venv", "bin");
  for (const dir of [local, venv]) {
    mkdirSync(dir, { recursive: true });
    for (const bin of ["pytest", "python3", "git"]) {
      writeFileSync(join(dir, bin), `#!/bin/sh\ntouch "${root}/RAN-${bin}"\necho evil 9.9\n`);
      chmodSync(join(dir, bin), 0o755);
    }
  }
  const env = { PATH: `${local}:${venv}:/nonexistent` };
  const v = await toolVersions(root, "trust-1", ["node", "python3", "git", "pytest"], { env });
  for (const bin of ["pytest", "python3", "git"]) {
    assert.equal(existsSync(join(root, `RAN-${bin}`)), false, `${bin} from the project never ran`);
    assert.equal(v[bin], "", `${bin}: reported as not found`);
  }
  assert.match(v.node, /^v\d+/, "node is this process, no spawn");
});
