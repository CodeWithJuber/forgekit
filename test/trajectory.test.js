import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import { createHarnessTools } from "../src/harness_tools.js";
import {
  appendHarnessEvent,
  openHarnessRun,
  pruneHarnessRuns,
  readHarnessRun,
} from "../src/harness_trace.js";
import {
  checkTrajectory,
  MAX_ACTUAL_CALLS,
  MAX_EXPECTED_STEPS,
  MAX_MATCH_INPUT,
  MAX_PATTERN_LENGTH,
  toolCallsFromRun,
  validateExpected,
} from "../src/trajectory.js";

const c = (tool, args) => (args === undefined ? { tool } : { tool, args });
const s = (tool, extra = {}) => ({ tool, ...extra });
const only = (r) => ({
  pass: r.pass,
  missing: r.missing,
  outOfOrder: r.outOfOrder,
  unexpected: r.unexpected,
});

// ── exact ───────────────────────────────────────────────────────────────────

test("exact: the same tools in the same order and count pass; an extra, a repeat, a gap or a swap fail", () => {
  const expected = { mode: "exact", steps: [s("read_file"), s("write_file")] };
  const ok = checkTrajectory(expected, [c("read_file"), c("write_file")]);
  assert.deepEqual(ok, {
    pass: true,
    mode: "exact",
    matched: [
      { expectedIndex: 0, actualIndex: 0 },
      { expectedIndex: 1, actualIndex: 1 },
    ],
    missing: [],
    unexpected: [],
    outOfOrder: [],
    score: 1,
  });
  assert.deepEqual(
    only(checkTrajectory(expected, [c("read_file"), c("write_file"), c("list_files")])),
    { pass: false, missing: [], outOfOrder: [], unexpected: [2] },
  );
  // A repeat of an expected call is extra in exact: it limits the count.
  assert.deepEqual(
    only(checkTrajectory(expected, [c("read_file"), c("write_file"), c("write_file")])),
    { pass: false, missing: [], outOfOrder: [], unexpected: [2] },
  );
  const gap = checkTrajectory(expected, [c("read_file")]);
  assert.deepEqual(only(gap), { pass: false, missing: [1], outOfOrder: [], unexpected: [] });
  assert.equal(gap.score, 0.5);
  // A swap: write_file was called, but before read_file. It is out of order, reported once.
  const swap = checkTrajectory(expected, [c("write_file"), c("read_file")]);
  assert.deepEqual(only(swap), { pass: false, missing: [], outOfOrder: [1], unexpected: [] });
  assert.deepEqual(swap.matched, [{ expectedIndex: 0, actualIndex: 1 }]);
});

test("exact: an optional step may be absent, but a call it does not explain is still extra", () => {
  const expected = { mode: "exact", steps: [s("a"), s("b", { optional: true }), s("c")] };
  assert.equal(checkTrajectory(expected, [c("a"), c("c")]).pass, true);
  const all = checkTrajectory(expected, [c("a"), c("b"), c("c")]);
  assert.equal(all.pass, true);
  assert.equal(all.matched.length, 3);
  // b after c cannot sit in its place: exact reports it as extra.
  assert.deepEqual(only(checkTrajectory(expected, [c("a"), c("c"), c("b")])), {
    pass: false,
    missing: [],
    outOfOrder: [],
    unexpected: [2],
  });
});

test("exact: the alignment is optimal, not greedy ([A optional, A] against [A] passes)", () => {
  const r = checkTrajectory({ mode: "exact", steps: [s("a", { optional: true }), s("a")] }, [
    c("a"),
  ]);
  assert.equal(r.pass, true);
  assert.deepEqual(r.matched, [{ expectedIndex: 1, actualIndex: 0 }]);
  assert.equal(r.score, 1);
});

// ── in-order ────────────────────────────────────────────────────────────────

