// Smoke tests for bench/bench.mjs's PURE helpers only. Importing the module must not
// start a benchmark run (it is main-module guarded), and this file never runs one —
// the full bench is `npm run bench`, on demand, never in CI's test pass.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertAtlasIndexed,
  coldSketches,
  copyRepo,
  environment,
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
  assert.equal(res.stopped, 0, "detached hook work (cortex.sh stop) ended on its own");
  assert.equal(res.leftover, null, "the temporary root is gone");
  assert.ok(
    !existsSync(join(tmpdir(), "forge-count-bench-session")),
    "no guard counter leaked into the real temp folder",
  );
});

// The Stop chain's `cortex.sh stop` hands `node cortex_hook_main.js stop` to the background and
// exits; that job keeps the run's project folder as its working directory and writes
// .forge/ledger there. The bench used to delete the scratch tree as soon as the launchers had
// exited, while the job could still run in it (Windows: the folder cannot be removed while it is
// a live process's working directory). This guard detaches its job the same way, but the job
// lives a fixed 1.5 s, so the bench returning before it ends is a certainty, not a race.
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

test("bench hooks: work a chain detaches (the cortex.sh stop pattern) has ended when runHookBench returns", {
  skip:
    process.platform === "win32" &&
    "Windows has no process groups; the bench cannot see a detached grandchild there",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-bench-detach-"));
  const jobFile = join(dir, "job.json");
  let job = null;
  try {
    const jobScript = join(dir, "job.mjs");
    writeFileSync(
      jobScript,
      [
        'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        // Like cortex_hook_main.js: the project root comes from the payload's cwd.
        "const { cwd } = JSON.parse(readFileSync(0, 'utf8'));",
        `writeFileSync(${JSON.stringify(jobFile)}, JSON.stringify({ pid: process.pid, cwd }));`,
        "setTimeout(() => {",
        '  const dir = join(cwd, ".forge", "ledger");',
        "  mkdirSync(dir, { recursive: true });",
        '  writeFileSync(join(dir, ".state-cache.json"), "{}");',
        "}, 1500);",
        "",
      ].join("\n"),
    );
    const guard = join(dir, "detach.sh");
    writeFileSync(
      guard,
      `payload="$(cat)"\n(printf '%s' "$payload" | node '${jobScript}' >/dev/null 2>&1 &)\nexit 0\n`,
    );
    const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "global", "guards");
    const manifest = join(dir, "hooks.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                {
                  type: "command",
                  command: "node",
                  args: [join(launcher, "run.mjs"), "--event", "Stop", guard],
                },
              ],
            },
          ],
        },
      }),
    );
    const res = await runHookBench({ runs: 1, manifestPath: manifest });
    job = existsSync(jobFile) ? JSON.parse(readFileSync(jobFile, "utf8")) : null;
    assert.ok(job, "the detached job had started when runHookBench returned");
    assert.equal(isAlive(job.pid), false, "the detached job had ended when runHookBench returned");
    assert.equal(res.stopped, 0, "the job ended on its own, the bench did not have to kill it");
    assert.equal(res.leftover, null, "the temporary root is gone");
    assert.equal(existsSync(job.cwd), false, "nothing wrote into the sandbox after it was removed");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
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

// FR-001..FR-003: the copy must not depend on what the checkout directory is called.
function listFiles(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    // Report with "/" so the assertion holds on Windows, where join gives "\".
    else out.push(p.slice(base.length + 1).replaceAll("\\", "/"));
  }
  return out.sort();
}

function makeCheckout(parent, name) {
  const root = join(parent, name);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "bench"));
  mkdirSync(join(root, "node_modules", "x"), { recursive: true });
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "src", ".cache"));
  writeFileSync(join(root, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(join(root, "src", "b.js"), 'import { a } from "./a.js";\nexport const b = a;\n');
  writeFileSync(join(root, "bench", "h.mjs"), "export {};\n");
  writeFileSync(join(root, "node_modules", "x", "i.js"), "x\n");
  writeFileSync(join(root, ".git", "HEAD"), "ref\n");
  writeFileSync(join(root, "src", ".cache", "c.js"), "x\n");
  return root;
}

test("FR-001/002/003 copyRepo admits the root whatever it is named and filters by relative path", () => {
  const parent = mkdtempSync(join(tmpdir(), "forge-bench-test-"));
  const copies = [];
  try {
    const counts = [];
    for (const name of ["bench", "node_modules", ".hidden", "current-run"]) {
      const dst = copyRepo(makeCheckout(parent, name));
      copies.push(dst);
      counts.push(listFiles(dst));
    }
    assert.deepEqual(counts[0], ["src/a.js", "src/b.js"]);
    for (const c of counts) assert.deepEqual(c, counts[0], "same file set for every root name");
  } finally {
    rmSync(parent, { recursive: true, force: true });
    for (const c of copies) rmSync(c, { recursive: true, force: true });
  }
});

test("FR-004 assertAtlasIndexed refuses an atlas with no files", () => {
  assert.throws(() => assertAtlasIndexed({ files: 0, symbols: [], edges: [] }), /indexed 0 files/);
  assert.throws(() => assertAtlasIndexed({}), /indexed 0 files/);
  assert.doesNotThrow(() => assertAtlasIndexed({ files: 3 }));
});

test("FR-005 the bench exits non-zero and writes no report when the atlas is empty", async () => {
  const { spawnSync } = await import("node:child_process");
  const report = new URL("../reports/benchmarks.md", import.meta.url);
  const before = readFileSync(report, "utf8");
  const empty = mkdtempSync(join(tmpdir(), "forge-bench-empty-"));
  try {
    const r = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { main } from "./bench/bench.mjs"; await main({ root: process.argv[1] });',
        empty,
      ],
      { cwd: new URL("..", import.meta.url), encoding: "utf8" },
    );
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /indexed 0 files/);
    assert.equal(readFileSync(report, "utf8"), before, "report untouched");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("FR-006 the environment block records the load average", () => {
  const env = environment();
  assert.ok(Array.isArray(env.loadavg) && env.loadavg.length === 3);
});

test("FR-007 the report prose quotes the same F1 as its table", () => {
  const text = readFileSync(new URL("../reports/benchmarks.md", import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const table = text.match(/\| mean of 6\s*\|[^|]*\|[^|]*\|\s*([0-9.]+)/);
  const prose = text.match(/F1 \*\*([0-9.]+)\*\*/);
  assert.ok(table && prose);
  assert.equal(prose[1], table[1]);
});
