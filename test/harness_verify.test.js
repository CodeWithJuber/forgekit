import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { createHarnessVerifier } from "../src/harness_verify.js";
import { verify } from "../src/verify.js";
import { createWorktree } from "../src/workspace/worktrees.js";

const image = "alpine@sha256:2d8a11041a92082ba21e364dec73559ce44f1de69b60fa68315f6d3774e59117";
function repo() {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-verifier-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}
test("operator-bound acceptance assertions verify exact bytes and cannot replace declared project suites", async () => {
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
  const verify = createHarnessVerifier(spec),
    pass = await verify(input);
  assert.equal(pass.ok, true, pass.output);
  assert.equal(pass.scope, "file-assertions");
  assert.equal((await verify({ ...input, runId: "other-run" })).ok, false);
  assert.equal((await verify({ ...input, request: { ...request, task: "unrelated" } })).ok, false);
  assert.equal(
    (
      await createHarnessVerifier({
        ...spec,
        assertions: [spec.assertions[0], spec.assertions[0]],
      })(input)
    ).ok,
    false,
  );
  writeFileSync(join(root, "issue.json"), '{"status":"open"}\n');
  assert.equal((await verify(input)).ok, false);
  writeFileSync(join(root, "issue.json"), spec.assertions[1].textEquals);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "example", scripts: { test: "node --test" } }),
  );
  const denied = await verify(input);
  assert.equal(denied.ok, false);
  assert.match(denied.output, /Project suites/);
});
test("the verifier requires authenticated same-checkout evidence, with no execution of repo code", {
  skip:
    process.platform === "win32" &&
    "The existing npm suite verifier requires a POSIX process entrypoint",
}, async () => {
  const root = repo(),
    run = createHarnessVerifier();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "node --test result.test.js" } }),
  );
  writeFileSync(
    join(root, "result.test.js"),
    'require("node:test")("works",()=>require("node:assert/strict").equal(2,2))\n',
  );
  assert.equal((await run({ root })).ok, false);
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "PASS", r.tests.output);
  // npm prepends the checkout's .bin directory. Neither the outer receipt check
  // nor recursive code fingerprints may execute a pretend "git" from that path.
  const shimDir = join(root, ".git", "testbin"),
    marker = join(shimDir, "called");
  mkdirSync(shimDir);
  writeFileSync(join(shimDir, "git"), '#!/bin/sh\ntouch "$FORGE_TEST_GIT_MARKER"\nexit 47\n', {
    mode: 0o755,
  });
  const savedPath = process.env.PATH;
  process.env.PATH = [shimDir, savedPath].join(delimiter);
  process.env.FORGE_TEST_GIT_MARKER = marker;
  let pass;
  try {
    pass = await run({ root });
  } finally {
    process.env.PATH = savedPath;
    delete process.env.FORGE_TEST_GIT_MARKER;
  }
  assert.ok(!existsSync(marker));
  assert.equal(pass.ok, true, pass.output);
  assert.equal(pass.scope, "project-suites");
  assert.match(pass.output, /exit 0/);
  const clone = mkdtempSync(join(tmpdir(), "forge-other-checkout-"));
  cpSync(root, clone, { recursive: true });
  assert.equal((await run({ root: clone })).ok, false);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "node poisonous.js" } }),
  );
  writeFileSync(join(root, "poisonous.js"), 'require("node:fs").writeFileSync("PWNED","yes")\n');
  assert.equal((await run({ root })).ok, false);
  assert.equal(existsSync(join(root, "PWNED")), false);
});
test("in a worktree, the project's receipt passes only while the worktree's tree is the verified one", {
  skip:
    process.platform === "win32" &&
    "The existing npm suite verifier requires a POSIX process entrypoint",
}, async () => {
  const root = repo(),
    run = createHarnessVerifier();
  const commit = (...files) => {
    execFileSync("git", ["add", ...files], { cwd: root });
    execFileSync("git", ["-c", "user.email=v@x", "-c", "user.name=v", "commit", "-qm", "c"], {
      cwd: root,
    });
  };
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "node --test result.test.js" } }),
  );
  writeFileSync(
    join(root, "result.test.js"),
    'require("node:test")("works",()=>require("node:assert/strict").equal(2,2))\n',
  );
  commit("package.json", "result.test.js");
  assert.equal(verify({ targetRoot: root }).tests.status, "PASS");
  const wt = createWorktree(root, randomUUID(), { kind: "jobs" });
  // The worktree has no receipt of its own, and a verifier that is not told the project finds none.
  assert.equal((await run({ root: wt.path })).ok, false);
  // Told the project, the verifier reads its signed receipt and checks it against the worktree's
  // own tree: the same commit and no edits, so the tested bytes are these bytes.
  const pass = await run({ root: wt.path, project: root });
  assert.equal(pass.ok, true, pass.output);
  assert.equal(pass.scope, "project-suites");
  // npm puts <project>/node_modules/.bin first on PATH. The worktree is not the project, so a
  // program the project checkout tracks there must not be taken for git (nor docker, podman).
  const shimDir = join(root, "node_modules", ".bin"),
    marker = join(root, "shim-called");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(join(shimDir, "git"), '#!/bin/sh\ntouch "$FORGE_TEST_GIT_MARKER"\nexit 47\n', {
    mode: 0o755,
  });
  const savedPath = process.env.PATH;
  process.env.PATH = [shimDir, savedPath].join(delimiter);
  process.env.FORGE_TEST_GIT_MARKER = marker;
  let shimmed;
  try {
    shimmed = await run({ root: wt.path, project: root });
  } finally {
    process.env.PATH = savedPath;
    delete process.env.FORGE_TEST_GIT_MARKER;
  }
  assert.equal(existsSync(marker), false, "the project's node_modules/.bin/git never ran");
  assert.equal(shimmed.ok, true, shimmed.output);
  rmSync(join(root, "node_modules"), { recursive: true });
  // An edit in the worktree is never vouched for by the project's receipt.
  writeFileSync(join(wt.path, "result.test.js"), "process.exit(0)\n");
  const edited = await run({ root: wt.path, project: root });
  assert.equal(edited.ok, false);
  assert.match(edited.output, /current tree/);
  writeFileSync(join(wt.path, "notes.txt"), "an untracked file is an edit too\n");
  execFileSync("git", ["checkout", "--", "result.test.js"], { cwd: wt.path });
  assert.equal((await run({ root: wt.path, project: root })).ok, false);
  execFileSync("git", ["clean", "-fdq"], { cwd: wt.path });
  assert.equal((await run({ root: wt.path, project: root })).ok, true);
  // A receipt for uncommitted project changes does not match the worktree's clean tree.
  writeFileSync(join(root, "extra.js"), "module.exports = 1;\n");
  assert.equal(verify({ targetRoot: root }).tests.status, "PASS");
  assert.equal((await run({ root: wt.path, project: root })).ok, false);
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