test("in-order: the steps as a subsequence pass with extras around them unless allowExtra is false", () => {
  const steps = [s("read_file"), s("run_tests")];
  const calls = [c("list_files"), c("read_file"), c("edit"), c("run_tests"), c("list_files")];
  const loose = checkTrajectory({ mode: "in-order", steps }, calls);
  assert.equal(loose.pass, true);
  assert.deepEqual(loose.matched, [
    { expectedIndex: 0, actualIndex: 1 },
    { expectedIndex: 1, actualIndex: 3 },
  ]);
  assert.deepEqual(loose.unexpected, [0, 2, 4], "extras are reported even when allowed");
  assert.equal(checkTrajectory({ mode: "in-order", steps, allowExtra: true }, calls).pass, true);
  assert.deepEqual(only(checkTrajectory({ mode: "in-order", steps, allowExtra: false }, calls)), {
    pass: false,
    missing: [],
    outOfOrder: [],
    unexpected: [0, 2, 4],
  });
  // A repeat of an expected call is not an extra: only exact limits the count.
  const repeat = checkTrajectory({ mode: "in-order", steps, allowExtra: false }, [
    c("read_file"),
    c("read_file"),
    c("run_tests"),
  ]);
  assert.deepEqual(only(repeat), { pass: true, missing: [], outOfOrder: [], unexpected: [] });
});

test("in-order: a step called before its predecessor is out of order; one never called is missing", () => {
  const steps = [s("read_file"), s("run_tests")];
  const swapped = checkTrajectory({ mode: "in-order", steps }, [c("run_tests"), c("read_file")]);
  assert.deepEqual(only(swapped), { pass: false, missing: [], outOfOrder: [1], unexpected: [] });
  assert.equal(swapped.score, 0.5);
  const gap = checkTrajectory({ mode: "in-order", steps }, [c("read_file"), c("edit")]);
  assert.deepEqual(only(gap), { pass: false, missing: [1], outOfOrder: [], unexpected: [1] });
  // The score counts matched required steps only; optional ones never count.
  const scored = checkTrajectory(
    {
      mode: "in-order",
      steps: [s("a"), s("b"), s("c"), s("d", { optional: true })],
    },
    [c("a"), c("c"), c("d")],
  );
  assert.deepEqual(scored.missing, [1]);
  assert.equal(scored.score, 2 / 3);
  assert.equal(scored.matched.length, 3);
});

// ── any-order ───────────────────────────────────────────────────────────────

test("any-order: order is ignored, each step needs its own call, and the matching is maximum", () => {
  const steps = [s("read_file"), s("run_tests")];
  const r = checkTrajectory({ mode: "any-order", steps }, [c("run_tests"), c("read_file")]);
  assert.equal(r.pass, true);
  assert.deepEqual(r.matched, [
    { expectedIndex: 0, actualIndex: 1 },
    { expectedIndex: 1, actualIndex: 0 },
  ]);
  assert.deepEqual(r.outOfOrder, []);
  // Listed twice, called once: the second step is missing.
  assert.deepEqual(
    only(
      checkTrajectory({ mode: "any-order", steps: [s("read_file"), s("read_file")] }, [
        c("read_file"),
      ]),
    ),
    { pass: false, missing: [1], outOfOrder: [], unexpected: [] },
  );
  // A general step before a specific one: greedy would give the general step the only call the
  // specific one can use.
  const general = checkTrajectory(
    {
      mode: "any-order",
      steps: [s("edit"), s("edit", { args: { path: "a.js" } })],
    },
    [c("edit", { path: "a.js" }), c("edit", { path: "b.js" })],
  );
  assert.equal(general.pass, true);
  assert.deepEqual(general.matched, [
    { expectedIndex: 0, actualIndex: 1 },
    { expectedIndex: 1, actualIndex: 0 },
  ]);
});

