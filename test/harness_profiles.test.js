// The loop's harness-engineering changes (LangChain, "Improving Deep Agents with harness
// engineering", 17 Feb 2026): budget warnings the model can see, effort per step (the
// "reasoning sandwich") and per-model harness profiles. Scripted fake models only; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initHarness, loadHarnessConfig } from "../src/harness_config.js";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import {
  HARNESS_MODEL_PROFILES,
  harnessModelProfile,
  harnessModelProfiles,
  harnessPolicyEffort,
  harnessStepEffort,
} from "../src/harness_profiles.js";
import { createHarnessTools } from "../src/harness_tools.js";
import { pruneHarnessRuns, replayHarnessRun } from "../src/harness_trace.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-harness-profiles-"));
  const project = join(root, "project");
  mkdirSync(project);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let k = 1; k <= 40; k++) writeFileSync(join(project, `f${k}.txt`), `fact ${k}\n`);
  const policy = defaultHarnessPolicy();
  policy.profiles.coder.stage = 7; // 25 turns, so the budgets below decide
  return {
    root: project,
    request: { task: "check controls", acceptance: ["verify actual result"], profile: "coder" },
    policy,
    tools: createHarnessTools(),
    verify: async () => ({ ok: true, command: "test fixture", output: "fixture passed" }),
  };
}
const call = (name, args = {}) => ({ name, args });
const final = (finalText = "candidate") => ({ finalText, tokens: 5, costUsd: 0 });
const batch = (...toolCalls) => ({ toolCalls, tokens: 5, costUsd: 0 });
const continueVerdict = () => final('{"verdict":"continue","next":"carry on"}');
const NOTE = /left: finish the required work and verify\.$/;
/** The budget note a code turn was sent, or null. */
const noteOf = (x) => x.messages.map((m) => m.content).find((c) => NOTE.test(c)) ?? null;
/** Each budget.warned event as [budget, threshold]. */
const warnedOf = (r) =>
  r.events
    .filter((e) => e.type === "budget.warned")
    .map((e) => [e.data.budgetName, e.data.threshold]);

test("budget warnings: once each at 50%, 75% and 90% of the step budget, with what is left", async (t) => {
  const o = fixture(t);
  const notes = [];
  let n = 0;
  const r = await runHarness({
    ...o,
    budget: { turns: 20, toolCalls: 40, tokens: 1_000_000, milliseconds: 600000 },
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      const note = noteOf(x);
      if (note) notes.push(note);
      assert.ok(
        !x.messages.some((m) => m.content.startsWith("Budget warning:")),
        "the old every-turn note is gone",
      );
      if (note?.startsWith("2 steps")) return final();
      n++;
      return batch(call("read_file", { path: `f${n}.txt` }));
    },
  });
  assert.equal(r.status, "done", r.reason);
  // Checkpoints every 5 turns spend turns too: the code turns see 10, 15 and 18 of 20 used.
  // A note names only the budgets that crossed: time, tokens and tool calls are still low.
  assert.deepEqual(notes, [
    "10 steps left: finish the required work and verify.",
    "5 steps left: finish the required work and verify.",
    "2 steps left: finish the required work and verify.",
  ]);
  assert.deepEqual(warnedOf(r), [
    ["steps", 50],
    ["steps", 75],
    ["steps", 90],
  ]);
});

test("budget warnings: the time budget crosses its thresholds once each, a jump says only the higher one", async (t) => {
  const o = fixture(t);
  let now = 0;
  const notes = [];
  let n = 0;
  const r = await runHarness({
    ...o,
    clock: () => now,
    budget: { turns: 25, toolCalls: 40, tokens: 1_000_000, milliseconds: 600000 },
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      const note = noteOf(x);
      if (note) notes.push(note);
      if (note?.includes("1 min left")) return final();
      // 90 s per coding turn; the fifth takes 180 s, past 75% and 90% of the time budget at once.
      now += n === 4 ? 180000 : 90000;
      n++;
      return batch(call("read_file", { path: `f${n}.txt` }));
    },
  });
  assert.equal(r.status, "done", r.reason);
  assert.deepEqual(notes, [
    "4 min left: finish the required work and verify.",
    "1 min left: finish the required work and verify.",
  ]);
  assert.deepEqual(warnedOf(r), [
    ["time", 50],
    ["time", 90],
  ]);
});

