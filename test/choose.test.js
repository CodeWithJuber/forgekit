// The decision engine behind `choose`, on small invented catalogs (example.test URLs, no real
// product data). The flips are checked against a brute-force scan that recomputes every score
// from scratch, sharing no code with the closed form in src/choose.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLEAR_SHARE,
  CONCENTRATION,
  choose,
  DEFAULT_WEIGHT,
  resolveDecision,
} from "../src/choose.js";
import { dirichletSample, mulberry32 } from "../src/mathcore/sample.js";
import { rng } from "./_prng.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fact = (value, id) => ({
  value,
  source: `https://example.test/${id}`,
  checked: "2026-11-30",
});

/** Three options: alpha is quick and popular but needs a server; gamma has no SQL. */
const catalog = () => ({
  category: "databases",
  checked: "2026-11-30",
  criteria: {
    sql: { label: "SQL", type: "boolean", higherIsBetter: true, desc: "Speaks SQL" },
    server: {
      label: "Needs a server",
      type: "boolean",
      higherIsBetter: false,
      desc: "Runs as its own process",
    },
    stars: { label: "Popularity", type: "number", higherIsBetter: true, desc: "Stars" },
    latency: { label: "Latency", type: "number", higherIsBetter: false, desc: "p50 ms" },
  },
  options: [
    {
      id: "alpha",
      name: "Alpha DB",
      version: "1.0",
      facts: {
        sql: fact(true, "alpha"),
        server: fact(true, "alpha"),
        stars: fact(100, "alpha"),
        latency: fact(5, "alpha"),
      },
    },
    {
      id: "beta",
      name: "Beta DB",
      version: "2.1",
      facts: {
        sql: fact(true, "beta"),
        server: fact(false, "beta"),
        stars: fact(50, "beta"),
        latency: fact(10, "beta"),
      },
    },
    {
      id: "gamma",
      name: "Gamma KV",
      version: "0.9",
      facts: { sql: fact(false, "gamma"), server: fact(false, "gamma"), stars: fact(10, "gamma") },
    },
  ],
  questions: [
    {
      id: "embedded",
      ask: "Must it run inside your process?",
      answers: { yes: [{ criterion: "server", must: true }], no: [] },
    },
    {
      id: "query",
      ask: "How will you query it?",
      answers: {
        sql: [{ criterion: "sql", must: true, weight: 5 }],
        any: [{ criterion: "sql", weight: 2 }],
      },
    },
    {
      id: "scale",
      ask: "How big will it get?",
      answers: {
        big: [
          { criterion: "latency", weight: 5 },
          { criterion: "stars", weight: 2 },
        ],
        small: [{ criterion: "stars", weight: 3 }],
      },
    },
    {
      id: "team",
      ask: "Does the team want a well-known tool?",
      answers: { yes: [{ criterion: "stars", weight: 4 }, { criterion: "sql" }], no: [] },
    },
  ],
  trial: "Load your largest table into each finalist and time your three slowest queries.",
});

const inline = (id, facts) => ({
  id,
  name: id,
  facts: Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, { value: v }])),
});
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const scoreOf = (r, id) => r.ranking.find((x) => x.option === id)?.score;

// ── resolving ──────────────────────────────────────────────────────────────────

test("choose: answers map to criteria through the catalog's questions", () => {
  const { criteria, options } = resolveDecision(
    { question: "Which database?", answers: { query: "sql", scale: "big" } },
    catalog(),
  );
  assert.deepEqual(
    criteria.map((c) => [c.id, c.type, c.higherIsBetter, c.weight, c.must]),
    [
      ["sql", "boolean", true, 5, true],
      ["latency", "number", false, 5, false],
      ["stars", "number", true, 2, false],
    ],
  );
  assert.equal(criteria[1].label, "Latency");
  assert.deepEqual(
    options.map((o) => o.id),
    ["alpha", "beta", "gamma"],
    "no options listed means every catalog option",
  );
  assert.equal(options[0].facts.stars.source, "https://example.test/alpha");
  assert.equal(options[2].facts.latency, undefined, "a missing fact stays missing");
});

