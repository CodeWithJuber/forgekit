// Go suites run (wave 8, finding G): `forge verify` executes `go test -count=1 ./...` in each
// Go module root, the exit code decides PASS or FAIL, and Go's own summary lines give the
// per-package results and the failed test names. Without `go` the verdict stays INCOMPLETE.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { detectStack } from "../src/stack.js";
import { GO_FAILED_TEST_NAMES_CAP, observedGoResult, planSuites, verify } from "../src/verify.js";

const GO_LABEL = "go test -count=1 ./...";
// The fake `go` is a #!/bin/sh script; Windows resolves `go` to go.exe through PATHEXT, so an
// extensionless script cannot stand in for it there (the executor itself is shell-free and
// spawns the real go.exe on Windows).
const posixOnly = {
  skip: process.platform === "win32" && "the fake go is a #!/bin/sh script; Windows runs go.exe",
};

const gitRepo = () => {
  const root = mkdtempSync(join(tmpdir(), "forge-verify-go-"));
  const g = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  g("init");
  g("config", "user.email", "t@t.t");
  g("config", "user.name", "t");
  g("config", "core.autocrlf", "false");
  return root;
};
const goModule = (root, rel = ".", name = "example.com/app") => {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "go.mod"), `module ${name}\n\ngo 1.22\n`);
  writeFileSync(join(dir, "app.go"), "package app\n");
  return dir;
};

