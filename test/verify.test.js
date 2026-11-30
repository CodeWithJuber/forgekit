import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CODE_STATE_SCHEME,
  classifySuiteFailure,
  codeAdditions,
  computeCodeState,
  defaultVerifyBudgetMs,
  extractCalledSymbols,
  findUnknownSymbols,
  maskedTestScript,
  planSuites,
  provenanceMac,
  readVerifyEvents,
  signProvenance,
  verify,
} from "../src/verify.js";

// A fake executable so a suite's exit code (and thus verify's verdict) is deterministic,
// regardless of what npm/pytest do on this machine.
const fakeBin = (dir, name, exitCode, { executable = true } = {}) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\nexit ${exitCode}\n`);
  if (executable) chmodSync(p, 0o755);
  return p;
};
// Run `verify` with a bin dir prepended to PATH (fake runners win; the real git behind
// verify still resolves from the rest of PATH).
const withBins = (binDir, fn) => {
  const old = process.env.PATH;
  process.env.PATH = `${binDir}:${old}`;
  try {
    return fn();
  } finally {
    process.env.PATH = old;
  }
};

// verify spawns the package manager shell-free (never a shell, never npx). On Windows `npm` is a
// `.cmd` shim, which Node refuses to spawn without a shell, so a real npm-driven verify reports
// INCOMPLETE there; the end-to-end PASS/FAIL tests below are POSIX-only for that reason.
const NO_NPM_SPAWN =
  process.platform === "win32" && "npm is a .cmd shim on Windows; verify never spawns a shell";

const gitRepo = () => {
  const root = mkdtempSync(join(tmpdir(), "forge-verify-"));
  const g = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  g("init");
  g("config", "user.email", "t@t.t");
  g("config", "user.name", "t");
  g("config", "core.autocrlf", "false");
  g("config", "core.fileMode", "false");
  return root;
};

// A git repo whose package.json carries `scripts.test` — the shape verify's runner
// detection and the masked-script check both read.
const fixtureWithTestScript = (script) => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "t", scripts: { test: script } }),
  );
  return root;
};

test("extractCalledSymbols finds call sites, skips methods and builtins", () => {
  const src = [
    "const x = computeTax(income)",
    "obj.doThing(1)", // method call — skipped (preceded by '.')
    "console.log(x)", // builtin — skipped
    "return helper(a, b)",
  ].join("\n");
  const syms = extractCalledSymbols(src);
  assert.ok(syms.includes("computeTax"));
  assert.ok(syms.includes("helper"));
  assert.ok(!syms.includes("doThing"), "method call skipped");
  assert.ok(!syms.includes("log"), "builtin skipped");
});

test("findUnknownSymbols flags symbols absent from the atlas", () => {
  const atlas = { symbols: [{ name: "computeTax" }, { name: "helper" }] };
  const unknown = findUnknownSymbols(atlas, ["computeTax", "helper", "totallyMadeUpFn"]);
  assert.deepEqual(unknown, ["totallyMadeUpFn"]);
});

test("codeAdditions keeps added source lines and drops prose, config and diff headers", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-verify-code-"));
  writeFileSync(join(root, "new.js"), "export const x = () => brandNew();\n");
  writeFileSync(join(root, "NOTES.md"), "Keep the cache lean (see docs).\n");
  const diff = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1,0 +2,2 @@",
    "+callsHelper();",
    "+// one comparator (see the docs) is prose in a comment",
    "+ * and so is a JSDoc line like parse(this)",
    "+++ counter;", // an added line that itself starts with "++ ", inside a hunk
    "diff --git a/AGENTS.md b/AGENTS.md",
    "--- a/AGENTS.md",
    "+++ b/AGENTS.md",
    "@@ -1,0 +1 @@",
    "+Rules stay free (no lock-in) and the substrate (advisory) runs first.",
    "diff --git a/.mcp.json b/.mcp.json",
    "+++ b/.mcp.json",
    "@@ -0,0 +1 @@",
    '+{"args": ["schema(x)"]}',
    'diff --git "a/src/na\\303\\257ve.py" "b/src/na\\303\\257ve.py"',
    '+++ "b/src/na\\303\\257ve.py"',
    "@@ -0,0 +1 @@",
    "+quoted_path_call()",
  ].join("\n");
  const text = codeAdditions(diff, ["new.js", "NOTES.md"], root);
  assert.deepEqual(extractCalledSymbols(text).sort(), [
    "brandNew",
    "callsHelper",
    "quoted_path_call",
  ]);
  assert.ok(text.includes("++ counter;"), "a hunk line starting with ++ is content, not a header");
  assert.ok(!/free|substrate|schema|lean/.test(text), "prose and config never reach the extractor");
  assert.ok(!/comparator|parse\(this\)/.test(text), "comment lines never reach the extractor");
});

test("verify right after forge-style docs and config are added reports no possible hallucination", () => {
  const root = gitRepo();
  writeFileSync(join(root, "math.js"), "export function add(a, b) { return a + b; }\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: root });
  // What `forge init` leaves untracked: prose rules and MCP config, no code edits.
  writeFileSync(
    join(root, "AGENTS.md"),
    "Keep rules free (no lock-in); run the substrate (advisory).\n",
  );
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ args: ["schema(x)", "input(y)"] }));
  writeFileSync(
    join(root, "use.js"),
    [
      "import { add } from './math.js';",
      'import { readFileSync as read } from "node:fs";',
      "// read(path) below is imported, so it is not a hallucination",
      "export const t = add(1, 2) + madeUp() + read('x').length + new URL('a:b').href.length;",
      "",
    ].join("\n"),
  );
  const r = verify({ targetRoot: root });
  assert.deepEqual(
    r.unknown,
    ["madeUp"],
    "only the invented call is unknown: not imports, globals or comments",
  );
  assert.ok(r.changedFiles.includes("AGENTS.md"), "the docs are still part of the change");
});

test("extractCalledSymbols dedupes", () => {
  const syms = extractCalledSymbols("foo()\nfoo()\nbar()");
  assert.equal(syms.filter((s) => s === "foo").length, 1);
});

test("shared extractor: atlas and verify use the same call-site extraction (no drift)", async () => {
  const { extractCalledSymbols, CALL_IGNORE } = await import("../src/extract.js");
  // Calls must be separated — the leading-boundary regex consumes the separator, so adjacent
  // calls like foo(bar()) only yield the outer one (shared, pre-existing behaviour).
  const syms = extractCalledSymbols("const x = foo(); bar(); baz.method(); JSON.parse(y)");
  assert.ok(syms.includes("foo") && syms.includes("bar"), "top-level calls captured");
  assert.ok(!syms.includes("method"), "member call .method( is skipped");
  assert.ok(!syms.includes("JSON"), "builtins ignored");
  assert.ok(CALL_IGNORE.has("console"));
});

// ---------------------------------------------------------------------------
// M6 — checkpoint cadence (optimal-stopping threshold rule, pure).
// ---------------------------------------------------------------------------

test("checkpointCadence computes n* = ceil(checkCost / (pErr·tokensPerStep·costPerToken))", async () => {
  const { checkpointCadence } = await import("../src/verify.js");
  // risk per step = 0.05 · 200 · 1 = 10 → n* = 100/10 = 10
  assert.equal(checkpointCadence({ pErr: 0.05, tokensPerStep: 200, checkCost: 100 }), 10);
  // non-integer ratio rounds UP — checking a step late is worse than a step early
  assert.equal(checkpointCadence({ pErr: 0.05, tokensPerStep: 200, checkCost: 105 }), 11);
  // costPerToken scales the at-risk side
  assert.equal(
    checkpointCadence({
      pErr: 0.05,
      tokensPerStep: 200,
      costPerToken: 2,
      checkCost: 100,
    }),
    5,
  );
});

test("checkpointCadence: riskier (cheaper) tiers checkpoint more often", async () => {
  const { checkpointCadence } = await import("../src/verify.js");
  const haiku = checkpointCadence({
    pErr: 0.2,
    tokensPerStep: 500,
    checkCost: 400,
  });
  const opus = checkpointCadence({
    pErr: 0.01,
    tokensPerStep: 500,
    checkCost: 400,
  });
  assert.ok(haiku < opus, `higher hazard → smaller n* (${haiku} < ${opus})`);
});

test("checkpointCadence clamps to [1, 50]", async () => {
  const { checkpointCadence } = await import("../src/verify.js");
  // near-free check → never below every-step
  assert.equal(checkpointCadence({ pErr: 0.5, tokensPerStep: 1000, checkCost: 0 }), 1);
  // near-riskless run (or pErr measured at 0) → still checkpoints by the ceiling
  assert.equal(checkpointCadence({ pErr: 0, tokensPerStep: 1000, checkCost: 100 }), 50);
  assert.equal(checkpointCadence({ pErr: 1e-9, tokensPerStep: 1, checkCost: 100 }), 50);
});

test("checkpointCadence fails safe on degenerate inputs (check every step)", async () => {
  const { checkpointCadence } = await import("../src/verify.js");
  assert.equal(checkpointCadence({ pErr: Number.NaN, tokensPerStep: 100, checkCost: 100 }), 1);
  assert.equal(checkpointCadence({ pErr: 0, tokensPerStep: 100, checkCost: 0 }), 1);
});

// ---------------------------------------------------------------------------
// P0-09 — evidence-aware verdict: NOT_CONFIGURED (never ok) and untracked provenance.
// ---------------------------------------------------------------------------

test("verify: a repo with no test runner is NOT_CONFIGURED and NOT ok (nothing ran)", () => {
  const root = gitRepo();
  writeFileSync(join(root, "a.js"), "export function f(){ return 1 }\n");
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "NOT_CONFIGURED", "no runner detected");
  assert.equal(r.tests.ran, false);
  assert.equal(r.ok, false, "nothing ran must never be ok:true");
});

// ---------------------------------------------------------------------------
// RA-08 — the DETECTED runner is what executes (or is honestly reported), never
// a hardcoded `npm test`.
// ---------------------------------------------------------------------------

test("verify: pnpm repo targets pnpm — with pnpm off PATH it is INCOMPLETE, never a silent npm run", () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "t",
      scripts: { test: "node -e 'process.exit(0)'" },
    }),
  );
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  // Empty PATH → spawning pnpm deterministically ENOENTs, whatever this machine has
  // installed. git/atlas inside verify are fail-safe against the same PATH.
  const oldPath = process.env.PATH;
  process.env.PATH = join(root, "no-binaries-here");
  let r;
  try {
    r = verify({ targetRoot: root });
  } finally {
    process.env.PATH = oldPath;
  }
  assert.equal(r.tests.status, "INCOMPLETE", "nothing ran — and npm was NOT substituted");
  assert.equal(r.tests.ran, false);
  assert.equal(r.ok, false);
  assert.ok(r.tests.output.includes("pnpm"), r.tests.output);
  assert.ok(r.tests.output.includes("executor unavailable"), r.tests.output);
});

test("verify: go-only repo without go on PATH is INCOMPLETE with the real label", () => {
  // Wave 8 (finding G): go has an executor now; without the binary nothing reaches a verdict.
  const root = gitRepo();
  writeFileSync(join(root, "go.mod"), "module example.com/app\n\ngo 1.22\n");
  const oldPath = process.env.PATH;
  process.env.PATH = join(root, "no-binaries-here");
  let r;
  try {
    r = verify({ targetRoot: root });
  } finally {
    process.env.PATH = oldPath;
  }
  assert.equal(r.tests.status, "INCOMPLETE");
  assert.equal(r.tests.ran, false, "go is not on PATH, so nothing reached a verdict");
  assert.equal(r.ok, false);
  assert.ok(r.tests.output.includes("go test -count=1 ./..."), r.tests.output);
  assert.ok(r.tests.output.includes("executor unavailable (go not on PATH)"), r.tests.output);
  assert.deepEqual(r.tests.detected, ["go test -count=1 ./..."]);
});

test("verify: an untracked source file appears in provenance (changedFiles + untracked)", () => {
  const root = gitRepo();
  // untracked (never `git add`ed) — invisible to `git diff`, but part of the change.
  writeFileSync(join(root, "brand_new.js"), "export function shipped(){ return 2 }\n");
  const r = verify({ targetRoot: root });
  assert.ok(r.changedFiles.includes("brand_new.js"), "untracked file in changedFiles");
  assert.ok(r.provenance.untracked.includes("brand_new.js"), "untracked file in provenance stamp");
  // verify's own outputs (.forge/provenance.json, verify-events.jsonl) are not the change.
  const again = verify({ targetRoot: root });
  assert.deepEqual(
    again.changedFiles.filter((f) => f.startsWith(".forge/")),
    [],
    again.changedFiles.join(", "),
  );
});

// ---------------------------------------------------------------------------
// HI-01 — run EVERY detected executable suite; a passing suite must not hide a
// second, unexecuted/failing one.
// ---------------------------------------------------------------------------

// win32 gate: the fake runners are `#!/bin/sh` scripts made runnable via the exec bit and a
// `:`-delimited PATH — a Unix construct. Windows resolves `npm`/`pytest` through PATHEXT to
// `.cmd`/`.exe`, so an extensionless shell script can never stand in for them. verify.js itself
// is portable (shell-free execFileSync); only this fake-executable injection is Unix-only.
test("verify: polyglot — passing Node suite + non-executable cargo suite ⇒ INCOMPLETE, not PASS", {
  skip:
    process.platform === "win32" &&
    "fake #!/bin/sh runners can't be invoked as npm/pytest on Windows",
}, () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "t", scripts: { test: "true" } }),
  );
  // cargo has no built-in executor (go has one since wave 8, finding G)
  writeFileSync(join(root, "Cargo.toml"), '[package]\nname = "app"\nversion = "0.1.0"\n');
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  fakeBin(bin, "npm", 0); // Node suite passes
  const r = withBins(bin, () => verify({ targetRoot: root }));
  assert.equal(
    r.tests.status,
    "INCOMPLETE",
    "a non-executable suite means the repo isn't fully verified",
  );
  assert.equal(r.ok, false, "INCOMPLETE is never ok:true");
  assert.ok(
    r.tests.executed.some((s) => s.label.includes("npm") && s.status === "PASS"),
    "the Node suite ran and passed",
  );
  assert.ok(
    r.tests.notExecuted.some((l) => l.includes("cargo test")),
    "the cargo suite is recorded as not executed",
  );
});

