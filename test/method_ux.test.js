// The agentic-UX gate (src/method_ux.js). Pure and offline: checkUx reads only its argument.
// Every FAIL (FR-B3) and WEAK (FR-B4) trigger has its own case, plus a full PASS, the 16 cells
// of the autonomy matrix, the strictness order, non-object and pathologically deep input. The
// last cases run `forge method check ux` (src/cli/method.js) in a temp repo for the exit codes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AUTONOMY_MATRIX,
  CONSEQUENCES,
  checkUx,
  HANDOFF_FIELDS,
  HARD_CATEGORIES,
  minimumOversight,
  NOT_VERIFIED_UX,
  OVERSIGHT_ORDER,
  REVERSIBILITY,
  YOCCO_PROPOSALS,
} from "../src/method_ux.js";

/** An agent-ux.json that PASSes cleanly: three actions at three oversight levels, every
 *  preview/approval/handoff element, tested recovery, consented memory with a forget receipt,
 *  a metric with a threshold, rationale and baseline, and a launch gate. */
function full() {
  return {
    align: {
      outcome: "Customer refunds under 50 USD are issued within one business day",
      constraints: ["never refund more than the original charge"],
      completionEvidence: "the payment provider shows the refund as settled",
      exceptionConditions: ["the charge is disputed"],
      affectedParties: ["the customer", "the finance team"],
      owner: "support lead",
    },
    grants: [
      {
        actor: "refund-agent",
        action: "read",
        resource: "orders",
        purpose: "find the original charge",
        duration: "for this task",
        sharing: "none",
        revocation: "settings, agents, revoke access",
      },
    ],
    actions: [
      {
        name: "look up order",
        consequence: "low",
        reversibility: "easy",
        oversight: "autonomous-audit",
        categories: [],
        enforcedBy: ["permission"],
        recovery: { kind: "exact-rollback", tested: true, limits: "read only" },
        safeState: "halt",
      },
      {
        name: "draft reply",
        consequence: "low",
        reversibility: "costly",
        oversight: "bounded",
        categories: [],
        enforcedBy: ["sandbox"],
        recovery: { kind: "exact-rollback", tested: true, limits: "the draft is local" },
        safeState: "halt",
      },
      {
        name: "issue refund",
        consequence: "high",
        reversibility: "costly",
        oversight: "approve-before-commit",
        categories: ["payment"],
        enforcedBy: ["approval-gate", "permission"],
        recovery: { kind: "compensation", tested: true, limits: "card fees are not returned" },
        safeState: "finish-atomic",
      },
    ],
    preview: {
      shows: [
        "outcome",
        "assumptions",
        "external-commitments",
        "data-flows",
        "checkpoints",
        "uncertainties",
        "recovery-limits",
        "omitted-safeguards",
      ],
    },
    approval: {
      shows: ["actor", "action", "target", "material-values", "current-state", "recovery-limit"],
      options: ["approve", "modify", "reject", "ask-evidence", "delegate", "stop"],
    },
    states: [
      "proposed",
      "authorized",
      "running",
      "blocked",
      "awaiting-external",
      "committed-unverified",
      "verified",
      "paused",
      "stopped-with-residual-effects",
      "reversed",
    ],
    stop: {
      pause: "the pause button; no new step starts",
      stop: "the stop button; an in-flight refund finishes atomically",
      revoke: "revoke the grant in settings",
      inFlight: "finish-atomic",
      reportsResidualEffects: true,
      reachesSubagents: null,
    },
    handoff: { fields: [...HANDOFF_FIELDS], ownerAccepts: true },
    memory: {
      used: true,
      inspect: "a memory panel lists every saved fact",
      correct: "edit a fact in place",
      forget: "delete a fact",
      forgetReceipt: true,
      offMeansOff: true,
      scope: "per customer",
      consentSeparateFromCompletion: true,
    },
    disclosure: { aiDisclosed: true, accountableHuman: "support lead" },
    uncertainty: { kinds: ["goal", "epistemic", "execution"], numericConfidence: false },
    manualRoute: "the customer can ask a person at the support desk for the refund",
    metrics: [
      {
        name: "reversion rate",
        definition: "refunds reversed / refunds issued",
        threshold: "below 2% over 30 days",
        rationale: "finance tolerates two reversals per hundred refunds",
        baseline: "3% manual reversal rate in Q3",
      },
    ],
    launchGates: [
      { gate: "stop drill", evidence: "the end-to-end stop log", ifFails: "stay human-led" },
    ],
  };
}