test("choose: answers naming one criterion take the highest weight and either must", () => {
  const { criteria } = resolveDecision(
    { question: "q", answers: { query: "any", scale: "big", team: "yes" } },
    catalog(),
  );
  const by = Object.fromEntries(criteria.map((c) => [c.id, c]));
  assert.equal(by.stars.weight, 4, "max(2, 4)");
  assert.equal(by.sql.weight, 2, "a stated weight beats the default");
  const alone = resolveDecision({ question: "q", answers: { embedded: "yes" } }, catalog());
  assert.equal(alone.criteria[0].weight, DEFAULT_WEIGHT, "no weight anywhere: the default");
  assert.equal(alone.criteria[0].must, true);
});

test("choose: explicit criteria replace the answer entry and keep its place", () => {
  const { criteria } = resolveDecision(
    {
      question: "q",
      answers: { query: "sql", scale: "big" },
      criteria: [
        { id: "sql", weight: 1 },
        { id: "server", weight: 4, must: true },
      ],
    },
    catalog(),
  );
  assert.deepEqual(
    criteria.map((c) => [c.id, c.weight, c.must]),
    [
      ["sql", 1, false],
      ["latency", 5, false],
      ["stars", 2, false],
      ["server", 4, true],
    ],
  );
});

test("choose: unknown ids and bad weights are rejected, naming the id", () => {
  const one = [{ id: "sql", weight: 3 }];
  const cases = [
    [{ options: ["alpha", "nosuchdb"], criteria: one }, /nosuchdb/],
    [{ answers: { nosuchq: "yes" } }, /nosuchq/],
    [{ answers: { constructor: "yes" } }, /constructor/],
    [{ answers: { query: "maybe" } }, /maybe/],
    [{ criteria: [{ id: "nosuchc", weight: 3 }] }, /nosuchc/],
    [{ criteria: [{ id: "toString", weight: 3 }] }, /toString/],
    [{ criteria: one, ratings: { nosuchopt: { sql: 1 } } }, /nosuchopt/],
    [{ criteria: [{ id: "stars", weight: 7 }] }, /stars/],
    [{ criteria: [{ id: "stars", weight: 0 }] }, /stars/],
    [{ criteria: [{ id: "stars" }] }, /stars/],
    [{ criteria: one, options: ["alpha", "alpha"] }, /alpha/],
    [{ criteria: [...one, { id: "sql", weight: 2 }] }, /sql/],
    [{ catalog: "queues", criteria: one }, /queues/],
    [{}, /criteria/],
  ];
  for (const [decision, re] of cases) {
    const d = { question: "q", ...decision };
    assert.throws(() => resolveDecision(d, catalog()), re, JSON.stringify(d));
  }
  assert.throws(
    () => resolveDecision({ question: "q", answers: { query: "sql" } }),
    /catalog/,
    "answers need a catalog",
  );
  assert.throws(
    () => resolveDecision({ question: "q", options: ["alpha"], criteria: one }),
    /alpha/,
    "a catalog id with no catalog",
  );
  assert.throws(
    () =>
      resolveDecision({
        question: "q",
        options: [inline("a", { x: true }), inline("b", { x: 3 })],
        criteria: [{ id: "x", weight: 3 }],
      }),
    /"x"/,
    "an undefined criterion whose values mix types",
  );
  assert.throws(
    () =>
      resolveDecision(
        {
          question: "q",
          options: [{ id: "a", name: "a", facts: { stars: { value: "many" } } }],
          criteria: [{ id: "stars", weight: 3 }],
        },
        catalog(),
      ),
    /stars/,
    "a fact whose value does not match the criterion type",
  );
});

test("choose: inline options without a catalog take each criterion's type from its values", () => {
  const { criteria, options } = resolveDecision({
    question: "q",
    options: [inline("a", { ready: true, cost: 3 }), inline("b", { ready: false, cost: 1 })],
    criteria: [
      { id: "ready", weight: 3 },
      { id: "cost", weight: 2 },
    ],
  });
  assert.deepEqual(
    criteria.map((c) => [c.id, c.type, c.higherIsBetter]),
    [
      ["ready", "boolean", true],
      ["cost", "number", true],
    ],
  );
  assert.equal(options[1].facts.cost.source, null, "an inline fact may have no source");
});

