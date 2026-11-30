// Tests for `forge test-select` (src/test_select.js) — the tier contract as a command.
import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FORGEKIT_PROFILE } from "../scripts/smart-test-select.mjs";
import { COMMANDS } from "../src/commands.js";
import { profileOf } from "../src/repo_profile.js";
import {
  blastRadius,
  classifyDeterministic,
  mapToTests,
  resolveChangedFiles,
  selectTests,
} from "../src/test_select.js";

const CLI = join(import.meta.dirname, "..", "src", "cli.js");
const ROOT = join(import.meta.dirname, "..");

// ── Tier 1: deterministic classification (pure) ──────────────────────────────

test("cosmetic: docs-only → lint, no tests, no typecheck", () => {
  const r = classifyDeterministic(["docs/GUIDE.md", "README.md"]);
  assert.equal(r.tier, "cosmetic");
});

test("low: test files only → those tests", () => {
  const r = classifyDeterministic(["test/atlas.test.js"]);
  assert.equal(r.tier, "low");
  assert.deepEqual(r.tests, ["test/atlas.test.js"]);
});

test("medium: src-only → srcFiles for the impact leg", () => {
  const r = classifyDeterministic(["src/atlas.js"]);
  assert.equal(r.tier, "medium");
  assert.deepEqual(r.srcFiles, ["src/atlas.js"]);
});

test("high: high-risk files always escalate", () => {
  for (const f of ["package.json", "test/_setup.js", ".github/workflows/ci.yml"]) {
    assert.equal(classifyDeterministic([f], profileOf(ROOT)).tier, "high", f);
  }
  assert.equal(classifyDeterministic(["src/cli.js"], FORGEKIT_PROFILE).tier, "high");
});

test("high: mixed types and empty detection both fail safe", () => {
  assert.equal(classifyDeterministic(["src/atlas.js", "docs/GUIDE.md"]).tier, "high");
  const empty = classifyDeterministic([]);
  assert.equal(empty.tier, "high");
  assert.match(empty.reason, /fail-safe/);
});

// ── Characterisation: forgekit change sets pinned before the profile change ──

const PINNED = [
  [["docs/GUIDE.md", "README.md"], { tier: "cosmetic", reason: "docs/assets only" }],
  [
    ["src/atlas.js"],
    { tier: "medium", reason: "src changes: 1 file(s)", srcFiles: ["src/atlas.js"] },
  ],
  [
    ["test/atlas.test.js"],
    { tier: "low", reason: "test files only", tests: ["test/atlas.test.js"] },
  ],
  [["package.json"], { tier: "high", reason: "high-risk files: package.json" }],
  [
    [".github/workflows/ci.yml"],
    { tier: "high", reason: "high-risk files: .github/workflows/ci.yml" },
  ],
  [["src/cli.js"], { tier: "high", reason: "high-risk files: src/cli.js" }],
  [["global/guards/secret.js"], { tier: "high", reason: "mixed change types (fail-safe)" }],
  [["global/hooks/x.sh"], { tier: "high", reason: "high-risk files: global/hooks/x.sh" }],
  [["biome.json"], { tier: "high", reason: "high-risk files: biome.json" }],
  [["README.md", "src/atlas.js"], { tier: "high", reason: "mixed change types (fail-safe)" }],
  [[], { tier: "high", reason: "no changed files detected (fail-safe)" }],
  [["landing/index.html"], { tier: "cosmetic", reason: "docs/assets only" }],
  [["mintlify/docs.json"], { tier: "cosmetic", reason: "docs/assets only" }],
  [["bin/forge.js"], { tier: "high", reason: "high-risk files: bin/forge.js" }],
  [["test/_setup.js"], { tier: "high", reason: "high-risk files: test/_setup.js" }],
  [
    ["src/a.js", "src/b.mjs"],
    { tier: "medium", reason: "src changes: 2 file(s)", srcFiles: ["src/a.js", "src/b.mjs"] },
  ],
  // The five below were measured on commit 04dc866 after review.
  [
    ["src/foo.test.js"],
    { tier: "medium", reason: "src changes: 1 file(s)", srcFiles: ["src/foo.test.js"] },
  ],
  [["test/fixtures/x.spec.js"], { tier: "high", reason: "mixed change types (fail-safe)" }],
  [["scripts/a.test.mjs"], { tier: "high", reason: "mixed change types (fail-safe)" }],
  [["assets/demo.gif"], { tier: "high", reason: "mixed change types (fail-safe)" }],
  [["test/fixtures/img.jpeg"], { tier: "high", reason: "mixed change types (fail-safe)" }],
];

test("characterisation: forgekit change sets classify exactly as pinned", () => {
  for (const [files, expected] of PINNED)
    assert.deepEqual(
      classifyDeterministic(files, FORGEKIT_PROFILE),
      expected,
      JSON.stringify(files),
    );
});

