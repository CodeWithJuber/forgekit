// forge certify ci-attention, end to end through the real CLI. Offline snapshot mode replays
// archived runs from the research kit's cohort (test/fixtures/exact_guarantees/forgekit_ci.json):
// YES and NO exit 0, ASK (with the clarifying question) and DEFER exit 2, and the printed
// certificate passes forge certify check while a tampered one fails. Every test here is EXECUTED.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const COHORT = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/exact_guarantees/forgekit_ci.json", import.meta.url)),
    "utf8",
  ),
).runs;
const dir = mkdtempSync(join(tmpdir(), "forge-attention-"));

function certify(args) {
  const r = spawnSync(process.execPath, [CLI, "certify", ...args], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function both(args, code) {
  const json = certify([...args, "--json"]);
  assert.equal(json.code, code, `${args.join(" ")} --json exits ${code}\n${json.stderr}`);
  const text = certify(args);
  assert.equal(text.code, code, `${args.join(" ")} exits ${code} without --json too`);
  return { body: JSON.parse(json.stdout), text: text.stdout };
}

const save = (name, value) => {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};

/** One archived run of the kit's cohort as its own snapshot file. */
const snapshot = (index) => save(`run-${index}.json`, COHORT[index]);

test("snapshot: NO and YES are definite (exit 0), and the certificate re-checks", () => {
  const no = both(["ci-attention", "--snapshot", snapshot(0)], 0);
  assert.equal(no.body.verdict, "NO");
  assert.equal(no.body.certificate.kind, "ci-attention");
  assert.equal(no.body.certificate.question.mode, "snapshot");
  assert.match(no.text, /NO/);
  assert.match(no.text, /accepted/);
  const yes = both(["ci-attention", "--snapshot", snapshot(3)], 0);
  assert.equal(yes.body.verdict, "YES");
  for (const body of [no.body, yes.body]) {
    const file = save(`cert-${body.verdict}.json`, body.certificate);
    const check = both(["check", file], 0);
    assert.deepEqual([check.body.ok, check.body.kind], [true, "ci-attention"]);
  }
});

test("snapshot: ASK prints the clarifying question; DEFER names the invalid evidence (exit 2)", () => {
  const ask = both(["ci-attention", "--snapshot", snapshot(4)], 2);
  assert.equal(ask.body.verdict, "ASK");
  assert.equal(ask.body.question.text, "Should skipped jobs count as needing attention?");
  assert.match(ask.text, /ASK {2}Should skipped jobs count as needing attention\?/);
  assert.equal(both(["check", save("cert-ask.json", ask.body.certificate)], 0).body.ok, true);
  const defer = both(["ci-attention", "--snapshot", snapshot(7)], 2);
  assert.equal(defer.body.verdict, "DEFER");
  assert.match(defer.body.reason, /not marked complete/);
  assert.match(defer.text, /DEFER/);
});

test("check: a tampered ci-attention certificate fails; a receipt answer with no pinned key fails closed", () => {
  const { body } = both(["ci-attention", "--snapshot", snapshot(0)], 0);
  const flipped = { ...body.certificate, answer: "YES" };
  const r = both(["check", save("flipped.json", flipped)], 1);
  assert.equal(r.body.ok, false);
  const claimed = JSON.parse(JSON.stringify(body.certificate));
  claimed.question.mode = "receipt";
  claimed.witness.receipt = null;
  delete claimed.witness.snapshot;
  const unpinned = both(["check", save("unpinned.json", claimed)], 1);
  assert.equal(unpinned.body.ok, false);
  assert.match(unpinned.body.reason, /needs the operator.s publicKey, expectedScope$/);
});

test("ci-attention refuses a missing snapshot, a non-object snapshot and stray flags (exit 1)", () => {
  const cases = [
    [["ci-attention"], /--snapshot/],
    [["ci-attention", "--snapshot", join(dir, "absent.json")], /absent\.json/],
    [["ci-attention", "--snapshot", save("list.json", [1, 2])], /must hold one run/],
    [["ci-attention", "--snapshot", snapshot(0), "--bound", "3"], /--bound applies to learn/],
  ];
  for (const [args, reason] of cases) {
    const r = certify(/** @type {string[]} */ (args));
    assert.equal(r.code, 1, `${args.join(" ")} exits 1\n${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /** @type {RegExp} */ (reason));
  }
});
