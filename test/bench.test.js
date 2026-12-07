// Smoke tests for bench/bench.mjs's PURE helpers only. Importing the module must not
// start a benchmark run (it is main-module guarded), and this file never runs one —
// the full bench is `npm run bench`, on demand, never in CI's test pass.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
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
import { setTimeout as sleep } from "node:timers/promises";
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
import {
  BUSY_MARKER_PREFIX,
  hookChains,
  isolatedEnv,
  payloadFor,
  runHookBench,
} from "../bench/hooks.mjs";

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
// a live process's working directory). The fixtures below detach a job the same way, but the
// job lives a fixed 1.5 s, so the bench returning before it ends is a certainty, not a race.
const GUARDS = join(dirname(fileURLToPath(import.meta.url)), "..", "global", "guards");

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

/** Poll `cond` every 20 ms for at most 10 s; true when it held. */
async function waitFor(cond) {
  const deadline = Date.now() + 10000;
  while (!cond()) {
    if (Date.now() >= deadline) return false;
    await sleep(20);
  }
  return true;
}

/** A stand-in for `cortex_hook_main.js stop`: records itself, lives 1.5 s, then writes into the
 * payload's cwd (as the real job writes .forge/ledger) and finally into `doneFile`. */
function slowJob(jobFile, doneFile) {
  return [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'let input = "";',
    "for await (const chunk of process.stdin) input += chunk;",
    "const { cwd } = JSON.parse(input);",
    `writeFileSync(${JSON.stringify(jobFile)}, JSON.stringify({ pid: process.pid, cwd }));`,
    "setTimeout(() => {",
    '  const dir = join(cwd, ".forge", "ledger");',
    "  mkdirSync(dir, { recursive: true });",
    '  writeFileSync(join(dir, ".state-cache.json"), "{}");',
    `  writeFileSync(${JSON.stringify(doneFile)}, "");`,
    "}, 1500);",
    "",
  ].join("\n");
}

/** The real cortex.sh, copied next to a slow stand-in for its entry (../../src/cortex_hook_main.js). */
function shimFixture(dir) {
  const kit = join(dir, "kit");
  mkdirSync(join(kit, "global", "guards"), { recursive: true });
  mkdirSync(join(kit, "src"));
  writeFileSync(join(kit, "package.json"), '{ "type": "module" }\n');
  const shim = join(kit, "global", "guards", "cortex.sh");
  copyFileSync(join(GUARDS, "cortex.sh"), shim);
  const jobFile = join(dir, "job.json");
  const doneFile = join(dir, "done");
  writeFileSync(join(kit, "src", "cortex_hook_main.js"), slowJob(jobFile, doneFile));
  return { shim, jobFile, doneFile };
}

/** A manifest whose only chain is a Stop hook `node run.mjs --event Stop ...guardArgs`. */
function stopManifest(dir, guardArgs) {
  const manifest = join(dir, "hooks.json");
  const args = [join(GUARDS, "run.mjs"), "--event", "Stop", ...guardArgs];
  writeFileSync(
    manifest,
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "node", args }] }] } }),
  );
  return manifest;
}

const readJob = (jobFile) =>
  existsSync(jobFile) ? JSON.parse(readFileSync(jobFile, "utf8")) : null;

// The waiting subshell of cortex.sh exits a moment after it removes the marker, and the one
// that launched a markerless job outlives the job itself; until it exits it holds the sandbox
// as its working directory, which Windows refuses to remove (EBUSY). rmSync retries those with
// a linear backoff: 10 tries at 100 ms steps wait up to 5.5 s in all (5 tries, 1.5 s, was not
// always enough on a loaded Windows runner).
const cleanup = (dir) =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

test("bench hooks: work a chain detaches without a busy marker has ended when runHookBench returns", {
  skip:
    process.platform === "win32" &&
    "this job has no busy marker, so only POSIX process groups can see it; the marker path runs everywhere below",
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-bench-detach-"));
  const jobFile = join(dir, "job.json");
  let job = null;
  try {
    const jobScript = join(dir, "job.mjs");
    writeFileSync(jobScript, slowJob(jobFile, join(dir, "done")));
    const guard = join(dir, "detach.sh");
    writeFileSync(
      guard,
      `payload="$(cat)"\n(printf '%s' "$payload" | node '${jobScript}' >/dev/null 2>&1 &)\nexit 0\n`,
    );
    const res = await runHookBench({ runs: 1, manifestPath: stopManifest(dir, [guard]) });
    job = readJob(jobFile);
    assert.ok(job, "the detached job had started when runHookBench returned");
    assert.equal(isAlive(job.pid), false, "the detached job had ended when runHookBench returned");
    assert.equal(res.stopped, 0, "the job ended on its own, the bench did not have to kill it");
    assert.equal(res.leftover, null, "the temporary root is gone");
    assert.equal(existsSync(job.cwd), false, "nothing wrote into the sandbox after it was removed");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    cleanup(dir);
  }
});

