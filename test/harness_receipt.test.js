// The harness verifier through forge's verify gate (src/harness_receipt.js): file assertions
// refused when the project declares a suite, and receipt mode, which accepts only a signed,
// checkout-bound PASS and never runs repository code itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { harnessReceipt } from "../src/harness_receipt.js";
import { createHarnessVerifier } from "../src/harness_verify.js";
import { verify } from "../src/verify.js";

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
  const verify = createHarnessVerifier(spec, harnessReceipt),
    pass = await verify(input);
  assert.equal(pass.ok, true, pass.output);
  assert.equal(pass.scope, "file-assertions");
  assert.equal((await verify({ ...input, runId: "other-run" })).ok, false);
  assert.equal((await verify({ ...input, request: { ...request, task: "unrelated" } })).ok, false);
  assert.equal(
    (
      await createHarnessVerifier(
        {
          ...spec,
          assertions: [spec.assertions[0], spec.assertions[0]],
        },
        harnessReceipt,
      )(input)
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
    run = createHarnessVerifier(undefined, harnessReceipt);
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