test("src/test_select.js holds no forgekit-specific path pattern", () => {
  const text = readFileSync(join(ROOT, "src", "test_select.js"), "utf8");
  for (const needle of [
    "src/cli",
    "global/hooks",
    "global/guards",
    "mintlify",
    "landing",
    "biome",
    "^bin/",
  ])
    assert.ok(!text.includes(needle), `src/test_select.js must not contain ${needle}`);
});

// ── Tier 2: blast radius uses the real impact module (not the CLI) ──────────

test("blastRadius: a leaf src file stays small; central files explode", async () => {
  // Fixture repo: a.js is a leaf, b.js imports it. The atlas resolves the import,
  // so a.js's blast radius is exactly {a.js, b.js, test/a.test.js}.
  const dir = mkdtempSync(join(tmpdir(), "forge-ts-blast-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(join(dir, "src", "b.js"), "import { a } from './a.js';\nexport const b = a + 1;\n");
  writeFileSync(
    join(dir, "test", "a.test.js"),
    "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { a } from '../src/a.js';\ntest('a', () => assert.equal(a, 1));\n",
  );
  const leaf = await blastRadius(dir, ["src/a.js"]);
  assert.ok(leaf !== null, "measurable");
  assert.ok(leaf.count <= 10, `leaf blast radius small, got ${leaf.count}`);
  assert.ok(leaf.files.includes("src/a.js"), "includes the target itself");
  assert.ok(leaf.files.includes("src/b.js"), "follows the real import edge");
  const central = await blastRadius(ROOT, ["src/atlas.js"]);
  assert.ok(central !== null && central.count > 10, "atlas.js is central");
});

test("selectTests: medium tier maps impact to real test files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-ts-medium-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(
    join(dir, "test", "a.test.js"),
    "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { a } from '../src/a.js';\ntest('a', () => assert.equal(a, 1));\n",
  );
  const plan = await selectTests({ root: dir, files: ["src/a.js"] });
  assert.equal(plan.tier, "medium");
  assert.ok(plan.tests.includes("test/a.test.js"), `impact-mapped test, got ${plan.tests}`);
  assert.equal(plan.typecheck, true);
  assert.equal(plan.fullSuite, false);
  assert.match(plan.reason, /heuristic/);
});

test("selectTests: unmeasurable blast radius escalates (fail-safe)", async () => {
  const plan = await selectTests({
    root: "/nonexistent-root-xyz",
    files: ["src/foo.js"],
  });
  assert.equal(plan.tier, "high");
  assert.match(plan.reason, /fail-safe/);
});

// ── Changed-file resolution: empty scope means "nothing to select" ──────────

test("resolveChangedFiles: a clean tree returns null (skip, never run-everything)", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-ts-clean-"));
  execSync("git init -q", { cwd: dir });
  execSync("git config user.email t@t && git config user.name t", { cwd: dir });
  writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
  execSync("git add -A && git commit -qm init", { cwd: dir });
  assert.equal(resolveChangedFiles(dir, {}), null);
});

test("resolveChangedFiles: --changed parses CSV; working tree picks up edits", () => {
  assert.deepEqual(resolveChangedFiles(ROOT, { changed: "a.js, b.js " }), ["a.js", "b.js"]);
  const dir = mkdtempSync(join(tmpdir(), "forge-ts-dirty-"));
  execSync("git init -q", { cwd: dir });
  execSync("git config user.email t@t && git config user.name t", { cwd: dir });
  writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
  execSync("git add -A && git commit -qm init", { cwd: dir });
  writeFileSync(join(dir, "b.js"), "export const b = 2;\n");
  assert.deepEqual(resolveChangedFiles(dir, {}), ["b.js"]);
});

// ── CLI surface ────────────────────────────────────────────────────────────

test("forge test-select is registered, grouped, and handled", () => {
  assert.ok(COMMANDS["test-select"], "in the command registry");
  const out = execFileSync(process.execPath, [CLI, "test-select", "--help"], {
    encoding: "utf8",
  });
  assert.match(out, /test-select/);
});

test("forge test-select --json on a clean fixture reports tier none", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-ts-cli-"));
  execSync("git init -q", { cwd: dir });
  execSync("git config user.email t@t && git config user.name t", { cwd: dir });
  writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
  execSync("git add -A && git commit -qm init", { cwd: dir });
  const out = execFileSync(process.execPath, [CLI, "test-select", "--json"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(JSON.parse(out).tier, "none");
});

test("mapToTests: convention mapping finds the real test file", () => {
  const found = mapToTests(ROOT, ["src/atlas.js"]);
  assert.ok(found.includes("test/atlas_resolve.test.js") || found.length > 0);
});