// ── elimination ────────────────────────────────────────────────────────────────

test("choose: a failed must removes the option with the fact and its source", () => {
  const r = choose({ question: "q", answers: { embedded: "yes", query: "any" } }, catalog(), {
    samples: 200,
  });
  // `server` is inverted: the good value is false, so alpha (true) fails.
  assert.deepEqual(r.eliminated, [
    {
      option: "alpha",
      criterion: "server",
      value: true,
      source: "https://example.test/alpha",
      reason: "fails",
    },
  ]);
  assert.deepEqual(r.ranking.map((x) => x.option).sort(), ["beta", "gamma"]);
});

test("choose: a missing fact on a must removes the option as unknown", () => {
  const r = choose(
    { question: "q", criteria: [{ id: "latency", weight: 3, must: true }] },
    catalog(),
    { samples: 200 },
  );
  assert.deepEqual(r.eliminated, [
    { option: "gamma", criterion: "latency", value: null, source: null, reason: "unknown" },
  ]);
  // A number must has no threshold: alpha and beta both stay.
  assert.deepEqual(
    r.ranking.map((x) => x.option),
    ["alpha", "beta"],
  );
});

test("choose: verdict none when every option is removed, single when one is left", () => {
  const musts = [
    { id: "sql", weight: 3, must: true },
    { id: "server", weight: 3, must: true },
  ];
  const none = choose({ question: "q", options: ["alpha", "gamma"], criteria: musts }, catalog());
  assert.equal(none.verdict, "none");
  assert.deepEqual(none.ranking, []);
  assert.deepEqual(none.robustness, { flips: [], winShare: {}, samples: 5000, seed: 1 });
  assert.deepEqual(
    none.eliminated.map((e) => `${e.option}:${e.criterion}:${e.reason}`),
    ["alpha:server:fails", "gamma:sql:fails"],
  );

  const single = choose({ question: "q", criteria: musts }, catalog());
  assert.equal(single.verdict, "single");
  assert.deepEqual(
    single.ranking.map((x) => x.option),
    ["beta"],
  );
  assert.deepEqual(single.robustness.winShare, { beta: 1 });
  assert.deepEqual(single.robustness.flips, []);
  assert.equal(single.trial, catalog().trial);
});

// ── scaling and scores ─────────────────────────────────────────────────────────

test("choose: an inverted boolean scores 1 for false", () => {
  const r = choose({ question: "q", criteria: [{ id: "server", weight: 3 }] }, catalog(), {
    samples: 100,
  });
  assert.deepEqual(
    r.ranking.map((x) => [x.option, x.score]),
    [
      ["beta", 1],
      ["gamma", 1],
      ["alpha", 0],
    ],
    "beta and gamma tie and keep input order",
  );
});

test("choose: an inverted number scores the lowest value highest; a missing fact scores 0", () => {
  const r = choose({ question: "q", criteria: [{ id: "latency", weight: 2 }] }, catalog(), {
    samples: 100,
  });
  assert.equal(scoreOf(r, "alpha"), 1, "5 ms is the lowest");
  assert.equal(scoreOf(r, "beta"), 0);
  assert.equal(scoreOf(r, "gamma"), 0);
  assert.deepEqual(r.ranking.find((x) => x.option === "gamma")?.unknown, ["latency"]);
  assert.deepEqual(r.ranking.find((x) => x.option === "alpha")?.unknown, []);
});

test("choose: numbers are min-max scaled across the options still in play", () => {
  const all = choose({ question: "q", criteria: [{ id: "stars", weight: 1 }] }, catalog(), {
    samples: 100,
  });
  near(scoreOf(all, "alpha"), 1, 1e-15, "alpha");
  near(scoreOf(all, "beta"), 40 / 90, 1e-15, "beta");
  near(scoreOf(all, "gamma"), 0, 1e-15, "gamma");
  // With gamma removed by the sql must, beta's 50 is now the lowest.
  const some = choose(
    {
      question: "q",
      criteria: [
        { id: "sql", weight: 1, must: true },
        { id: "stars", weight: 1 },
      ],
    },
    catalog(),
    { samples: 100 },
  );
  assert.equal(some.ranking.find((x) => x.option === "beta")?.contributions.stars, 0);
  assert.equal(some.ranking.find((x) => x.option === "alpha")?.contributions.stars, 0.5);
});