/** Code turns that each spend `spend`, then a final answer once `done(note)` says so. */
const spender = (spend, notes, done) => {
  let n = 0;
  return async (x) => {
    if (x.step !== "code") return continueVerdict();
    const note = noteOf(x);
    if (note) notes.push(note);
    if (note && done(note)) return final();
    n++;
    return { ...batch(call("read_file", { path: `f${n}.txt` })), ...spend };
  };
};

test("budget warnings: a token budget gives its 50%, 75% and 90% notes once each", async (t) => {
  const o = fixture(t);
  const notes = [];
  const r = await runHarness({
    ...o,
    budget: { tokens: 1000 },
    model: spender({ tokens: 100 }, notes, (note) => note.startsWith("95 ")),
  });
  assert.equal(r.status, "done", r.reason);
  // 100 tokens a coding turn, 5 for the checkpoint after the fifth: 505, 805 and 905 used.
  assert.deepEqual(notes, [
    "495 tokens left: finish the required work and verify.",
    "195 tokens left: finish the required work and verify.",
    "95 tokens left: finish the required work and verify.",
  ]);
  assert.deepEqual(warnedOf(r), [
    ["tokens", 50],
    ["tokens", 75],
    ["tokens", 90],
  ]);
});

test("budget warnings: a cost budget gives its 50%, 75% and 90% notes once each", async (t) => {
  const o = fixture(t);
  const notes = [];
  const r = await runHarness({
    ...o,
    budget: { costUsd: 10 },
    model: spender({ costUsd: 1 }, notes, (note) => note.startsWith("$1.00")),
  });
  assert.equal(r.status, "done", r.reason);
  // $1 a coding turn: $5, $8 (past 75%, short of 90%) and $9 spent.
  assert.deepEqual(notes, [
    "$5.00 left: finish the required work and verify.",
    "$2.00 left: finish the required work and verify.",
    "$1.00 left: finish the required work and verify.",
  ]);
  assert.deepEqual(warnedOf(r), [
    ["cost", 50],
    ["cost", 75],
    ["cost", 90],
  ]);
});

test("budget warnings: budgets crossing on the same turn share one note, each crossing logged", async (t) => {
  const o = fixture(t);
  const notes = [];
  const script = [
    {
      ...batch(call("read_file", { path: "f1.txt" }), call("read_file", { path: "f2.txt" })),
      tokens: 500,
    },
    { ...batch(call("read_file", { path: "f3.txt" })), tokens: 300 },
    final(),
  ];
  const r = await runHarness({
    ...o,
    budget: { tokens: 1000, toolCalls: 4, turns: 20 },
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      const note = noteOf(x);
      if (note) notes.push(note);
      return script.shift();
    },
  });
  assert.equal(r.status, "done", r.reason);
  // Turn 2: half the tokens and half the tool calls. Turn 3: 80% of tokens, 75% of tool calls.
  assert.deepEqual(notes, [
    "500 tokens / 2 tool calls left: finish the required work and verify.",
    "200 tokens / 1 tool call left: finish the required work and verify.",
  ]);
  assert.deepEqual(warnedOf(r), [
    ["tokens", 50],
    ["tool calls", 50],
    ["tokens", 75],
    ["tool calls", 75],
  ]);
});

test("budget warnings: a budget the run did not set stays silent, however much of it is used", async (t) => {
  const o = fixture(t);
  let n = 0;
  const r = await runHarness({
    ...o,
    // Only steps are set, and a zero cost budget (free routes only) is not a budget to count
    // down. The default token (24000) and tool-call (24) limits still apply, unannounced.
    budget: { turns: 20, costUsd: 0 },
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      assert.ok(
        !x.messages.some((m) => /Budget warning|left: finish/.test(m.content)),
        "no note for a budget the run did not set",
      );
      n++;
      if (n > 6) return final();
      return {
        ...batch(
          call("read_file", { path: `f${2 * n - 1}.txt` }),
          call("read_file", { path: `f${2 * n}.txt` }),
        ),
        tokens: 3000,
      };
    },
  });
  assert.equal(r.status, "done", r.reason);
  assert.ok(r.usage.tokens >= 18000 && r.usage.toolCalls === 12, "past 75% and 50% of defaults");
  assert.deepEqual(warnedOf(r), []);
});

