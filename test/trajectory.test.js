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
  MAX_COMPILE_STEPS,
  MAX_EXPECTED_STEPS,
  MAX_MATCH_INPUT,
  MAX_NFA_STATES,
  MAX_PATTERN_LENGTH,
  MAX_REPEAT,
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

/** Does pattern `p` match value `v`, through the public API. */
const ours = (p, v) =>
  checkTrajectory({ mode: "exact", steps: [s("t", { args: { v: { match: p } } })] }, [
    c("t", { v }),
  ]).pass;

test("regression: patterns that backtrack for minutes in RegExp are refused or finish on a 4096-character hostile value", (t) => {
  // Each of these took over 20 s (the first over 60 s) in V8's backtracking engine on this value.
  const patterns = [
    ".*.*.*.*.*.*x",
    ".*.*x",
    "a*a*x",
    "\\w+\\w+x",
    "(a|a)*x",
    "a{0,1000}a{0,1000}x",
    "^.*.*.*x",
    "(a+)+x",
    "(a*)*x",
  ];
  const hostile = "a".repeat(MAX_MATCH_INPUT);
  const accepted = [];
  const started = performance.now();
  for (const p of patterns) {
    const one = performance.now();
    const v = validateExpected({ mode: "exact", steps: [s("t", { args: { v: { match: p } } })] });
    if (v.ok) {
      assert.equal(ours(p, hostile), false, p);
      accepted.push(p);
    }
    t.diagnostic(
      `${p}: ${v.ok ? "accepted" : "refused"}, ${(performance.now() - one).toFixed(1)} ms`,
    );
  }
  const elapsed = performance.now() - started;
  t.diagnostic(`whole set: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 2000, `the set took ${elapsed.toFixed(0)} ms`);
  // Untimed: the near-worst accepted pattern (2003 states). Its cost is linear by construction (at
  // most MAX_NFA_STATES × input), so a wall-clock limit on it would measure machine load, not
  // complexity; it is checked for correctness only.
  const nearWorst = "a{0,1000}x";
  assert.ok(
    validateExpected({ mode: "exact", steps: [s("t", { args: { v: { match: nearWorst } } })] }).ok,
  );
  assert.equal(ours(nearWorst, hostile), false);
  accepted.push(nearWorst);
  // Each accepted pattern still finds a match at the end of a long value.
  for (const p of accepted) assert.equal(ours(p, `${"a".repeat(MAX_MATCH_INPUT - 1)}x`), true, p);
});

test("regression: nested repeats of an empty match are refused or compiled within bounded compile work", (t) => {
  // Each repeats something that compiles to no state, so a state count never grows; the 3-level
  // pattern took 20 s to compile, and each further level multiplies the work by 1000.
  const patterns = [
    "(((a{0}){1000}){1000}){1000}",
    "((((a{0}){1000}){1000}){1000}){1000}",
    "(((){1000}){1000}){1000}",
  ];
  const started = performance.now();
  for (const p of patterns) {
    const one = performance.now();
    const v = validateExpected({ mode: "exact", steps: [s("t", { args: { v: { match: p } } })] });
    if (v.ok) assert.equal(ours(p, "xyz"), new RegExp(p).test("xyz"), p);
    else assert.match(v.errors[0], /^steps\[0\]\.args\.v\.match: /, p);
    t.diagnostic(
      `${p}: ${v.ok ? "accepted" : "refused"}, ${(performance.now() - one).toFixed(1)} ms`,
    );
  }
  const elapsed = performance.now() - started;
  t.diagnostic(`whole set: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 1000, `the set took ${elapsed.toFixed(0)} ms`);
});

/** The first error validateExpected gives for pattern `p`, or undefined when it is accepted. */
const problem = (p) =>
  validateExpected({ mode: "exact", steps: [s("t", { args: { p: { match: p } } })] }).errors[0];

