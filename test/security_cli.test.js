// The scan, release-check and vuln-rank handlers: the command names they print come from
// commandLine(), scan's title line comes from the program that runs it, and vuln-rank prints its
// own refusals. Offline: every input is a local file in a temporary folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { BRAND, commandLine } from "../src/brand.js";
import { handleReleaseCheck } from "../src/cli/release_check.js";
import { handleScan } from "../src/cli/scan.js";
import { handleVulnRank } from "../src/cli/vuln_rank.js";
import { cliArgv } from "./_cli.js";

const dir = mkdtempSync(join(tmpdir(), "security-cli-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const SKILL = join(dir, "SKILL.md");
writeFileSync(SKILL, "---\nname: tidy\ndescription: tidies imports\n---\nSort the imports.\n");

/** Run a handler in-process; returns what it printed on each stream and the exit status. */
async function capture(fn) {
  const out = [];
  const err = [];
  const { log, error } = console;
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...a) => out.push(stripVTControlCharacters(a.join(" ")));
  console.error = (...a) => err.push(stripVTControlCharacters(a.join(" ")));
  try {
    await fn();
    return { out: out.join("\n"), err: err.join("\n"), status: process.exitCode };
  } finally {
    console.log = log;
    console.error = error;
    process.exitCode = before;
  }
}

test("scan: no target prints the usage with the command as typed", async () => {
  const r = await capture(() => handleScan(["scan"]));
  assert.equal(r.status, 1);
  assert.equal(r.err, `usage: ${commandLine("scan")} <SKILL.md | .mcp.json | path>`);
});

test("scan: the title line comes from the caller; without one there is none", async () => {
  process.env.FORGE_SKILLGATE_NOEXTERNAL = "1";
  try {
    const titles = [];
    const withTitle = await capture(() =>
      handleScan(["scan", SKILL], { heading: (t) => titles.push(t) }),
    );
    assert.equal(withTitle.status, 0, withTitle.err);
    assert.deepEqual(titles, [`${BRAND.brand} scan — skill-gate (heuristic)\n`]);
    assert.match(withTitle.out, /no obvious red flags/);
    const plain = await capture(() => handleScan(["scan", SKILL]));
    assert.equal(plain.out, withTitle.out);
  } finally {
    delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
  }
});

test("scan --config: a bad --format names the command as typed", async () => {
  const r = await capture(() => handleScan(["scan", "--config", "--format", "xml"]));
  assert.equal(r.status, 1);
  assert.equal(r.err, `${commandLine("scan")}: --format is sarif or md`);
});

test("release-check: usage errors name the command as typed; a clean folder exits 0", async () => {
  const none = await capture(() => handleReleaseCheck(["release-check"]));
  assert.equal(none.status, 1);
  assert.match(none.err, new RegExp(`^ {2}${commandLine("release-check")}: needs one folder\n`));
  assert.ok(none.err.endsWith(`usage: ${commandLine("release-check")} <dir> [--json]`));
  const flag = await capture(() => handleReleaseCheck(["release-check", dir, "--nope"]));
  assert.equal(flag.status, 1);
  assert.match(flag.err, /unknown flag --nope/);
  const clean = mkdtempSync(join(dir, "clean-"));
  writeFileSync(join(clean, "a.txt"), "hi");
  const ok = await capture(() => handleReleaseCheck(["release-check", clean, "--json"]));
  assert.equal(ok.status, 0, ok.err);
  assert.equal(JSON.parse(ok.out).counts.error, 0);
});

test("vuln-rank: a refused report is printed and exits 1 instead of throwing", async () => {
  const r = await capture(() => handleVulnRank(["vuln-rank", join(dir, "missing.sarif")]));
  assert.equal(r.status, 1);
  assert.match(r.err, /^report 1: expected a readable regular file/);
  const none = await capture(() => handleVulnRank(["vuln-rank"]));
  assert.equal(none.status, 1);
  assert.equal(none.err, `usage: ${commandLine("vuln-rank")} <report> [<report>...] [--json]`);
});

test("the three commands through the command line", () => {
  const run = (cmd, ...args) =>
    spawnSync(process.execPath, [...cliArgv(cmd), ...args], {
      encoding: "utf8",
      env: { ...process.env, FORGE_SKILLGATE_NOEXTERNAL: "1", NO_COLOR: "1" },
      timeout: 30_000,
    });
  const scan = run("scan", SKILL);
  assert.equal(scan.status, 0, scan.stderr);
  assert.match(scan.stdout, /not a safety certification/i);
  const release = run("release-check", dir);
  assert.equal(release.status, 0, release.stderr);
  const rank = run("vuln-rank", join(dir, "missing.sarif"));
  assert.equal(rank.status, 1);
  assert.match(rank.stderr, /^report 1: /);
});