test("budget warnings: none without a configured budget, and a profile can switch them off", async (t) => {
  for (const variant of ["unconfigured", "profile off"]) {
    const o = fixture(t);
    if (variant === "profile off")
      o.policy.modelProfiles = [{ name: "quiet", match: ["quiet-*"], budgetWarnings: false }];
    let n = 0;
    const r = await runHarness({
      ...o,
      modelId: "quiet-1",
      ...(variant === "profile off"
        ? { budget: { turns: 12, toolCalls: 40, tokens: 1_000_000, milliseconds: 600000 } }
        : {}),
      model: async (x) => {
        if (x.step !== "code") return continueVerdict();
        assert.equal(noteOf(x), null, `${variant}: no budget note`);
        n++;
        return n > 9 ? final() : batch(call("read_file", { path: `f${n}.txt` }));
      },
    });
    assert.equal(r.status, "done", `${variant}: ${r.reason}`);
    assert.equal(r.events.filter((e) => e.type === "budget.warned").length, 0, variant);
  }
});

/** A scripted run: plan (tool call), code (final, fails verification), verify (final, passes). */
async function sandwichRun(t, policyChanges = {}, extra = {}) {
  const o = fixture(t);
  Object.assign(o.policy, policyChanges);
  const seen = [];
  let verifications = 0;
  const script = [batch(call("read_file", { path: "f1.txt" })), final("first"), final("second")];
  const r = await runHarness({
    ...o,
    budget: { turns: 20, toolCalls: 10, tokens: 1_000_000 },
    verify: async () =>
      ++verifications === 1
        ? { ok: false, command: "test fixture", output: "fixture failed" }
        : { ok: true, command: "test fixture", output: "fixture passed" },
    ...extra,
    model: async (x) => {
      seen.push([x.step, x.effort]);
      if (x.step !== "code") return continueVerdict();
      const next = script.shift();
      assert.ok(next, "unexpected model call");
      return next;
    },
  });
  assert.equal(r.status, "done", r.reason);
  return { r, seen };
}

test("reasoning sandwich: planning, checkpoint and verify steps run one level above the base", async (t) => {
  const { r, seen } = await sandwichRun(t, { effort: "high" });
  assert.deepEqual(seen, [
    ["code", "xhigh"], // the opening turn plans
    ["code", "high"], // implementation runs at the base
    ["checkpoint", "xhigh"], // the checkpoint after the failed verification
    ["code", "xhigh"], // the turn that reads the verification evidence
  ]);
  // Each step's effort is in the trace, with the step kind it was chosen for.
  assert.deepEqual(
    r.events
      .filter((e) => e.type === "provider.started")
      .map((e) => [e.data.effortFor, e.data.effort]),
    [
      ["plan", "xhigh"],
      ["code", "high"],
      ["checkpoint", "xhigh"],
      ["verify", "xhigh"],
    ],
  );
});

test("reasoning sandwich: no base sends nothing, off sends the base, explicit levels win", async (t) => {
  const none = await sandwichRun(t);
  assert.deepEqual(
    none.seen.map(([, effort]) => effort),
    [undefined, undefined, undefined, undefined],
    "no configured effort: no effort is sent",
  );
  assert.ok(
    none.r.events.filter((e) => e.type === "provider.started").every((e) => e.data.effort === null),
  );
  const flat = await sandwichRun(t, {
    effort: "high",
    modelProfiles: [{ name: "default", sandwich: false }],
  });
  assert.deepEqual(
    flat.seen.map(([, effort]) => effort),
    ["high", "high", "high", "high"],
  );
  const explicit = await sandwichRun(t, {
    modelProfiles: [{ name: "default", levels: { plan: "max", code: "medium" } }],
  });
  assert.deepEqual(
    explicit.seen.map(([, effort]) => effort),
    ["max", "medium", "high", "high"],
  );
  // At the top of the ladder there is no level above: max stays max.
  const top = await sandwichRun(t, { effort: "max" });
  assert.deepEqual(
    top.seen.map(([, effort]) => effort),
    ["max", "max", "max", "max"],
  );
});