test("cortex.sh stop: returns at once; its busy marker goes only after the detached job exits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-cortex-busy-"));
  let job = null;
  try {
    const { shim, jobFile, doneFile } = shimFixture(dir);
    const project = join(dir, "home", "project");
    mkdirSync(project, { recursive: true });
    const env = isolatedEnv(join(dir, "home"));
    const markers = () => readdirSync(env.TMPDIR).filter((n) => n.startsWith(BUSY_MARKER_PREFIX));
    const r = spawnSync(
      process.execPath,
      [join(GUARDS, "run.mjs"), "--event", "Stop", shim, "stop"],
      {
        cwd: project,
        env,
        input: JSON.stringify(payloadFor("Stop", project)),
        encoding: "utf8",
      },
    );
    assert.equal(r.status, 0, "the Stop shim never fails the session");
    assert.equal(r.stdout, "", "the Stop shim prints nothing");
    assert.equal(existsSync(doneFile), false, "the hook returned while its job was still running");
    assert.equal(markers().length, 1, "the busy marker exists when the hook returns");
    // mktemp's exclusive create with a random suffix: never a guessable name an attacker could
    // pre-plant as a symlink, never a file that was there before.
    assert.match(markers()[0], /^forge-cortex-stop\.[A-Za-z0-9]{6,}$/);
    assert.ok(await waitFor(() => markers().length === 0), "the marker goes when the job is done");
    job = readJob(jobFile);
    assert.ok(job && existsSync(doneFile), "the job had done its work before the marker went");
    assert.equal(isAlive(job.pid), false, "the job had exited before the marker went");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    cleanup(dir);
  }
});

test("cortex.sh stop: a real Stop hook (no FORGE_HOOK_BUSY_MARKER) writes no marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-cortex-busy-"));
  let job = null;
  try {
    const { shim, jobFile, doneFile } = shimFixture(dir);
    const project = join(dir, "home", "project");
    mkdirSync(project, { recursive: true });
    const { FORGE_HOOK_BUSY_MARKER: _optIn, ...env } = isolatedEnv(join(dir, "home"));
    const r = spawnSync(
      process.execPath,
      [join(GUARDS, "run.mjs"), "--event", "Stop", shim, "stop"],
      { cwd: project, env, input: JSON.stringify(payloadFor("Stop", project)), encoding: "utf8" },
    );
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.deepEqual(
      readdirSync(env.TMPDIR).filter((n) => n.startsWith(BUSY_MARKER_PREFIX)),
      [],
      "no marker without the bench's opt-in",
    );
    assert.ok(await waitFor(() => existsSync(doneFile)), "the detached job still ran to the end");
    job = readJob(jobFile);
    assert.ok(await waitFor(() => !isAlive(job.pid)), "the job exited");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    cleanup(dir);
  }
});

test("cortex.sh stop: with no writable TMPDIR the job still runs detached, as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-cortex-busy-"));
  let job = null;
  try {
    const { shim, jobFile, doneFile } = shimFixture(dir);
    const project = join(dir, "home", "project");
    mkdirSync(project, { recursive: true });
    const env = { ...isolatedEnv(join(dir, "home")), TMPDIR: join(dir, "no-such-dir") };
    const r = spawnSync(
      process.execPath,
      [join(GUARDS, "run.mjs"), "--event", "Stop", shim, "stop"],
      {
        cwd: project,
        env,
        input: JSON.stringify(payloadFor("Stop", project)),
        encoding: "utf8",
      },
    );
    assert.equal(r.status, 0, "the Stop shim never fails the session");
    assert.equal(r.stdout, "", "the Stop shim prints nothing");
    assert.equal(existsSync(doneFile), false, "the hook returned while its job was still running");
    assert.ok(await waitFor(() => existsSync(doneFile)), "the detached job still ran to the end");
    job = readJob(jobFile);
    assert.ok(await waitFor(() => !isAlive(job.pid)), "the job exited");
    assert.equal(existsSync(env.TMPDIR), false, "no marker folder was made up");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    cleanup(dir);
  }
});

test("bench hooks: the bench waits for cortex.sh stop's detached job before it cleans up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-bench-detach-"));
  let job = null;
  try {
    const { shim, jobFile, doneFile } = shimFixture(dir);
    const res = await runHookBench({ runs: 1, manifestPath: stopManifest(dir, [shim, "stop"]) });
    job = readJob(jobFile);
    assert.ok(job, "the detached job had started when runHookBench returned");
    assert.equal(isAlive(job.pid), false, "the detached job had ended when runHookBench returned");
    assert.ok(existsSync(doneFile), "the job had done its work when runHookBench returned");
    assert.equal(res.stopped, 0, "the job ended on its own within the drain bound");
    assert.equal(res.leftover, null, "the temporary root is gone");
    assert.equal(existsSync(job.cwd), false, "nothing wrote into the sandbox after it was removed");
  } finally {
    if (job && isAlive(job.pid)) process.kill(job.pid, "SIGKILL");
    cleanup(dir);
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
