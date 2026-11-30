// The uniqueness/value/pain-point gate (src/method_value.js). Pure and offline: checkValue takes
// injected resolvers, so no filesystem or network is touched. Every FAIL and WEAK trigger has a
// case, plus the evidence-vs-inference labelling, the confidence-only-lowered rule, and RICE.
// The last cases run `forge method check value` (src/cli/method.js) in a temp repo, so the real
// file:/git: resolvers and the exit codes are covered too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkValue, IMPACT_VALUES, NOT_VERIFIED, VANITY_METRICS } from "../src/method_value.js";

/** A value.json that PASSes cleanly: two alternatives incl. do-nothing, three people with
 *  observed/committed evidence (one paying money), a measured action-metric with a baseline. */
function strong() {
  return {
    pain: {
      statement: "Support agents answer the same billing question 40 times a day by hand",
      who: "tier-1 support agents at small hosts",
      job: "When a customer asks why an invoice changed, I want the answer in one click so I can close the ticket",
      frequency: "40 times a day",
      workaroundCost: "about 3 minutes each, 2 hours a day",
    },
    alternatives: [
      { name: "do nothing", kind: "do-nothing", whyInsufficient: "2 hours a day stays lost" },
      {
        name: "a saved reply macro",
        kind: "manual",
        whyInsufficient: "goes stale when prices change",
      },
    ],
    insight: {
      statement:
        "The invoice delta can be computed from the price sheet the portal already prices from",
      differsFrom: ["a saved reply macro"],
    },
    earlyAdopter: { segment: "Hostlelo support team", channel: "internal rollout" },
    evidence: [
      {
        id: "e1",
        kind: "observed",
        who: "amir",
        ref: "file:logs/tickets.csv",
        date: "2026-11-20",
        commitment: "none",
      },
      {
        id: "e2",
        kind: "committed",
        who: "sana",
        ref: "human:sana@slack-9",
        date: "2026-11-21",
        commitment: "money",
      },
      {
        id: "e3",
        kind: "observed",
        who: "raj",
        ref: "git:deadbeefcafe",
        date: "2026-11-22",
        commitment: "time",
      },
    ],
    metric: {
      name: "tickets closed on first reply",
      valueAction: "ticket closed without a second touch",
      unit: "%",
      baseline: "55%",
      target: "80% within 30 days",
      window: "30 days",
    },
    score: { reach: 200, impact: 2, declaredConfidence: 0.9, effortPersonMonths: 1 },
  };
}

const resolve = {
  file: (p) => p === "logs/tickets.csv",
  git: (oid) => oid === "deadbeefcafe",
};

test("a complete, well-evidenced value passes", () => {
  const r = checkValue(strong(), resolve);
  assert.equal(r.verdict, "pass", JSON.stringify(r.fails.concat(r.weaknesses)));
  assert.deepEqual(r.fails, []);
  assert.deepEqual(r.weaknesses, []);
});

test("notVerified is printed on every run, even a pass", () => {
  const r = checkValue(strong(), resolve);
  assert.deepEqual(r.notVerified, [...NOT_VERIFIED]);
  assert.ok(r.notVerified.some((l) => /market exists/.test(l)));
});

test("a missing required field fails, named by its path", () => {
  const v = strong();
  v.pain.who = "";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field === "pain.who"));
});

for (const marker of ["TODO: write this", "lorem ipsum here", "<fill in>"])
  test(`placeholder text fails: ${marker}`, () => {
    const v = strong();
    v.insight.statement = marker;
    const r = checkValue(v, resolve);
    assert.equal(r.verdict, "fail");
    assert.ok(r.fails.some((f) => f.field === "insight.statement"));
  });

test("a [NEEDS CLARIFICATION] marker fails", () => {
  const v = strong();
  v.earlyAdopter.segment = "developers [NEEDS CLARIFICATION: which ones]";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field.startsWith("earlyAdopter")));
});

test("a duplicate evidence id, a bad date and a future date each fail", () => {
  const v = strong();
  v.evidence[1].id = "e1";
  v.evidence[0].date = "20-11-2026";
  v.evidence[2].date = "2999-01-01";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => /duplicate id/.test(f.message)));
  assert.ok(r.fails.some((f) => f.field === "evidence[0].date"));
  assert.ok(r.fails.some((f) => /future/.test(f.message)));
});

test("an impact off the RICE scale fails", () => {
  const v = strong();
  v.score.impact = 5;
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field === "score.impact"));
  assert.ok(IMPACT_VALUES.every((n) => typeof n === "number"));
});