// win32 gate: same Unix fake-runner mechanism as above (see comment).
test("verify: two executable suites both pass ⇒ PASS (every suite ran)", {
  skip:
    process.platform === "win32" &&
    "fake #!/bin/sh runners can't be invoked as npm/pytest on Windows",
}, () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "t", scripts: { test: "true" } }),
  );
  writeFileSync(join(root, "requirements.txt"), "pytest\n");
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  fakeBin(bin, "npm", 0);
  fakeBin(bin, "pytest", 0);
  const r = withBins(bin, () => verify({ targetRoot: root }));
  assert.equal(r.tests.status, "PASS");
  assert.equal(r.ok, true);
  assert.equal(r.tests.executed.length, 2, "both suites ran");
  assert.ok(r.tests.executed.every((s) => s.status === "PASS"));
  assert.deepEqual(r.tests.notExecuted, []);
});

// win32 gate: same Unix fake-runner mechanism as above (see comment).
test("verify: one of two executable suites fails ⇒ FAIL (failure is not hidden)", {
  skip:
    process.platform === "win32" &&
    "fake #!/bin/sh runners can't be invoked as npm/pytest on Windows",
}, () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "t", scripts: { test: "true" } }),
  );
  writeFileSync(join(root, "requirements.txt"), "pytest\n");
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  fakeBin(bin, "npm", 0); // Node passes
  fakeBin(bin, "pytest", 1); // pytest fails
  const r = withBins(bin, () => verify({ targetRoot: root }));
  assert.equal(r.tests.status, "FAIL");
  assert.equal(r.ok, false);
  const failed = r.tests.executed.find((s) => s.label.includes("pytest"));
  assert.equal(failed.status, "FAIL");
  assert.equal(failed.exitCode, 1, "the real non-zero exit code is recorded");
});

// ---------------------------------------------------------------------------
// ME-02 — a suite that never executed (spawn failure) is INCOMPLETE, never a FAIL.
// ---------------------------------------------------------------------------