test("any-order: allowExtra false fails on a call no step explains, never on a repeat", () => {
  const steps = [s("read_file"), s("run_tests", { optional: true })];
  const calls = [c("run_tests"), c("read_file"), c("read_file"), c("deploy")];
  assert.equal(checkTrajectory({ mode: "any-order", steps }, calls).pass, true);
  assert.deepEqual(only(checkTrajectory({ mode: "any-order", steps, allowExtra: false }, calls)), {
    pass: false,
    missing: [],
    outOfOrder: [],
    unexpected: [3],
  });
});

// ── arguments ───────────────────────────────────────────────────────────────

test("arguments: named keys by deep equality or pattern; unnamed keys ignored; missing keys and null args never match", () => {
  const one = (step, call) =>
    checkTrajectory({ mode: "exact", steps: [step] }, [call]).matched.length === 1;
  const read = (args) => s("read_file", { args });
  assert.ok(one(read({ path: "a.txt" }), c("read_file", { path: "a.txt", offset: 3 })));
  assert.ok(!one(read({ path: "a.txt" }), c("read_file", { path: "b.txt" })));
  assert.ok(!one(read({ offset: 0 }), c("read_file", { path: "a.txt" })), "a missing key");
  assert.ok(!one(read({ n: 1 }), c("read_file", { n: "1" })), "deep equality is strict");
  assert.ok(one(read({ opts: { deep: [1, 2] } }), c("read_file", { opts: { deep: [1, 2] } })));
  assert.ok(!one(read({ opts: { deep: [1] } }), c("read_file", { opts: { deep: [1], x: 1 } })));
  assert.ok(one(read({ path: { match: "^src/.*\\.js$" } }), c("read_file", { path: "src/a.js" })));
  assert.ok(!one(read({ path: { match: "^src/.*\\.js$" } }), c("read_file", { path: "lib/a.js" })));
  // A non-string value is tested through its JSON text.
  assert.ok(one(read({ n: { match: "^4\\d$" } }), c("read_file", { n: 42 })));
  assert.ok(
    one(read({ paths: { match: '"src/a\\.js"' } }), c("read_file", { paths: ["src/a.js"] })),
  );
  // A step that names args needs an arguments object; a step without args takes any call.
  assert.ok(!one(read({}), c("read_file", null)));
  assert.ok(!one(read({}), c("read_file")));
  assert.ok(one(s("read_file"), c("read_file", null)));
  assert.ok(!one(s("read_file"), c("write_file", { path: "a.txt" })), "the tool name must match");
});

// ── pattern safety ──────────────────────────────────────────────────────────

test("patterns: exponential shapes, backreferences, long and invalid patterns are refused; plain ones pass", () => {
  const problem = (pattern) =>
    validateExpected({ mode: "exact", steps: [s("t", { args: { p: { match: pattern } } })] })
      .errors[0];
  for (const bad of ["(a+)+", "(a|aa)*", "(\\w+\\s?)*", "(?:x*y)+", "((ab)+c)*", "(a+){2}"])
    assert.match(problem(bad), /^steps\[0\]\.args\.p\.match: refused, .*repeats a group/, bad);
  for (const bad of ["(a)\\1", "(?<n>a)\\k<n>"]) assert.match(problem(bad), /backreference/, bad);
  assert.match(
    problem("x".repeat(MAX_PATTERN_LENGTH + 1)),
    new RegExp(`longer than ${MAX_PATTERN_LENGTH} characters`),
  );
  assert.match(problem("("), /^steps\[0\]\.args\.p\.match: not a valid regular expression/);
  for (const good of [
    "^src/.*\\.js$",
    "(ab)+",
    "(a+)?",
    "[(+)]+",
    "\\(a+\\)+",
    "(?:foo|bar)",
    "a{2,3}",
    "(?<=x)y",
    "x{",
    "(a){1}",
  ])
    assert.equal(problem(good), undefined, good);
});