const fieldsOf = (issues) => issues.map((i) => i.field);
/** The verdict is `fail` and some fail names `field` (exactly, or by a matching regex). */
function assertFails(v, field, message) {
  const r = checkUx(v);
  assert.equal(r.verdict, "fail", JSON.stringify(r.weaknesses));
  const match = (f) => (field instanceof RegExp ? field.test(f.field) : f.field === field);
  assert.ok(r.fails.some(match), `no fail on ${field}: ${JSON.stringify(r.fails)}`);
  if (message)
    assert.ok(
      r.fails.some((f) => match(f) && message.test(f.message)),
      r.fails[0]?.message,
    );
  return r;
}
/** The verdict is `weak` (no fail) and some weakness names `field`. */
function assertWeak(v, field, message) {
  const r = checkUx(v);
  assert.equal(r.verdict, "weak", JSON.stringify(r.fails));
  const match = (w) => (field instanceof RegExp ? field.test(w.field) : w.field === field);
  assert.ok(r.weaknesses.some(match), `no weakness on ${field}: ${JSON.stringify(r.weaknesses)}`);
  if (message)
    assert.ok(
      r.weaknesses.some((w) => match(w) && message.test(w.message)),
      r.weaknesses[0]?.message,
    );
  return r;
}

// ── PASS ────────────────────────────────────────────────────────────────────────────────────

test("a complete agent-ux.json passes, with each action's declared vs minimum oversight", () => {
  const r = checkUx(full());
  assert.equal(r.verdict, "pass", JSON.stringify(r.fails.concat(r.weaknesses)));
  assert.deepEqual(r.fails, []);
  assert.deepEqual(r.weaknesses, []);
  assert.deepEqual(r.actions, [
    { name: "look up order", declared: "autonomous-audit", minimum: "autonomous-audit" },
    { name: "draft reply", declared: "bounded", minimum: "bounded" },
    { name: "issue refund", declared: "approve-before-commit", minimum: "approve-before-commit" },
  ]);
});

test("notVerified is the same six lines on every run, verbatim", () => {
  const expected = [
    "people understand the approval card (a comprehension test)",
    "the enforcement layer enforces what is declared",
    "stop reaches remote jobs, scheduled work and subagents (an end-to-end drill)",
    "recovery reaches a safe state against real dependencies (failure injection)",
    "the thresholds suit this domain and its users",
    "the supervised journey is accessible (assistive-technology testing)",
  ];
  assert.deepEqual([...NOT_VERIFIED_UX], expected);
  assert.deepEqual(checkUx(full()).notVerified, expected);
  assert.deepEqual(checkUx(null).notVerified, expected);
  assert.ok(Object.isFrozen(NOT_VERIFIED_UX));
});

test("checkUx does not mutate its input and is deterministic", () => {
  const v = full();
  const before = JSON.stringify(v);
  const a = checkUx(v);
  const b = checkUx(v);
  assert.equal(JSON.stringify(v), before);
  assert.deepEqual(a, b);
});

// ── The autonomy matrix (FR-B2) ─────────────────────────────────────────────────────────────

const SPEC_MATRIX = {
  low: ["autonomous-audit", "bounded", "bounded", "approve-before-commit"],
  moderate: ["bounded", "bounded", "approve-before-commit", "approve-before-commit"],
  high: ["approve-before-commit", "approve-before-commit", "human-led", "human-led"],
  critical: ["human-led", "human-led", "human-led", "human-led"],
};