test("choose: equal numbers, and a single known number, scale to 0.5", () => {
  const equal = choose({
    question: "q",
    options: [inline("a", { cost: 7 }), inline("b", { cost: 7 })],
    criteria: [{ id: "cost", weight: 3 }],
  });
  assert.deepEqual(
    equal.ranking.map((x) => x.score),
    [0.5, 0.5],
  );
  const lone = choose({
    question: "q",
    options: [inline("a", { cost: 7 }), { id: "b", name: "b", facts: { cost: { value: null } } }],
    criteria: [{ id: "cost", weight: 3 }],
  });
  assert.deepEqual(
    lone.ranking.map((x) => [x.option, x.score, x.unknown]),
    [
      ["a", 0.5, []],
      ["b", 0, ["cost"]],
    ],
    "a null value is a missing fact",
  );
});

test("choose: contributions sum to the score, and scores lie in [0, 1]", () => {
  const r = choose(
    { question: "q", answers: { query: "any", scale: "big", team: "yes" } },
    catalog(),
  );
  assert.equal(r.ranking.length, 3);
  for (const x of r.ranking) {
    assert.ok(x.score >= 0 && x.score <= 1, `${x.option}: ${x.score}`);
    near(sum(Object.values(x.contributions)), x.score, 1e-12, x.option);
    assert.deepEqual(Object.keys(x.contributions), ["sql", "latency", "stars"]);
  }
  for (let i = 1; i < r.ranking.length; i++)
    assert.ok(r.ranking[i - 1].score >= r.ranking[i].score, "ranked highest first");
});

// ── flips ──────────────────────────────────────────────────────────────────────

const STEP = 0.001;

/** Scores from raw numbers, recomputed from scratch: min-max per column, then the weighted mean. */
function bruteScorer(values, higher) {
  const x = values.map((row) =>
    row.map((v, k) => {
      const col = values.map((r) => r[k]);
      const lo = Math.min(...col);
      const hi = Math.max(...col);
      if (hi === lo) return 0.5;
      return higher[k] ? (v - lo) / (hi - lo) : (hi - v) / (hi - lo);
    }),
  );
  return (w) => x.map((row) => sum(row.map((v, k) => v * w[k])) / sum(w));
}

/** The smallest grid change of weight k (raise first on a tie) that puts some option above L. */
function bruteFlip(score, weights, k, L) {
  const deltas = [];
  for (const dir of [1, -1]) {
    const room = dir > 0 ? 5 - weights[k] : weights[k] - 1;
    for (let i = 1; i * STEP < room; i++) deltas.push(dir * i * STEP);
    if (room > 0) deltas.push(dir * room);
  }
  deltas.sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);
  for (const d of deltas) {
    const w = weights.slice();
    w[k] += d;
    const s = score(w);
    const top = s.indexOf(Math.max(...s));
    if (s[top] > s[L]) return { d, to: top };
  }
  return null;
}

/** Run the engine on raw numbers and compare each criterion's flip with the brute-force scan. */
function checkFlips(values, higher, weights, label) {
  const ids = values.map((_, i) => `o${i}`);
  const cids = weights.map((_, k) => `c${k}`);
  const r = choose({
    question: label,
    options: ids.map((id, i) =>
      inline(id, Object.fromEntries(cids.map((c, k) => [c, values[i][k]]))),
    ),
    criteria: cids.map((id, k) => ({ id, weight: weights[k] })),
  });
  const score = bruteScorer(values, higher);
  const base = score(weights);
  for (const x of r.ranking) near(x.score, base[ids.indexOf(x.option)], 1e-12, `${label} score`);
  const L = ids.indexOf(r.ranking[0].option);
  const checked = { flips: 0, none: 0 };
  cids.forEach((c, k) => {
    const brute = bruteFlip(score, weights, k, L);
    const got = r.robustness.flips.find((f) => f.criterion === c);
    if (!brute) {
      assert.equal(got, undefined, `${label} ${c}: brute force finds no flip`);
      checked.none++;
      return;
    }
    assert.ok(got, `${label} ${c}: brute force flips at ${brute.d}`);
    assert.equal(got.from, ids[L]);
    assert.equal(got.to, ids[brute.to], `${label} ${c}: overtaking option`);
    const gap = Math.abs(brute.d) - Math.abs(got.weightChange);
    assert.ok(
      gap >= -1e-9 && gap <= STEP + 1e-9,
      `${label} ${c}: ${got.weightChange} vs ${brute.d}`,
    );
    if (got.weightChange !== 0) assert.equal(Math.sign(got.weightChange), Math.sign(brute.d));
    checked.flips++;
  });
  return checked;
}