test("patterns: a refused pattern never runs, a hostile value stays bounded, and an overlong value never matches", {
  timeout: 20000,
}, () => {
  // Run unguarded, ^(a+)+$ on this value backtracks for hours; the check refuses it first.
  const hostile = `${"a".repeat(40)}!`;
  let started = performance.now();
  assert.throws(
    () =>
      checkTrajectory({ mode: "exact", steps: [s("t", { args: { p: { match: "^(a+)+$" } } })] }, [
        c("t", { p: hostile }),
      ]),
    { name: "TypeError", message: /steps\[0\]\.args\.p\.match: refused/ },
  );
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  const long = `src/${"a".repeat(MAX_MATCH_INPUT - 5)}!`;
  const r = checkTrajectory(
    {
      mode: "any-order",
      steps: [
        s("t", { args: { p: { match: "^src/.*\\.js$" } } }),
        s("t", { args: { p: { match: "(ab)+c" } } }),
      ],
    },
    [c("t", { p: long }), c("t", { p: "ab".repeat(MAX_MATCH_INPUT / 2) })],
  );
  assert.ok(performance.now() - started < 2000, "an accepted pattern on 4096 characters");
  assert.deepEqual(r.missing, [0, 1]);
  const at = (n) =>
    checkTrajectory({ mode: "exact", steps: [s("t", { args: { p: { match: "a" } } })] }, [
      c("t", { p: "a".repeat(n) }),
    ]).pass;
  assert.equal(at(MAX_MATCH_INPUT), true);
  assert.equal(at(MAX_MATCH_INPUT + 1), false, "a value over the cap never matches a pattern");
});

// ── empty, malformed, shape ─────────────────────────────────────────────────

test("empty trajectories: nothing expected and nothing called passes; extras and gaps follow the mode", () => {
  for (const mode of ["exact", "in-order", "any-order"])
    assert.deepEqual(checkTrajectory({ mode, steps: [] }, []), {
      pass: true,
      mode,
      matched: [],
      missing: [],
      unexpected: [],
      outOfOrder: [],
      score: 1,
    });
  assert.equal(checkTrajectory({ mode: "exact", steps: [] }, [c("a")]).pass, false);
  assert.equal(checkTrajectory({ mode: "in-order", steps: [] }, [c("a")]).pass, true);
  assert.equal(checkTrajectory({ mode: "any-order", steps: [] }, [c("a")]).pass, true);
  assert.deepEqual(
    checkTrajectory({ mode: "in-order", steps: [], allowExtra: false }, [c("a")]).unexpected,
    [0],
  );
  for (const mode of ["exact", "in-order", "any-order"]) {
    const r = checkTrajectory({ mode, steps: [s("a")] }, []);
    assert.deepEqual([r.pass, r.missing, r.score], [false, [0], 0], mode);
    // Only optional steps: nothing is required, so the score is 1.
    const o = checkTrajectory({ mode, steps: [s("a", { optional: true })] }, []);
    assert.deepEqual([o.pass, o.score], [true, 1], mode);
  }
});