for (const consequence of ["low", "moderate", "high", "critical"])
  ["easy", "costly", "difficult", "irreversible"].forEach((reversibility, i) => {
    test(`matrix: ${consequence} consequence, ${reversibility} -> ${SPEC_MATRIX[consequence][i]}`, () => {
      assert.equal(minimumOversight(consequence, reversibility), SPEC_MATRIX[consequence][i]);
      assert.equal(AUTONOMY_MATRIX[consequence][reversibility], SPEC_MATRIX[consequence][i]);
    });
  });

test("matrix: the axes, frozen, and unknown or prototype keys give null", () => {
  assert.deepEqual([...CONSEQUENCES], ["low", "moderate", "high", "critical"]);
  assert.deepEqual([...REVERSIBILITY], ["easy", "costly", "difficult", "irreversible"]);
  assert.ok(Object.isFrozen(AUTONOMY_MATRIX));
  for (const row of Object.values(AUTONOMY_MATRIX)) assert.ok(Object.isFrozen(row));
  for (const [c, r] of [
    ["extreme", "easy"],
    ["low", "instant"],
    ["__proto__", "easy"],
    ["constructor", "easy"],
    ["low", "toString"],
    [undefined, undefined],
    [null, 3],
  ])
    assert.equal(minimumOversight(c, r), null, `${c}/${r}`);
});

test("strictness order: autonomous-audit < bounded < approve-before-commit < human-led < do-not-automate", () => {
  assert.deepEqual(
    [...OVERSIGHT_ORDER],
    ["autonomous-audit", "bounded", "approve-before-commit", "human-led", "do-not-automate"],
  );
  assert.ok(Object.isFrozen(OVERSIGHT_ORDER));
  const rank = (o) => OVERSIGHT_ORDER.indexOf(o);
  // The minimum never loosens as consequence rises or reversibility falls.
  for (const [ci, c] of CONSEQUENCES.entries())
    for (const [ri, r] of REVERSIBILITY.entries()) {
      if (ri > 0)
        assert.ok(rank(minimumOversight(c, r)) >= rank(minimumOversight(c, REVERSIBILITY[ri - 1])));
      if (ci > 0)
        assert.ok(rank(minimumOversight(c, r)) >= rank(minimumOversight(CONSEQUENCES[ci - 1], r)));
    }
});

test("a stricter declared oversight than the minimum is fine (do-not-automate everywhere)", () => {
  const v = full();
  v.actions[0].oversight = "human-led";
  const r = checkUx(v);
  assert.equal(r.verdict, "pass", JSON.stringify(r.fails.concat(r.weaknesses)));
  assert.equal(r.actions[0].minimum, "autonomous-audit");
});

// ── FAIL (FR-B3) ────────────────────────────────────────────────────────────────────────────

for (const marker of ["TODO: write this", "lorem ipsum here", "<fill in>"])
  test(`FAIL: placeholder text anywhere (${marker})`, () => {
    const v = full();
    v.metrics[0].rationale = marker;
    assertFails(v, "metrics[0].rationale", /placeholder/);
  });

test("FAIL: a [NEEDS CLARIFICATION] marker anywhere", () => {
  const v = full();
  v.actions[1].recovery.limits = "drafts [NEEDS CLARIFICATION: kept where?]";
  assertFails(v, "actions[1].recovery.limits", /NEEDS CLARIFICATION/);
});

for (const k of ["outcome", "completionEvidence", "owner"])
  test(`FAIL: align.${k} missing`, () => {
    const v = full();
    v.align[k] = "   ";
    assertFails(v, `align.${k}`, /required/);
  });

test("FAIL: no actions (empty or absent)", () => {
  const v = full();
  v.actions = [];
  assertFails(v, "actions");
  delete v.actions;
  const r = assertFails(v, "actions");
  assert.deepEqual(r.actions, []);
});

for (const k of ["consequence", "reversibility", "oversight"]) {
  test(`FAIL: an action missing its ${k}`, () => {
    const v = full();
    delete v.actions[2][k];
    const r = assertFails(v, `actions[2].${k}`);
    assert.equal(r.actions[2].minimum === null || r.actions[2].declared === null, true);
  });
  test(`FAIL: an action with an unknown ${k}`, () => {
    const v = full();
    v.actions[2][k] = "sometimes";
    assertFails(v, `actions[2].${k}`, /one of/);
  });
}

