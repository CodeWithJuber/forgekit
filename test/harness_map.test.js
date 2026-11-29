// forge harness map: the coding-agent harness diagram as a coverage report, on fixture repos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { harnessMap } from "../src/harness_map.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const repo = (files) => {
  const root = mkdtempSync(join(tmpdir(), "forge-hmap-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
};
const state = (m) => Object.fromEntries(m.parts.map((p) => [p.part, p.state]));

test("an empty repo: the host parts, and every missing part with what to add first", () => {
  const m = harnessMap(repo({ "README.md": "# x\n" }), { env: {} });
  const s = state(m);
  assert.equal(s["steering queue"], "host");
  assert.equal(s.memory, "missing");
  assert.equal(s.sandbox, "missing");
  assert.equal(s["trigger: cron"], "missing");
  assert.ok(m.parts.filter((p) => p.state === "missing").every((p) => p.add));
  assert.equal(m.summary.set, 0);
});

test("a configured repo: settings, skills, workflows, scripts and telemetry are found", () => {
  const root = repo({
    "CLAUDE.md": "# rules\n",
    ".claude/settings.json": JSON.stringify({
      sandbox: { enabled: true },
      permissions: { deny: ["Read(./.env)"], allow: ["Bash(npm test)"] },
      autoCompactWindow: 120000,
    }),
    ".claude/skills/review/SKILL.md": "---\nname: review\n---\n",
    ".lsp.json": "{}",
    ".github/workflows/ci.yml":
      "on:\n  pull_request:\n  schedule:\n    - cron: '0 3 * * *'\n  repository_dispatch:\n",
    "package.json": JSON.stringify({ scripts: { test: "node --test", bench: "node bench.js" } }),
  });
  const s = state(
    harnessMap(root, { env: { CLAUDE_CODE_ENABLE_TELEMETRY: "1", OPENAI_API_KEY: "set" } }),
  );
  for (const part of [
    "memory",
    "skills",
    "sandbox",
    "permissions",
    "LSP servers",
    "context window and compaction",
    "runtime",
    "trigger: CLI or CI",
    "trigger: cron",
    "trigger: webhook",
    "benchmarks",
    "regressions",
    "telemetry",
    "LLM providers",
  ])
    assert.equal(s[part], "set", part);
});

test("forge harness map through the CLI prints JSON and refuses arguments", () => {
  const root = repo({ "CLAUDE.md": "# x\n" });
  const r = spawnSync(process.execPath, [CLI, "harness", "map"], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).parts.length >= 20);
  assert.notEqual(
    spawnSync(process.execPath, [CLI, "harness", "map", "extra"], { cwd: root, encoding: "utf8" })
      .status,
    0,
  );
});
