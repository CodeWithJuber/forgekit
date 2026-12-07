// forge choose, end to end through the CLI: the shipped database catalog, the questionnaire
// template, a decision file, the one-sentence justification and bad input.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { justify, loadCatalog } from "../src/cli/choose.js";
import { cliArgv } from "./_cli.js";

const run = (...args) =>
  spawnSync(process.execPath, [...cliArgv("choose"), ...args], { encoding: "utf8" });
const json = (...args) => {
  const r = run(...args, "--json");
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

/** A decision file in a fresh folder, answering every database question. */
function decisionFile(answers) {
  const dir = mkdtempSync(join(tmpdir(), "forge-choose-"));
  const all = Object.fromEntries(loadCatalog("databases").questions.map((q) => [q.id, "no"]));
  const file = join(dir, "decision.json");
  writeFileSync(
    file,
    JSON.stringify({
      question: "Which database?",
      catalog: "databases",
      answers: { ...all, ...answers },
    }),
  );
  return file;
}

test("catalogs and questions: the shipped database catalog and a template to fill in", () => {
  const list = json("catalogs");
  assert.deepEqual(
    list.map((c) => c.name),
    ["databases"],
  );
  assert.ok(list[0].options.includes("PostgreSQL"));
  const q = json("questions", "databases");
  assert.equal(q.template.catalog, "databases");
  assert.deepEqual(
    Object.keys(q.template.answers),
    q.questions.map((x) => x.id),
  );
  assert.ok(Object.values(q.template.answers).every((a) => a === "unsure"));
});

test("an invoicing app: money and a licence must remove MongoDB and Redis, with their sources", () => {
  const file = decisionFile({
    related_records: "yes",
    all_or_nothing: "yes",
    fixed_shape: "yes",
    survive_server_loss: "yes",
    open_licence: "yes",
  });
  const r = json(file);
  const removed = Object.fromEntries(r.eliminated.map((e) => [e.option, e]));
  assert.equal(removed.mongodb.criterion, "open_source_license");
  assert.equal(removed.redis.criterion, "multi_record_acid_transactions");
  assert.ok(
    r.eliminated.every((e) => /^https:\/\//.test(e.source)),
    "each removal cites its page",
  );
  assert.ok(["clear", "close"].includes(r.verdict));
  assert.equal(typeof r.sentence, "string");
  assert.ok(r.sentence.length > 20);
  // Same input and seed, same output.
  assert.deepEqual(json(file), r);
  const text = run(file);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Which database\?/);
  assert.match(text.stdout, /removed by a must/);
  // The "record it" hint names the full CLI's own decide command, so it is asserted in
  // test/standalone_handlers.test.js, which packages do not copy, rather than in this file.
});

test("no database server: only the embedded option survives, and an unknown fact on a must removes", () => {
  const r = json(decisionFile({ no_server: "yes" }));
  assert.equal(r.verdict, "single");
  assert.deepEqual(
    r.ranking.map((x) => x.option),
    ["sqlite"],
  );
  const mysql = r.eliminated.find((e) => e.option === "mysql");
  assert.equal(mysql.reason, "unknown", "MySQL's embedded fact is left out of the catalog");
  assert.match(r.sentence, /only option that meets every must/);
});

test("justify: a result with no survivor names the musts to relax", () => {
  const resolved = {
    options: [{ id: "a", name: "A" }],
    criteria: [{ id: "x", label: "Feature X", must: true }],
  };
  const r = {
    verdict: "none",
    eliminated: [{ option: "a", criterion: "x", reason: "fails" }],
    ranking: [],
    robustness: { flips: [], winShare: {} },
    unknownInLeader: [],
  };
  assert.equal(justify(r, resolved), "No option meets every must; relax one of: Feature X.");
});

test("bad input: an unknown or path-like catalog, a missing file and a misspelt flag", () => {
  for (const name of ["nope", "../package", "databases/../x"]) {
    const r = run("questions", name);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, /no catalog named/);
  }
  const missing = run(join(tmpdir(), "no-such-decision.json"));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read the decision file/);
  const typo = run(decisionFile({}), "--sampels", "10");
  assert.equal(typo.status, 1);
});