test("patterns: unsupported constructs and syntax errors are refused by name, with the field path", () => {
  const cases = [
    ["(a)\\1", /unsupported backreference "\\1" at position 3/],
    ["\\k<n>", /unsupported named backreference "\\k"/],
    ["(?=a)b", /unsupported lookahead "\(\?="/],
    ["(?!a)b", /unsupported lookahead "\(\?!"/],
    ["(?<=a)b", /unsupported lookbehind "\(\?<="/],
    ["(?<!a)b", /unsupported lookbehind "\(\?<!"/],
    ["(?<n>a)", /unsupported named group "\(\?<"/],
    ["(?i:a)", /unsupported inline flags or group modifier "\(\?i"/],
    ["\\bfoo", /unsupported word boundary "\\b"/],
    ["a\\B", /unsupported word boundary "\\B"/],
    ["[\\b]", /unsupported escape "\\b" in a class/],
    ["\\p{L}", /unsupported Unicode property escape "\\p"/],
    ["\\cJ", /unsupported control escape "\\c"/],
    ["\\0", /unsupported escape "\\0"/],
    ["\\q", /unsupported escape "\\q"/],
    ["\\x4", /"\\x" without 2 hex digits/],
    ["\\u{41}", /"\\u" without 4 hex digits/],
    ["a{2", /an unescaped "\{" \(write \\\{\)/],
    ["*a", /nothing to repeat at position 0/],
    ["a**", /nothing to repeat at position 2/],
    ["^*", /nothing to repeat/],
    ["{2}", /nothing to repeat/],
    ["a{3,2}", /numbers out of order in \{3,2\}/],
    [`a{${MAX_REPEAT + 1}}`, new RegExp(`counted repeat \\{${MAX_REPEAT + 1}\\} above the limit`)],
    ["(a{1000}){5}", new RegExp(`too large: it needs more than ${MAX_NFA_STATES} matcher states`)],
    // No state at all, but a million turns of the inner repeat: the compile budget stops it.
    [
      "((a{0}){1000}){1000}",
      new RegExp(`needs too much work to compile \\(more than ${MAX_COMPILE_STEPS} steps\\)`),
    ],
    ["((){1000}){1000}", /needs too much work to compile/],
    ["[z-a]", /a class range out of order/],
    ["[\\w-z]", /a class range with \\d, \\w or \\s at an end/],
    ["(ab", /an unterminated group at position 0/],
    ["ab)", /an unmatched "\)" at position 2/],
    ["[ab", /an unterminated character class/],
    ["ab\\", /a trailing backslash/],
    [
      "x".repeat(MAX_PATTERN_LENGTH + 1),
      new RegExp(`longer than ${MAX_PATTERN_LENGTH} characters`),
    ],
  ];
  for (const [p, re] of cases) {
    const error = problem(p);
    assert.match(error ?? "", /^steps\[0\]\.args\.p\.match: /, p);
    assert.match(error, re, p);
  }
});

test("patterns: shapes that backtrack in RegExp are accepted and answer in linear time", () => {
  for (const p of [
    "^src/.*\\.js$",
    "(a+)+",
    "(a|aa)*",
    "(\\w+\\s?)*",
    "((ab)+c)*",
    "[(+)]+",
    "\\(a+\\)+",
    "(?:foo|bar)",
    "a{2,3}?",
    "a]b}",
    "",
    "()*",
    "(a{0}){1000}",
    "(){1000}",
  ])
    assert.equal(problem(p), undefined, p);
  // A single level of repeated empty match compiles, and answers as RegExp does.
  for (const p of ["(a{0}){1000}", "(){1000}", "^(a{0}){1000}$"])
    for (const v of ["", "xyz"]) assert.equal(ours(p, v), new RegExp(p).test(v), `${p} on ${v}`);
  // Run by RegExp, ^(\w+\s?)*$ on this value backtracks for minutes.
  const hostile = `${"word ".repeat(800)}!`;
  const started = performance.now();
  assert.equal(ours("^(\\w+\\s?)*$", hostile), false);
  assert.equal(ours("^(\\w+\\s?)*$", hostile.slice(0, -1)), true);
  assert.ok(performance.now() - started < 2000);
});

test("patterns: a value over the input cap never matches", () => {
  assert.equal(ours("a", "a".repeat(MAX_MATCH_INPUT)), true);
  assert.equal(ours("a", "a".repeat(MAX_MATCH_INPUT + 1)), false);
  // A non-string value is matched through its JSON text, under the same cap.
  assert.equal(ours("^\\[1,", [1, 2]), true);
});

// The matcher must give RegExp's answer wherever it accepts a pattern.
const DIFFERENTIAL_PATTERNS = [
  "^src/.*\\.js$",
  "\\.test\\.js$",
  "^npm (run )?test$",
  "^(npm|pnpm|yarn) (test|run test)( --.*)?$",
  "^https?://[a-z0-9.-]+(:\\d+)?(/.*)?$",
  "[^/]+\\.md$",
  "^/tmp/[\\w.-]+$",
  "^[A-Z][a-z]*$",
  "^\\d{3}-\\d{4}$",
  "a{2,3}",
  "^a{2,}$",
  "^(ab)+$",
  "^(ab)*c?$",
  "colou?r",
  "^\\s*$",
  "\\S+@\\S+",
  "^\\W",
  "[\\d\\s]+",
  "[^\\w\\s]",
  "^[a-]+$",
  "^[-a-c]+$",
  "^.+$",
  "a.c",
  "^$",
  "",
  "x|y|z",
  "^(?:git|gh) ",
  "\\(\\d+\\)",
  "[\\]\\[]",
  "^\\x41\\u0042$",
  "^\\t\\n$",
  "a]b}",
  "^[^]$",
  "[]",
  "(a|ab)(c|bcd)(d*)",
  // A nested repeat under alternation, unambiguous (each turn starts with "a"), because this list
  // also runs on JavaScript's backtracking RegExp: "^(a+|b)*$" would be exponential there.
  "^(ab+|c)*$",
  "rm -rf /",
  "^\\.\\./",
  "^[\\u00e0-\\u00ff]+$",
  "^(?:a|b)+?c??$",
  "[.]",
  "^\\D\\W\\S$",
];
const DIFFERENTIAL_INPUTS = [
  "src/app.js",
  "src/a/b.test.js",
  "lib/app.js",
  "npm test",
  "npm run test",
  "pnpm run test --watch",
  "yarn test",
  "https://example.com:8080/x",
  "http://a.b",
  "ftp://x",
  "README.md",
  "docs/guide.md",
  "/tmp/out_1.log",
  "Hello",
  "hello",
  "555-1234",
  "aa",
  "aaa",
  "a",
  "abab",
  "ababc",
  "color",
  "colour",
  "  ",
  "",
  "\n",
  "a\nb",
  "me@example.com",
  "!x",
  "12 34",
  "a-b",
  "abc",
  "abcd",
  "x",
  "git status",
  "gh pr list",
  "(42)",
  "[",
  "]",
  "AB",
  "\t\n",
  "a]b}",
  "rm -rf /",
  "../up",
  "àé",
  "\u{1F600}",
  "aabbc",
  "x!_ ",
  ".",
];

test("patterns: the matcher agrees with RegExp.test on ordinary patterns and inputs", () => {
  let compared = 0;
  for (const p of DIFFERENTIAL_PATTERNS) {
    assert.equal(problem(p), undefined, `accepted: ${p}`);
    const re = new RegExp(p);
    for (const v of DIFFERENTIAL_INPUTS) {
      assert.equal(ours(p, v), re.test(v), `${JSON.stringify(p)} on ${JSON.stringify(v)}`);
      compared++;
    }
  }
  assert.equal(compared, DIFFERENTIAL_PATTERNS.length * DIFFERENTIAL_INPUTS.length);
});

test("patterns: . \\d \\D \\w \\W \\s \\S and a class agree with RegExp on every UTF-16 code unit", () => {
  // any-order with allowExtra false lists in `unexpected` exactly the calls the step's pattern
  // does not match, so one check compares up to MAX_ACTUAL_CALLS values at a time.
  const units = Array.from({ length: 0x10000 }, (_, k) => String.fromCharCode(k));
  for (const p of ["^.$", "^\\d$", "^\\D$", "^\\w$", "^\\W$", "^\\s$", "^\\S$", "^[^\\sa-f]$"]) {
    const re = new RegExp(p);
    for (let from = 0; from < units.length; from += MAX_ACTUAL_CALLS) {
      const chunk = units.slice(from, from + MAX_ACTUAL_CALLS);
      const r = checkTrajectory(
        {
          mode: "any-order",
          steps: [s("t", { args: { v: { match: p } } })],
          allowExtra: false,
        },
        chunk.map((v) => c("t", { v })),
      );
      const misses = chunk.flatMap((v, k) => (re.test(v) ? [] : [k]));
      assert.deepEqual(r.unexpected, misses, `${p} from U+${from.toString(16)}`);
    }
  }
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
      /^steps\[0\]\.args\["my key"\]\.match: an unterminated group at position 0/,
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