test("verify: a suite killed by a signal ⇒ INCOMPLETE, not FAIL (ME-02)", () => {
  // The classification is pure, so every "never reached a verdict" shape is checked on
  // EVERY OS. The old test could only express this with a `#!/bin/sh … kill -9 $$` fixture,
  // which Windows cannot run at all: it exits with a real code, so verify (correctly) called
  // it FAIL and the test failed for a reason that had nothing to do with signals.
  const ctx = { label: "pytest -q", bin: "pytest", timeout: 1000 };
  const killed = classifySuiteFailure({ status: null, signal: "SIGKILL" }, ctx);
  assert.equal(killed.status, "INCOMPLETE", "a signal-killed run is not a test failure");
  assert.equal(killed.exitCode, null);
  assert.equal(killed.signal, "SIGKILL");
  for (const [e, expected] of [
    [{ code: "ENOENT" }, "INCOMPLETE"],
    [{ code: "EACCES" }, "INCOMPLETE"],
    [{ code: "ENOEXEC" }, "INCOMPLETE"],
    [{ code: "ETIMEDOUT" }, "INCOMPLETE"],
    [{ status: null, signal: "SIGTERM" }, "INCOMPLETE"],
    [{ status: 1, stdout: "1 failed" }, "FAIL"], // the ONLY true FAIL: a completed run
    [{ status: 2 }, "FAIL"],
  ]) {
    assert.equal(classifySuiteFailure(e, ctx).status, expected, JSON.stringify(e));
  }
  assert.equal(classifySuiteFailure({ code: "ETIMEDOUT" }, ctx).timedOut, true);

  // End to end where the OS can express it: a suite that really is killed by a signal.
  if (process.platform === "win32") return;
  const root = gitRepo();
  writeFileSync(join(root, "requirements.txt"), "pytest\n");
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  const p = join(bin, "pytest");
  writeFileSync(p, "#!/bin/sh\nkill -9 $$\n");
  chmodSync(p, 0o755);
  const r = withBins(bin, () => verify({ targetRoot: root }));
  assert.equal(r.tests.status, "INCOMPLETE", "a signal-killed run is not a test failure");
  assert.equal(r.ok, false);
  const s = r.tests.executed.find((x) => x.label.includes("pytest"));
  assert.equal(s.status, "INCOMPLETE");
  assert.ok(s.signal || s.code, `spawn signal/code recorded (${s.signal ?? s.code})`);
});

// ---------------------------------------------------------------------------
// HI-02 / ME-04 — codeState fingerprint bound to the exact tree state.
// ---------------------------------------------------------------------------

test("computeCodeState: stable for an unchanged tree; tracked and untracked edits change dirtyHash", () => {
  const root = gitRepo();
  writeFileSync(join(root, "a.js"), "export const a = 1\n");
  execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: root, stdio: "ignore" });

  const s1 = computeCodeState(root);
  assert.equal(s1.gitAvailable, true);
  assert.equal(typeof s1.head, "string");
  assert.ok(s1.head.length >= 7, "HEAD sha captured");
  assert.equal(typeof s1.dirtyHash, "string");
  assert.equal(computeCodeState(root).dirtyHash, s1.dirtyHash, "unchanged tree → stable hash");

  writeFileSync(join(root, "a.js"), "export const a = 2\n"); // tracked edit
  const s2 = computeCodeState(root);
  assert.notEqual(s2.dirtyHash, s1.dirtyHash, "a tracked edit changes dirtyHash");

  writeFileSync(join(root, "b.js"), "export const b = 3\n"); // untracked file
  const s3 = computeCodeState(root);
  assert.notEqual(s3.dirtyHash, s2.dirtyHash, "an untracked file changes dirtyHash");
});

test("computeCodeState: non-git dir → gitAvailable:false, dirtyHash null (ME-04)", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-nogit-"));
  const s = computeCodeState(dir);
  assert.equal(s.gitAvailable, false);
  assert.equal(s.dirtyHash, null);
  assert.equal(s.head, null);
});

test("verify: provenance carries the codeState fingerprint (HI-02)", () => {
  const root = gitRepo();
  writeFileSync(join(root, "a.js"), "export const a = 1\n");
  const r = verify({ targetRoot: root });
  assert.ok(r.provenance.codeState, "codeState present on provenance");
  assert.equal(r.provenance.codeState.gitAvailable, true);
  assert.equal(typeof r.provenance.codeState.dirtyHash, "string");
  assert.ok("head" in r.provenance.codeState);
});

// B7: `"test": "node --test || true"` exits 0 whatever the tests do, so `forge verify`
// reported PASS and the Stop gate accepted it as evidence.
test("verify: a test script that masks its own failures is INCOMPLETE, never PASS (B7)", () => {
  for (const script of [
    "node --test || true",
    "node --test || exit 0",
    "node --test; true",
    "node --test || :",
    "jest --passWithNoTests",
  ]) {
    assert.equal(maskedTestScript(fixtureWithTestScript(script)), script, `masked: ${script}`);
  }
  for (const script of ["node --test", "npm run test:unit && npm run test:e2e", "jest --ci"]) {
    assert.equal(maskedTestScript(fixtureWithTestScript(script)), null, `honest: ${script}`);
  }
  const root = fixtureWithTestScript("node --test || true");
  writeFileSync(
    join(root, "x.test.js"),
    "import test from 'node:test';\ntest('t', () => { throw new Error('x'); });\n",
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "INCOMPLETE", "a masked script cannot produce a verdict");
  assert.equal(r.ok, false);
  assert.match(r.tests.executed[0].output, /masks failures/);
});

// B7: the provenance stamp carries a MAC over the verdict it claims.
test("verify: the provenance stamp is signed, and an edited one no longer verifies (B7)", () => {
  const root = fixtureWithTestScript("node --test");
  const r = verify({ targetRoot: root });
  assert.equal(typeof r.provenance.signature, "string", "the stamp is signed");
  assert.equal(r.provenance.signature, provenanceMac(r.provenance));
  const tampered = { ...r.provenance, tests: { ...r.provenance.tests, status: "PASS" } };
  if (r.provenance.tests.status !== "PASS")
    assert.notEqual(tampered.signature, provenanceMac(tampered), "flipping the verdict breaks it");
  const handWritten = { tests: { status: "PASS" }, codeState: r.provenance.codeState };
  assert.notEqual(handWritten.signature, provenanceMac(handWritten), "an unsigned stamp fails");
  // …and the signer is what closes the gap: only `forge verify` runs it.
  assert.equal(signProvenance(handWritten).signature, provenanceMac(handWritten));
});

// ---------------------------------------------------------------------------
// Review 2026-09-26 — F01: the fingerprint is a canonical manifest, not a byte stream.
// ---------------------------------------------------------------------------

const committedRepo = () => {
  const root = gitRepo();
  writeFileSync(join(root, "keep.js"), "export const keep = 1\n");
  execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: root, stdio: "ignore" });
  return root;
};

test("F01: renaming an untracked file (identical bytes) changes the fingerprint", () => {
  const root = committedRepo();
  writeFileSync(join(root, "a.js"), "export const x = 42\n");
  const before = computeCodeState(root);
  renameSync(join(root, "a.js"), join(root, "b.js"));
  const after = computeCodeState(root);
  assert.equal(before.scheme, CODE_STATE_SCHEME);
  assert.notEqual(after.dirtyHash, before.dirtyHash, "a.js → b.js is a different code state");
});

test("F01: moving bytes between untracked files ([ab,c] vs [a,bc]) changes the fingerprint", () => {
  const root = committedRepo();
  writeFileSync(join(root, "x.js"), "ab");
  writeFileSync(join(root, "y.js"), "c");
  const s1 = computeCodeState(root);
  writeFileSync(join(root, "x.js"), "a");
  writeFileSync(join(root, "y.js"), "bc");
  assert.notEqual(computeCodeState(root).dirtyHash, s1.dirtyHash, "file boundaries are bound");
});

