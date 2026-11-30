// One repo, many plugins (ADR 0009): guards under global/ and the core under src/ must stop
// importing each other by relative path. Today's crossings are frozen in two lists under
// test/ratchets/. A new crossing fails, and a listed file that no longer crosses fails too,
// so the lists can only shrink. Files come from `git ls-files`, so untracked folders such as
// .forge/ and node_modules/ never count.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Reads a file; a tracked file deleted locally without `git rm` reads as empty. */
const read = (p) => {
  try {
    return readFileSync(join(ROOT, p), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return "";
    throw err;
  }
};
const tracked = (...args) =>
  execFileSync("git", ["ls-files", ...args], { cwd: ROOT, encoding: "utf8", stdio: "pipe" })
    .split("\n")
    .filter(Boolean);
// Only "this is not a checkout" skips. Any other git failure must fail loudly, or a CI
// container that refuses the checkout would turn these tests into a silent pass.
let skip = false;
try {
  tracked("package.json");
} catch (err) {
  if (!/not a git repository/i.test(String(err?.stderr ?? err?.message ?? ""))) throw err;
  skip = "not a git repository (no .git); skipped";
}

// A crossing is spelled either as a literal path ("../src/x.js") or as joined segments
// (join(here, "..", "..", "src", "x.js")). Both forms are matched.
const crossing = (dir) =>
  new RegExp(`\\.\\./(?:\\.\\./)*${dir}/|"\\.\\."\\s*,\\s*(?:"\\.\\."\\s*,\\s*)*"${dir}"`);
const INTO_SRC = crossing("src");
const INTO_GLOBAL = crossing("global");

/** Tracked files under `dir` whose text matches `re`, sorted. */
const filesMatching = (dir, re) =>
  tracked(dir)
    .filter((f) => re.test(read(f)))
    .sort();

const checkFrozen = (found, listFile) => {
  const listed = JSON.parse(read(listFile));
  const added = found.filter((f) => !listed.includes(f));
  const stale = listed.filter((f) => !found.includes(f));
  assert.deepEqual(added, [], `new crossings (not allowed, do not grow ${listFile}): ${added}`);
  assert.deepEqual(stale, [], `no longer crossing, remove from ${listFile}: ${stale}`);
};

test("the crossing detector sees both spellings", () => {
  for (const line of [
    'import x from "../src/util.js";',
    'source "$HERE/../../src/x.sh"',
    'join(here, "..", "..", "src", "quota.js")',
    'join(here, "..", "src", "quota.js")',
    'join(here, "..",\n "src", "q.js")',
  ])
    assert.ok(INTO_SRC.test(line), line);
  for (const line of ['import x from "../global/a.js";', 'join(d, "..", "global", "a")'])
    assert.ok(INTO_GLOBAL.test(line), line);
  for (const line of [
    'join(root, "src", "a.js")',
    'join(BRAND.root, "global", "a")',
    "./src/a.js",
  ]) {
    assert.ok(!INTO_SRC.test(line), line);
    assert.ok(!INTO_GLOBAL.test(line), line);
  }
});

test("files under global/ with a relative path into src/ match the frozen list", { skip }, () => {
  checkFrozen(filesMatching("global", INTO_SRC), "test/ratchets/guards-into-src.json");
});

test("files under src/ that reference ../global/ match the frozen list", { skip }, () => {
  checkFrozen(filesMatching("src", INTO_GLOBAL), "test/ratchets/src-into-global.json");
});

test("one npm package: no workspaces key and exactly one tracked package.json", { skip }, () => {
  assert.equal("workspaces" in JSON.parse(read("package.json")), false);
  const manifests = tracked().filter((f) => f === "package.json" || f.endsWith("/package.json"));
  assert.deepEqual(manifests, ["package.json"]);
});

test("ADR 0009 is accepted and REMEDIATION.md links to it", () => {
  const adr = "docs/adr/0009-one-repo-many-plugins.md";
  assert.match(read(adr), /^- Status: accepted$/m);
  assert.match(read("docs/audit/REMEDIATION.md"), /\(\.\.\/adr\/0009-one-repo-many-plugins\.md\)/);
});