/** A fake `go` OUTSIDE the project: logs its directory and argv, prints `out`, exits `code`. */
function fakeGo({ out = "", code = 0 }) {
  const bin = mkdtempSync(join(tmpdir(), "forge-go-bin-"));
  const p = join(bin, "go");
  writeFileSync(
    p,
    `#!/bin/sh\necho "$(pwd) $*" >> "${bin}/argv.log"\ncat <<'OUT'\n${out}\nOUT\nexit ${code}\n`,
  );
  chmodSync(p, 0o755);
  return bin;
}
const calls = (bin) => readFileSync(join(bin, "argv.log"), "utf8").trim().split("\n");
/** Run verify with `bin` first on PATH (git and sh still resolve from the rest). */
function verifyWith(bin, root) {
  const old = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${old}`;
  try {
    return verify({ targetRoot: root });
  } finally {
    process.env.PATH = old;
  }
}

// ---------------------------------------------------------------------------
// FR-014, FR-015: Go's own output lines, read by a pure parser.
// ---------------------------------------------------------------------------

test("FR-014: per-package ok, no-test-files and coverage lines", () => {
  const out = [
    "ok  \tgithub.com/google/uuid\t1.545s",
    "?   \tgithub.com/acme/tool/cmd\t[no test files]",
    "ok  \tgithub.com/acme/tool/z\t0.010s\tcoverage: 80.0% of statements",
  ].join("\n");
  assert.deepEqual(observedGoResult(out), {
    modules: [
      { name: "github.com/google/uuid", status: "PASS" },
      { name: "github.com/acme/tool/cmd", status: "NO-TESTS" },
      { name: "github.com/acme/tool/z", status: "PASS" },
    ],
    failedTests: { count: 0, names: [] },
  });
});

test("FR-014: failed packages, build and setup failures, and failed (sub)tests", () => {
  const out = [
    "--- FAIL: TestParse (0.00s)",
    "    uuid_test.go:12: got 1, want 2",
    "--- FAIL: TestTable (0.00s)",
    "    --- FAIL: TestTable/empty_input (0.00s)",
    "        table_test.go:30: boom",
    "FAIL",
    "FAIL\tgithub.com/acme/app\t0.012s",
    "ok  \tgithub.com/acme/app/other\t0.004s",
    "FAIL\tgithub.com/acme/app/broken [build failed]",
    "FAIL\tgithub.com/acme/app/setup [setup failed]",
    "FAIL",
  ].join("\r\n"); // Windows line endings read the same
  assert.deepEqual(observedGoResult(out), {
    modules: [
      { name: "github.com/acme/app", status: "FAIL" },
      { name: "github.com/acme/app/other", status: "PASS" },
      { name: "github.com/acme/app/broken", status: "FAIL" },
      { name: "github.com/acme/app/setup", status: "FAIL" },
    ],
    failedTests: { count: 3, names: ["TestParse", "TestTable", "TestTable/empty_input"] },
  });
});

test("FR-014: lines not in Go's own shape count for nothing", () => {
  for (const junk of [undefined, null, 42, "", "PASS\n", "ok github.com/x 0.1s", "  ok  \tx\t0.1s"])
    assert.equal(observedGoResult(junk), null, JSON.stringify(junk));
  // A test's own log that merely mentions the words is not a result line.
  assert.equal(observedGoResult("log: --- FAIL: TestX (0.00s)\nFAIL: something broke"), null);
  // `__proto__` as a package or test name is plain data
  assert.deepEqual(observedGoResult("--- FAIL: __proto__ (0.00s)\nFAIL\t__proto__\t0.1s"), {
    modules: [{ name: "__proto__", status: "FAIL" }],
    failedTests: { count: 1, names: ["__proto__"] },
  });
});

test("FR-014: failed test names are capped, the count is not; huge output stays fast", () => {
  const many = Array.from(
    { length: GO_FAILED_TEST_NAMES_CAP + 25 },
    (_, i) => `--- FAIL: Test${i} (0.00s)`,
  );
  const r = observedGoResult(`${many.join("\n")}\nFAIL\tex.com/a\t0.1s`);
  assert.equal(r?.failedTests.count, GO_FAILED_TEST_NAMES_CAP + 25);
  assert.equal(r?.failedTests.names.length, GO_FAILED_TEST_NAMES_CAP);
  // 8 MB of noise, an 8 MB run of spaces (a regex group over it overflows the engine's
  // backtrack stack), then one real line: linear, never a throw.
  const noise = `${"x".repeat(80)}\n`.repeat(100_000);
  const started = performance.now();
  const big = observedGoResult(`${noise}${" ".repeat(8_000_000)}--- FAIL\nok  \tex.com/b\t0.1s`);
  assert.deepEqual(big?.modules, [{ name: "ex.com/b", status: "PASS" }]);
  assert.ok(performance.now() - started < 3000, "parsing is linear in the output");
});

// ---------------------------------------------------------------------------
// FR-012: the descriptor, and the plan runs each module in its own root.
// ---------------------------------------------------------------------------

test("FR-012: the Go runner disables the test cache, and nested modules plan their own run", () => {
  const root = gitRepo();
  goModule(root);
  assert.deepEqual(detectStack(root).testRunners, [
    { bin: "go", args: ["test", "-count=1", "./..."], label: GO_LABEL },
  ]);
  goModule(root, "tools", "example.com/tools");
  const plan = planSuites(root);
  assert.deepEqual(
    plan.suites.map((s) => [s.cwd, s.label]),
    [
      [".", GO_LABEL],
      ["tools", `${GO_LABEL} (tools)`],
    ],
  );
});

// ---------------------------------------------------------------------------
// FR-012, FR-013, FR-016: verify executes Go with a fake `go` on PATH.
// ---------------------------------------------------------------------------

test(
  "FR-012 FR-013: a passing module is PASS, run with -count=1 in the module root",
  posixOnly,
  () => {
    const root = gitRepo();
    goModule(root);
    goModule(root, "tools", "example.com/tools");
    const bin = fakeGo({ out: "ok  \texample.com/app\t0.010s" });
    const r = verifyWith(bin, root);
    assert.equal(r.tests.status, "PASS", JSON.stringify(r.tests));
    assert.equal(r.ok, true);
    assert.deepEqual(r.tests.notExecuted, []);
    const top = r.tests.executed.find((s) => s.cwd === ".");
    assert.equal(top?.label, GO_LABEL);
    assert.equal(top?.exitCode, 0);
    assert.equal(top?.reportedCounts, null, "Go prints no total without -v (FR-015)");
    assert.deepEqual(top?.modules, [{ name: "example.com/app", status: "PASS" }]);
    assert.deepEqual(r.tests.coverage.covered, [".", "tools"]);
    // one run per module root, shell-free, with the cache disabled
    const real = (p) =>
      execFileSync("sh", ["-c", 'cd "$1" && pwd -P', "sh", p], { encoding: "utf8" }).trim();
    const ran = calls(bin).map((l) => l.replace(/^(\S+) /, (_, dir) => `${real(dir)} `));
    assert.deepEqual(
      ran.sort(),
      [
        `${real(root)} test -count=1 ./...`,
        `${real(join(root, "tools"))} test -count=1 ./...`,
      ].sort(),
    );
  },
);

test(
  "a module whose every package has no test files is INCOMPLETE, not a PASS that tested nothing",
  posixOnly,
  () => {
    const root = gitRepo();
    goModule(root);
    const out = [
      "?   \texample.com/app\t[no test files]",
      "?   \texample.com/app/cmd\t[no test files]",
    ];
    const bin = fakeGo({ out: out.join("\n") });
    const r = verifyWith(bin, root);
    assert.notEqual(r.tests.status, "PASS", JSON.stringify(r.tests));
    assert.equal(r.ok, false);
    const top = r.tests.executed.find((s) => s.cwd === ".");
    assert.equal(top?.status, "INCOMPLETE");
    assert.equal(top?.exitCode, 0, "go itself exited 0");
    assert.match(top?.output ?? "", /no test files/);
    assert.ok(r.tests.coverage.uncovered.includes("."), "no verdict, so the module is uncovered");

    // One package with tests is enough for a real verdict: a mixed module still passes.
    const mixed = gitRepo();
    goModule(mixed);
    const some = fakeGo({ out: [out[0], "ok  \texample.com/app/cmd\t0.010s"].join("\n") });
    const m = verifyWith(some, mixed);
    assert.equal(m.tests.status, "PASS", JSON.stringify(m.tests));
  },
);

test(
  "FR-013 FR-014: a failing module is FAIL, with the package and the test named",
  posixOnly,
  () => {
    const root = gitRepo();
    goModule(root);
    const out = [
      "--- FAIL: TestBroken (0.00s)",
      "    app_test.go:9: want 2, got 1",
      "FAIL",
      "FAIL\texample.com/app\t0.012s",
      "FAIL",
    ].join("\n");
    const r = verifyWith(fakeGo({ out, code: 1 }), root);
    assert.equal(r.tests.status, "FAIL");
    assert.equal(r.ok, false);
    const s = r.tests.executed[0];
    assert.equal(s.status, "FAIL");
    assert.equal(s.exitCode, 1);
    assert.deepEqual(s.modules, [{ name: "example.com/app", status: "FAIL" }]);
    assert.deepEqual(s.failedTests, { count: 1, names: ["TestBroken"] });
    assert.match(r.tests.output ?? "", /go test -count=1 \.\/\.\.\." FAILED: [\s\S]*TestBroken/);
  },
);

test("FR-013: without go on PATH the suite gets no verdict — INCOMPLETE, never PASS", () => {
  const root = gitRepo();
  goModule(root);
  const old = process.env.PATH;
  process.env.PATH = join(root, "no-binaries-here");
  let r;
  try {
    r = verify({ targetRoot: root });
  } finally {
    process.env.PATH = old;
  }
  assert.equal(r.tests.status, "INCOMPLETE");
  assert.equal(r.tests.ran, false);
  assert.equal(r.ok, false);
  assert.equal(r.tests.executed[0]?.code, "ENOENT");
  assert.match(
    r.tests.output ?? "",
    /"go test -count=1 \.\/\.\.\." executor unavailable \(go not on PATH\)/,
  );
});

test(
  "FR-016: a package.json script that masks failure does not stop the Go suite",
  posixOnly,
  () => {
    const root = gitRepo();
    goModule(root);
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "t", scripts: { test: "node --test || true" } }),
    );
    const bin = fakeGo({ out: "ok  \texample.com/app\t0.010s" });
    const r = verifyWith(bin, root);
    const go = r.tests.executed.find((s) => s.label === GO_LABEL);
    assert.equal(go?.status, "PASS", JSON.stringify(r.tests.executed));
    const npm = r.tests.executed.find((s) => s.label === "npm test");
    assert.equal(npm?.status, "INCOMPLETE", "the masked npm script is still no verdict");
    assert.equal(r.tests.status, "INCOMPLETE");
  },
);