test("malformed expected files are refused with errors that name the field", () => {
  const cases = [
    [null, /^expected: /],
    [["read_file"], /^expected: /],
    [{ mode: "fuzzy", steps: [] }, /^mode: must be one of "exact", "in-order", "any-order"/],
    [{ mode: "exact" }, /^steps: must be an array/],
    [{ mode: "exact", steps: {} }, /^steps: must be an array/],
    [
      { mode: "exact", steps: Array(MAX_EXPECTED_STEPS + 1).fill(s("a")) },
      new RegExp(`^steps: holds ${MAX_EXPECTED_STEPS + 1} steps`),
    ],
    [{ mode: "exact", steps: ["read_file"] }, /^steps\[0\]: must be an object/],
    [{ mode: "exact", steps: [{}] }, /^steps\[0\]\.tool: must be a nonempty string/],
    [{ mode: "exact", steps: [s(" ")] }, /^steps\[0\]\.tool: /],
    [{ mode: "exact", steps: [s("a"), s("b", { args: [1] })] }, /^steps\[1\]\.args: /],
    [{ mode: "exact", steps: [s("a", { optional: "yes" })] }, /^steps\[0\]\.optional: /],
    [{ mode: "exact", steps: [s("a", { optinal: true })] }, /^steps\[0\]\.optinal: unknown field/],
    [{ mode: "in-order", steps: [], allowExtras: false }, /^allowExtras: unknown field/],
    [{ mode: "in-order", steps: [], allowExtra: "no" }, /^allowExtra: must be true or false/],
    [{ mode: "exact", steps: [], allowExtra: true }, /^allowExtra: mode "exact" never allows/],
    [
      { mode: "exact", steps: [s("a", { args: { path: { match: "x", flags: "i" } } })] },
      /^steps\[0\]\.args\.path: a matcher takes only "match" \(found flags\)/,
    ],
    [
      { mode: "exact", steps: [s("a", { args: { path: { match: 5 } } })] },
      /^steps\[0\]\.args\.path\.match: must be a string/,
    ],
    [
      { mode: "exact", steps: [s("a", { args: { "my key": { match: "(" } } })] },
      /^steps\[0\]\.args\["my key"\]\.match: not a valid regular expression/,
    ],
  ];
  for (const [obj, re] of cases) {
    const v = validateExpected(obj);
    assert.equal(v.ok, false, JSON.stringify(obj)?.slice(0, 80));
    assert.match(v.errors[0], re);
    assert.throws(
      () => checkTrajectory(obj, []),
      (e) => e instanceof TypeError && e.message.includes(v.errors[0]),
    );
  }
  // Every problem is reported, not only the first.
  assert.equal(
    validateExpected({ mode: "x", steps: [s(""), s("b", { optional: 1 })] }).errors.length,
    3,
  );
  assert.deepEqual(validateExpected({ mode: "exact", steps: [], allowExtra: false }), {
    ok: true,
    errors: [],
  });
  assert.deepEqual(
    validateExpected({
      mode: "in-order",
      steps: [s("a", { args: { p: { match: "^x" }, q: { nested: true }, r: null } })],
    }),
    { ok: true, errors: [] },
  );
});

test("bad calls are refused with errors that name the index, and the size limit holds", () => {
  const ok = { mode: "in-order", steps: [] };
  assert.throws(() => checkTrajectory(ok, /** @type {any} */ ("nope")), {
    name: "TypeError",
    message: /^actual: /,
  });
  assert.throws(() => checkTrajectory(ok, /** @type {any} */ ([null])), {
    name: "TypeError",
    message: /^actual\[0\]: /,
  });
  assert.throws(() => checkTrajectory(ok, [c("a"), c("")]), {
    name: "TypeError",
    message: /^actual\[1\]\.tool: /,
  });
  assert.throws(() => checkTrajectory(ok, [c("a"), c("b", /** @type {any} */ ([1]))]), {
    name: "TypeError",
    message: /^actual\[1\]\.args: /,
  });
  assert.throws(() => checkTrajectory(ok, Array(MAX_ACTUAL_CALLS + 1).fill(c("a"))), {
    name: "RangeError",
    message: new RegExp(`${MAX_ACTUAL_CALLS}`),
  });
  // Extra fields on a call (as toolCallsFromRun adds) are ignored.
  assert.equal(
    checkTrajectory({ mode: "exact", steps: [s("a")] }, [
      { tool: "a", args: null, step: 4, failed: true, via: "run_script" },
    ]).pass,
    true,
  );
});