test("FAIL: a duplicate action name", () => {
  const v = full();
  v.actions[1].name = "Look Up Order ";
  assertFails(v, "actions[1].name", /duplicate/);
});

test("FAIL: oversight below the matrix minimum", () => {
  const v = full();
  v.actions[2].oversight = "bounded"; // high + costly -> approve-before-commit
  const r = assertFails(
    v,
    "actions[2].oversight",
    /below the matrix minimum "approve-before-commit"/,
  );
  assert.deepEqual(r.actions[2], {
    name: "issue refund",
    declared: "bounded",
    minimum: "approve-before-commit",
  });
});

for (const category of [
  "payment",
  "delete",
  "external-send",
  "identity",
  "cross-account-share",
  "publish",
])
  test(`FAIL: a ${category} action below approve-before-commit`, () => {
    const v = full();
    // low + easy -> the matrix allows autonomous-audit, so only the category rule can fire
    v.actions[0].categories = [category];
    v.actions[0].oversight = "bounded";
    assertFails(v, "actions[0].oversight", new RegExp(`${category}.*approve-before-commit`));
  });

test("the hard-coded categories are exactly the six named in the spec", () => {
  assert.deepEqual(
    [...HARD_CATEGORIES],
    ["payment", "delete", "external-send", "identity", "cross-account-share", "publish"],
  );
});

test("FAIL: an approval-level action with empty enforcedBy", () => {
  const v = full();
  v.actions[2].enforcedBy = [];
  assertFails(v, "actions[2].enforcedBy", /not a permission/);
  delete v.actions[2].enforcedBy;
  assertFails(v, "actions[2].enforcedBy", /not a permission/);
});

test("FAIL: an approval-level action enforced only by the prompt", () => {
  const v = full();
  v.actions[2].enforcedBy = ["prompt"];
  assertFails(v, "actions[2].enforcedBy", /an instruction to the agent is not a permission/);
  v.actions[2].enforcedBy = ["prompt", "policy"];
  assert.equal(checkUx(v).verdict, "pass");
});

test("FAIL: a stricter-than-approval action (human-led) enforced only by the prompt", () => {
  const v = full();
  v.actions[2].oversight = "human-led";
  v.actions[2].enforcedBy = ["Prompt"];
  assertFails(v, "actions[2].enforcedBy");
});

for (const k of ["stop", "pause"])
  test(`FAIL: no stop.${k}`, () => {
    const v = full();
    v.stop[k] = "";
    assertFails(v, `stop.${k}`);
  });

test("FAIL: states missing blocked", () => {
  const v = full();
  v.states = v.states.filter((s) => s !== "blocked");
  assertFails(v, "states", /blocked/);
});

test("FAIL: states missing a failure/stop state", () => {
  const v = full();
  v.states = v.states.filter((s) => s !== "stopped-with-residual-effects");
  assertFails(v, "states", /failure or stop state/);
  v.states.push("failed"); // the report's other honest failure state
  assert.equal(checkUx(v).verdict, "pass");
});

test("FAIL: handoff with no receiving-owner field", () => {
  const v = full();
  v.handoff.fields = v.handoff.fields.filter((f) => f !== "receiving-owner");
  assertFails(v, "handoff.fields", /receiving-owner/);
});

for (const k of ["inspect", "correct", "forget"])
  test(`FAIL: memory used without ${k}`, () => {
    const v = full();
    delete v.memory[k];
    assertFails(v, `memory.${k}`);
  });

test("FAIL: memory used with offMeansOff false (or not declared)", () => {
  const v = full();
  v.memory.offMeansOff = false;
  assertFails(v, "memory.offMeansOff");
  delete v.memory.offMeansOff;
  assertFails(v, "memory.offMeansOff");
});

test("memory not used needs no inspect/correct/forget", () => {
  const v = full();
  v.memory = { used: false };
  assert.equal(checkUx(v).verdict, "pass");
});