test("F01: an added EMPTY untracked file, and HEAD itself, are part of the code state", () => {
  const root = committedRepo();
  const clean = computeCodeState(root);
  writeFileSync(join(root, "empty.js"), "");
  assert.notEqual(computeCodeState(root).dirtyHash, clean.dirtyHash, "empty file changes it");
  execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "second"], { cwd: root, stdio: "ignore" });
  const cleanAtNewHead = computeCodeState(root);
  // Both states are CLEAN (empty diff) — only HEAD differs. v1 hashed them identically.
  assert.notEqual(
    cleanAtNewHead.dirtyHash,
    clean.dirtyHash,
    "a different commit is not the same code",
  );
});

test("F01: an untracked file's exec bit and a symlink target are bound", {
  skip: process.platform === "win32" && "POSIX modes/symlinks",
}, () => {
  const root = committedRepo();
  writeFileSync(join(root, "run.sh"), "echo hi\n");
  const s1 = computeCodeState(root);
  chmodSync(join(root, "run.sh"), 0o755);
  const s2 = computeCodeState(root);
  assert.notEqual(s2.dirtyHash, s1.dirtyHash, "mode change is a code-state change");
  symlinkSync("keep.js", join(root, "link.js"));
  const s3 = computeCodeState(root);
  renameSync(join(root, "link.js"), join(root, "link2.js"));
  assert.notEqual(computeCodeState(root).dirtyHash, s3.dirtyHash, "symlink path is bound");
});

test("F01: an unreadable untracked file makes the state unbindable (fail closed)", {
  skip:
    (process.platform === "win32" || process.getuid?.() === 0) &&
    "needs a non-root POSIX user (root reads mode-000 files)",
}, () => {
  const root = committedRepo();
  writeFileSync(join(root, "secret.js"), "x");
  chmodSync(join(root, "secret.js"), 0o000);
  const s = computeCodeState(root);
  assert.equal(s.dirtyHash, null);
  assert.match(s.unbindable, /could not be read/);
  chmodSync(join(root, "secret.js"), 0o644);
});

test("F01: the stamp's signature binds the fingerprint scheme (old-scheme stamps are stale)", () => {
  const stamp = {
    tests: { status: "PASS" },
    codeState: { scheme: CODE_STATE_SCHEME, head: "a".repeat(40), dirtyHash: "b".repeat(64) },
  };
  signProvenance(stamp);
  const v1 = { ...stamp, codeState: { ...stamp.codeState, scheme: undefined } };
  assert.notEqual(
    provenanceMac(v1),
    stamp.signature,
    "a stamp without the v2 scheme no longer verifies",
  );
});

// ---------------------------------------------------------------------------
// N05: nested repositories are bound by their own code state; what cannot be bound is never a
// silent PASS.
// ---------------------------------------------------------------------------

/** A committed git repo at `dir` holding `files`. */
const repoAt = (dir, files) => {
  mkdirSync(dir, { recursive: true });
  const g = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  g("init");
  g("config", "user.email", "t@t.t");
  g("config", "user.name", "t");
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  g("add", "-A");
  g("commit", "-m", "init");
  return dir;
};

test("N05: an untracked nested repository is bound by its own HEAD, diff and untracked files", () => {
  const root = committedRepo();
  const inner = repoAt(join(root, "inner"), { "subject.cjs": "module.exports = 42;\n" });
  const s0 = computeCodeState(root);
  assert.equal(s0.unbound, undefined, "the nested repo is bound, not merely listed");
  writeFileSync(join(inner, "subject.cjs"), "module.exports = 0;\n"); // the review's mutation
  const s1 = computeCodeState(root);
  assert.notEqual(s1.dirtyHash, s0.dirtyHash, "an edit inside the nested repo is a code change");
  writeFileSync(join(inner, "subject.cjs"), "module.exports = 1;\n");
  assert.notEqual(computeCodeState(root).dirtyHash, s1.dirtyHash, "…and so is the next one");
  writeFileSync(join(inner, "new.cjs"), "");
  const s2 = computeCodeState(root);
  execFileSync("git", ["add", "-A"], { cwd: inner, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "x"], { cwd: inner, stdio: "ignore" });
  assert.notEqual(computeCodeState(root).dirtyHash, s2.dirtyHash, "its HEAD is bound too");
});

test("N05: a submodule's working tree is bound — every edit, not one '-dirty' flag", () => {
  const root = committedRepo();
  const src = repoAt(join(mkdtempSync(join(tmpdir(), "forge-sub-")), "lib"), {
    "lib.cjs": "module.exports = 1;\n",
  });
  execFileSync(
    "git",
    ["-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "vendor/lib"],
    { cwd: root, stdio: "ignore" },
  );
  execFileSync("git", ["commit", "-qm", "sub"], { cwd: root, stdio: "ignore" });
  const clean = computeCodeState(root);
  assert.equal(clean.unbound, undefined);
  writeFileSync(join(root, "vendor", "lib", "lib.cjs"), "module.exports = 2;\n");
  const once = computeCodeState(root);
  writeFileSync(join(root, "vendor", "lib", "lib.cjs"), "module.exports = 3;\n");
  const twice = computeCodeState(root);
  assert.notEqual(once.dirtyHash, clean.dirtyHash);
  assert.notEqual(
    twice.dirtyHash,
    once.dirtyHash,
    "git diff shows both as '-dirty'; the state does not",
  );
  // A submodule that is not checked out is an empty directory: nothing to bind, nothing unbound.
  const fresh = committedRepo();
  mkdirSync(join(fresh, "vendor", "lib"), { recursive: true });
  writeFileSync(
    join(fresh, ".gitmodules"),
    '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ../lib\n',
  );
  assert.equal(computeCodeState(fresh).unbound, undefined);
});

test("N05 round 2: a gitlink with no .gitmodules entry, and every .gitmodules spelling, is bound", () => {
  // `git add inner` of an embedded repo: a gitlink in the index, no .gitmodules at all.
  const root = committedRepo();
  const inner = repoAt(join(root, "inner"), { "subject.cjs": "module.exports = 42;\n" });
  execFileSync("git", ["add", "inner"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["commit", "-qm", "gitlink"], { cwd: root, stdio: "ignore" });
  const s0 = computeCodeState(root);
  assert.equal(s0.unbound, undefined);
  writeFileSync(join(inner, "subject.cjs"), "module.exports = 0;\n");
  assert.notEqual(computeCodeState(root).dirtyHash, s0.dirtyHash, "the gitlink's tree is bound");
  // .gitmodules spellings git reads (inline comments, quotes, key case) are read by git itself.
  for (const line of [
    "path = vendor/lib ; pinned",
    "path = vendor/lib # note",
    'path = "vendor/lib"',
    "Path = vendor/lib",
  ]) {
    const r = committedRepo();
    const lib = repoAt(join(r, "vendor", "lib"), { "lib.cjs": "module.exports = 1;\n" });
    writeFileSync(join(r, ".gitmodules"), `[submodule "lib"]\n\t${line}\n\turl = ../lib\n`);
    const before = computeCodeState(r);
    writeFileSync(join(lib, "lib.cjs"), "module.exports = 2;\n");
    assert.notEqual(computeCodeState(r).dirtyHash, before.dirtyHash, line);
  }
  // A registered submodule whose directory is gone cannot be bound: never silently skipped.
  const gone = committedRepo();
  writeFileSync(join(gone, ".gitmodules"), '[submodule "x"]\n\tpath = vendor/x\n\turl = ../x\n');
  assert.deepEqual(computeCodeState(gone).unbound, ["vendor/x/"]);
});

test("N05 round 2: a nested repo cannot exclude its own files from the outer proof", () => {
  const root = committedRepo();
  const inner = repoAt(join(root, "inner"), { "subject.cjs": "module.exports = 42;\n" });
  // its private exclude file and its own forge config are not the outer repo's declarations
  writeFileSync(join(inner, ".git", "info", "exclude"), "*\n");
  mkdirSync(join(inner, ".forge"), { recursive: true });
  writeFileSync(
    join(inner, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { generated: ["**"] } }),
  );
  writeFileSync(join(inner, "added.cjs"), "module.exports = 1;\n");
  const s0 = computeCodeState(root);
  writeFileSync(join(inner, "added.cjs"), "module.exports = 2;\n");
  assert.notEqual(computeCodeState(root).dirtyHash, s0.dirtyHash);
});

test("N05: the review's fixture — a test mutating nested-repo code is never a PASS", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node --test check.test.cjs");
  writeFileSync(
    join(root, "check.test.cjs"),
    "const {test}=require('node:test');const fs=require('node:fs');const assert=require('node:assert/strict');" +
      "test('read nested source then mutate',()=>{assert.equal(require('./inner/subject.cjs'),42);fs.writeFileSync('inner/subject.cjs','module.exports = 0;\\n')});\n",
  );
  repoAt(join(root, "inner"), { "subject.cjs": "module.exports = 42;\n" });
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "INCOMPLETE", r.tests.output);
  assert.equal(r.tests.mutated, true);
  assert.notEqual(r.provenance.event.post.dirtyHash, r.provenance.event.pre.dirtyHash);
});

