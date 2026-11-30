// Tests for src/repo_profile.js — the per-repository patterns `forge test-select` classifies by.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DEFAULT_PROFILE, profileOf } from "../src/repo_profile.js";
import { LOCKFILE_MANAGERS } from "../src/stack.js";
import { classifyDeterministic } from "../src/test_select.js";

/** Build a throwaway repository from a `{path: contents}` map. */
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "forge-profile-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}
const matches = (patterns, f) => patterns.some((p) => p.test(f));

const js = () => repo({ "package.json": '{"name":"x","devDependencies":{"vitest":"1"}}' });
const py = () => repo({ "pyproject.toml": "[project]\nname='x'\n[tool.pytest]\n" });
const go = () => repo({ "go.mod": "module example.com/x\n\ngo 1.22\n" });

test("profileOf: JavaScript repository", () => {
  const p = profileOf(js());
  assert.deepEqual(Object.keys(p).sort(), ["cosmetic", "highRisk", "src", "test"]);
  assert.ok(matches(p.src, "src/app.ts"));
  assert.ok(matches(p.test, "src/app.test.ts"));
  assert.ok(matches(p.cosmetic, "docs/guide.md"));
  for (const f of [
    "package.json",
    "package-lock.json",
    ".github/workflows/ci.yml",
    "tsconfig.json",
  ])
    assert.ok(matches(p.highRisk, f), f);
});

test("profileOf: Python repository", () => {
  const p = profileOf(py());
  assert.ok(matches(p.src, "pkg/mod.py"));
  assert.ok(!matches(p.src, "pkg/mod.go"));
  assert.ok(matches(p.test, "tests/test_mod.py"));
  for (const f of ["pyproject.toml", "uv.lock", "requirements-dev.txt", "tests/conftest.py"])
    assert.ok(matches(p.highRisk, f), f);
});

test("profileOf: Go repository", () => {
  const p = profileOf(go());
  assert.ok(matches(p.src, "internal/server.go"));
  assert.ok(matches(p.test, "internal/server_test.go"));
  for (const f of ["go.mod", "go.sum", ".github/workflows/test.yml"])
    assert.ok(matches(p.highRisk, f), f);
});

test("profileOf: undetected stack falls back to the fail-safe generic shape", () => {
  const p = profileOf(repo({ "notes.txt": "hello" }));
  assert.deepEqual(p.src, DEFAULT_PROFILE.src);
  assert.ok(matches(p.highRisk, "package.json"));
  assert.ok(matches(p.highRisk, ".github/workflows/ci.yml"));
});

test("profileOf: nothing the repository's config says can lower the risk", () => {
  const dir = repo({
    "go.mod": "module x\n",
    ".forge/forge.config.json": JSON.stringify({ testSelect: { cosmetic: ["."] } }),
  });
  assert.equal(classifyDeterministic(["internal/server.go"], profileOf(dir)).tier, "medium");
});

test("forge config files are high risk in every profile", () => {
  for (const p of [DEFAULT_PROFILE, profileOf(js()), profileOf(py()), profileOf(go())])
    for (const f of [".forge/forge.config.json", ".forge/config.json"])
      assert.equal(classifyDeterministic([f], p).tier, "high", f);
});

test("FR-010: every lockfile the package-manager resolver reads is high risk, at any depth", () => {
  assert.ok(LOCKFILE_MANAGERS.length >= 6);
  for (const p of [DEFAULT_PROFILE, profileOf(js()), profileOf(py()), profileOf(go())])
    for (const [file] of LOCKFILE_MANAGERS)
      for (const path of [file, `packages/web/${file}`])
        assert.equal(classifyDeterministic([path], p).tier, "high", path);
  for (const f of ["bun.lock", "bun.lockb", "npm-shrinkwrap.json"])
    assert.ok(matches(DEFAULT_PROFILE.highRisk, f), f);
});

test("fail-safe: nothing detected never classifies a source-looking file below medium", () => {
  const p = profileOf(repo({ "notes.txt": "hello" }));
  assert.equal(classifyDeterministic(["lib/thing.rb"], p).tier, "medium");
  for (const f of ["package-lock.json", "go.sum", ".github/workflows/ci.yml"])
    assert.equal(classifyDeterministic([f], p).tier, "high", f);
});

test("fail-safe: a repository path that cannot be read gives the generic profile", () => {
  const p = profileOf(join(tmpdir(), "forge-profile-does-not-exist"));
  assert.equal(classifyDeterministic(["lib/thing.rb"], p).tier, "medium");
  assert.equal(classifyDeterministic(["package.json"], p).tier, "high");
});

test("classify: one source file changed in a Python repository is medium", () => {
  const r = classifyDeterministic(["pkg/mod.py"], profileOf(py()));
  assert.equal(r.tier, "medium");
  assert.deepEqual(r.srcFiles, ["pkg/mod.py"]);
});

test("classify: one source file changed in a Go repository is medium", () => {
  const r = classifyDeterministic(["internal/server.go"], profileOf(go()));
  assert.equal(r.tier, "medium");
  assert.deepEqual(r.srcFiles, ["internal/server.go"]);
});

test("classify: manifests, tests and mixed changes keep their tiers outside JavaScript", () => {
  const python = profileOf(py());
  assert.equal(classifyDeterministic(["pyproject.toml"], python).tier, "high");
  assert.equal(classifyDeterministic(["tests/test_mod.py"], python).tier, "low");
  assert.equal(classifyDeterministic(["pkg/mod.py", "README.md"], python).tier, "high");
  const golang = profileOf(go());
  assert.equal(classifyDeterministic(["go.sum"], golang).tier, "high");
  assert.equal(classifyDeterministic(["a/b_test.go"], golang).tier, "low");
});
