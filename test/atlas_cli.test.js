// The atlas command end to end: build, query, has and impact on a small project in a temporary
// folder. Started through cliArgv, so the same file runs against the full CLI here and against
// the package's own executable in a package whose whole command line is atlas.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRAND, commandLine } from "../src/brand.js";
import { cliArgv } from "./_cli.js";

const CMD = commandLine("atlas");

/** math.js defines computeTax; invoice.js calls it; report.js uses invoice.js. */
function project(t) {
  const root = mkdtempSync(join(tmpdir(), "atlas-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "math.js"), "export function computeTax(x){ return x * 0.2 }\n");
  writeFileSync(
    join(root, "invoice.js"),
    "import { computeTax } from './math.js'\nexport function invoiceTotal(x){ return x + computeTax(x) }\n",
  );
  writeFileSync(
    join(root, "report.js"),
    "import { invoiceTotal } from './invoice.js'\nexport function report(x){ return invoiceTotal(x) }\n",
  );
  return root;
}

const run = (cwd, ...args) =>
  spawnSync(process.execPath, [...cliArgv("atlas"), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });

test("build writes the graph into the brand's state folder and says so", (t) => {
  const root = project(t);
  const r = run(root, "build");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /indexed \d+ symbols in 3 files → /);
  assert.ok(r.stdout.includes(`→ ${BRAND.dir}/atlas.json`), r.stdout);
  assert.ok(existsSync(join(root, BRAND.dir, "atlas.json")));
  assert.ok(existsSync(join(root, BRAND.dir, "atlas.cache.json")));
});

test("query, has and impact need a build first", (t) => {
  const root = project(t);
  for (const args of [
    ["query", "computeTax"],
    ["has", "computeTax"],
    ["impact", "math.js"],
  ]) {
    const r = run(root, ...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.ok(r.stderr.includes(`run \`${CMD} build\` first`), r.stderr);
  }
});

test("query and has read the built graph", (t) => {
  const root = project(t);
  run(root, "build");
  const q = run(root, "query", "computeTax");
  assert.equal(q.status, 0);
  assert.match(q.stdout, /math\.js:1 {2}function computeTax/);
  assert.equal(run(root, "has", "computeTax").status, 0);
  const no = run(root, "has", "nope");
  assert.equal(no.status, 1);
  assert.match(no.stdout, /not found/);
});

test("impact prints the files that use a symbol, direct first, then downstream", (t) => {
  const root = project(t);
  run(root, "build");
  const r = run(root, "impact", "computeTax");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /target: computeTax {2}✓ found/);
  assert.match(r.stdout, /defined in: math\.js/);
  assert.match(r.stdout, /direct references: 1 file\(s\) use the target itself\n {4}- invoice\.js/);
  assert.match(r.stdout, /downstream: 1 more file\(s\)[^\n]*\n {4}- report\.js/);
});

test("impact of a file, and --json prints the whole report", (t) => {
  const root = project(t);
  run(root, "build");
  const file = run(root, "impact", "math.js");
  assert.equal(file.status, 0, file.stderr);
  assert.match(file.stdout, /target: math\.js {2}✓ found/);
  assert.match(file.stdout, /invoice\.js/);
  const j = run(root, "impact", "computeTax", "--json");
  assert.equal(j.status, 0, j.stderr);
  const report = JSON.parse(j.stdout);
  assert.equal(report.found, true);
  assert.deepEqual(report.definedIn, ["math.js"]);
  assert.deepEqual(report.directFiles, ["invoice.js"]);
  assert.ok(report.impactedFiles.includes("report.js"));
});

test("impact: an unknown name exits 1; a missing target or an unknown flag is a usage error", (t) => {
  const root = project(t);
  run(root, "build");
  const missing = run(root, "impact", "noSuchThing");
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /target: noSuchThing {2}not found/);
  assert.equal(JSON.parse(run(root, "impact", "noSuchThing", "--json").stdout).found, false);
  const none = run(root, "impact");
  assert.equal(none.status, 1);
  assert.ok(none.stderr.includes(`usage: ${CMD} impact <file|symbol> [--json]`), none.stderr);
  const flag = run(root, "impact", "computeTax", "--frob");
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /unknown flag --frob/);
});

test("an unknown subcommand names the four there are", (t) => {
  const root = project(t);
  const r = run(root, "frob");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown subcommand "frob" \(build \| query \| has \| impact\)/);
});
