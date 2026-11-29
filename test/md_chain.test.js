// forge md: the AGENTS.md -> CLAUDE.md -> SKILL.md -> spec -> plan -> tasks chain, each file
// marked needed or optional for the repository, with the checks its own docs call for.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mdChain, namedCommands } from "../src/md_chain.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "forge-md-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
const row = (r, file) => r.rows.find((x) => x.file === file);
const PKG = JSON.stringify({ scripts: { test: "node --test", lint: "biome check" } });
const LONG =
  "Run the tests before every commit and keep each change small enough to review in one sitting.";

test("namedCommands: npm, pnpm, yarn and make commands from code spans and fenced blocks", () => {
  const text =
    "Run `npm test` and `npm run lint`.\n\n```bash\n$ pnpm build && make release\nyarn install\n```\n";
  assert.deepEqual(
    namedCommands(text).map((c) => `${c.tool}:${c.name}`),
    ["npm:test", "npm:lint", "npm:build", "make:release"],
  );
});

test("a commands that AGENTS.md names but the repo lacks is an error", () => {
  const r = mdChain(
    repo({
      "package.json": PKG,
      "AGENTS.md": "# Rules\n\nRun `npm test` and `npm run typecheck`.\n",
    }),
  );
  assert.deepEqual(
    row(r, "AGENTS.md").findings.map((f) => f.message),
    ['names `npm run typecheck`, but package.json has no "typecheck" script'],
  );
  assert.equal(r.ok, false);
});

test("CLAUDE.md beside AGENTS.md: importing it is clean; copying it is an error", () => {
  const agents = `# Rules\n\n${LONG}\n\nRun \`npm test\`.\n`;
  const good = mdChain(
    repo({
      "package.json": PKG,
      "AGENTS.md": agents,
      "CLAUDE.md": "@AGENTS.md\n\n## Claude Code\n\nUse plan mode for billing.\n",
    }),
  );
  assert.deepEqual(row(good, "CLAUDE.md").findings, []);
  assert.equal(good.ok, true);
  const copied = mdChain(
    repo({ "package.json": PKG, "AGENTS.md": agents, "CLAUDE.md": `# Claude\n\n${LONG}\n` }),
  );
  assert.match(
    row(copied, "CLAUDE.md").findings[0].message,
    /copies 1 paragraph\(s\) of AGENTS\.md/,
  );
  const long = mdChain(repo({ "CLAUDE.md": "line\n".repeat(260) }));
  assert.match(row(long, "CLAUDE.md").findings[0].message, /261 lines/);
});

test("AGENTS.md is needed when another agent works here, optional for Claude Code alone", () => {
  const claudeOnly = mdChain(repo({ "CLAUDE.md": "# Rules\n" }));
  assert.equal(row(claudeOnly, "AGENTS.md").needed, "optional");
  assert.equal(claudeOnly.ok, true);
  const withCodex = mdChain(repo({ "CLAUDE.md": "# Rules\n", ".codex/config.toml": "" }));
  assert.equal(row(withCodex, "AGENTS.md").needed, "yes");
  assert.deepEqual(withCodex.missing, ["AGENTS.md"]);
  const nothing = mdChain(repo({}));
  assert.match(row(nothing, "AGENTS.md").findings[0].message, /agents start with no project rules/);
});

test("skills need a name that matches the folder and a description; spec, plan, tasks per change", () => {
  const r = mdChain(
    repo({
      "AGENTS.md": "# Rules\n\nRun `make test`.\n",
      Makefile: "test:\n\tnode --test\n",
      ".claude/skills/good/SKILL.md":
        "---\nname: good\ndescription: Does a thing. Use when asked.\n---\n# Good\n",
      ".claude/skills/odd/SKILL.md": "---\nname: other\n---\n# Odd\n",
      "intent/2026-11-29-claims/intent.md": "# Claims\n",
      "intent/2026-11-29-claims/spec.md": "# Spec\n",
    }),
  );
  assert.deepEqual(
    row(r, "SKILL.md").findings.map((f) => f.message),
    [
      'odd: its name is "other", not its folder\'s',
      "odd: no description, so no agent knows when to load it",
    ],
  );
  assert.equal(row(r, "spec.md").present, true);
  assert.equal(row(r, "plan.md").needed, "yes");
  assert.match(row(r, "plan.md").findings[0].message, /2026-11-29-claims has no plan\.md yet/);
  assert.deepEqual(r.missing, ["plan.md", "tasks.md"]);
});

test("cli: exit 0 when the chain holds, 1 otherwise; --json", () => {
  const good = repo({
    "package.json": PKG,
    "AGENTS.md": "# Rules\n\nRun `npm test`.\n",
    "CLAUDE.md": "@AGENTS.md\n",
  });
  const ok = spawnSync(process.execPath, [CLI, "md"], { cwd: good, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /the chain holds/);
  const bad = spawnSync(process.execPath, [CLI, "md", "--json"], {
    cwd: repo({ "AGENTS.md": "Run `npm run x`.\n" }),
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).errors, 1);
  assert.equal(
    spawnSync(process.execPath, [CLI, "md", "--bogus"], { cwd: good, encoding: "utf8" }).status,
    1,
  );
});

test("review fixes: tool built-ins, make flags, multi-target lines and workspace scripts", () => {
  const r = mdChain(
    repo({
      "package.json": JSON.stringify({ workspaces: ["packages/*"], scripts: {} }),
      "packages/web/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
      Makefile: "build test: deps\n\tnode x\n",
      "AGENTS.md":
        "# Rules\n\n`pnpm exec tsc`, `yarn upgrade`, `pnpm build`, `make -j4 build`, `make -C sub test`.\n",
    }),
  );
  assert.deepEqual(row(r, "AGENTS.md").findings, [], "no false positives");
});