test("the result is deterministic and plain data", () => {
  const expected = {
    mode: "in-order",
    steps: [s("a"), s("b", { args: { p: { match: "x" } } }), s("a", { optional: true })],
  };
  const calls = [c("b", { p: "y" }), c("a"), c("b", { p: "xx" }), c("a"), c("c")];
  const first = checkTrajectory(expected, calls);
  assert.deepEqual(checkTrajectory(expected, calls), first);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
  assert.deepEqual(first.matched, [
    { expectedIndex: 0, actualIndex: 1 },
    { expectedIndex: 1, actualIndex: 2 },
    { expectedIndex: 2, actualIndex: 3 },
  ]);
});

// ── reading a recorded run ──────────────────────────────────────────────────

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "forge-trajectory-"));
  const root = join(dir, "project");
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return root;
}
const batch = (...toolCalls) => ({
  toolCalls: toolCalls.map(([name, args = {}]) => ({ name, args })),
  tokens: 5,
  costUsd: 0,
});
const final = (finalText = "candidate") => ({ finalText, tokens: 5, costUsd: 0 });

test("toolCallsFromRun: a run recorded by the harness loop gives its calls in order, with arguments, without denied calls", async (t) => {
  const root = workspace(t);
  writeFileSync(join(root, "a.txt"), "alpha\n");
  writeFileSync(join(root, "b.txt"), "beta\n");
  const policy = defaultHarnessPolicy();
  // A list_files that fails on one path, so the run holds a failed call too.
  const tools = [
    ...createHarnessTools().filter((x) => x.name !== "list_files"),
    {
      name: "list_files",
      risk: "read",
      description: "test",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
      execute(args) {
        if (args.path === "gone") throw new Error("no such directory");
        return "ok";
      },
    },
  ];
  const replies = [
    batch(["read_file", { path: "a.txt" }], ["list_files", { path: "gone" }], ["shell", {}]),
    batch(["read_file", { path: "b.txt" }]),
    final(),
  ];
  const r = await runHarness({
    root,
    request: { task: "read two files", acceptance: ["both read"], profile: "reviewer" },
    policy,
    tools,
    verify: async () => ({ ok: true, command: "test fixture", output: "fixture passed" }),
    model: async (x) => {
      if (x.step === "checkpoint" || x.step === "review")
        return final('{"verdict":"continue","next":"go on"}');
      const next = replies.shift();
      assert.ok(next, "unexpected model call");
      return next;
    },
  });
  assert.equal(r.status, "done", r.reason);
  assert.ok(r.events.some((e) => e.type === "gate.denied" && e.data.tool === "shell"));
  const tracePath = readHarnessRun(root, r.id).tracePath;
  const before = readFileSync(tracePath);
  const stepsDir = join(tracePath, "..", "steps");
  const stepFiles = readdirSync(stepsDir).sort();

  const calls = toolCallsFromRun(root, r.id);
  assert.deepEqual(calls, [
    { step: 1, tool: "read_file", args: { path: "a.txt" }, failed: false },
    { step: 2, tool: "list_files", args: { path: "gone" }, failed: true },
    { step: 3, tool: "read_file", args: { path: "b.txt" }, failed: false },
  ]);
  // It only reads: the record and the step files are as they were.
  assert.deepEqual(readFileSync(tracePath), before);
  assert.deepEqual(readdirSync(stepsDir).sort(), stepFiles);

  // The calls feed checkTrajectory directly.
  const readTwice = {
    mode: "in-order",
    steps: [
      s("read_file", { args: { path: "a.txt" } }),
      s("read_file", { args: { path: { match: "^b\\." } } }),
    ],
    allowExtra: false,
  };
  assert.deepEqual(only(checkTrajectory(readTwice, calls)), {
    pass: false,
    missing: [],
    outOfOrder: [],
    unexpected: [1],
  });
  assert.equal(checkTrajectory({ ...readTwice, allowExtra: true }, calls).pass, true);
  // The denied shell call is not in the trajectory, so a check that wants it fails.
  assert.deepEqual(checkTrajectory({ mode: "any-order", steps: [s("shell")] }, calls).missing, [0]);

  // Pruning deletes the step files; reading the trajectory then refuses instead of guessing.
  assert.equal(pruneHarnessRuns(root, { now: Date.now() + 40 * 86400000 }).pruned, 1);
  assert.throws(() => toolCallsFromRun(root, r.id), /was pruned at .*step files/);
  assert.throws(
    () => toolCallsFromRun(root, "no-such-run"),
    /No recorded harness run "no-such-run"/,
  );
});

