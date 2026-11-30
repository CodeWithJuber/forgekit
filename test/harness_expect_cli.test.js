// `forge harness expect RUN_ID expected.json` end to end: a run recorded by the real harness loop,
// checked through the CLI against an expected trajectory that passes, one that fails (exit 1),
// and a malformed file (an error that names the bad field).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { createHarnessTools } from "../src/harness_tools.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

const batch = (...toolCalls) => ({
  toolCalls: toolCalls.map(([name, args = {}]) => ({ name, args })),
  tokens: 5,
  costUsd: 0,
});
const final = (finalText = "candidate") => ({ finalText, tokens: 5, costUsd: 0 });

/** A recorded run that read a.txt, then b.txt, in a fresh folder with no git above it. */
async function recordedRun(t) {
  const dir = mkdtempSync(join(tmpdir(), "forge-expect-"));
  const root = join(dir, "project");
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(root, "a.txt"), "alpha\n");
  writeFileSync(join(root, "b.txt"), "beta\n");
  const replies = [
    batch(["read_file", { path: "a.txt" }]),
    batch(["read_file", { path: "b.txt" }]),
    final(),
  ];
  const r = await runHarness({
    root,
    request: { task: "read two files", acceptance: ["both read"], profile: "reviewer" },
    policy: defaultHarnessPolicy(),
    // Without a tool set the loop has nothing to run the calls with, and records none.
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "test fixture", output: "fixture passed" }),
    model: async (x) => {
      if (x.step === "checkpoint" || x.step === "review")
        return final('{"verdict":"continue","next":"go on"}');
      const next = replies.shift();
      assert.ok(next, "unexpected model call");
      return next;
    },
  });
  assert.equal(r.status, "done", r.reason);
  return { root, id: r.id };
}

const expect = (root, id, file) =>
  spawnSync(process.execPath, [CLI, "harness", "expect", id, file], {
    cwd: root,
    encoding: "utf8",
  });

test("harness expect: a matching trajectory passes with exit 0; a missing step fails with exit 1", async (t) => {
  const { root, id } = await recordedRun(t);
  writeFileSync(
    join(root, "ok.json"),
    JSON.stringify({
      mode: "in-order",
      steps: [
        { tool: "read_file", args: { path: { match: "^a\\.txt$" } } },
        { tool: "read_file", args: { path: "b.txt" } },
      ],
    }),
  );
  const ok = expect(root, id, "ok.json");
  assert.equal(ok.status, 0, ok.stderr);
  const pass = JSON.parse(ok.stdout);
  assert.equal(pass.pass, true);
  assert.equal(pass.run, id);
  assert.equal(pass.score, 1);

  writeFileSync(
    join(root, "missing.json"),
    JSON.stringify({ mode: "exact", steps: [{ tool: "read_file" }, { tool: "write_file" }] }),
  );
  const bad = expect(root, id, "missing.json");
  assert.equal(bad.status, 1, "a failing trajectory exits 1");
  const fail = JSON.parse(bad.stdout);
  assert.equal(fail.pass, false);
  assert.ok(fail.missing.length > 0, "the missing write_file is reported");
});

test("harness expect: a malformed or unreadable expected file is an error naming the problem", async (t) => {
  const { root, id } = await recordedRun(t);
  writeFileSync(
    join(root, "lookahead.json"),
    JSON.stringify({
      mode: "exact",
      steps: [{ tool: "read_file", args: { path: { match: "(?=a)" } } }],
    }),
  );
  const r = expect(root, id, "lookahead.json");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /steps\[0\]\.args\.path\.match/);
  const missing = expect(root, id, "no-such-file.json");
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /cannot read the expected trajectory/);
  const noRun = expect(root, "no-such-run", "lookahead.json");
  assert.notEqual(noRun.status, 0, "a missing run is never a pass");
});