test("reasoning sandwich: an advisor's final review is a verify step, its other consultations checkpoints", async (t) => {
  const advised = [];
  const advisorModel = async (x) => {
    advised.push(x.effort);
    return final('{"verdict":"accept","reasons":["fine"],"fixes":[]}');
  };
  const { seen } = await sandwichRun(
    t,
    { effort: "medium" },
    { advisor: { model: advisorModel, triggers: ["final"], maxCalls: 3 } },
  );
  assert.deepEqual(
    seen.map(([, effort]) => effort),
    ["high", "medium", "high", "high"],
  );
  assert.deepEqual(advised, ["high", "high"], "each final review runs one level up");
});

test("harnessStepEffort maps the base and the profile to each step's level", () => {
  const p = { name: "x", match: ["*"], sandwich: true, budgetWarnings: true };
  assert.equal(harnessStepEffort(p, null, "plan"), null);
  assert.equal(harnessStepEffort(p, "low", "plan"), "medium");
  assert.equal(harnessStepEffort(p, "low", "code"), "low");
  assert.equal(harnessStepEffort(p, "xhigh", "verify"), "max");
  assert.equal(harnessStepEffort({ ...p, sandwich: false }, "low", "verify"), "low");
  assert.equal(harnessStepEffort({ ...p, levels: { verify: "low" } }, "high", "verify"), "low");
});

test("model profiles: built-ins match by model id, the first match wins and default comes last", () => {
  const policy = defaultHarnessPolicy();
  assert.equal(HARNESS_MODEL_PROFILES.at(-1).name, "default");
  assert.equal(harnessModelProfile(policy, "claude-opus-5-5").name, "claude");
  assert.equal(harnessModelProfile(policy, "anthropic/claude-sonnet-5-5").name, "claude");
  assert.equal(harnessModelProfile(policy, "gpt-5").name, "openai");
  assert.equal(harnessModelProfile(policy, "qwen2.5-coder:7b").name, "default");
  assert.equal(harnessModelProfile(policy, "").name, "default");
  const claude = harnessModelProfile(policy, "claude-opus-5-5");
  assert.match(claude.digest, /^[a-f0-9]{64}$/);
  assert.equal(claude.budgetWarnings, true);
  assert.equal(claude.sandwich, true);
  // An override by name keeps the built-in's other fields; a new profile is checked first.
  policy.modelProfiles = [
    { name: "opus", match: "claude-opus-*", prompt: "Opus only." },
    { name: "claude", sandwich: false },
  ];
  const opus = harnessModelProfile(policy, "claude-opus-5-5");
  assert.equal(opus.name, "opus");
  assert.equal(opus.prompt, "Opus only.");
  const sonnet = harnessModelProfile(policy, "claude-sonnet-5-5");
  assert.equal(sonnet.name, "claude");
  assert.equal(sonnet.sandwich, false);
  assert.notEqual(sonnet.digest, claude.digest, "the digest covers the content");
  assert.deepEqual(
    harnessModelProfiles(policy).map((p) => p.name),
    ["opus", "claude", "openai", "default"],
  );
  // The default stays last and matches every model, even when overridden.
  policy.modelProfiles = [
    { name: "default", budgetWarnings: false },
    { name: "late", match: "*" },
  ];
  assert.deepEqual(
    harnessModelProfiles(policy).map((p) => p.name),
    ["late", "claude", "openai", "default"],
  );
  assert.equal(harnessModelProfile(policy, "qwen2.5-coder:7b").name, "late");
});