test("choose: flips on a hand-worked case equal brute force", () => {
  // Scaled: o0 = (1, 0, 5/6), o1 = (0, 1, 1), o2 = (0.5, 0.5, 0); weights 3, 2, 4.
  // S = 6.333, 6, 2.5, so o0 leads by D = 1/3 over o1. Lowering c0 by 1/3 or raising c1 by 1/3
  // lets o1 pass; c2 would need +2 (weight 6) or o2 would need -4.6, both outside 1..5.
  const values = [
    [10, 0, 5],
    [0, 10, 6],
    [5, 5, 0],
  ];
  const got = checkFlips(values, [true, true, true], [3, 2, 4], "hand");
  assert.deepEqual(got, { flips: 2, none: 1 });
  const r = choose({
    question: "hand",
    options: values.map((row, i) => inline(`o${i}`, { c0: row[0], c1: row[1], c2: row[2] })),
    criteria: [
      { id: "c0", weight: 3 },
      { id: "c1", weight: 2 },
      { id: "c2", weight: 4 },
    ],
  });
  assert.deepEqual(
    r.robustness.flips.map((f) => [f.criterion, f.from, f.to]),
    [
      ["c0", "o0", "o1"],
      ["c1", "o0", "o1"],
    ],
  );
  near(r.robustness.flips[0].weightChange, -1 / 3, 1e-12, "c0");
  near(r.robustness.flips[1].weightChange, 1 / 3, 1e-12, "c1");
});

test("choose: flips equal brute force on random small cases", () => {
  const random = rng(2026);
  const total = { flips: 0, none: 0 };
  let made = 0;
  while (made < 25) {
    const values = Array.from({ length: 3 }, () =>
      Array.from({ length: 3 }, () => Math.floor(random() * 10)),
    );
    const weights = Array.from({ length: 3 }, () => 1 + Math.floor(random() * 5));
    const base = bruteScorer(values, [true, true, true])(weights)
      .slice()
      .sort((a, b) => b - a);
    // A near-tie at the top makes "the leader" a tie-break question, tested elsewhere.
    if (base[0] - base[1] < 1e-9) continue;
    const got = checkFlips(values, [true, true, true], weights, `case ${made}`);
    total.flips += got.flips;
    total.none += got.none;
    made++;
  }
  assert.ok(total.flips > 5 && total.none > 5, `both outcomes covered: ${JSON.stringify(total)}`);
});

test("choose: a lower-is-better criterion flips the same way as its mirror image", () => {
  // Negating a column and flipping its direction must give the same scaled values and flips.
  const values = [
    [3, 8],
    [7, 2],
    [5, 5],
  ];
  const opts = (sign) => values.map((row, i) => inline(`o${i}`, { a: row[0], b: sign * row[1] }));
  const cat = (higher) => ({
    category: "t",
    criteria: {
      a: { label: "a", type: "number", higherIsBetter: true, desc: "" },
      b: { label: "b", type: "number", higherIsBetter: higher, desc: "" },
    },
    options: [],
    questions: [],
  });
  const criteria = [
    { id: "a", weight: 2 },
    { id: "b", weight: 4 },
  ];
  const up = choose({ question: "q", options: opts(1), criteria }, cat(true));
  const down = choose({ question: "q", options: opts(-1), criteria }, cat(false));
  assert.deepEqual(down.ranking, up.ranking);
  assert.deepEqual(down.robustness.flips, up.robustness.flips);
});

// ── win share and verdict ──────────────────────────────────────────────────────