test("N05: code the fingerprint cannot bind makes a PASS INCOMPLETE; verify.external declares it", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node --test");
  writeFileSync(
    join(root, "ok.test.cjs"),
    "const { test } = require('node:test');\ntest('ok', () => {});\n",
  );
  // Repositories nested past the followed depth cannot be bound.
  let dir = root;
  for (const name of ["a", "b", "c", "d"]) {
    dir = join(dir, name);
    repoAt(dir, { "x.txt": name });
  }
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "INCOMPLETE");
  assert.deepEqual(r.tests.unbound, ["a/b/c/d/"]);
  assert.match(r.tests.output, /cannot bind: a\/b\/c\/d\//);
  assert.deepEqual(r.provenance.event.pre.unbound, ["a/b/c/d/"], "carried into the evidence");
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { external: ["a"] } }),
  );
  const declared = verify({ targetRoot: root });
  assert.equal(declared.tests.status, "PASS", declared.tests.output);
  assert.deepEqual(declared.provenance.event.external, ["a"], "the declared boundary is recorded");
  assert.equal(declared.provenance.event.pre.unbound, undefined);
});

// ---------------------------------------------------------------------------
// F10: a verdict is bound to the bytes it TESTED — a mutation during the run is INCOMPLETE.
// ---------------------------------------------------------------------------

test("F10: a test that rewrites source during the run cannot produce a signed PASS", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node --test");
  writeFileSync(join(root, "subject.cjs"), "module.exports = 42;\n");
  writeFileSync(
    join(root, "subject.test.cjs"),
    [
      "const { test } = require('node:test');",
      "const assert = require('node:assert');",
      "const fs = require('node:fs');",
      "test('checks then mutates', () => {",
      "  assert.strictEqual(require('./subject.cjs'), 42);",
      "  fs.writeFileSync(__dirname + '/subject.cjs', 'module.exports = 0;\\n');",
      "});",
      "",
    ].join("\n"),
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.executed[0].status, "PASS", "the suite itself passed…");
  assert.equal(r.tests.status, "INCOMPLETE", "…but the tree moved, so no verdict is bound");
  assert.equal(r.tests.mutated, true);
  assert.equal(r.ok, false);
  assert.notEqual(r.provenance.codeState.dirtyHash, r.provenance.codeStateAfter.dirtyHash);
  assert.equal(
    r.provenance.codeStateAfter.dirtyHash,
    computeCodeState(root).dirtyHash,
    "the after-state is the mutated tree",
  );
  assert.equal(r.provenance.signature, provenanceMac(r.provenance), "signed as INCOMPLETE");
});

test("F10: outputs declared in verify.generated may change during the run", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node --test");
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { generated: ["reports/**"] } }),
  );
  writeFileSync(
    join(root, "gen.test.cjs"),
    [
      "const { test } = require('node:test');",
      "const fs = require('node:fs');",
      "test('writes a report', () => {",
      "  fs.mkdirSync(__dirname + '/reports', { recursive: true });",
      "  fs.writeFileSync(__dirname + '/reports/out.txt', String(Date.now()));",
      "});",
      "",
    ].join("\n"),
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "PASS", r.tests.output);
  assert.equal(r.tests.mutated, undefined);
});

// ---------------------------------------------------------------------------
// F08/F09: suites are planned per package; coverage is explicit.
// ---------------------------------------------------------------------------

const monorepo = ({ rootScript = "node --test", workspaces = ["packages/*"] } = {}) => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "mono", private: true, workspaces, scripts: { test: rootScript } }),
  );
  writeFileSync(
    join(root, "root.test.cjs"),
    "const { test } = require('node:test');\ntest('root ok', () => {});\n",
  );
  mkdirSync(join(root, "packages", "bad"), { recursive: true });
  writeFileSync(
    join(root, "packages", "bad", "package.json"),
    JSON.stringify({ name: "bad", scripts: { test: 'node -e "process.exit(1)"' } }),
  );
  return root;
};

test("F08: a failing workspace package cannot hide behind a passing root suite", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = monorepo();
  const r = verify({ targetRoot: root });
  const nested = r.tests.executed.find((s) => s.cwd === "packages/bad");
  assert.ok(nested, `the nested suite ran: ${JSON.stringify(r.tests.executed)}`);
  assert.equal(nested.status, "FAIL");
  assert.equal(r.tests.status, "FAIL");
  assert.deepEqual(r.tests.coverage.required, [".", "packages/bad"]);
});

test("F08: a recursive root script covers declared workspaces once (no duplicate run)", () => {
  const root = monorepo({ rootScript: "npm test --workspaces --if-present" });
  const plan = planSuites(root);
  assert.equal(plan.suites.length, 1, "only the root suite runs");
  assert.deepEqual(plan.suites[0].covers, [".", "packages/bad"], "…and it covers the workspace");
  assert.equal(plan.coverage.rootCoversWorkspaces, true);
  assert.equal(plan.coverage.basis["packages/bad"], "inferred", "N03: labelled as inferred");
});

test("N03: Node's preload flag `-r` is not a recursive workspace run — the failing member runs", {
  skip: NO_NPM_SPAWN,
}, () => {
  // The review's counterexample: the root script preloads a setup file with `node -r`.
  const root = monorepo({ rootScript: "node -r ./setup.cjs --test root.test.cjs" });
  writeFileSync(join(root, "setup.cjs"), "// a normal Node preload\n");
  const plan = planSuites(root);
  assert.equal(plan.coverage.rootCoversWorkspaces, false);
  assert.equal(plan.coverage.rootRun, undefined);
  assert.deepEqual(plan.coverage.basis, { ".": "measured", "packages/bad": "measured" });
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "FAIL", "the nested failure is executed and reported");
  assert.equal(r.tests.executed.find((s) => s.cwd === "packages/bad")?.status, "FAIL");
});

test("N03 round 2: configuration, caches and member rules narrow what a recursive run reaches", () => {
  const mono = (rootScript, files = {}) => {
    const root = monorepo({ rootScript });
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    return planSuites(root);
  };
  const inferred = (plan) => plan.coverage.basis["packages/bad"] === "inferred";
  assert.equal(inferred(mono("npm test --workspaces")), true, "the baseline is inferred");
  // configuration that narrows the run
  const npmrc = mono("npm test --workspaces", { ".npmrc": "workspace=packages/good\n" });
  assert.equal(inferred(npmrc), false);
  assert.match(npmrc.coverage.rootRunRefused.reason, /\.npmrc sets workspace/);
  // a cache that may REPLAY an earlier result
  const turbo = { "turbo.json": JSON.stringify({ tasks: { test: {} } }) };
  const cached = mono("turbo run test", turbo);
  assert.equal(inferred(cached), false);
  assert.match(cached.coverage.rootRunRefused.reason, /replay a cached test result/);
  assert.equal(inferred(mono("turbo run test --force", turbo)), true);
  assert.equal(
    inferred(mono("turbo run test", { "turbo.json": '{"tasks":{"test":{"cache":false}}}' })),
    true,
  );
  assert.equal(
    inferred(mono("turbo run test --force", { "turbo.json": '{"tasks":{"good#test":{}}}' })),
    false,
    "a package-specific task list",
  );
  assert.equal(inferred(mono("nx run-many -t test")), false, "nx without --skip-nx-cache");
  assert.equal(
    inferred(mono("nx run-many -t test --skip-nx-cache", { ".nxignore": "packages/bad\n" })),
    false,
  );
  assert.equal(
    inferred(mono("nx run-many -t test --skip-nx-cache", { "packages/bad/project.json": "{}" })),
    false,
    "a project.json can redefine the target",
  );
  assert.equal(
    inferred(
      mono("lerna run test --skip-nx-cache", {
        "lerna.json": JSON.stringify({ command: { run: { ignore: "bad" } } }),
      }),
    ),
    false,
  );
  // yarn 1 skips a member with no version
  assert.equal(inferred(mono("yarn workspaces run test")), false);
  // a member whose own script masks a failure is run on its own
  const masked = mono("npm test --workspaces", {
    "packages/bad/package.json": JSON.stringify({
      name: "bad",
      scripts: { test: 'node -e "process.exit(1)" || true' },
    }),
  });
  assert.equal(inferred(masked), false);
  // a package manager shim in node_modules/.bin would run instead of the real one
  assert.equal(inferred(mono("npm test --workspaces", { "node_modules/.bin/npm": "" })), false);
});