test("model profiles from the policy file are validated: unknown keys refused, types checked", (t) => {
  const bad = [
    [{ modelProfiles: {} }, /modelProfiles: expected a list/],
    [{ modelProfiles: [{ name: "x", match: "*", colour: "red" }] }, /unknown key "colour"/],
    [{ modelProfiles: [{ name: "bad name", match: "*" }] }, /name must be/],
    [{ modelProfiles: [{ name: "x" }] }, /"x" needs match/],
    [
      {
        modelProfiles: [
          { name: "x", match: "a*" },
          { name: "x", match: "b*" },
        ],
      },
      /"x" is listed twice/,
    ],
    [{ modelProfiles: [{ name: "x", match: ["a b"] }] }, /match must be/],
    [{ modelProfiles: [{ name: "x", match: [] }] }, /match must be/],
    [{ modelProfiles: [{ name: "default", match: "gpt-*" }] }, /default must match "\*"/],
    [{ modelProfiles: [{ name: "x", match: "*", prompt: 3 }] }, /prompt must be/],
    [{ modelProfiles: [{ name: "x", match: "*", prompt: "x".repeat(4001) }] }, /prompt must be/],
    [
      { modelProfiles: [{ name: "x", match: "*", sandwich: "yes" }] },
      /sandwich must be true or false/,
    ],
    [
      { modelProfiles: [{ name: "x", match: "*", budgetWarnings: 1 }] },
      /budgetWarnings must be true or false/,
    ],
    [
      { modelProfiles: [{ name: "x", match: "*", levels: { plan: "huge" } }] },
      /levels\.plan must be one of/,
    ],
    [
      { modelProfiles: [{ name: "x", match: "*", levels: { review: "high" } }] },
      /unknown key "review"/,
    ],
    [
      { modelProfiles: [{ name: "x", match: "*", tools: { allow: "read_file" } }] },
      /tools\.allow must be/,
    ],
    [{ modelProfiles: [{ name: "x", match: "*", tools: { block: [] } }] }, /unknown key "block"/],
    [
      { modelProfiles: [{ name: "x", match: "*", tools: { allow: [] } }] },
      /tools\.allow must name at least one tool/,
    ],
  ];
  for (const [change, message] of bad)
    assert.throws(
      () => harnessModelProfile({ ...defaultHarnessPolicy(), ...change }, "m"),
      message,
      JSON.stringify(change),
    );
  assert.equal(harnessPolicyEffort({}), null);
  assert.equal(harnessPolicyEffort({ effort: "xhigh" }), "xhigh");
  for (const effort of ["extreme", "", 3, null])
    assert.throws(() => harnessPolicyEffort({ effort }), /Invalid harness policy effort/);
  // The project's controls refuse to load a bad profile or effort.
  const base = mkdtempSync(join(tmpdir(), "forge-harness-profiles-config-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  mkdirSync(root);
  initHarness(root);
  const policy = loadHarnessConfig(root).policy;
  writeFileSync(
    join(root, "harness", "policy.yaml"),
    JSON.stringify({ ...policy, modelProfiles: [{ name: "x", match: "*", sandwich: 1 }] }),
  );
  assert.throws(
    () => loadHarnessConfig(root, { trusted: false }),
    /Invalid harness policy modelProfiles: profile "x": sandwich must be true or false/,
  );
  writeFileSync(
    join(root, "harness", "policy.yaml"),
    JSON.stringify({
      ...policy,
      effort: "high",
      modelProfiles: [{ name: "claude", sandwich: false }],
    }),
  );
  assert.equal(loadHarnessConfig(root, { trusted: false }).policy.effort, "high");
  writeFileSync(
    join(root, "harness", "policy.yaml"),
    JSON.stringify({ ...policy, effort: "huge" }),
  );
  assert.throws(() => loadHarnessConfig(root, { trusted: false }), /Invalid harness policy effort/);
});

test("the active profile is in the trace and the summary; its prompt and tool list shape the run", async (t) => {
  const o = fixture(t);
  o.policy.modelProfiles = [
    {
      name: "narrow",
      match: ["narrow-*"],
      prompt: "Profile addendum: read before you write.",
      tools: { deny: ["write_file"] },
    },
  ];
  const offered = [];
  let systemPrompt = "";
  const script = [
    batch(call("write_file", { path: "x.txt", content: "x" })),
    batch(call("read_file", { path: "f1.txt" })),
    final(),
  ];
  const r = await runHarness({
    ...o,
    modelId: "narrow-7",
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      offered.push(x.tools.map((tool) => tool.name));
      systemPrompt ||= x.messages.find((m) => m.role === "system")?.content ?? "";
      return script.shift();
    },
  });
  assert.equal(r.status, "done", r.reason);
  const profile = harnessModelProfile(o.policy, "narrow-7");
  assert.deepEqual(r.modelProfile, { name: "narrow", digest: profile.digest, model: "narrow-7" });
  const planned = r.events.find((e) => e.type === "run.planned");
  assert.deepEqual(planned.data.modelProfile, r.modelProfile);
  assert.ok(systemPrompt.includes("Profile addendum: read before you write."));
  assert.ok(
    offered.every((names) => !names.includes("write_file")),
    "deny hides the tool",
  );
  // A call to a tool the profile hides is an unknown tool to the gate.
  assert.deepEqual(
    r.events.filter((e) => e.type === "gate.denied").map((e) => [e.data.tool, e.data.reason]),
    [["write_file", "Unknown tool"]],
  );
  // allow narrows to the named tools; it can never add one the policy hides.
  const o2 = fixture(t);
  o2.policy.modelProfiles = [
    { name: "only-read", match: "only-*", tools: { allow: ["read_file", "deploy"] } },
  ];
  const r2 = await runHarness({
    ...o2,
    modelId: "only-1",
    model: async (x) => {
      if (x.step !== "code") return continueVerdict();
      assert.deepEqual(
        x.tools.map((tool) => tool.name),
        ["read_file"],
      );
      return final();
    },
  });
  assert.equal(r2.status, "done", r2.reason);
  // Retention keeps the profile's name and digest.
  pruneHarnessRuns(o.root, { now: Date.now() + 31 * 86400000 });
  const kept = replayHarnessRun(o.root, r.id).events.find((e) => e.type === "run.planned");
  assert.deepEqual(kept.data, { modelProfile: r.modelProfile });
});

test("a model-id pattern matches in linear time, however many stars it has", () => {
  // A regex built from the pattern backtracks exponentially on a long id that does not match
  // (`a*a*…*b` against `aaa…`), which would hang every run's start. Run it in a child process
  // with a time limit, so a regression fails instead of hanging the suite.
  // A file:// URL, not a path: on Windows an absolute path such as D:\… is not a URL
  // import() accepts.
  const config = new URL("../src/harness_profiles.js", import.meta.url).href;
  const script = `
    const { harnessModelProfile } = await import(${JSON.stringify(config)});
    const policy = { modelProfiles: [{ name: "stars", match: ["${"a*".repeat(30)}b"] }] };
    process.stdout.write(harnessModelProfile(policy, "${"a".repeat(150)}").name);`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(run.error, undefined, "matching must finish well inside 5 s");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "default", "the id does not end in b, so the default profile applies");
});