const mirror = (wa, wb) => ({
  question: "q",
  options: [inline("a", { x: 1, y: 0 }), inline("b", { x: 0, y: 1 })],
  criteria: [
    { id: "x", weight: wa },
    { id: "y", weight: wb },
  ],
});

test("choose: win share is the Dirichlet(c * w) share of draws each option wins", () => {
  // No option is best on everything: alpha is popular and quick, beta and gamma need no server.
  const decision = {
    question: "q",
    criteria: [
      { id: "server", weight: 3 },
      { id: "stars", weight: 2 },
      { id: "latency", weight: 2 },
    ],
  };
  const r = choose(decision, catalog(), { samples: 3000, seed: 9 });
  assert.ok(r.robustness.winShare.alpha > 0.05 && r.robustness.winShare.beta > 0.05, "a contest");
  near(sum(Object.values(r.robustness.winShare)), 1, 1e-9, "shares sum");
  assert.deepEqual(
    Object.keys(r.robustness.winShare),
    r.ranking.map((x) => x.option),
  );
  // Re-derive the shares from the definition, with the same seed and the same sampler.
  const { criteria, options } = resolveDecision(decision, catalog());
  const scaledOf = (id) => {
    const entry = r.ranking.find((x) => x.option === id);
    const W = sum(criteria.map((c) => c.weight));
    return criteria.map((c) => ((entry?.contributions[c.id] ?? 0) * W) / c.weight);
  };
  const x = options.map((o) => scaledOf(o.id));
  const random = mulberry32(9);
  const wins = options.map(() => 0);
  for (let s = 0; s < 3000; s++) {
    const p = dirichletSample(
      criteria.map((c) => CONCENTRATION * c.weight),
      random,
    );
    const sc = x.map((row) => sum(row.map((v, k) => v * p[k])));
    wins[sc.indexOf(Math.max(...sc))]++;
  }
  options.forEach((o, i) => {
    near(r.robustness.winShare[o.id], wins[i] / 3000, 1e-12, o.id);
  });
});

test("choose: an option best on every criterion wins every draw and the verdict is clear", () => {
  const r = choose({
    question: "q",
    options: [
      inline("a", { x: 1, y: 9 }),
      inline("b", { x: 5, y: 9.5 }),
      inline("c", { x: 2, y: 1 }),
    ],
    criteria: [
      { id: "x", weight: 1 },
      { id: "y", weight: 5 },
    ],
  });
  assert.equal(r.ranking[0].option, "b");
  assert.deepEqual(r.robustness.winShare, { b: 1, a: 0, c: 0 });
  assert.equal(r.verdict, "clear");
  assert.deepEqual(r.robustness.flips, [], "no weight in 1..5 changes a dominant pick");
});

test("choose: mirror-image options split the draws and the verdict is close", () => {
  const r = choose(mirror(3, 3), undefined, { samples: 5000, seed: 4 });
  // 5 standard errors of a share near 0.5 over 5000 draws (hand-set tolerance): 0.035.
  near(r.robustness.winShare.a, 0.5, 0.035, "a");
  assert.equal(r.verdict, "close");
  const twins = choose({
    question: "q",
    options: [inline("a", { x: 1 }), inline("b", { x: 1 })],
    criteria: [{ id: "x", weight: 2 }],
  });
  assert.deepEqual(twins.robustness.winShare, { a: 0.5, b: 0.5 }, "a tie splits each draw");
  assert.equal(twins.verdict, "close");
});

test("choose: the verdict is clear exactly when the leader's share reaches the threshold", () => {
  assert.equal(CLEAR_SHARE, 0.8);
  // With 5 draws a share is k/5; look for seeds that give the leader exactly 0.8 and 0.6.
  const seen = new Map();
  for (let seed = 1; seed <= 400 && seen.size < 2; seed++) {
    const r = choose(mirror(3, 3), undefined, { samples: 5, seed });
    const share = r.robustness.winShare[r.ranking[0].option];
    if ((share === 0.8 || share === 0.6) && !seen.has(share)) seen.set(share, r.verdict);
  }
  assert.equal(seen.get(0.8), "clear", "a share equal to the threshold is clear");
  assert.equal(seen.get(0.6), "close", "a share below it is close");
  for (let t = 1; t <= 5; t += 0.25) {
    const r = choose(mirror(t, 6 - t), undefined, { samples: 400, seed: Math.round(t * 4) });
    const share = r.robustness.winShare[r.ranking[0].option];
    assert.equal(r.verdict, share >= CLEAR_SHARE ? "clear" : "close", `weights ${t}, ${6 - t}`);
  }
});

