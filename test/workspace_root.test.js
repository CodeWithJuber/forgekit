// src/workspace_root.js: the canonical working tree, a leaf with no project imports.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sourceWorkspaceRoot as fromSources } from "../src/sources.js";
import { sourceWorkspaceRoot } from "../src/workspace_root.js";

const dir = mkdtempSync(join(tmpdir(), "forge-workspace-root-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a subfolder resolves to the repository root; a nested repository stays its own", () => {
  const root = join(dir, "repo");
  const sub = join(root, "pkg", "nested");
  mkdirSync(sub, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: root });
  assert.equal(sourceWorkspaceRoot(sub), realpathSync(root));
  execFileSync("git", ["init", "-q"], { cwd: sub });
  assert.equal(sourceWorkspaceRoot(sub), realpathSync(sub));
});

test("a linked worktree's .git file marks its root", () => {
  const linked = join(dir, "linked", "src");
  mkdirSync(linked, { recursive: true });
  writeFileSync(join(dir, "linked", ".git"), "gitdir: /elsewhere/.git/worktrees/linked\n");
  assert.equal(sourceWorkspaceRoot(linked), realpathSync(join(dir, "linked")));
});

test("sources.js re-exports the same function, and the leaf imports nothing from src", () => {
  assert.equal(fromSources, sourceWorkspaceRoot);
  const text = readFileSync(new URL("../src/workspace_root.js", import.meta.url), "utf8");
  const specs = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(
    specs.filter((s) => !s.startsWith("node:")),
    [],
  );
});