test("Q02: a local program named like npm never covers the workspaces; a declaration stays declared", () => {
  // The review's fixture: `./tools/npm` only exits 0, and `packages/bad` fails on its own.
  const root = monorepo({ rootScript: "./tools/npm test --workspaces" });
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(join(root, "tools", "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const plan = planSuites(root);
  assert.equal(plan.coverage.rootCoversWorkspaces, false);
  assert.equal(plan.coverage.rootRun, undefined, "no recognized run is recorded");
  assert.deepEqual(plan.coverage.basis, { ".": "measured", "packages/bad": "measured" });
  assert.ok(
    plan.suites.some((x) => x.cwd === "packages/bad"),
    "the member runs on its own",
  );
  assert.equal(plan.coverage.rootRunRefused?.command, "./tools/npm test --workspaces");
  assert.match(
    plan.coverage.rootRunRefused?.reason ?? "",
    /`\.\/tools\/npm` is a program named by its path, not npm itself/,
  );
  // An explicit declaration still covers the member — labelled as the declaration it is.
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { workspaces: "root" } }),
  );
  const declared = planSuites(root);
  assert.equal(declared.coverage.basis["packages/bad"], "declared");
  assert.equal(declared.coverage.declared, "verify.workspaces=root");
  assert.equal(declared.coverage.rootRun, undefined, "never recorded as a recognized run");
});

test("Q02: the review's fixture verifies FAIL — the member's own failure decides", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = monorepo({ rootScript: "./tools/npm test --workspaces" });
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(join(root, "tools", "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "FAIL", JSON.stringify(r.tests.executed));
  assert.equal(r.tests.executed.find((s) => s.cwd === ".")?.status, "PASS", "the stub exits 0");
  assert.equal(r.tests.executed.find((s) => s.cwd === "packages/bad")?.status, "FAIL");
  assert.equal(r.tests.coverage.basis["packages/bad"], "measured");
});

test("N03 round 2: a root runner that never runs scripts.test infers nothing", () => {
  const root = monorepo({ rootScript: "npm test --workspaces" });
  writeFileSync(join(root, "bun.lockb"), "");
  const plan = planSuites(root);
  assert.deepEqual(
    plan.suites.find((x) => x.cwd === ".")?.runner?.args,
    ["run", "test"],
    "a bun project runs its test SCRIPT (`bun run test`), not Bun's own runner",
  );
  assert.equal(plan.coverage.basis["packages/bad"], "inferred");
});

test("N03 round 2: a script-shell that is not a shell makes npm suites INCOMPLETE", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript('node -e "process.exit(1)"');
  writeFileSync(join(root, ".npmrc"), "script-shell=/bin/true\n");
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "INCOMPLETE");
  assert.match(r.tests.executed[0].output, /script-shell is \/bin\/true/);
});

test("N03: a recognized run covers only the members of the tool's OWN list (negations too)", () => {
  const root = monorepo({ rootScript: "pnpm -r test", workspaces: ["apps/*"] });
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    "packages:\n  - 'packages/*'\n  - '!packages/legacy'\n",
  );
  for (const name of ["web", "legacy"]) {
    mkdirSync(join(root, "packages", name), { recursive: true });
    writeFileSync(
      join(root, "packages", name, "package.json"),
      JSON.stringify({ name, scripts: { test: "node --test" } }),
    );
  }
  // A Python package inside a workspace directory: `pnpm -r test` never runs pytest.
  mkdirSync(join(root, "packages", "py"), { recursive: true });
  writeFileSync(join(root, "packages", "py", "pyproject.toml"), "[tool.pytest.ini_options]\n");
  const plan = planSuites(root);
  assert.deepEqual(plan.coverage.rootRun, { tool: "pnpm", command: "pnpm -r test" });
  const byCwd = (cwd) => plan.suites.filter((s) => s.cwd === cwd).map((s) => s.label);
  assert.ok(plan.suites[0].covers.includes("packages/web"), "a member rides on the root run");
  assert.equal(plan.coverage.basis["packages/web"], "inferred");
  assert.ok(byCwd("packages/legacy").length, "a negated package runs its own suite");
  assert.equal(plan.coverage.basis["packages/legacy"], "measured");
  assert.ok(byCwd("packages/py").length, "a non-script suite is never inferred from `pnpm -r`");
  assert.equal(plan.coverage.basis["packages/py"], "measured");
});

test("F08: verify.workspaces=root is an explicit coverage declaration; exclude/fixtures skip", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = monorepo();
  mkdirSync(join(root, "test", "fixtures", "pkg"), { recursive: true });
  writeFileSync(
    join(root, "test", "fixtures", "pkg", "package.json"),
    JSON.stringify({ scripts: { test: "exit 1" } }),
  );
  const plan = planSuites(root);
  assert.ok(
    plan.coverage.excluded.some((e) => e.path === "test/fixtures/pkg"),
    "a fixture package is not a required suite",
  );
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { exclude: ["packages/bad"] } }),
  );
  const excluded = verify({ targetRoot: root });
  assert.equal(excluded.tests.status, "PASS", excluded.tests.output);
  assert.ok(excluded.tests.coverage.excluded.some((e) => e.reason === "verify.exclude"));
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ verify: { workspaces: "root" } }),
  );
  const declared = planSuites(root);
  assert.equal(declared.suites.length, 1);
  assert.ok(declared.suites[0].covers.includes("packages/bad"));
  // N03: a declaration is labelled as one — never as a measured or inferred verdict.
  assert.equal(declared.coverage.basis["packages/bad"], "declared");
  assert.equal(declared.coverage.declared, "verify.workspaces=root");
});

test("F08: a nested suite forge cannot execute leaves its package uncovered → INCOMPLETE", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node --test");
  mkdirSync(join(root, "services", "api"), { recursive: true });
  // cargo has no built-in executor (go has one since wave 8, finding G)
  writeFileSync(
    join(root, "services", "api", "Cargo.toml"),
    '[package]\nname = "api"\nversion = "0.1.0"\n',
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "INCOMPLETE");
  assert.deepEqual(r.tests.coverage.uncovered, ["services/api"]);
  assert.ok(r.tests.notExecuted.some((l) => l.includes("services/api")));
});

test("F09: an explicit passing script + a runner devDependency is a complete PASS", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "t",
      scripts: { test: "node --test" },
      devDependencies: { vitest: "2" },
    }),
  );
  writeFileSync(
    join(root, "ok.test.cjs"),
    "const { test } = require('node:test');\ntest('ok', () => {});\n",
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "PASS", r.tests.output);
  assert.deepEqual(
    r.tests.notExecuted,
    [],
    "the vitest dependency is inventory, not an obligation",
  );
});

// ---------------------------------------------------------------------------
// A01: one verifier event per run — id, suites, coverage, pre/post state, environment.
// ---------------------------------------------------------------------------