test("choose: the same seed gives the same answer; another seed another sample", () => {
  const d = { question: "q", answers: { query: "any", scale: "big", team: "yes" } };
  assert.deepEqual(choose(d, catalog(), { seed: 7 }), choose(d, catalog(), { seed: 7 }));
  const a = choose(mirror(3, 3), undefined, { samples: 500, seed: 1 });
  const b = choose(mirror(3, 3), undefined, { samples: 500, seed: 2 });
  assert.notDeepEqual(a.robustness.winShare, b.robustness.winShare);
  assert.deepEqual(
    { samples: a.robustness.samples, seed: a.robustness.seed },
    { samples: 500, seed: 1 },
  );
  assert.throws(() => choose(d, catalog(), { samples: 0 }), /samples/);
  assert.throws(() => choose(d, catalog(), { seed: Number.NaN }), /seed/);
});

test("choose: the trial comes from the catalog, and is null without one", () => {
  const r = choose({ question: "q", criteria: [{ id: "stars", weight: 2 }] }, catalog(), {
    samples: 50,
  });
  assert.equal(r.trial, catalog().trial);
  assert.equal(choose(mirror(3, 3), undefined, { samples: 50 }).trial, null);
});

test("choose: unknownInLeader shows when a clear pick rests on missing facts", () => {
  // a leads on x (weight 5) with no fact for y; b's lone y scales to 0.5 but cannot catch up.
  const r = choose(
    {
      question: "q",
      options: [inline("a", { x: 5 }), inline("b", { x: 1, y: 1 })],
      criteria: [
        { id: "x", weight: 5 },
        { id: "y", weight: 1 },
      ],
    },
    undefined,
    { samples: 500 },
  );
  assert.equal(r.ranking[0].option, "a");
  assert.equal(r.verdict, "clear");
  assert.deepEqual(r.unknownInLeader, ["y"]);
  const full = choose(mirror(3, 3), undefined, { samples: 50 });
  assert.deepEqual(full.unknownInLeader, []);
  const musts = [
    { id: "sql", weight: 3, must: true },
    { id: "server", weight: 3, must: true },
    { id: "latency", weight: 2 },
  ];
  const single = choose({ question: "q", criteria: musts }, catalog());
  assert.equal(single.verdict, "single");
  assert.deepEqual(single.unknownInLeader, []);
  const none = choose({ question: "q", options: ["alpha", "gamma"], criteria: musts }, catalog());
  assert.equal(none.verdict, "none");
  assert.deepEqual(none.unknownInLeader, []);
});

test("choose: option ids that name Object.prototype members are plain ids", () => {
  // JSON.parse makes "__proto__" an own key, as a decision file read from disk would.
  const cat = JSON.parse(
    '{"category":"t","criteria":{' +
      '"constructor":{"label":"c","type":"number","higherIsBetter":true,"desc":""},' +
      '"toString":{"label":"t","type":"number","higherIsBetter":true,"desc":""}},' +
      '"options":[],"questions":[]}',
  );
  for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"])
    for (const ratings of ["", ',"ratings":{"b":{"constructor":1}}']) {
      const d = JSON.parse(
        `{"question":"q","options":[{"id":"${id}","name":"p"},` +
          '{"id":"b","name":"b","facts":{"constructor":{"value":2},"toString":{"value":5}}},' +
          '{"id":"c","name":"c","facts":{"constructor":{"value":4}}}],' +
          `"criteria":[{"id":"constructor","weight":3},{"id":"toString","weight":2}]${ratings}}`,
      );
      const label = `${id}${ratings ? " with ratings" : ""}`;
      const r = choose(d, cat, { samples: 200 });
      const entry = r.ranking.find((x) => x.option === id);
      assert.ok(entry, `${label}: in the ranking`);
      assert.deepEqual(entry.own, [], `${label}: no rating was given for it`);
      assert.deepEqual(entry.unknown, ["constructor", "toString"], `${label}: it has no facts`);
      for (const x of r.ranking) {
        assert.ok(Number.isFinite(x.score), `${label}: ${x.option} score ${x.score}`);
        for (const v of Object.values(x.contributions))
          assert.ok(Number.isFinite(v), `${label}: ${x.option} contribution ${v}`);
      }
      assert.deepEqual(r.ranking.find((x) => x.option === "c")?.unknown, ["toString"]);
      assert.deepEqual(
        r.ranking.find((x) => x.option === "b")?.own,
        ratings ? ["constructor"] : [],
        `${label}: b's own rating is kept`,
      );
      near(sum(Object.values(r.robustness.winShare)), 1, 1e-9, `${label}: shares`);
    }
});