test("FAIL: disclosure.aiDisclosed not true", () => {
  for (const bad of [false, "yes", undefined]) {
    const v = full();
    v.disclosure.aiDisclosed = bad;
    assertFails(v, "disclosure.aiDisclosed");
  }
});

// ── WEAK (FR-B4) ────────────────────────────────────────────────────────────────────────────

test("WEAK only when nothing FAILs", () => {
  const v = full();
  v.manualRoute = ""; // a weakness ...
  v.disclosure.aiDisclosed = false; // ... hidden behind a fail
  const r = checkUx(v);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.weaknesses, []);
});

test("WEAK: every action at approve-before-commit or stricter (approval theater)", () => {
  const v = full();
  for (const a of v.actions) {
    a.oversight = "approve-before-commit";
    a.enforcedBy = ["approval-gate"];
  }
  v.actions[1].oversight = "human-led";
  assertWeak(v, "actions", /approval theater/);
});

test("WEAK: a non-easy action whose recovery is not tested", () => {
  const v = full();
  v.actions[1].recovery.tested = false;
  assertWeak(v, "actions[1].recovery.tested", /untested recovery is unavailable/);
  delete v.actions[1].recovery;
  assertWeak(v, "actions[1].recovery.tested");
  const easy = full();
  delete easy.actions[0].recovery; // easy reversibility: no recovery test owed
  assert.equal(checkUx(easy).verdict, "pass");
});

for (const k of ["assumptions", "recovery-limits", "omitted-safeguards"])
  test(`WEAK: an approve-before-commit action while preview.shows lacks ${k}`, () => {
    const v = full();
    v.preview.shows = v.preview.shows.filter((s) => s !== k);
    assertWeak(v, "preview.shows", new RegExp(k));
  });

test("a preview gap is no weakness when no action sits at approve-before-commit", () => {
  const v = full();
  v.actions.pop(); // drop the only approve-before-commit action
  v.preview.shows = ["outcome"];
  assert.equal(checkUx(v).verdict, "pass", JSON.stringify(checkUx(v).weaknesses));
});

for (const k of ["actor", "action", "target", "material-values", "recovery-limit"])
  test(`WEAK: approval.shows missing ${k}`, () => {
    const v = full();
    v.approval.shows = v.approval.shows.filter((s) => s !== k);
    assertWeak(v, "approval.shows", new RegExp(k));
  });

for (const k of ["modify", "reject", "stop"])
  test(`WEAK: approval.options missing ${k}`, () => {
    const v = full();
    v.approval.options = v.approval.options.filter((s) => s !== k);
    assertWeak(v, "approval.options", new RegExp(k));
  });

test("WEAK: stop.reportsResidualEffects not true", () => {
  const v = full();
  delete v.stop.reportsResidualEffects;
  assertWeak(v, "stop.reportsResidualEffects");
});

test("WEAK: stop.reachesSubagents false (null means no subagents and is fine)", () => {
  const v = full();
  v.stop.reachesSubagents = false;
  assertWeak(v, "stop.reachesSubagents");
  v.stop.reachesSubagents = true;
  assert.equal(checkUx(v).verdict, "pass");
});

test("WEAK: fewer than 9 of the 11 handoff fields", () => {
  const v = full();
  assert.equal(HANDOFF_FIELDS.length, 11);
  v.handoff.fields = HANDOFF_FIELDS.filter((f) => f !== "evidence" && f !== "residual-risk");
  assert.equal(checkUx(v).verdict, "pass", "9 of 11 is enough");
  v.handoff.fields = v.handoff.fields.filter((f) => f !== "goal");
  assertWeak(v, "handoff.fields", /8 of 11/);
});

test("WEAK: memory used without a forget receipt", () => {
  const v = full();
  v.memory.forgetReceipt = false;
  assertWeak(v, "memory.forgetReceipt");
});

test("WEAK: memory consent bundled into completion", () => {
  const v = full();
  v.memory.consentSeparateFromCompletion = false;
  assertWeak(v, "memory.consentSeparateFromCompletion");
});

