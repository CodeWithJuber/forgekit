// readWorkspaceText is the shared bounded read: ordinary bytes under the canonical root, or
// null. Each refusal below is one of the checks moved verbatim from src/reuse_symbols.js.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readWorkspaceText } from "../src/workspace_read.js";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-wsread-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("reads a regular file under the root", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.js"), "export const a = 1;\n");
  assert.equal(readWorkspaceText(root, "src/a.js", 1024), "export const a = 1;\n");
});

test("refuses parent segments, absolute paths, missing files and oversize files", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "big.txt"), "x".repeat(65));
  assert.equal(readWorkspaceText(root, "../etc/passwd", 1024), null);
  assert.equal(readWorkspaceText(root, "a/../../b", 1024), null);
  assert.equal(readWorkspaceText(root, join(root, "big.txt"), 1024), null);
  assert.equal(readWorkspaceText(root, "missing.txt", 1024), null);
  assert.equal(readWorkspaceText(root, "big.txt", 64), null);
  assert.equal(readWorkspaceText(root, "big.txt", 65), "x".repeat(65));
});

test("refuses a symlink, a linked folder and a directory", (t) => {
  const root = fixture(t);
  const other = fixture(t);
  writeFileSync(join(other, "secret.txt"), "outside");
  symlinkSync(join(other, "secret.txt"), join(root, "link.txt"));
  symlinkSync(other, join(root, "linked"));
  mkdirSync(join(root, "dir"));
  assert.equal(readWorkspaceText(root, "link.txt", 1024), null);
  assert.equal(readWorkspaceText(root, "linked/secret.txt", 1024), null);
  assert.equal(readWorkspaceText(root, "dir", 1024), null);
});
