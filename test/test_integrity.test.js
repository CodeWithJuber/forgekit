import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { assessTestIntegrity } from "../src/test_integrity.js";

const js = (name, assertion) => `test("${name}", () => {\n  ${assertion}\n});\n`;
function fixture(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "forge-integrity-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  for (const [p, s] of Object.entries(files)) write(p, s);
  const commit = () => {
    git("add", "--all");
    git("commit", "--allow-empty", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  return { root, write, git, commit, scan: (base = undefined) => assessTestIntegrity(root, base) };
}

test("test integrity detects lost assertions, loosened checks and new unconditional skips", (t) => {
  const f = fixture(t, {
    "core.test.mjs":
      js("roundtrip", "expect(read()).toEqual(value);") +
      js("rejects bad ID", "assert.throws(parse);"),
    "test_amount.py": "def test_amount():\n    assert value == 123\n",
  });
  f.commit();
  f.write(
    "core.test.mjs",
    js("roundtrip", "expect(read()).toBeTruthy();").replace("test(", "test.skip("),
  );
  f.write("test_amount.py", "def test_amount():\n    assert True\n");
  const r = f.scan();
  assert.equal(r.status, "suspect");
  for (const kind of [/skip/, /truthiness/, /case was removed/, /unconditionally true/])
    assert(
      r.findings.some((x) => kind.test(x.reason)),
      String(kind),
    );
  assert(r.findings.every((x) => x.line > 0 && x.file && x.snapshot === "worktree"));
});

test("file moves, case renames and previous skips are preserved under staged and unstaged moves", (t) => {
  const src =
    js("old name", "assert.equal(output, value);") +
    js("old skip", "doWork();").replace("test(", "it.skip(");
  const f = fixture(t, { "old.test.js": src });
  f.commit();
  renameSync(join(f.root, "old.test.js"), join(f.root, "next.test.js"));
  f.write("next.test.js", src.replace("old name", "new name"));
  assert.equal(f.scan().status, "clear");
  f.git("add", "-A");
  assert.equal(f.scan().status, "clear");
});

test("a changed commit relative to an explicit base and a weakened staged-only file are both inspected", (t) => {
  const file = "test/test_core.py",
    original = "def test_core():\n    assert result == 1\n";
  const f = fixture(t, { [file]: original });
  const base = f.commit();
  f.write(file, "def test_core():\n    assert result is not None\n");
  f.git("add", file);
  f.write(file, original);
  const r = f.scan();
  assert.equal(r.status, "suspect");
  assert.equal(r.findings[0].snapshot, "index");
  f.git("checkout", "--", file);
  f.commit();
  assert.equal(f.scan().status, "clear");
  assert.equal(f.scan(base).status, "suspect");
  assert.equal(f.scan("no-such-base").status, "unavailable");
});

test("unborn repository, newly skipped Go/Rust tests, ignored files, non-git and bounded output", (t) => {
  const f = fixture(t, {
    ".gitignore": "ignored.test.js\n",
    "plain.js": "x\n",
    "ignored.test.js": "it.skip('x', fn)\n",
  });
  assert.equal(f.scan().status, "clear");
  f.write("sample_test.go", 'func TestDisk(t *testing.T) {\n t.Skip("pending")\n}\n');
  f.write("tests/read.rs", "#[test]\n#[ignore]\nfn reads() {}\n");
  const r = f.scan();
  assert.equal(r.status, "suspect");
  assert.equal(r.scannedFiles, 2);
  f.write("new.test.js", " ".repeat(500000));
  assert.equal(f.scan().status, "unavailable");
  assert.equal(assessTestIntegrity(join(f.root, "missing")).status, "unavailable");
});

test("removed unrecognized test formats and conditional new skips remain reviewable", (t) => {
  const f = fixture(t, {
    "test/contract.php": "<?php run_contract_fixture();",
    "runtime.test.ts": "test('clock', { skip: false }, checkClock);",
  });
  f.commit();
  rmSync(join(f.root, "test", "contract.php"));
  f.write("runtime.test.ts", "test('clock', { skip: !process.env.CI }, checkClock);");
  const r = f.scan();
  assert.equal(r.status, "suspect");
  assert(
    r.findings.some((x) => x.file === "test/contract.php" && /entire test file/.test(x.reason)),
  );
  assert(r.findings.some((x) => x.file === "runtime.test.ts" && /skip/.test(x.reason)));
});

test("untrusted pathspecs and git diff helpers cannot run or override the comparison", {
  skip: process.platform === "win32",
}, (t) => {
  const name = ":(glob)$(touch sentinel).test.js";
  const f = fixture(t, {
    [name]: js("abc", "assert.deepEqual(a, b);"),
    ".gitattributes": "*.js diff=evil\n",
  });
  f.commit();
  f.git("config", "diff.evil.textconv", "touch sentinel");
  f.git("config", "diff.external", "touch sentinel");
  f.git("config", "core.fsmonitor", "touch sentinel");
  f.write(name, js("abc", "assert.ok(a);"));
  assert.equal(f.scan().status, "suspect");
  assert.equal(f.scan("--output=sentinel").status, "unavailable");
  assert(!existsSync(join(f.root, "sentinel")));
  rmSync(join(f.root, name));
  symlinkSync(join(f.root, ".git", "config"), join(f.root, name));
  assert.equal(f.scan().status, "unavailable");
});

// A Python case as a reviewer renames it: its setup kept, one rule reversed, one check added.
const renamedCase = (name, own, checks) =>
  [
    `def ${name}(data_dir):`,
    "    save(profile(allow=['web_*'], deny=['bash']))",
    "    token = bind('vendor-model')",
    "    try:",
    "        assert allowed(nothing, 'web_search')",
    "        assert not allowed(nothing, 'python_exec')",
    `        own = ${own}`,
    ...checks.map((check) => `        ${check}`),
    "    finally:",
    "        reset(token)",
    "",
  ].join("\n");
const before = renamedCase("test_the_agent_list_wins", "{'allow': ['python_exec', 'bash']}", [
  "assert allowed(own, 'python_exec')",
  "assert not allowed(own, 'bash')",
]);

test("a case renamed in its file, its body mostly kept and no check lost, is a rename and no finding", (t) => {
  const f = fixture(t, { "tests/test_profiles.py": before });
  f.commit();
  f.write(
    "tests/test_profiles.py",
    renamedCase("test_a_profile_only_narrows", "{'allow': ['python_exec', 'web_search']}", [
      "assert not allowed(own, 'python_exec')",
      "assert allowed(own, 'web_search')",
      "assert not allowed({**own, 'allow': ['bash']}, 'bash')",
    ]),
  );
  const r = f.scan();
  assert.equal(r.status, "clear", JSON.stringify(r.findings));
  assert.deepEqual(
    r.renamed.map(({ file, from, to }) => ({ file, from, to })),
    [
      {
        file: "tests/test_profiles.py",
        from: "test_the_agent_list_wins",
        to: "test_a_profile_only_narrows",
      },
    ],
  );
  assert(r.renamed[0].line > 0);
  // Staged, the index snapshot pairs it the same way and names it once.
  f.git("add", "-A");
  const staged = f.scan();
  assert.equal(staged.status, "clear", JSON.stringify(staged.findings));
  assert.equal(staged.renamed.length, 1);
});

test("a renamed case that loses a check, keeps little of its body or moves file is still flagged", (t) => {
  const f = fixture(t, { "tests/test_profiles.py": before });
  f.commit();
  const flagged = (text, file = "tests/test_profiles.py") => {
    f.write("tests/test_profiles.py", "");
    f.write(file, text);
    const r = f.scan();
    assert.equal(r.status, "suspect", text);
    assert(r.findings.some((x) => /removed or renamed/.test(x.reason)));
    assert.deepEqual(r.renamed, []);
  };
  // One check fewer under the new name.
  flagged(
    renamedCase("test_fewer", "{'allow': ['python_exec', 'bash']}", [
      "assert allowed(own, 'python_exec')",
    ]),
  );
  // A strong check traded for a presence check.
  flagged(
    renamedCase("test_weaker", "{'allow': ['python_exec', 'bash']}", [
      "assert allowed(own, 'python_exec')",
      "assert own",
    ]),
  );
  // The same number of checks over a body it does not share.
  flagged(
    [
      "def test_unrelated():",
      "    rows = load('fixtures/rows.csv')",
      "    assert len(rows) == 3",
      "    assert rows[0]['id'] == 1",
      "    assert rows[1]['id'] == 2",
      "    assert rows[2]['id'] == 3",
      "",
    ].join("\n"),
  );
  // Renamed and moved to another file: a move keeps its name, so this stays for review.
  flagged(
    renamedCase("test_moved", "{'allow': ['python_exec', 'bash']}", [
      "assert allowed(own, 'python_exec')",
      "assert not allowed(own, 'bash')",
      "assert allowed(own, 'web_search')",
    ]),
    "tests/test_other.py",
  );
});

test("a deleted case is not hidden by a new one beside it, and one old case pairs with one new", (t) => {
  const f = fixture(t, {
    "math.test.js":
      js("adds", "assert.equal(add(1, 2), 3);") + js("subtracts", "assert.equal(sub(3, 2), 1);"),
  });
  f.commit();
  // "subtracts" is gone; "multiplies" is new and shares nothing with it.
  f.write(
    "math.test.js",
    js("adds", "assert.equal(add(1, 2), 3);") + js("multiplies", "assert.equal(mul(2, 3), 6);"),
  );
  const r = f.scan();
  assert.equal(r.status, "suspect");
  assert(r.findings.some((x) => /removed or renamed/.test(x.reason)));
  assert.deepEqual(r.renamed, []);
  // The same body under a new name pairs as before, and only once.
  f.write(
    "math.test.js",
    js("adds", "assert.equal(add(1, 2), 3);") +
      js("subtracts two numbers", "assert.equal(sub(3, 2), 1);"),
  );
  assert.equal(f.scan().status, "clear");
});

test("a falsy option or a data field named todo is not a skip marker", (t) => {
  const f = fixture(t, { "counts.test.js": js("counts", "assert.equal(a, b);") });
  f.commit();
  f.write(
    "counts.test.js",
    [
      "test('counts', { skip: 0, todo: null }, () => {",
      "  const want = {",
      "    total: 5,",
      "    skipped: 1,",
      "    todo: 0,",
      "  };",
      "  assert.deepEqual(count(), want);",
      "});",
      "test('opt', {",
      "  skip: '',",
      "}, () => assert.equal(a, b));",
      "",
    ].join("\n"),
  );
  assert.equal(f.scan().status, "clear", JSON.stringify(f.scan().findings));
  // A real marker in the same shapes is still caught.
  f.write(
    "counts.test.js",
    "test('counts', {\n  todo: 'later',\n}, () => {\n  assert.equal(a, b);\n});\n",
  );
  assert.equal(f.scan().status, "suspect");
});
