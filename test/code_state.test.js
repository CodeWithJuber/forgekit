// The capture hook records the session trail through src/session.js, which reaches the
// code-state fingerprint and the evidence MAC through their own modules so it never loads
// src/verify.js. verify.js re-exports both: the two paths must be the same functions and
// give the same answers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as codeState from "../src/code_state.js";
import * as evidence from "../src/evidence_mac.js";
import * as verify from "../src/verify.js";

const git = (cwd, args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    stdio: "pipe",
  });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "forge-code-state-"));
  git(dir, ["init", "-q"]);
  writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

test("computeCodeState gives the same state through verify.js and code_state.js", () => {
  const dir = repo();
  try {
    const hashes = [];
    const same = (label) => {
      const viaVerify = verify.computeCodeState(dir);
      const direct = codeState.computeCodeState(dir);
      assert.deepEqual(viaVerify, direct, label);
      assert.equal(typeof direct.dirtyHash, "string", `${label}: the state is bound`);
      hashes.push(direct.dirtyHash);
    };
    same("clean tree");
    writeFileSync(join(dir, "a.js"), "export const a = 2;\n");
    same("tracked edit");
    writeFileSync(join(dir, "b.js"), "export const b = 3;\n");
    same("untracked file");
    assert.equal(new Set(hashes).size, 3, "each change moves the fingerprint");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evidenceMac gives the same value through verify.js and evidence_mac.js", () => {
  const parts = ["e2e", "s1", "abc123"];
  const direct = evidence.evidenceMac(parts);
  assert.match(String(direct), /^[0-9a-f]{64}$/, "a key exists in the test home");
  assert.equal(verify.evidenceMac(parts), direct);
  assert.equal(verify.evidenceMac(["trail", "s1"]), evidence.evidenceMac(["trail", "s1"]));
});

test("verify.js re-exports every moved name as the very same object", () => {
  // [name, as verify.js exports it, as the module it moved to exports it]
  const moved = [
    ["computeCodeState", verify.computeCodeState, codeState.computeCodeState],
    ["verifyConfig", verify.verifyConfig, codeState.verifyConfig],
    ["withVerificationGit", verify.withVerificationGit, codeState.withVerificationGit],
    ["CODE_STATE_SCHEME", verify.CODE_STATE_SCHEME, codeState.CODE_STATE_SCHEME],
    ["BUILTIN_GENERATED", verify.BUILTIN_GENERATED, codeState.BUILTIN_GENERATED],
    ["evidenceKey", verify.evidenceKey, evidence.evidenceKey],
    ["evidenceMac", verify.evidenceMac, evidence.evidenceMac],
  ];
  for (const [name, viaVerify, direct] of moved) {
    assert.ok(direct !== undefined, `the new module exports ${name}`);
    assert.ok(viaVerify === direct, `verify.js re-exports ${name} as the same object`);
  }
});
