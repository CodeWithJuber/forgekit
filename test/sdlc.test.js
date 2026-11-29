// forge sdlc: the AI-native SDLC artifact chain (intent.md → spec.md → plan.md), stage times read
// from git, and the deterministic control band with Western Electric rules.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  breachIntent,
  checkArtifact,
  judge,
  newIntent,
  parseBandConfig,
  parseReadings,
  status,
} from "../src/sdlc.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const tmp = () => mkdtempSync(join(tmpdir(), "forge-sdlc-"));
const HOUR = 3600000;
const START = Date.UTC(2026, 10, 1);

/** 20 days of hourly readings alternating 10 and 12 (mean 11, σ about 1), then `recent`. */
function series(recent, { old = [] } = {}) {
  const base = Array.from({ length: 480 }, (_, i) => ({ t: START + i * HOUR, v: i % 2 ? 12 : 10 }));
  const tail = recent.map((v, i) => ({ t: START + (480 + i) * HOUR, v }));
  return [...old, ...base, ...tail];
}
const CFG = parseBandConfig(
  JSON.stringify({
    metric: "ci_test_failure_rate",
    baseline: "rolling_30d",
    rules: "western_electric",
    tiers: {
      "1sigma": { action: "log" },
      "2sigma": { action: "diagnose", tools: "Read,Grep,Bash(gh run view *)" },
      "3sigma": { action: "propose", routes: ["pull_request", "runbook:rollback-deploy"] },
    },
    systems: ["CI pipeline"],
  }),
);
const flat = [11, 11, 11, 11, 11, 11, 11];

test("control band: each Western Electric rule maps to its tier", () => {
  const quiet = judge(series([10, 12, 10, 12, 10, 12, 10, 12]), CFG);
  assert.equal(Math.round(quiet.mean * 100) / 100, 11);
  assert.ok(Math.abs(quiet.sd - 1) < 0.01);
  assert.deepEqual([quiet.rules, quiet.tier, quiet.breach], [[], null, false]);

  const r1 = judge(series([...flat, 15]), CFG);
  assert.deepEqual(
    r1.rules.map((h) => h.rule),
    [1],
  );
  assert.deepEqual([r1.tier?.name, r1.tier?.action, r1.breach], ["3sigma", "propose", true]);

  const r2 = judge(series([11, 11, 11, 11, 11, 11, 13.5, 13.5]), CFG);
  assert.deepEqual(
    r2.rules.map((h) => h.rule),
    [2],
  );
  assert.equal(r2.tier?.tools, "Read,Grep,Bash(gh run view *)");
  const below = judge(series([11, 11, 11, 11, 11, 11, 8.5, 8.5]), CFG);
  assert.match(below.rules[0].detail, /below/);

  const r3 = judge(series([11, 11, 11, 12.5, 12.5, 12.5, 12.5, 11]), CFG);
  assert.deepEqual(
    r3.rules.map((h) => h.rule),
    [3],
  );
  assert.deepEqual([r3.tier?.action, r3.breach], ["log", false], "1σ only logs");

  const r4 = judge(series(Array(8).fill(11.5)), CFG);
  assert.deepEqual(
    r4.rules.map((h) => h.rule),
    [4],
  );
  assert.match(r4.rules[0].detail, /eight readings in a row above/);
});

test("control band: the baseline window and its minimum size", () => {
  // Readings older than the 30-day window do not move the baseline.
  const old = Array.from({ length: 50 }, (_, i) => ({
    t: START - 40 * 24 * HOUR + i * HOUR,
    v: 500,
  }));
  assert.equal(Math.round(judge(series(flat.concat(11), { old }), CFG).mean), 11);
  const strict = { ...CFG, minBaseline: 1000 };
  assert.throws(
    () => judge(series([...flat, 11]), strict),
    /only 480 reading\(s\) in the 30-day baseline; need 1000/,
  );
  assert.throws(() => parseBandConfig('{"metric":"x","baseline":"weekly"}'), /rolling_<days>d/);
  assert.throws(() => parseBandConfig("{}"), /needs a "metric"/);
});