// ── ratings ────────────────────────────────────────────────────────────────────

test("choose: a person's ratings act as facts and are listed as their own", () => {
  const r = choose(
    {
      question: "q",
      criteria: [
        { id: "familiarity", weight: 4 },
        { id: "stars", weight: 2 },
      ],
      ratings: { alpha: { familiarity: 1 }, beta: { familiarity: 3 }, gamma: { stars: 1000 } },
    },
    catalog(),
    { samples: 200 },
  );
  const entry = (id) => r.ranking.find((x) => x.option === id);
  assert.deepEqual(entry("alpha")?.own, ["familiarity"]);
  assert.deepEqual(entry("beta")?.own, ["familiarity"]);
  assert.deepEqual(entry("gamma")?.own, ["stars"], "a rating replaces the catalog fact");
  assert.deepEqual(entry("gamma")?.unknown, ["familiarity"]);
  // familiarity 1..3 scales alpha to 0, beta to 1; gamma's rated 1000 stars is now the top.
  assert.equal(entry("alpha")?.contributions.familiarity, 0);
  near(entry("beta")?.contributions.familiarity ?? -1, 4 / 6, 1e-15, "beta familiarity");
  near(entry("gamma")?.contributions.stars ?? -1, 2 / 6, 1e-15, "gamma stars");
  const { criteria, options } = resolveDecision(
    {
      question: "q",
      criteria: [{ id: "familiarity", weight: 4 }],
      ratings: { alpha: { familiarity: 2 } },
    },
    catalog(),
  );
  assert.deepEqual(criteria[0], {
    id: "familiarity",
    label: "familiarity",
    desc: null,
    type: "number",
    higherIsBetter: true,
    weight: 4,
    must: false,
  });
  assert.equal(options[0].facts.familiarity.own, true);
});

test("choose: a rating with no weight, of the wrong kind, or for a boolean is rejected", () => {
  const base = { question: "q", criteria: [{ id: "stars", weight: 2 }] };
  assert.throws(
    () => resolveDecision({ ...base, ratings: { alpha: { familiarity: 2 } } }, catalog()),
    /familiarity/,
  );
  assert.throws(
    () => resolveDecision({ ...base, ratings: { alpha: { stars: "lots" } } }, catalog()),
    /stars/,
  );
  assert.throws(
    () =>
      resolveDecision(
        { question: "q", criteria: [{ id: "sql", weight: 2 }], ratings: { alpha: { sql: 1 } } },
        catalog(),
      ),
    /sql/,
  );
});

// ── purity ─────────────────────────────────────────────────────────────────────

test("choose: the engine and the sampler import no I/O module and no clock or global random", () => {
  const banned = /^(?:node:)?(?:fs|fs\/promises|net|http|https|http2|child_process|dgram|tls)$/;
  for (const file of ["src/choose.js", "src/mathcore/sample.js"]) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const specs = [
      ...text.matchAll(/^\s*import\s[^;]*?from\s*["']([^"']+)["']/gm),
      ...text.matchAll(/\bimport\(\s*["']([^"']+)["']/g),
    ].map((m) => m[1]);
    for (const s of specs) assert.ok(!banned.test(s), `${file} imports ${s}`);
    assert.ok(
      !/Math\.random\s*\(|Date\.now\s*\(|new Date\s*\(/.test(text),
      `${file} reads a clock or Math.random`,
    );
  }
});
