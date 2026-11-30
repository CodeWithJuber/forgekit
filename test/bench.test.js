// Smoke tests for bench/bench.mjs's PURE helpers only. Importing the module must not
// start a benchmark run (it is main-module guarded), and this file never runs one —
// the full bench is `npm run bench`, on demand, never in CI's test pass.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  coldSketches,
  expectTier,
  fmtMs,
  fmtRate,
  formatTable,
  hookRows,
  makeArtifacts,
  makeSpec,
  median,
  mulberry32,
  p95,
  resolvedEvidenceRepo,
  timeIt,
} from "../bench/bench.mjs";
import { hookChains, isolatedEnv, runHookBench } from "../bench/hooks.mjs";

test("median: odd, even, single, empty", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([7]), 7);
  assert.ok(Number.isNaN(median([])));
  const xs = [3, 1, 2];
  median(xs);
  assert.deepEqual(xs, [3, 1, 2], "input is not mutated");
});

test("p95: nearest-rank — max for small n, 95th value at n=100", () => {
  assert.equal(p95([5, 1, 9]), 9, "n<20 → the max, not a smoothed estimate");
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(p95(hundred), 95);
  assert.ok(Number.isNaN(p95([])));
});

test("fmtMs/fmtRate: precision scales with magnitude", () => {
  assert.equal(fmtMs(0.042), "0.042 ms");
  assert.equal(fmtMs(1.234), "1.23 ms");
  assert.equal(fmtMs(42.1), "42.1 ms");
  assert.equal(fmtMs(1503.4), "1503 ms");
  assert.equal(fmtMs(Number.NaN), "n/a");
  assert.equal(fmtRate(7121.4), "7,121/s");
  assert.equal(fmtRate(Number.POSITIVE_INFINITY), "n/a");
});

test("formatTable: aligned columns, markdown separator variant", () => {
  const t = formatTable(["a", "long-header"], [["x", "1"]], { markdown: true });
  const lines = t.split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith("|---"), "markdown separator row");
  assert.ok(
    lines.every((l) => l.length === lines[0].length),
    "all rows share one width",
  );
  assert.ok(lines[2].includes("| x "), "cells padded to column width");
});

test("timeIt: runs warmup + measured runs, reports median/p95 of samples", () => {
  let calls = 0;
  const r = timeIt(
    () => {
      calls += 1;
    },
    { runs: 4, warmup: 2 },
  );
  assert.equal(calls, 6, "2 warmup + 4 measured");
  assert.equal(r.samples.length, 4);
  assert.equal(r.median, median(r.samples));
  assert.equal(r.p95, p95(r.samples));
});

test("mulberry32/makeSpec: deterministic fixtures — same seed, same spec, every run", () => {
  const a = makeSpec(mulberry32(42), 40);
  const b = makeSpec(mulberry32(42), 40);
  assert.equal(a, b);
  assert.equal(a.split(" ").length, 40);
  assert.notEqual(a, makeSpec(mulberry32(43), 40), "different seed diverges");
  assert.match(a, /^[a-z ]+$/, "prose-only tokens (no idents/paths/numbers/secrets)");
});

// Review 2026-09-26 — F14: a row labeled "exact"/"near" must exercise that tier. The old
// fixture's untyped refs were capped below the serving floor, so every "hit" row timed a miss.
test("bench fixtures: resolved evidence makes exact/near genuinely hit; a stale fixture aborts", () => {
  const repo = resolvedEvidenceRepo();
  try {
    const { claims, specs } = makeArtifacts(20, { ref: `git:${repo.oid}` });
    assert.equal(expectTier(claims, specs[10], "exact").tier, "exact");
    assert.equal(expectTier(claims, `${specs[10]} gently`, "near").tier, "near");
    const stale = makeArtifacts(20, { ref: "bench:artifact:0" });
    assert.throws(
      () => expectTier(stale.claims, stale.specs[10], "exact"),
      /bench fixture invalid: expected a exact lookup, got miss/,
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("bench: coldSketches clears every cache the lookup path memoizes", () => {
  const c = { _sketch: [1], _terms: new Set(), _specSketch: [2], _keySketch: [3] };
  coldSketches([c]);
  assert.deepEqual(Object.keys(c), []);
});

test("bench hooks: every manifest event reports p50, p95 and the node floor", async () => {
  const res = await runHookBench({ runs: 1 });
  assert.deepEqual(Object.keys(res.events).sort(), Object.keys(hookChains()).sort());
  for (const [event, t] of Object.entries(res.events)) {
    assert.ok(t.commands > 0, `${event} has a hook chain`);
    assert.ok(t.p50 > 0 && Number.isFinite(t.p50), `${event} p50`);
    assert.ok(t.p95 > 0 && Number.isFinite(t.p95), `${event} p95`);
    assert.equal(t.exits.length, t.commands * t.runs, `${event} recorded every exit`);
    for (const x of t.exits) {
      assert.equal(x.error, undefined, `${event} failed to spawn: ${x.error}`);
      // 2 is a guard's deliberate block.
      assert.ok(x.code === 0 || x.code === 2, `${event} exited ${x.code}`);
    }
  }
  assert.ok(res.floor.p50 > 0 && res.floor.p95 > 0, "floor measured");
  assert.equal(hookRows(res).length, Object.keys(res.events).length + 1);
  assert.equal(res.leftover, null, "the temporary root is gone");
  assert.ok(
    !existsSync(join(tmpdir(), "forge-count-bench-session")),
    "no guard counter leaked into the real temp folder",
  );
});

test("bench hooks: children get an allow-list environment, not the parent's", () => {
  const name = ["BENCH", "SECRET", "PROBE"].join("_");
  process.env[name] = "x";
  try {
    const home = mkdtempSync(join(tmpdir(), "forge-bench-env-"));
    try {
      const env = isolatedEnv(home);
      assert.ok(!(name in env), "an unlisted parent variable is not passed on");
      for (const k of ["HOME", "TMPDIR", "FORGE_HOME", "XDG_STATE_HOME", "CLAUDE_CONFIG_DIR"])
        assert.ok(env[k].startsWith(home), `${k} sits inside the temporary home`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  } finally {
    delete process.env[name];
  }
});
