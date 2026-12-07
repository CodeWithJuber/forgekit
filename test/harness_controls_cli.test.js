// forge's command line for the harness controls (controls, pause, resume, sample) and the
// approvals the core serves, through the real dispatcher. The controls themselves are tested in
// test/harness_controls.test.js.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { approvalStore } from "../src/harness_policy.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-controls-"));
  const root = join(base, "project");
  mkdirSync(root);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return root;
}
const binding = (extra = {}) => ({
  runId: "run-1",
  profile: "coder",
  attempt: 1,
  call: { name: "refund", args: { amount: 900 } },
  ...extra,
});

test("forge harness controls, pause, resume and approvals through the CLI", (t) => {
  const root = workspace(t);
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "harness", ...args], { cwd: root, encoding: "utf8" });
  const report = cli("controls");
  assert.equal(report.status, 1, "gaps exit 1");
  assert.equal(JSON.parse(report.stdout).controls.length, 8);
  assert.equal(JSON.parse(cli("pause", "--reason", "drill").stdout).paused, true);
  assert.equal(JSON.parse(cli("resume", "--rehearsal").stdout).resumed, true);
  assert.equal(JSON.parse(cli("sample", "--rate", "5").stdout).from, 0);
  writeFileSync(join(root, "x"), "");
  const store = approvalStore(root);
  const id = store.request(binding({ approvers: 2 })).id;
  assert.equal(JSON.parse(cli("approvals", "grant", id, "--by", "Aisha").stdout).status, "pending");
  assert.equal(JSON.parse(cli("approvals", "grant", id, "--by", "Omar").stdout).status, "granted");
  assert.notEqual(cli("approvals", "grant", id, "--by").status, 0);
});
