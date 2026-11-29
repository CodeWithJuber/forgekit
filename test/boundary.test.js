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
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const tracked = (...args) =>
  execFileSync("git", ["ls-files", ...args], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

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

test("files under global/ with a relative path into src/ match the frozen list", () => {
  checkFrozen(
    filesMatching("global", /\.\.\/(?:\.\.\/)*src\//),
    "test/ratchets/guards-into-src.json",
  );
});

test("files under src/ that reference ../global/ match the frozen list", () => {
  checkFrozen(
    filesMatching("src", /\.\.\/(?:\.\.\/)*global\//),
    "test/ratchets/src-into-global.json",
  );
});

test("one npm package: no workspaces key and exactly one tracked package.json", () => {
  assert.equal("workspaces" in JSON.parse(read("package.json")), false);
  const manifests = tracked().filter((f) => f === "package.json" || f.endsWith("/package.json"));
  assert.deepEqual(manifests, ["package.json"]);
});

test("ADR 0009 is accepted and REMEDIATION.md links to it", () => {
  const adr = "docs/adr/0009-one-repo-many-plugins.md";
  assert.match(read(adr), /^- Status: accepted$/m);
  assert.match(read("docs/audit/REMEDIATION.md"), /\(\.\.\/adr\/0009-one-repo-many-plugins\.md\)/);
});
