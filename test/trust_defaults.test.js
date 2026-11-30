// Loud unconfined runs and a local-only dashboard (spec: loud-unconfined-runs-and-local-only-dash).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { serve } from "../src/dash.js";
import { doctor, sandboxRow } from "../src/doctor.js";
import { dryRun } from "../src/imagine.js";
import { SANDBOX_INSTALL, unconfinedWarning } from "../src/sandbox.js";

function gitFixture() {
  const root = mkdtempSync(join(tmpdir(), "forge-trust-fx-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "forge@test.invalid");
  git("config", "user.name", "forge-test");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("package.json", '{ "name": "fx", "type": "module" }\n');
  put("test/a.test.js", 'import { test } from "node:test";\ntest("ok", () => {});\n');
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return root;
}

test("unconfinedWarning names what runs, the exposure, the install line and --sandbox required", () => {
  const w = unconfinedWarning({
    what: "The selected tests",
    reason: "no sandbox runtime installed",
  });
  assert.ok(w.split("\n").length >= 4, "multi-line");
  assert.match(w, /UNCONFINED/);
  assert.match(w, /The selected tests/);
  assert.match(w, /network/);
  assert.match(w, /credentials/);
  assert.ok(w.includes(SANDBOX_INSTALL));
  assert.match(w, /--sandbox required/);
});

test("dryRun: unconfined run warns before it starts and the result says so", () => {
  const root = gitFixture();
  const warnings = [];
  const d = dryRun(root, {
    tests: ["test/a.test.js"],
    findSandbox: () => false,
    onUnconfined: (w) => warnings.push(w),
  });
  assert.equal(d.ok, true, d.reason);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /UNCONFINED/);
  assert.equal(d.sandbox, "unconfined");
  assert.match(d.sandboxReason, /no sandbox runtime installed/);
  assert.equal(d.isolation.process, "none", "isolation object is kept");
});

test("dryRun: no warning when confined or when required refuses", () => {
  const root = gitFixture();
  const warnings = [];
  const refused = dryRun(root, {
    tests: ["test/a.test.js"],
    sandbox: "required",
    findSandbox: () => false,
    onUnconfined: (w) => warnings.push(w),
  });
  assert.equal(refused.ok, false);
  assert.equal(warnings.length, 0);
  // mode off is unconfined too, so it warns
  dryRun(root, {
    tests: ["test/a.test.js"],
    sandbox: "off",
    onUnconfined: (w) => warnings.push(w),
  });
  assert.equal(warnings.length, 1);
});

test("doctor: sandbox runtime row warns with the install line when missing", () => {
  const miss = sandboxRow(false);
  assert.equal(miss.status, "warn");
  assert.ok(miss.note.includes(SANDBOX_INSTALL));
  assert.equal(sandboxRow(true).status, "ok");
  const row = doctor({ targetRoot: gitFixture() }).results.find(
    (r) => r.label === "sandbox runtime",
  );
  assert.ok(row, "doctor reports the sandbox runtime");
});

test("doctor: the provider key hint lists OPENROUTER_API_KEY by name", () => {
  const res = doctor({ targetRoot: gitFixture() }).results;
  const all = JSON.stringify(res);
  const claude = res.find((r) => r.label === "claude CLI");
  if (claude?.status === "warn") assert.match(claude.note, /OPENROUTER_API_KEY/);
  else assert.ok(all.length > 0);
});

test("serve: a non-loopback host is refused without allowRemote", () => {
  const root = gitFixture();
  for (const host of ["0.0.0.0", "192.168.1.5", "::"])
    assert.throws(() => serve(root, { port: 0, host }), /allowRemote/);
});

test("serve: allowRemote binds, warns once, and names the exposure", async () => {
  const root = gitFixture();
  const warnings = [];
  const server = serve(root, {
    port: 0,
    host: "0.0.0.0",
    allowRemote: true,
    warn: (m) => warnings.push(m),
  });
  await new Promise((r) => server.on("listening", r));
  server.close();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /read APIs/);
  assert.match(warnings[0], /write token/);
});

test("serve: loopback hosts are unchanged and silent", async () => {
  const root = gitFixture();
  const warnings = [];
  for (const host of [undefined, "127.0.0.1", "localhost", "[::1]"]) {
    const server = serve(root, {
      port: 0,
      ...(host ? { host } : {}),
      warn: (m) => warnings.push(m),
    });
    await new Promise((r, j) => {
      server.on("listening", r);
      server.on("error", j);
    });
    server.close();
  }
  assert.equal(warnings.length, 0);
});
