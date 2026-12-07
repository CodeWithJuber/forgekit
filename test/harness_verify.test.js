// The harness verifier on its own (src/harness_verify.js): operator file assertions, the
// fail-closed paths without a receipt adapter, and pinned container checks. The suite planner
// here is a stub; test/harness_receipt.test.js runs the same contracts through forge's verify
// gate (src/harness_receipt.js).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHarnessVerifier } from "../src/harness_verify.js";

const image = "alpine@sha256:2d8a11041a92082ba21e364dec73559ce44f1de69b60fa68315f6d3774e59117";
function repo() {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-verifier-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}
test("operator-bound acceptance assertions verify exact bytes, bound to this run and task", async () => {
  const root = repo();
  writeFileSync(join(root, "issue.json"), '{"status":"closed"}\n');
  const request = {
    task: "Set status to closed",
    acceptance: ["status equals closed", "document ends with newline"],
  };
  const spec = {
    mode: "assertions",
    runId: "fixture-01",
    ...request,
    assertions: [
      { criterion: 0, path: "issue.json", jsonPath: ["status"], equals: "closed" },
      { criterion: 1, path: "issue.json", textEquals: '{"status":"closed"}\n' },
    ],
  };
  const input = { runId: spec.runId, root, request };
  const planned = [];
  const gate = {
    suites: (r) => {
      planned.push(r);
      return { suites: [], coverage: { required: [] } };
    },
  };
  const verify = createHarnessVerifier(spec, gate),
    pass = await verify(input);
  assert.equal(pass.ok, true, pass.output);
  assert.equal(pass.scope, "file-assertions");
  assert.ok(planned.length > 0, "the suite planner decided first");
  assert.equal((await verify({ ...input, runId: "other-run" })).ok, false);
  assert.equal((await verify({ ...input, request: { ...request, task: "unrelated" } })).ok, false);
  assert.equal(
    (
      await createHarnessVerifier(
        { ...spec, assertions: [spec.assertions[0], spec.assertions[0]] },
        gate,
      )(input)
    ).ok,
    false,
  );
  writeFileSync(join(root, "issue.json"), '{"status":"open"}\n');
  assert.equal((await verify(input)).ok, false);
  writeFileSync(join(root, "issue.json"), spec.assertions[1].textEquals);
  // A planned suite, or a plan cut short, means assertions cannot stand in for it.
  for (const plan of [
    { suites: [{ cwd: ".", label: "npm test" }], coverage: {} },
    { suites: [], coverage: { truncated: true } },
  ]) {
    const denied = await createHarnessVerifier(spec, { suites: () => plan })(input);
    assert.equal(denied.ok, false);
    assert.match(denied.output, /Project suites/);
  }
});
test("without a receipt adapter, receipt mode and file assertions fail closed", async () => {
  const root = repo();
  writeFileSync(join(root, "issue.json"), '{"status":"closed"}\n');
  const request = { task: "Set status to closed", acceptance: ["status equals closed"] };
  const spec = {
    mode: "assertions",
    runId: "fixture-02",
    ...request,
    assertions: [{ criterion: 0, path: "issue.json", jsonPath: ["status"], equals: "closed" }],
  };
  const input = { runId: spec.runId, root, request };
  // The same contract passes with a suite planner: the refusals below come from its absence.
  const none = { suites: () => ({ suites: [], coverage: {} }) };
  assert.equal((await createHarnessVerifier(spec, none)(input)).ok, true);
  for (const adapter of [undefined, {}, { check: () => ({ ok: true }) }]) {
    const r = await createHarnessVerifier(spec, adapter)(input);
    assert.equal(r.ok, false);
    assert.match(r.output, /No suite planner/);
  }
  for (const adapter of [undefined, {}, { suites: () => ({ suites: [], coverage: {} }) }]) {
    const r = await createHarnessVerifier(undefined, adapter)({ root });
    assert.equal(r.ok, false);
    assert.equal(r.scope, undefined, "no verification scope is claimed");
    assert.match(r.output, /No receipt checker/);
    // A worktree run names its project too; without a checker that fails closed the same way.
    const inWorktree = await createHarnessVerifier(undefined, adapter)({ root, project: repo() });
    assert.equal(inWorktree.ok, false);
    assert.match(inWorktree.output, /No receipt checker/);
  }
});
test("container checks reject mutable tags, unknown runtime names and absent runtimes", async () => {
  const root = repo();
  const cmd = { mode: "container", runtime: "docker", image, command: ["sh", "check.sh"] };
  for (const options of [
    { ...cmd, image: "alpine:latest" },
    { ...cmd, runtime: "node" },
    { ...cmd, command: [] },
  ])
    assert.equal((await createHarnessVerifier(options)({ root })).ok, false);
  const prev = process.env.PATH;
  try {
    process.env.PATH = root;
    const result = await createHarnessVerifier(cmd)({ root });
    assert.equal(result.ok, false);
    assert.match(result.output, /trusted docker/);
  } finally {
    process.env.PATH = prev;
  }
});
test("pinned OCI runtime runs a real project check in a disposable offline copy", {
  skip:
    process.env.HARNESS_REAL_CONTAINER !== "1" &&
    "Requires opt-in Docker smoke runner and preloaded digest",
}, async () => {
  const root = repo(),
    script = join(root, "check.sh");
  writeFileSync(join(root, ".env"), "private_credential=do-not-copy\n");
  writeFileSync(join(root, "config.json"), '{"value":42}\n');
  writeFileSync(
    script,
    [
      "set -eu",
      'test "$(id -u)" = 65534',
      "test ! -e .git && test ! -e .env && test ! -S /var/run/docker.sock",
      "! env | grep -E '^(GITHUB_TOKEN|HARNESS_CANARY)='",
      'test "$(ls /sys/class/net)" = lo',
      "grep 42 config.json",
      "echo temporary > config.json",
      "test ! -w /input/config.json",
      "test ! -w /etc",
      "echo isolation-passed",
    ].join("\n"),
  );
  const run = createHarnessVerifier({
    mode: "container",
    runtime: "docker",
    image,
    command: ["/bin/sh", "check.sh"],
    timeoutMs: 30000,
  });
  const pass = await run({ root });
  assert.equal(pass.ok, true, pass.output);
  assert.match(pass.output, /isolation-passed/);
  assert.match(readFileSync(join(root, "config.json"), "utf8"), /42/);
  writeFileSync(script, "echo deliberately-broken; exit 3\n");
  const fail = await run({ root });
  assert.equal(fail.ok, false);
  assert.match(fail.output, /deliberately-broken/);
});
