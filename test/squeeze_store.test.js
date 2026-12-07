// squeeze: what a run leaves in the project (src/squeeze_store.js). The full output it
// cut comes back with `recall <id>`, secrets redacted before anything is written; the savings
// ledger holds no arguments and no content and aggregates into totals, a per-command table, a
// daily table and a 30-day sparkline.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRAND, commandLine } from "../src/brand.js";
import {
  aggregateGain,
  appendGain,
  gainPath,
  localDay,
  pruneRaw,
  rawDir,
  readGain,
  recallRaw,
  renderGain,
  saveRaw,
  sparkline,
  squeezeDir,
} from "../src/squeeze_store.js";

const project = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "squeeze-sqs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// Built at runtime, so no scanner reads a credential in this file.
const TOKEN = `ghp_${"V".repeat(36)}`;
const AWS = `AKIA${"Q".repeat(16)}`;

test("saveRaw redacts secrets before writing; recall returns the redacted text by id", (t) => {
  const root = project(t);
  const text = `deploying with token ${TOKEN}\naws_access_key_id = ${AWS}\nall 41 steps ok\n`;
  const saved = saveRaw(root, text);
  assert.match(saved.id, /^[0-9a-f]{12}$/);
  assert.equal(saved.redacted, true);
  const back = recallRaw(root, saved.id);
  assert.ok(back !== null);
  assert.ok(!back.includes(TOKEN) && !back.includes(AWS), "no secret reaches the disk");
  assert.match(back, /\[REDACTED\]/);
  assert.match(back, /all 41 steps ok/);
  for (const f of readdirSync(rawDir(root)))
    assert.ok(!readFileSync(join(rawDir(root), f), "utf8").includes(TOKEN));
  // The same output saves to the same file; an unknown or malformed id is null.
  assert.equal(saveRaw(root, text).id, saved.id);
  assert.equal(recallRaw(root, "0123456789ab"), null);
  assert.equal(recallRaw(root, "../../etc/passwd"), null);
  // The store keeps itself out of git.
  assert.equal(
    readFileSync(join(squeezeDir(root), ".gitignore"), "utf8")
      .trim()
      .split("\n")
      .pop(),
    "*",
  );
});

test("the raw store keeps the newest files, by count and by total size", (t) => {
  const root = project(t);
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const { id, path } = saveRaw(root, `run ${i}\n${"x".repeat(1000)}`);
    const when = new Date(Date.UTC(2026, 10, 1 + i));
    utimesSync(path, when, when);
    ids.push(id);
  }
  assert.equal(pruneRaw(rawDir(root), { maxFiles: 3, maxBytes: 1e9 }), 3);
  assert.deepEqual(
    ids.map((id) => recallRaw(root, id) !== null),
    [false, false, false, true, true, true],
  );
  // 2.5 KB cap: the two newest ~1 KB files fit, the third does not.
  assert.equal(pruneRaw(rawDir(root), { maxFiles: 200, maxBytes: 2500 }), 1);
  assert.deepEqual(
    ids.slice(3).map((id) => recallRaw(root, id) !== null),
    [false, true, true],
  );
  // A single file over the cap is still kept: it is the one just written.
  const big = saveRaw(root, "z".repeat(5000), { maxBytes: 100 });
  assert.ok(recallRaw(root, big.id) !== null);
});

test("the ledger writes only {at, cmd, inTokens, outTokens, exit}, whatever it is handed", (t) => {
  const root = project(t);
  appendGain(
    root,
    /** @type {any} */ ({
      at: "2026-11-29T12:00:00.000Z",
      cmd: "git status",
      inTokens: 1200,
      outTokens: 300.4,
      exit: 0,
      args: ["--porcelain"],
      text: "secret output",
    }),
  );
  const line = readFileSync(gainPath(root), "utf8").trim();
  assert.deepEqual(Object.keys(JSON.parse(line)), ["at", "cmd", "inTokens", "outTokens", "exit"]);
  assert.ok(!line.includes("porcelain") && !line.includes("secret output"));
  // A damaged line is skipped, never fatal.
  writeFileSync(gainPath(root), `${line}\n{not json\n{"cmd":"x"}\n`, { flag: "w" });
  assert.equal(readGain(root).length, 1);
});

/** Local noon, `days` before `now` (inside that local day in every time zone). */
const daysAgo = (now, days) => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, 12).toISOString();
};