test("WEAK: numeric confidence with fewer than two kinds of uncertainty", () => {
  const v = full();
  v.uncertainty = { kinds: ["epistemic"], numericConfidence: true };
  assertWeak(v, "uncertainty.kinds");
  v.uncertainty.numericConfidence = false;
  assert.equal(checkUx(v).verdict, "pass");
});

test("WEAK: no manualRoute", () => {
  const v = full();
  delete v.manualRoute;
  assertWeak(v, "manualRoute");
});

test("WEAK: no metrics", () => {
  const v = full();
  v.metrics = [];
  assertWeak(v, "metrics");
});

for (const k of ["threshold", "rationale"])
  test(`WEAK: a metric with no ${k}`, () => {
    const v = full();
    v.metrics[0][k] = "";
    assertWeak(v, `metrics[0].${k}`);
  });

test("WEAK: no metric with a baseline", () => {
  const v = full();
  delete v.metrics[0].baseline;
  assertWeak(v, "metrics", /baseline/);
});

test("WEAK: no launchGates", () => {
  const v = full();
  v.launchGates = [];
  assertWeak(v, "launchGates");
});

for (const d of ["always", "Forever", undefined])
  test(`WEAK: a grant with duration ${d ?? "missing"}`, () => {
    const v = full();
    v.grants[0].duration = d;
    assertWeak(v, "grants[0].duration");
  });

test("WEAK: a grant with no revocation", () => {
  const v = full();
  v.grants[0].revocation = "";
  assertWeak(v, "grants[0].revocation");
});

// ── Hostile input ───────────────────────────────────────────────────────────────────────────

test("non-object input does not throw; it fails every required field", () => {
  for (const bad of [null, undefined, 42, "x", [], true]) {
    const r = checkUx(bad);
    assert.equal(r.verdict, "fail");
    const f = fieldsOf(r.fails);
    for (const need of [
      "align.outcome",
      "align.completionEvidence",
      "align.owner",
      "actions",
      "stop.stop",
      "stop.pause",
      "states",
      "handoff.fields",
      "disclosure.aiDisclosed",
    ])
      assert.ok(f.includes(need), `${JSON.stringify(bad)}: no fail on ${need}`);
    assert.deepEqual(r.actions, []);
  }
});

test("wrongly typed sections do not throw", () => {
  const v = full();
  Object.assign(v, {
    align: "x",
    actions: [null, 7, "a"],
    stop: [],
    states: "blocked",
    handoff: 3,
  });
  v.memory = { used: true, inspect: {} };
  assert.doesNotThrow(() => checkUx(v));
  assert.equal(checkUx(v).verdict, "fail");
});

test("prototype keys are data, not lookups", () => {
  const v = JSON.parse(
    '{"__proto__":{"polluted":1},"actions":[{"name":"__proto__","consequence":"constructor","reversibility":"__proto__","oversight":"toString"}]}',
  );
  const r = checkUx(v);
  assert.equal(r.verdict, "fail");
  assert.deepEqual(r.actions, [{ name: "__proto__", declared: null, minimum: null }]);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
});

test("pathologically deep input does not throw; it is scanned only to the depth cap", () => {
  const v = full();
  let deep = { note: "TODO" };
  for (let i = 0; i < 5000; i++) deep = { n: deep };
  v.extra = deep;
  assert.doesNotThrow(() => checkUx(v));
  assert.equal(checkUx(v).verdict, "pass", "a marker below the cap is never reached");
});

test("Yocco's proposals are labelled as unvalidated proposals", () => {
  assert.ok(Object.isFrozen(YOCCO_PROPOSALS));
  assert.equal(YOCCO_PROPOSALS.length, 3);
  for (const p of YOCCO_PROPOSALS) assert.ok(p.metric && p.rule);
  assert.ok(YOCCO_PROPOSALS.some((p) => /85%/.test(p.rule)));
  assert.ok(YOCCO_PROPOSALS.some((p) => /10%/.test(p.rule)));
  assert.ok(YOCCO_PROPOSALS.some((p) => /5%/.test(p.rule)));
});

// ── CLI: forge method check ux ──────────────────────────────────────────────────────────────

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const runCli = (cwd, ...args) =>
  spawnSync(process.execPath, [CLI, "method", ...args], { cwd, encoding: "utf8" });