test("A01: verify records an immutable, MAC'd verifier event", { skip: NO_NPM_SPAWN }, () => {
  const root = fixtureWithTestScript("node --test");
  writeFileSync(
    join(root, "ok.test.cjs"),
    "const { test } = require('node:test');\ntest('ok', () => {});\n",
  );
  const r = verify({ targetRoot: root });
  const e = r.provenance.event;
  assert.match(e.runId, /^[0-9a-f-]{36}$/);
  assert.equal(e.status, "PASS");
  assert.equal(e.pre.dirtyHash, r.provenance.codeState.dirtyHash);
  assert.equal(e.post.dirtyHash, e.pre.dirtyHash);
  assert.deepEqual(e.suites[0].covers, ["."]);
  assert.equal(typeof e.environment.digest, "string");
  const events = readVerifyEvents(root);
  assert.equal(events.length, 1);
  assert.equal(events[0].runId, e.runId);
  assert.equal(events[0].authenticated, true);
  assert.equal(events[0].authScope, "event", "a v2 event's MAC covers every field");
  // A hand-edited event line is read back, but never as authenticated evidence — whichever
  // field was edited (review suggestion 2: the MAC covers the whole event, not a subset).
  const path = join(root, ".forge", "verify-events.jsonl");
  const line = JSON.parse(readFileSync(path, "utf8").trim());
  for (const edit of [
    { status: "FAIL" },
    { suites: [{ ...line.suites[0], exitCode: 1 }] },
    { coverage: { ...line.coverage, required: [] } },
    { environment: { ...line.environment, node: "v0.0.0" } },
    { status: "FAIL", authenticated: true, authScope: "event" }, // derived: never read from file
  ]) {
    writeFileSync(path, `${JSON.stringify({ ...line, ...edit })}\n`);
    const [read] = readVerifyEvents(root);
    assert.equal(read.authenticated, false, JSON.stringify(edit));
    assert.equal(read.authScope, null);
  }
});

test("F10: interpreter caches written by a test run are not a code mutation", {
  skip: NO_NPM_SPAWN,
}, () => {
  const root = fixtureWithTestScript("node write-cache.cjs");
  writeFileSync(
    join(root, "write-cache.cjs"),
    [
      "const fs = require('node:fs');",
      "fs.mkdirSync(__dirname + '/pkg/__pycache__', { recursive: true });",
      "fs.writeFileSync(__dirname + '/pkg/__pycache__/m.cpython-312.pyc', String(Date.now()));",
      "fs.mkdirSync(__dirname + '/.pytest_cache', { recursive: true });",
      "fs.writeFileSync(__dirname + '/.pytest_cache/state', String(Date.now()));",
      "",
    ].join("\n"),
  );
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "PASS", r.tests.output);
  assert.equal(r.tests.mutated, undefined);
});

// ---------------------------------------------------------------------------
// Item 41 — granular NOT_CONFIGURED: which subsystem is missing + the fix.
// ---------------------------------------------------------------------------

test("verify: NOT_CONFIGURED names the missing piece — package.json without test script", () => {
  const root = gitRepo();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x" }));
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "NOT_CONFIGURED");
  assert.equal(r.tests.notConfigured.reason, "no-test-script");
  assert.match(r.tests.notConfigured.detail, /no `test` script/);
  assert.match(r.tests.notConfigured.fix, /"test"/);
});

test("verify: NOT_CONFIGURED names the missing piece — no manifest at all", () => {
  const root = gitRepo();
  const r = verify({ targetRoot: root });
  assert.equal(r.tests.status, "NOT_CONFIGURED");
  assert.equal(r.tests.notConfigured.reason, "no-project");
  assert.match(r.tests.notConfigured.fix, /forge init/);
});

// ---------------------------------------------------------------------------
// Items 6 + 7 — adaptive budget; the timeout names the hung suite (HUNG).
// ---------------------------------------------------------------------------

test("defaultVerifyBudgetMs: 600s on 4+ cores, more on slower iron (capped 3x)", () => {
  assert.equal(defaultVerifyBudgetMs(8), 600000);
  assert.equal(defaultVerifyBudgetMs(4), 600000);
  assert.equal(defaultVerifyBudgetMs(2), 1200000, "the 2-core case that SIGTERMd the suite");
  assert.equal(defaultVerifyBudgetMs(1), 1800000, "capped at 3x, not 4x");
  assert.ok(defaultVerifyBudgetMs() >= 600000, "live machine gets at least the base");
});

test("classifySuiteFailure: a timed-out suite is named HUNG with its label", () => {
  const err = Object.assign(new Error("timed out"), { code: "ETIMEDOUT", signal: "SIGTERM" });
  const r = classifySuiteFailure(err, { label: "npm test", bin: "npm", timeout: 600000 });
  assert.equal(r.status, "INCOMPLETE");
  assert.equal(r.timedOut, true);
  assert.match(r.output, /HUNG/);
  assert.match(r.output, /npm test/);
  assert.match(r.output, /600000/);
});

// Windows: same F10 mutation-detection sensitivity as demo.test.js (see note there).
// The onProgress heartbeat is covered on Linux/macOS.
const winSkipHeartbeat =
  process.platform === "win32" && "F10 mutation detection is git-environment-sensitive on Windows";
test("verify: onProgress heartbeat fires per suite (does not disturb the verdict)", {
  skip: winSkipHeartbeat,
}, () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "x", type: "module", scripts: { test: "node --test test/a.test.js" } }),
  );
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(
    join(root, "test", "a.test.js"),
    "import { test } from 'node:test';\ntest('a', () => {});\n",
  );
  const events = [];
  const r = verify({ targetRoot: root, onProgress: (e) => events.push(e) });
  assert.equal(r.tests.status, "PASS");
  assert.ok(
    events.some((e) => e.phase === "start"),
    "a start pulse per suite",
  );
  assert.ok(
    events.some((e) => e.phase === "done" && e.status === "PASS"),
    "a done pulse",
  );
});

test("a skipped baseline test produces a signed SUSPECT verdict despite a green suite", {
  skip: NO_NPM_SPAWN,
}, (t) => {
  const root = fixtureWithTestScript("node --test accounts.test.cjs");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "accounts.test.cjs");
  const source =
    'const test = require("node:test");\nconst assert = require("node:assert/strict");\ntest("rejects unauthorized accounts", () => assert.equal(401, 401));\n';
  writeFileSync(file, source);
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("add", ".");
  git("commit", "-qm", "acceptance case");
  git("branch", "test-baseline");
  writeFileSync(file, source.replace('test("rejects', 'test.skip("rejects'));
  git("commit", "-qam", "skip the rejection check");
  const result = verify({ targetRoot: root, base: "test-baseline" });
  assert.equal(result.tests.executed[0].status, "PASS");
  assert.equal(result.ok, false);
  assert.equal(result.tests.status, "SUSPECT");
  assert.ok(result.testIntegrity.findings.some((f) => f.file === "accounts.test.cjs"));
  const [event] = readVerifyEvents(root);
  assert.equal(event.authenticated, true);
  assert.equal(event.testIntegrity.status, "suspect");
  assert.ok(event.suites[0].durationMs >= 0);
  assert.deepEqual(event.suites[0].reportedCounts, {
    total: 1,
    pass: 0,
    fail: 0,
    cancelled: 0,
    skipped: 1,
    todo: 0,
  });
});

// ---------------------------------------------------------------------------
// Maven and Gradle: the default verifier runs the project's own build, once, from the root.
// ---------------------------------------------------------------------------
// On Windows the Maven/Gradle wrappers and installs are .cmd scripts, which verify never runs
// through a shell: there the same fixtures must come back report-only, never PASS.
const WINDOWS = process.platform === "win32";
/** @param {any} r @param {string} label */
const assertReportOnlyOnWindows = (r, label) => {
  assert.notEqual(r.tests.status, "PASS", "an unexecuted build is never a pass");
  assert.ok(r.tests.notExecuted.includes(label), `${label} is reported as not executed`);
};

/** A fake build tool: prints `out` and exits `code`. */
const fakeTool = (path, out, code) => {
  writeFileSync(path, `#!/bin/sh\ncat <<'OUT'\n${out}\nOUT\nexit ${code}\n`);
  chmodSync(path, 0o755);
};
const pom = (modules = [], profileModules = []) =>
  `<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId>${
    modules.length
      ? `<modules>${modules.map((m) => `<module>${m}</module>`).join("")}</modules>`
      : ""
  }${
    profileModules.length
      ? `<profiles><profile><id>x</id><modules>${profileModules
          .map((m) => `<module>${m}</module>`)
          .join("")}</modules></profile></profiles>`
      : ""
  }<!-- <modules><module>commented</module></modules> --></project>`;