test("aggregateGain: totals, per-command breakdown, daily table, 30-day sparkline, history", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const rows = [
    { at: daysAgo(now, 0), cmd: "git diff", inTokens: 4000, outTokens: 1000, exit: 0 },
    { at: daysAgo(now, 0), cmd: "git status", inTokens: 200, outTokens: 200, exit: 0 },
    { at: daysAgo(now, 1), cmd: "cargo test", inTokens: 9000, outTokens: 1000, exit: 101 },
    { at: daysAgo(now, 1), cmd: "git diff", inTokens: 2000, outTokens: 500, exit: 0 },
    { at: daysAgo(now, 40), cmd: "npm install", inTokens: 800, outTokens: 100, exit: 0 },
  ];
  const agg = aggregateGain(rows, { now });
  assert.deepEqual(agg.totals, {
    runs: 5,
    inTokens: 16000,
    outTokens: 2800,
    saved: 13200,
    savedPct: 82.5,
  });
  assert.deepEqual(
    agg.commands.map((c) => [c.cmd, c.runs, c.saved]),
    [
      ["cargo test", 1, 8000],
      ["git diff", 2, 4500],
      ["npm install", 1, 700],
      ["git status", 1, 0],
    ],
  );
  assert.deepEqual(
    agg.daily.map((d) => [d.day, d.runs, d.saved]),
    [
      [localDay(daysAgo(now, 40)), 1, 700],
      [localDay(daysAgo(now, 1)), 2, 9500],
      [localDay(daysAgo(now, 0)), 2, 3000],
    ],
  );
  assert.equal(agg.window.spark.length, 30);
  // Yesterday saved most (@); today saved 3,000 of its 9,500: level ceil(0.32 × 9) = 3, "-".
  assert.equal(agg.window.spark.slice(-2), "@-");
  assert.match(agg.window.spark.slice(0, 28), /^_+$/, "the run 40 days ago is outside the window");
  assert.equal(agg.history[0].cmd, "git diff");
  assert.equal(agg.history.length, 5);

  const text = renderGain(agg, { daily: true, history: true });
  assert.match(text, /^5 runs · 16,000 → 2,800 tokens · saved 13,200 \(82\.5%\)/);
  assert.match(text, /cargo test\s+1\s+8,000\s+88\.9%/);
  assert.match(text, /last 30 days/);
  assert.match(text, new RegExp(`${localDay(daysAgo(now, 1))}\\s+2\\s+11,000\\s+1,500\\s+86\\.4%`));
  assert.match(text, /recent runs/);
  assert.ok(!renderGain(agg).includes("recent runs"), "history only on request");
  assert.equal(renderGain(aggregateGain([])), "No squeezed runs recorded in this project yet.");
  assert.equal(sparkline([0, 1, 5, 10]), "_.+@");
});

// ── through the CLI: recall round trip and the ledger ───────────────────────────────────

const RUNNER = `import { handleSqueeze } from ${JSON.stringify(new URL("../src/cli/squeeze.js", import.meta.url).href)};
await handleSqueeze(process.argv.slice(1));`;
const cli = (args, cwd, input) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", RUNNER, "squeeze", ...args], {
    cwd,
    input,
    encoding: "utf8",
  });

test("squeeze: a cut output points to its recall id; recall prints it back, redacted", (t) => {
  const root = project(t);
  const script = `for (let i = 0; i < 300; i++) console.log('step ' + i + ' done in ' + (i % 7) + 'ms'); console.log('token=${TOKEN}'); console.error('Error: step 300 failed')`;
  const r = cli(["--", process.execPath, "-e", script], root);
  assert.equal(r.status, 0, r.stderr);
  const id = new RegExp(`\\[full output: ${commandLine("squeeze")} recall ([0-9a-f]{12})\\]`).exec(
    r.stdout,
  )?.[1];
  assert.ok(id, r.stdout);
  const back = cli(["recall", id], root);
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, /step 150 done in 3ms/, "the full output, not the squeezed one");
  assert.match(back.stdout, /Error: step 300 failed/);
  assert.ok(!back.stdout.includes(TOKEN), "redacted on disk, so redacted on recall");
  assert.match(back.stdout, /\[REDACTED\]/);
  const json = JSON.parse(cli(["recall", id, "--json"], root).stdout);
  assert.equal(json.id, id);
  const missing = cli(["recall", "0123456789ab"], root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no saved output 0123456789ab/);
  assert.notEqual(cli(["recall", "nope"], root).status, 0);

  // The ledger has one row for that run: the program, no arguments, no content.
  const ledger = readFileSync(gainPath(root), "utf8");
  assert.ok(!ledger.includes("step") && !ledger.includes("console.log"), ledger);
  const gain = JSON.parse(cli(["gain", "--json"], root).stdout);
  assert.equal(gain.totals.runs, 1);
  assert.equal(gain.commands[0].cmd, "node");
  assert.ok(gain.totals.saved > 0);
  assert.match(cli(["gain"], root).stdout, /^1 runs · /);
});

test("squeeze --stdin: an uncut output is passed through and still counted", (t) => {
  const root = project(t);
  const r = cli(["--stdin"], root, "short and sweet\n");
  assert.equal(r.stdout, "short and sweet\n");
  assert.ok(
    !existsSync(rawDir(root)) || readdirSync(rawDir(root)).length === 0,
    "nothing cut, nothing saved",
  );
  const [row] = readGain(root);
  assert.equal(row.cmd, "stdin");
  assert.equal(row.inTokens, row.outTokens);
  assert.equal(row.exit, null);
});

test("a project that cannot be written still gets its squeezed output", (t) => {
  const root = project(t);
  // The state folder is a file, so nothing can be created under it.
  writeFileSync(join(root, BRAND.dir), "not a directory");
  const r = cli(
    ["--", process.execPath, "-e", "for (let i = 0; i < 300; i++) console.log('line ' + i)"],
    root,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("[full output:"), "no pointer to an output that was not saved");
  assert.match(r.stdout, /squeeze\] exit 0/);
});