test("zero or negative effort fails", () => {
  const v = strong();
  v.score.effortPersonMonths = 0;
  assert.equal(checkValue(v, resolve).verdict, "fail");
});

test("WEAK: fewer than two alternatives, and no do-nothing/manual", () => {
  const v = strong();
  v.alternatives = [{ name: "a competitor", kind: "competitor", whyInsufficient: "expensive" }];
  v.insight.differsFrom = ["a competitor"];
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => /fewer than two/.test(w.message)));
  assert.ok(r.weaknesses.some((w) => /do-nothing or manual/.test(w.message)));
});

test("WEAK: insight names no alternative it differs from", () => {
  const v = strong();
  v.insight.differsFrom = ["something not listed"];
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => w.field === "insight.differsFrom"));
});

test("WEAK: only stated evidence (no observed/committed), too few people, no commitment", () => {
  const v = strong();
  v.evidence = [
    { id: "s1", kind: "stated", who: "amir", ref: "", date: "2026-11-20", commitment: "none" },
  ];
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => /no observed or committed/.test(w.message)));
  assert.ok(r.weaknesses.some((w) => /fewer than three/.test(w.message)));
  assert.ok(r.weaknesses.some((w) => /Mom Test/.test(w.message)));
});

test("FAIL: metric.valueAction is required even when a target is present", () => {
  const v = strong();
  v.metric.valueAction = "";
  v.metric.target = "80% within 30 days";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field === "metric.valueAction"));
});

test("WEAK: a vanity-metric NAME (valueAction present); cleared by an override", () => {
  const v = strong();
  v.metric = {
    name: "page views",
    valueAction: "a gated signup",
    unit: "count",
    baseline: "1000",
    target: "2000 views",
  };
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => w.field === "metric.name"));
  v.metric.vanityOverride = "views here are gated signups, measured server-side";
  assert.ok(!checkValue(v, resolve).weaknesses.some((w) => w.field === "metric.name"));
  assert.ok(VANITY_METRICS.includes("page views"));
});

test("FAIL: a negative reach", () => {
  const v = strong();
  v.score.reach = -5;
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field === "score.reach"));
});

test("FAIL: an impossible calendar date (2026-02-30 rolls over)", () => {
  const v = strong();
  v.evidence[0].date = "2026-02-30";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "fail");
  assert.ok(r.fails.some((f) => f.field === "evidence[0].date"));
});

test("a future date fails against an injected clock, deterministically", () => {
  const v = strong();
  v.evidence[0].date = "2026-11-25";
  assert.equal(checkValue(v, { ...resolve, today: "2026-11-20" }).verdict, "fail");
  assert.equal(checkValue(v, { ...resolve, today: "2026-11-30" }).verdict, "pass");
});

test("deep nesting does not throw; it is scanned only to the depth cap", () => {
  const v = strong();
  let deep = { note: "ok" };
  for (let i = 0; i < 5000; i++) deep = { n: deep };
  v.extra = deep;
  assert.doesNotThrow(() => checkValue(v, resolve));
});

test("WEAK: a target with no number+unit, and a missing baseline", () => {
  const v = strong();
  v.metric.target = "much better";
  v.metric.baseline = "";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => w.field === "metric.target"));
  assert.ok(r.weaknesses.some((w) => w.field === "metric.baseline"));
});

test("WEAK: a vague word with no measure in the pain statement", () => {
  const v = strong();
  v.pain.statement = "agents want a fast answer to the billing question";
  const r = checkValue(v, resolve);
  assert.equal(r.verdict, "weak");
  assert.ok(r.weaknesses.some((w) => w.field === "pain.statement"));
});

test("evidence counts: a resolving file/git/human ref is evidence, the rest inference", () => {
  const r = checkValue(strong(), resolve);
  assert.deepEqual(r.evidence, { resolved: 3, inference: 0 });
  const v = strong();
  v.evidence[0].ref = "file:does/not/exist.csv"; // resolver returns false
  v.evidence[2].ref = "note: a hallway chat"; // untyped
  const r2 = checkValue(v, resolve);
  assert.equal(r2.evidence.resolved, 1); // only the human ref resolves by format
  assert.equal(r2.evidence.inference, 2);
});

test("an assumption never counts as resolved evidence even with a real-looking ref", () => {
  const v = strong();
  v.evidence[0].kind = "assumption";
  v.evidence[0].ref = "git:deadbeefcafe";
  assert.ok(checkValue(v, resolve).evidence.resolved < 3);
});

