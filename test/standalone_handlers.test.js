// The appstore, choose and experiment handlers in-process: the command names they print come from
// commandLine(), choose's "record it" hint comes from the program that runs it, and choose prints
// its own errors instead of throwing. The CSV reader the funnel form uses is the leaf src/csv.js.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { BRAND, commandLine } from "../src/brand.js";
import { handleAppstore } from "../src/cli/appstore.js";
import { handleChoose, loadCatalog } from "../src/cli/choose.js";
import { handleExperiment } from "../src/cli/experiment.js";
import { csvRows, parseCsv } from "../src/csv.js";
import { parseCsv as parseCsvFromMetrics } from "../src/discover_metrics.js";

const dir = mkdtempSync(join(tmpdir(), "standalone-handlers-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Run a handler in-process; returns what it printed on each stream and the exit status. */
async function capture(fn) {
  const out = [];
  const err = [];
  const { log, error } = console;
  const write = process.stderr.write;
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...a) => out.push(stripVTControlCharacters(a.join(" ")));
  console.error = (...a) => err.push(stripVTControlCharacters(a.join(" ")));
  process.stderr.write = (chunk) => {
    err.push(stripVTControlCharacters(String(chunk)).replace(/\n$/, ""));
    return true;
  };
  try {
    await fn();
    return { out: out.join("\n"), err: err.join("\n"), status: process.exitCode };
  } finally {
    console.log = log;
    console.error = error;
    process.stderr.write = write;
    process.exitCode = before;
  }
}

function decisionFile() {
  const answers = Object.fromEntries(loadCatalog("databases").questions.map((q) => [q.id, "no"]));
  Object.assign(answers, { related_records: "yes", all_or_nothing: "yes" });
  const file = join(dir, "decision.json");
  writeFileSync(
    file,
    JSON.stringify({ question: "Which database?", catalog: "databases", answers }),
  );
  return file;
}

test("choose: the record-it hint only when the caller names a recorder", async () => {
  const file = decisionFile();
  const plain = await capture(() => handleChoose(["choose", file]));
  assert.equal(plain.status, 0, plain.err);
  assert.match(plain.out, /verdict: /);
  assert.doesNotMatch(plain.out, /record it:/);
  const hinted = await capture(() =>
    handleChoose(["choose", file], { recordWith: "my-log decide" }),
  );
  assert.match(hinted.out, /record it: my-log decide "Which database\? → /);
});

test("choose through the full CLI: the record-it hint names the CLI's own decide command", () => {
  // Kept here, not in test/choose_cli.test.js: packages copy that file and have no decide.
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "choose", decisionFile()], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`record it: ${BRAND.cli} decide "Which database? → `), r.stdout);
});

test("choose: errors are printed with exit status 1, never thrown", async () => {
  const missing = await capture(() => handleChoose(["choose", join(dir, "nope.json")]));
  assert.equal(missing.status, 1);
  assert.match(missing.err, /^cannot read the decision file /);
  const two = await capture(() => handleChoose(["choose", "a.json", "b.json"]));
  assert.equal(two.status, 1);
  assert.ok(two.err.startsWith(`Usage: ${commandLine("choose")} <decision.json>`), two.err);
  const questions = await capture(() => handleChoose(["choose", "questions", "databases"]));
  assert.ok(questions.out.includes(`then run \`${commandLine("choose")} <file>\``));
});

test("experiment: a missing form lists every form with the command as typed", async () => {
  const r = await capture(() => handleExperiment(["experiment"]));
  assert.equal(r.status, 1);
  assert.ok(r.err.startsWith(`${commandLine("experiment")}: say what to work out; one of:`));
  assert.ok(r.err.includes(`  ${commandLine("experiment")} size --baseline <p>`));
});

test("experiment funnel reads a CSV file through src/csv.js", async () => {
  const csv = join(dir, "funnel.csv");
  writeFileSync(csv, 'step,people\nvisit,"1,000"\npaid,40\n');
  const r = await capture(() => handleExperiment(["experiment", "funnel", csv, "--json"]));
  assert.equal(r.status, 0, r.err);
  const steps = JSON.parse(r.out).steps;
  assert.deepEqual(
    steps.map((s) => [s.name, s.count]),
    [
      ["visit", 1000],
      ["paid", 40],
    ],
  );
});

test("csv.js: rows carry their first line; discover_metrics re-exports the same parseCsv", () => {
  assert.equal(parseCsvFromMetrics, parseCsv);
  assert.deepEqual(csvRows('a,b\n"x\ny",z\n\nq', 5), [
    { cells: ["a", "b"], line: 5 },
    { cells: ["x\ny", "z"], line: 6 },
    { cells: ["q"], line: 9 },
  ]);
});

test("appstore: refusals name the command as typed; rules list without a project", async () => {
  const flag = await capture(() => handleAppstore(["appstore", "scan", "--nope"]));
  assert.equal(flag.status, 1);
  assert.ok(flag.err.startsWith(`  ${commandLine("appstore")}: unknown flag --nope`), flag.err);
  assert.ok(flag.err.includes(`usage: ${commandLine("appstore")} scan [<dir>]`));
  const rules = await capture(() => handleAppstore(["appstore", "rules", "--json"]));
  assert.equal(rules.status, 0, rules.err);
  assert.ok(JSON.parse(rules.out).length > 0);
});