test("jvmBuildModules reads reactor modules and Gradle includes, not profiles or comments", async () => {
  const { jvmBuildModules } = await import("../src/verify.js");
  const root = mkdtempSync(join(tmpdir(), "forge-jvm-mods-"));
  writeFileSync(join(root, "pom.xml"), pom(["api", "libs/pom.xml"], ["extra"]));
  mkdirSync(join(root, "libs"), { recursive: true });
  writeFileSync(join(root, "libs", "pom.xml"), pom(["core"]));
  writeFileSync(
    join(root, "settings.gradle.kts"),
    'rootProject.name = "x"\n// include(":ignored")\ninclude(\n  ":web",\n  "tools:cli"\n)\ninclude ":docs"\n',
  );
  assert.deepEqual([...jvmBuildModules(root)].sort(), [
    "api",
    "docs",
    "libs",
    "libs/core",
    "tools/cli",
    "web",
  ]);
  // Comments are read the way an XML parser reads them: `<!--` inside CDATA is text, so the
  // module after it still counts, and a commented-out module never does.
  const xml = mkdtempSync(join(tmpdir(), "forge-jvm-xml-"));
  writeFileSync(
    join(xml, "pom.xml"),
    "<project><description><![CDATA[ <!-- not a comment ]]></description>" +
      "<modules><module>real</module><!-- <module>hidden</module> --></modules></project>",
  );
  assert.deepEqual([...jvmBuildModules(xml)], ["real"]);
});

test("observedJvmResult: Maven module totals and reactor, Gradle per-project tasks", async () => {
  const { observedJvmResult } = await import("../src/verify.js");
  const maven = [
    "[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s - in a.FooTest",
    "[INFO] Results:",
    "[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 1",
    "[ERROR] Tests run: 4, Failures: 1, Errors: 1, Skipped: 0",
    "[INFO] Reactor Summary for parent 1.0:",
    "[INFO] parent ............................................. SUCCESS [  0.1 s]",
    "[INFO] My API ............................................. FAILURE [  2.0 s]",
    "[INFO] web ................................................ SKIPPED",
  ].join("\n");
  assert.deepEqual(observedJvmResult(maven, "./mvnw"), {
    counts: { total: 7, pass: 4, fail: 2, cancelled: 0, skipped: 1, todo: 0 },
    modules: [
      { name: "parent", status: "PASS" },
      { name: "My API", status: "FAIL" },
      { name: "web", status: "SKIPPED" },
    ],
  });
  const gradle = [
    "> Task :compileJava",
    "> Task :test NO-SOURCE",
    "> Task :api:testClasses",
    "> Task :api:test",
    "> Task :lib:core:test FAILED",
    "> Task :web:test UP-TO-DATE",
  ].join("\n");
  assert.deepEqual(observedJvmResult(gradle, "gradle")?.modules, [
    { name: ".", status: "NO-TESTS" },
    { name: "api", status: "PASS" },
    { name: "lib/core", status: "FAIL" },
    { name: "web", status: "UP-TO-DATE" },
  ]);
  assert.equal(observedJvmResult("BUILD SUCCESSFUL", "gradle"), null);
});

test("verify runs a Maven reactor once through ./mvnw and reports each module", () => {
  const root = gitRepo();
  writeFileSync(join(root, "pom.xml"), pom(["api", "web"]));
  for (const m of ["api", "web"]) {
    mkdirSync(join(root, m));
    writeFileSync(join(root, m, "pom.xml"), pom());
  }
  fakeTool(
    join(root, "mvnw"),
    [
      "[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 1",
      "[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0",
      "[INFO] Reactor Summary for a 1.0:",
      "[INFO] a .................................................. SUCCESS [  0.1 s]",
      "[INFO] api ................................................ SUCCESS [  1.0 s]",
      "[INFO] web ................................................ SUCCESS [  1.0 s]",
    ].join("\n"),
    0,
  );
  const r = verify({ targetRoot: root });
  if (WINDOWS) return assertReportOnlyOnWindows(r, "./mvnw test");
  assert.equal(r.tests.status, "PASS", r.tests.output);
  assert.equal(r.tests.executed.length, 1, "the modules are not re-run one by one");
  const [suite] = r.tests.executed;
  assert.equal(suite.label, "./mvnw test");
  assert.deepEqual(suite.reportedCounts, {
    total: 5,
    pass: 4,
    fail: 0,
    cancelled: 0,
    skipped: 1,
    todo: 0,
  });
  assert.deepEqual(
    suite.modules.map((m) => `${m.name}=${m.status}`),
    ["a=PASS", "api=PASS", "web=PASS"],
  );
  assert.deepEqual([...r.tests.coverage.covered].sort(), [".", "api", "web"]);
  assert.equal(
    r.tests.coverage.basis.api,
    "inferred",
    "covered by the reactor, not measured alone",
  );
});

test("verify: a failing Maven module fails the run and is named", () => {
  const root = gitRepo();
  writeFileSync(join(root, "pom.xml"), pom(["api", "web"]));
  for (const m of ["api", "web"]) {
    mkdirSync(join(root, m));
    writeFileSync(join(root, m, "pom.xml"), pom());
  }
  fakeTool(
    join(root, "mvnw"),
    [
      "[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0",
      "[INFO] Reactor Summary for a 1.0:",
      "[INFO] api ................................................ FAILURE [  1.0 s]",
      "[INFO] web ................................................ SKIPPED",
    ].join("\n"),
    1,
  );
  const r = verify({ targetRoot: root });
  if (WINDOWS) return assertReportOnlyOnWindows(r, "./mvnw test");
  assert.equal(r.tests.status, "FAIL");
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.tests.executed[0].modules.map((m) => `${m.name}=${m.status}`),
    ["api=FAIL", "web=SKIPPED"],
  );
});

test("verify: Gradle without a wrapper runs gradle from PATH, per project", () => {
  const root = gitRepo();
  writeFileSync(join(root, "build.gradle"), "plugins { id 'java' }\n");
  writeFileSync(join(root, "settings.gradle"), "include 'api', ':lib:core'\n");
  mkdirSync(join(root, "api"));
  writeFileSync(join(root, "api", "build.gradle"), "plugins { id 'java' }\n");
  mkdirSync(join(root, "lib", "core"), { recursive: true });
  writeFileSync(join(root, "lib", "core", "build.gradle"), "plugins { id 'java' }\n");
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  fakeTool(
    join(bin, "gradle"),
    ["> Task :test NO-SOURCE", "> Task :api:test", "> Task :lib:core:test UP-TO-DATE"].join("\n"),
    0,
  );
  const r = withBins(bin, () => verify({ targetRoot: root }));
  if (WINDOWS) return assertReportOnlyOnWindows(r, "gradle test");
  assert.equal(r.tests.status, "PASS", r.tests.output);
  assert.equal(r.tests.executed.length, 1);
  assert.equal(r.tests.executed[0].label, "gradle test");
  assert.deepEqual(
    r.tests.executed[0].modules.map((m) => `${m.name}=${m.status}`),
    [".=NO-TESTS", "api=PASS", "lib/core=UP-TO-DATE"],
  );
  assert.deepEqual([...r.tests.coverage.covered].sort(), [".", "api", "lib/core"]);
});

test("verify: a mixed Node and Maven repo runs both and needs both", () => {
  const root = gitRepo();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "t", scripts: { test: "true" } }),
  );
  mkdirSync(join(root, "backend"));
  writeFileSync(join(root, "backend", "pom.xml"), pom());
  const bin = mkdtempSync(join(tmpdir(), "forge-bin-"));
  fakeBin(bin, "npm", 0);
  fakeTool(join(bin, "mvn"), "[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0", 1);
  const r = withBins(bin, () => verify({ targetRoot: root }));
  if (WINDOWS) return assertReportOnlyOnWindows(r, "mvn test (backend)");
  assert.equal(r.tests.status, "FAIL", "a failing backend suite is not hidden by a green frontend");
  assert.deepEqual(r.tests.executed.map((s) => `${s.label}=${s.status}`).sort(), [
    "mvn test (backend)=FAIL",
    "npm test=PASS",
  ]);
});