test("model-id patterns: * matches any run of characters, case is ignored, the whole id must match", () => {
  const policy = (match) => ({ modelProfiles: [{ name: "mine", match: [match] }] });
  const pick = (match, id) => harnessModelProfile(policy(match), id).name === "mine";
  assert.equal(pick("claude-*", "claude-opus-5-5"), true);
  assert.equal(pick("CLAUDE-*", "claude-opus-5-5"), true, "case is ignored");
  assert.equal(pick("*-5-5", "claude-opus-5-5"), true);
  assert.equal(pick("claude-*-5-5", "claude-opus-5-5"), true);
  assert.equal(pick("claude-*-5-5", "claude-opus-5-5-fast"), false, "the whole id must match");
  assert.equal(pick("gpt-5*", "xgpt-5"), false, "no match in the middle");
  assert.equal(pick("gpt-5", "gpt-5"), true);
  assert.equal(pick("gpt-5", "gpt-5.1"), false);
  assert.equal(pick("gpt-5.1", "gpt-5x1"), false, "a dot is a dot, not any character");
  assert.equal(pick("a**b", "ab"), true, "a run of stars is one star");
  assert.equal(pick("*", "anything/at-all"), true);
  assert.equal(pick("a*a*a*b", "aaaab"), true);
  assert.equal(pick("a*a*a*b", "aaaa"), false);
});