test("readings: CSV with a header, epoch seconds, and JSON in either shape", () => {
  const csv = parseReadings("timestamp,value\n2026-11-01T01:00:00Z,3\n2026-11-01T00:00:00Z,2\n");
  assert.deepEqual(
    csv.map((r) => r.v),
    [2, 3],
    "sorted by time",
  );
  assert.equal(parseReadings("1764547200,5")[0].t, 1764547200000);
  assert.equal(parseReadings('[{"t":"2026-11-01T00:00:00Z","value":4}]')[0].v, 4);
  assert.equal(parseReadings("[[1764547200000, 6]]")[0].v, 6);
  assert.throws(() => parseReadings("nothing here"), /no readings/);
});

test("a breach is written once as an intent.md that passes the intent check", () => {
  const root = tmp();
  const r = judge(series([...flat, 15]), CFG);
  const first = breachIntent(r, CFG, { root, date: "2026-11-29" });
  assert.equal(first.written, true);
  assert.ok(
    first.file.endsWith(join("intent", "2026-11-29-ci-test-failure-rate-breach", "intent.md")),
  );
  const md = readFileSync(first.file, "utf8");
  assert.match(md, /source: incident/);
  assert.match(md, /broke Western Electric rule 1 \(one reading beyond 3σ\)/);
  assert.match(md, /back inside its 2σ band/);
  assert.match(md, /- CI pipeline/);
  assert.match(
    md,
    /open a pull request into the review gate or run a pre-approved runbook: routes pull_request, runbook:rollback-deploy/,
  );
  assert.equal(checkArtifact(first.file).ok, true);
  writeFileSync(first.file, `${md}\nA person's triage note.\n`);
  assert.equal(breachIntent(r, CFG, { root, date: "2026-11-29" }).written, false);
  assert.match(readFileSync(first.file, "utf8"), /triage note/, "never overwritten");
});

test("intent, spec and plan: the template, the required parts, placeholders", () => {
  const root = tmp();
  const { file, dir } = newIntent("Claims status\nself-service!", { root, date: "2026-11-29" });
  assert.ok(dir.endsWith(join("intent", "2026-11-29-claims-status-self-service")));
  const fresh = checkArtifact(file);
  assert.equal(fresh.ok, false);
  assert.deepEqual(fresh.empty, [
    "Problem",
    "Proposed outcome",
    "Affected users and systems",
    "Constraints",
    "Open questions",
  ]);
  assert.throws(
    () => newIntent("Claims status self-service", { root, date: "2026-11-29" }),
    /never overwritten/,
  );
  assert.throws(() => newIntent("x", { root, source: "rumour" }), /source is one of/);

  writeFileSync(
    join(dir, "plan.md"),
    "# Plan\n\n## Files that change\n- src/claims.js\n\n## Order of the work\n1. API\n2. UI\n\n## Tests that prove it\n- test/claims.test.js\n",
  );
  assert.equal(checkArtifact(join(dir, "plan.md")).ok, true);
  writeFileSync(join(dir, "spec.md"), "# Spec\n\n## Requirements\nTODO\n\n## Design\nA page.\n");
  const spec = checkArtifact(join(dir, "spec.md"));
  assert.deepEqual(
    [spec.missing, spec.placeholders.map((p) => p.line)],
    [["Areas of concern"], [4]],
  );
  assert.throws(() => checkArtifact(join(root, "README.md")), /intent\.md, spec\.md or plan\.md/);
});