test("confidence can only be lowered, never raised; RICE uses it", () => {
  const v = strong(); // 3 strong whos, one paying money -> computed 1.0
  v.score.declaredConfidence = 0.4;
  const r = checkValue(v, resolve);
  assert.equal(r.score.confidence, 0.4, "declared 0.4 wins over computed 1.0");
  assert.equal(r.score.rice, Math.round(((200 * 2 * 0.4) / 1) * 100) / 100);
  v.score.declaredConfidence = 1; // cannot raise above computed... computed is 1.0 here
  assert.equal(checkValue(v, resolve).score.confidence, 1);
});

test("weak evidence caps computed confidence at 0.5 regardless of declared", () => {
  const v = strong();
  v.evidence = [
    { id: "a", kind: "stated", who: "x", ref: "", date: "2026-11-20", commitment: "none" },
    { id: "b", kind: "stated", who: "y", ref: "", date: "2026-11-20", commitment: "none" },
    { id: "c", kind: "stated", who: "z", ref: "", date: "2026-11-20", commitment: "none" },
  ];
  v.score.declaredConfidence = 0.99;
  assert.equal(checkValue(v, resolve).score.confidence, 0.5);
});

test("non-object input does not throw; it fails every required field", () => {
  for (const bad of [null, undefined, 42, "x", []]) {
    const r = checkValue(bad);
    assert.equal(r.verdict, "fail");
    assert.ok(r.fails.length > 0);
  }
});

test("default resolvers touch no I/O: every ref is inference", () => {
  const r = checkValue(strong()); // no resolve argument
  assert.equal(r.evidence.resolved, 1); // the human:name@id ref still resolves by format
});

// ── CLI: forge method check value ───────────────────────────────────────────────────────────

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const runCli = (cwd, ...args) =>
  spawnSync(process.execPath, [CLI, "method", "check", "value", ...args], {
    cwd,
    encoding: "utf8",
  });

/** A temp repo `<tmp>/repo` with intent/demo/ and, when given, a value.json. */
function tempRepo(value) {
  const base = mkdtempSync(join(tmpdir(), "forge-method-"));
  const root = join(base, "repo");
  mkdirSync(join(root, "intent", "demo"), { recursive: true });
  if (value !== undefined) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    writeFileSync(join(root, "intent", "demo", "value.json"), text);
  }
  return { base, root };
}

test("cli: no value.json exits 1 and names the fix", () => {
  const { base, root } = tempRepo();
  try {
    const r = runCli(root, "demo", "--json");
    assert.equal(r.status, 1, r.stderr);
    assert.match(JSON.parse(r.stdout).error, /no value\.json in intent[\\/]demo/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: invalid JSON exits 1 and says so", () => {
  const { base, root } = tempRepo("{ not json");
  try {
    const r = runCli(root, "demo");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /value\.json is not valid JSON/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: an unknown subcommand or a missing change exits 1 with the usage line", () => {
  const { base, root } = tempRepo();
  try {
    const bad = spawnSync(process.execPath, [CLI, "method", "run"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /usage: .* method check value <change>/);
    assert.equal(runCli(root).status, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: a pass exits 0; file: resolves only inside the repo, git: only to a real object", () => {
  const v = strong();
  const { base, root } = tempRepo();
  try {
    mkdirSync(join(root, "logs"));
    writeFileSync(join(root, "logs", "tickets.csv"), "id\n1\n");
    writeFileSync(join(base, "outside.csv"), "x\n"); // exists, but outside the repo
    spawnSync("git", ["init", "-q"], { cwd: root });
    const oid = spawnSync("git", ["hash-object", "-w", "logs/tickets.csv"], {
      cwd: root,
      encoding: "utf8",
    }).stdout.trim();
    assert.match(oid, /^[0-9a-f]{40,64}$/, "git hash-object wrote a blob");
    v.evidence[0].ref = "file:logs/tickets.csv"; // inside: resolves
    v.evidence[1].ref = "file:../outside.csv"; // escapes the repo: inference
    v.evidence[2].ref = `git:${oid}`; // a real object: resolves
    writeFileSync(join(root, "intent", "demo", "value.json"), JSON.stringify(v));
    const r = runCli(root, "demo", "--json");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.verdict, "pass");
    assert.deepEqual(out.evidence, { resolved: 2, inference: 1 });

    v.evidence[2].ref = "git:deadbeefcafe"; // well-formed but not in this repo
    writeFileSync(join(root, "intent", "demo", "value.json"), JSON.stringify(v));
    assert.deepEqual(JSON.parse(runCli(root, "demo", "--json").stdout).evidence, {
      resolved: 1,
      inference: 2,
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