/** A temp repo `<tmp>/repo` with intent/demo/ and, when given, an agent-ux.json. */
function tempRepo(value) {
  const base = mkdtempSync(join(tmpdir(), "forge-method-ux-"));
  const root = join(base, "repo");
  mkdirSync(join(root, "intent", "demo"), { recursive: true });
  if (value !== undefined) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    writeFileSync(join(root, "intent", "demo", "agent-ux.json"), text);
  }
  return { base, root };
}

test("cli: no agent-ux.json exits 1 and names the fix", () => {
  const { base, root } = tempRepo();
  try {
    const r = runCli(root, "check", "ux", "demo", "--json");
    assert.equal(r.status, 1, r.stderr);
    assert.match(JSON.parse(r.stdout).error, /no agent-ux\.json in intent[\\/]demo/);
    const human = runCli(root, "check", "ux", "demo");
    assert.equal(human.status, 1);
    assert.match(human.stderr, /no agent-ux\.json in intent[\\/]demo/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: invalid JSON exits 1 and says so", () => {
  const { base, root } = tempRepo("{ not json");
  try {
    const r = runCli(root, "check", "ux", "demo");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /intent[\\/]demo[\\/]agent-ux\.json is not valid JSON/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: an unknown subcommand or a missing change exits 1 with the usage line", () => {
  const { base, root } = tempRepo();
  try {
    for (const args of [["check", "nope", "demo"], ["check", "__proto__", "demo"], ["run"]]) {
      const r = runCli(root, ...args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /unknown command/);
      assert.match(r.stderr, /method check value/);
      assert.match(r.stderr, /method check ux <change> \[--json\]/);
    }
    const missing = runCli(root, "check", "ux");
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /name the change/);
    const unknownChange = runCli(root, "check", "ux", "no-such-change");
    assert.equal(unknownChange.status, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: a PASS exits 0; the report shows declared vs minimum, Yocco and notVerified", () => {
  const { base, root } = tempRepo(full());
  try {
    const j = runCli(root, "check", "ux", "demo", "--json");
    assert.equal(j.status, 0, j.stdout + j.stderr);
    const out = JSON.parse(j.stdout);
    assert.equal(out.verdict, "pass");
    assert.equal(out.actions.length, 3);
    assert.deepEqual(out.notVerified, [...NOT_VERIFIED_UX]);

    const h = runCli(root, "check", "ux", "demo");
    assert.equal(h.status, 0, h.stderr);
    assert.match(h.stdout, /agentic-UX gate for demo: PASS/);
    assert.match(h.stdout, /no deterministic objection/);
    assert.match(h.stdout, /declared/);
    assert.match(h.stdout, /issue refund\s+approve-before-commit\s+approve-before-commit/);
    assert.match(h.stdout, /proposed \(Yocco 2026\), not validated/);
    for (const line of NOT_VERIFIED_UX) assert.ok(h.stdout.includes(line), line);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: a WEAK exits 2", () => {
  const v = full();
  delete v.manualRoute;
  const { base, root } = tempRepo(v);
  try {
    const r = runCli(root, "check", "ux", "demo");
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /WEAK/);
    assert.match(r.stdout, /weak\s+manualRoute/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: a FAIL exits 1 and flags the action below its minimum", () => {
  const v = full();
  v.actions[2].oversight = "bounded";
  const { base, root } = tempRepo(v);
  try {
    const r = runCli(root, "check", "ux", "demo");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL/);
    assert.match(r.stdout, /fail\s+actions\[2\]\.oversight/);
    assert.match(r.stdout, /issue refund\s+bounded\s+approve-before-commit\s+below/);
    const j = JSON.parse(runCli(root, "check", "ux", "demo", "--json").stdout);
    assert.equal(j.verdict, "fail");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("cli: check value is unchanged beside check ux (missing value.json still names value.json)", () => {
  const { base, root } = tempRepo(full());
  try {
    const r = runCli(root, "check", "value", "demo", "--json");
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stdout).error, /no value\.json in intent[\\/]demo — add the pain/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