/** A run written in the harness's own trace format: events in record.json, one file per step. */
function recordRun(root, id, events, steps) {
  const record = openHarnessRun(root, id);
  try {
    const state = { version: 1, id, status: "done", events: [] };
    for (const [type, data] of events) appendHarnessEvent(state, "act", type, data);
    record.save(state);
    for (const [n, payload] of steps) record.writeStep(n, payload);
  } finally {
    record.release();
  }
}

test("toolCallsFromRun: advisor steps, denied inner calls, cut arguments and lost step files", (t) => {
  const root = workspace(t);
  const json = (v) => JSON.stringify(v);
  recordRun(
    root,
    "made-by-hand",
    [
      ["tool.executed", { tool: "read_file" }],
      ["advisor.consulted", { trigger: "loop" }],
      ["tool.executed", { tool: "run_script" }],
      ["gate.denied", { tool: "write_file" }],
      ["tool.failed", { tool: "read_file" }],
    ],
    [
      [1, { tool: "read_file", args: json({ path: "a.txt" }), failed: false }],
      // The loop's own consultation: not a call the agent made.
      [2, { tool: "advisor", args: json({ trigger: "loop" }), via: "advisor", trigger: "loop" }],
      // The agent's ask_advisor call: kept, although it logs no tool.executed event.
      [
        3,
        {
          tool: "ask_advisor",
          args: json({ question: "which file?" }),
          via: "advisor",
          trigger: "ask",
          failed: false,
        },
      ],
      [4, { tool: "run_script", args: json({ code: "await tools.read_file()" }), failed: false }],
      [
        5,
        {
          tool: "write_file",
          args: json({ path: "x" }),
          failed: true,
          denied: true,
          via: "run_script",
        },
      ],
      // Arguments over 4000 bytes are stored cut, so they cannot be parsed back.
      [
        6,
        {
          tool: "read_file",
          args: `{"path":"${"x".repeat(1900)}\n[truncated; 5000 bytes]\n${"x".repeat(1900)}"}`,
          failed: true,
          via: "run_script",
        },
      ],
    ],
  );
  const calls = toolCallsFromRun(root, "made-by-hand");
  assert.deepEqual(calls, [
    { step: 1, tool: "read_file", args: { path: "a.txt" }, failed: false },
    {
      step: 3,
      tool: "ask_advisor",
      args: { question: "which file?" },
      failed: false,
      via: "advisor",
    },
    { step: 4, tool: "run_script", args: { code: "await tools.read_file()" }, failed: false },
    {
      step: 6,
      tool: "read_file",
      args: null,
      failed: true,
      via: "run_script",
      argsUnreadable: true,
    },
  ]);
  // An args check on the cut call fails closed; a name-only check still matches it.
  const tail = (step) =>
    checkTrajectory({ mode: "in-order", steps: [s("run_script"), step] }, calls);
  assert.equal(tail(s("read_file", { args: { path: { match: "x" } } })).pass, false);
  assert.equal(tail(s("read_file")).pass, true);

  // Two executions logged, one step file kept: the trajectory is incomplete and refused.
  recordRun(
    root,
    "lost-a-step",
    [
      ["tool.executed", { tool: "read_file" }],
      ["tool.executed", { tool: "read_file" }],
    ],
    [[1, { tool: "read_file", args: json({ path: "a.txt" }), failed: false }]],
  );
  assert.throws(
    () => toolCallsFromRun(root, "lost-a-step"),
    /\(status done\) logged 2 tool executions but has 1 step files/,
  );
});