test("status reads each change's stage and stage times from git", () => {
  const root = tmp();
  const g = (date, ...args) =>
    execFileSync("git", args, {
      cwd: root,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  g("2026-11-01T00:00:00Z", "init", "-q", "-b", "main");
  g("2026-11-01T00:00:00Z", "config", "user.name", "Test");
  g("2026-11-01T00:00:00Z", "config", "user.email", "test@example.com");
  const dir = join(root, "intent", "2026-11-01-claims");
  mkdirSync(dir, { recursive: true });
  const commit = (date, file, text) => {
    writeFileSync(join(dir, file), text);
    g(date, "add", "-A");
    g(date, "commit", "-q", "--no-gpg-sign", "-m", file);
  };
  commit("2026-11-01T00:00:00Z", "intent.md", "# a\n");
  commit("2026-11-02T00:00:00Z", "spec.md", "# b\n");
  commit("2026-11-02T12:00:00Z", "intent.md", "# a, revised\n");
  commit("2026-11-03T06:00:00Z", "plan.md", "# c\n");
  mkdirSync(join(root, "intent", "2026-11-04-draft"));
  writeFileSync(join(root, "intent", "2026-11-04-draft", "intent.md"), "# d\n");
  const s = status(root);
  assert.equal(s.gitRepo, true);
  const [claims, draft] = s.changes;
  assert.deepEqual(
    [claims.stage, claims.intentToSpecHours, claims.specToPlanHours, claims.intentEditsAfterSpec],
    ["plan", 24, 30, 1],
  );
  assert.deepEqual([draft.stage, draft.uncommitted], ["intent", ["intent.md"]]);
});

test("forge sdlc through the CLI: exit 0, 1 and 2", () => {
  const root = tmp();
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "sdlc", ...args], { cwd: root, encoding: "utf8" });
  const made = cli("intent", "Faster refunds", "--json");
  assert.equal(made.status, 0, made.stderr);
  const { file } = JSON.parse(made.stdout);
  assert.equal(cli("check", file).status, 1, "the empty template fails its check");
  writeFileSync(join(root, "bands.json"), JSON.stringify({ metric: "p95_ms", systems: ["api"] }));
  const rows = series([...flat, 15]).map((r) => `${new Date(r.t).toISOString()},${r.v}`);
  writeFileSync(join(root, "p95.csv"), `timestamp,value\n${rows.join("\n")}\n`);
  const band = cli("band", "--config", "bands.json", "--data", "p95.csv", "--write-intent");
  assert.equal(band.status, 2, band.stderr);
  assert.match(band.stdout, /tier 3sigma: propose/);
  assert.match(band.stdout, /wrote .*p95-ms-breach/);
  const calm = series([10, 12, 10, 12, 10, 12, 10, 12]).map((r) => `${r.t},${r.v}`);
  writeFileSync(join(root, "calm.csv"), calm.join("\n"));
  assert.equal(cli("band", "--config", "bands.json", "--data", "calm.csv").status, 0);
  for (const [args, want] of [
    [["band", "--config", "bands.json"], /needs --config and --data/],
    [["band", "--config", "missing.json", "--data", "calm.csv"], /not a file/],
    [["deploy"], /unknown subcommand deploy/],
    [["intent", "x", "--source", "rumour"], /source is one of/],
  ]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, want);
  }
});

test("review fixes: subsections count as content, gaps are not zeros, flat baselines, one breach intent", () => {
  const dir = tmp();
  writeFileSync(
    join(dir, "spec.md"),
    "# Spec\n\n## Requirements\n### Functional\n- must do x\n\n## Design\nA page.\n\n## Risks\n- slow first load\n",
  );
  assert.equal(checkArtifact(join(dir, "spec.md")).ok, true);

  const gaps = parseReadings("timestamp,value\n2026-11-01T00:00:00Z,\n2026-11-01T01:00:00Z,5\n");
  assert.deepEqual(
    gaps.map((r) => r.v),
    [5],
  );
  assert.deepEqual(
    parseReadings('[{"t":1764547200,"v":null},{"t":1764547201,"v":3}]').map((r) => r.v),
    [3],
  );

  const flatRun = (last) =>
    judge(
      Array.from({ length: 40 }, (_, i) => ({
        t: START + i * HOUR,
        v: i >= 32 && i === 39 ? last : 10,
      })),
      CFG,
    );
  assert.deepEqual(flatRun(10 + 1e-12).rules, [], "floating-point noise on a flat baseline");
  assert.deepEqual(
    flatRun(11).rules.map((h) => h.rule),
    [1],
  );

  const root = tmp();
  const r = judge(series([...flat, 15]), CFG);
  const one = breachIntent(r, CFG, { root, date: "2026-11-29" });
  const two = breachIntent(r, CFG, { root, date: "2026-11-30" });
  assert.deepEqual([one.written, two.written, two.file], [true, false, one.file]);

  const a = newIntent("طلب جديد", { root, date: "2026-11-29" });
  const b = newIntent("مشروع آخر", { root, date: "2026-11-29" });
  assert.notEqual(a.dir, b.dir, "titles with no Latin letters get their own folders");
});
