// forge recap (src/recap.js): two months of fixture records — Claude Code logs, verifier events,
// harness runs, lessons and a ledger claim, a playbook, a sprint state and dated git commits — in a
// temp repo and a temp HOME. Every expected number below is counted by hand from the fixture.
// No network: test/_setup.js turns the price catalog off, so spend is priced from the snapshot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BRAND } from "../src/brand.js";
import { UsageError } from "../src/cli/args.js";
import { handleRecap } from "../src/cli/recap.js";
import { COMMANDS } from "../src/commands.js";
import { claudeLogFolder, estimateSpendFromLogs } from "../src/cost_report.js";
import { openHarnessRun } from "../src/harness_trace.js";
import { factClaim, recordLessonEvent } from "../src/ledger_bridge.js";
import { loadClaims, putClaim, repoLedger } from "../src/ledger_store.js";
import { newLesson } from "../src/lessons.js";
import { buildRecap, recapWindow, renderRecap } from "../src/recap.js";
import { checkoutId, verifyEventMac } from "../src/verify.js";

// Real paths throughout: harness records refuse a state dir reached through a symlink, and
// Claude Code names a project's log folder after the real working directory. `.native`, because
// Windows hands out tmpdir as an 8.3 short name (C:\Users\RUNNER~1\…) that the JS realpath keeps
// while process.cwd() reports the long one, so the log folder names would differ.
const real = (p) => realpathSync.native(p);
const home = real(mkdtempSync(join(tmpdir(), "forge-recap-home-")));
process.env.HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

// The strict help entry the lead registers in src/commands.js; until then, test-local.
COMMANDS.recap ??= {
  summary: "a month of agent work, counted from the records on disk",
  usage:
    "forge recap [--month <YYYY-MM|this>] [--since <date> [--until <date>]] [--out <file.md>] [--json]",
  strict: true,
  flags: [
    { flag: "--month <YYYY-MM|this>", desc: "the month" },
    { flag: "--since <date>", desc: "window start" },
    { flag: "--until <date>", requires: "--since", desc: "window end" },
    { flag: "--out <file.md>", desc: "also write the Markdown" },
    { flag: "--json", desc: "machine-readable" },
  ],
  examples: [],
};

const DAY = 86_400_000;
/** Local noon on a day of 2026 (or the given year): inside that month in every time zone. */
const at = (month, day, hour = 12, year = 2026) =>
  new Date(year, month - 1, day, hour).toISOString();
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

function fixture(t) {
  const root = real(mkdtempSync(join(tmpdir(), "forge-recap-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const forge = join(root, ".forge");
  mkdirSync(forge, { recursive: true });

  // Claude Code logs: one API response per line, a re-logged response counted once.
  const logs = join(home, ".claude", "projects", claudeLogFolder(root));
  const other = join(home, ".claude", "projects", claudeLogFolder(`${root}-other`));
  mkdirSync(logs, { recursive: true });
  mkdirSync(other, { recursive: true });
  const resp = (id, when, session, input, output) =>
    JSON.stringify({
      type: "assistant",
      sessionId: session,
      timestamp: when,
      message: {
        id,
        model: "claude-sonnet-4-5",
        usage: { input_tokens: input, output_tokens: output },
      },
    });
  // claude-sonnet-4-5 is $3 in / $15 out per million tokens.
  writeFileSync(join(logs, "s1.jsonl"), `${resp("m1", at(9, 10), "s1", 1e6, 0)}\n`); // $3
  writeFileSync(
    join(logs, "s2.jsonl"),
    [resp("m2", at(10, 3), "s2", 1e6, 1e5), resp("m3", at(10, 20), "s2", 0, 1e5)].join("\n"), // $4.50 + $1.50
  );
  writeFileSync(
    join(logs, "s3.jsonl"),
    [
      resp("m2", at(10, 3), "s2", 1e6, 1e5), // a resumed session re-logs m2: not counted again
      resp("m4", at(10, 25), "s3", 1e6, 0), // $3
      resp("m5", at(11, 2), "s3", 1e6, 0), // November
    ].join("\n"),
  );
  writeFileSync(join(other, "x.jsonl"), resp("o1", at(10, 5), "o", 1e6, 1e6)); // another project

  // Verifier events, signed with this machine's key (one hand-written line is not).
  const event = (runId, status, when, signed = true) => {
    const e = {
      v: 2,
      runId,
      checkout: checkoutId(root),
      status,
      startedAt: when,
      finishedAt: when,
    };
    return JSON.stringify(signed ? { ...e, mac: verifyEventMac(e) } : e);
  };
  writeFileSync(
    join(forge, "verify-events.jsonl"),
    `${[
      event("r1", "PASS", at(9, 14)),
      event("r2", "PASS", at(10, 6)),
      event("r3", "PASS", at(10, 7), false),
      event("r4", "FAIL", at(10, 9)),
      event("r5", "INCOMPLETE", at(10, 11)),
    ].join("\n")}\n`,
  );

  // Harness runs: five steady $1 runs in September set the baseline, $3 runs in October drift.
  const run = (id, when, costUsd, status = "done") => {
    const r = openHarnessRun(root, id);
    try {
      const s = { version: 1, id, status, request: { task: "t" }, events: [], usage: { costUsd } };
      r.save(s);
      const file = r.view(s).tracePath;
      writeFileSync(
        file,
        JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), updatedAt: when }),
      );
    } finally {
      r.release();
    }
  };
  for (let i = 1; i <= 5; i++) run(`sep-${i}`, at(9, 10 + i), 1);
  run("oct-1", at(10, 10), 3);
  run("oct-2", at(10, 11), 3);
  run("oct-3", at(10, 12), 3, "harness_failed");

  // Lessons in the ledger, the way cortex records them (dated by day), and one ledger fact.
  const dayOf = (iso) => Math.floor(Date.parse(iso) / DAY);
  for (const [id, when] of [
    ["lsn_sep", at(9, 12)],
    ["lsn_oct1", at(10, 13)],
    ["lsn_oct2", at(10, 14)],
  ]) {
    const lesson = newLesson({ id, whatWentWrong: `${id} went wrong`, correctedBehavior: "c" });
    assert.equal(recordLessonEvent(root, lesson, { t: dayOf(when) }).ok, true);
  }
  const fact = factClaim("db", "Postgres 16", dayOf(at(10, 16)), 0, {
    agent: "recall",
    author: "t",
  });
  assert.equal(putClaim(repoLedger(root), fact.claim).ok, true);
  loadClaims(repoLedger(root)); // the ledger's derived read cache exists before the recap reads it

  // Earned guides with the dates the judge stamps.
  mkdirSync(join(forge, "guides"), { recursive: true });
  writeFileSync(
    join(forge, "guides", "playbook.json"),
    JSON.stringify({
      version: 1,
      round: 2,
      hash: "h",
      lastRuns: null,
      rules: [
        {
          id: "g1",
          text: "Re-read the schema",
          trigger: "the task touches migrations",
          checks: ["schema-read"],
          pinned: true,
          origin: "o",
          admittedAt: at(9, 8),
          pinnedAt: at(10, 12),
        },
        {
          id: "g2",
          text: "Run the linter",
          trigger: null,
          checks: [],
          pinned: false,
          origin: "o",
          admittedAt: at(10, 4),
        },
        {
          id: "g3",
          text: "Admitted before dates",
          trigger: null,
          checks: [],
          pinned: false,
          origin: "o",
        },
      ],
    }),
  );

  // A sprint state: grades are dated.
  const scores = (d) => ({ depth: d, functionality: 8, design: 8, code: 8 });
  mkdirSync(join(forge, "app"), { recursive: true });
  writeFileSync(
    join(forge, "app", "state.json"),
    JSON.stringify({
      version: 1,
      bar: 7,
      startedAt: at(9, 1),
      sprints: {
        1: {
          status: "passed",
          attempts: [
            { attempt: 1, pass: false, scores: scores(5), at: at(9, 25) },
            { attempt: 2, pass: true, scores: scores(8), at: at(10, 2) },
          ],
          passedAt: at(10, 2),
        },
        2: {
          status: "failed",
          attempts: [{ attempt: 1, pass: false, scores: scores(6), at: at(10, 22) }],
        },
      },
    }),
  );

  // Git: commits at the very start of October (counted) and of November (not), none in September.
  const git = (args, env = {}) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "t"]);
  const commit = (when, files, msg) => {
    for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text);
    git(["add", ...Object.keys(files)]);
    const date = `${sec(when)} +0000`;
    git(["commit", "-qm", msg], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  };
  commit(new Date(2026, 9, 1).toISOString(), { "a.txt": "1\n2\n3\n" }, "first"); // +3
  commit(at(10, 15), { "a.txt": "1\n2\nthree\n", "b.txt": "x\ny\n" }, "second"); // +3 -1
  commit(new Date(2026, 10, 1).toISOString(), { "c.txt": "1\n2\n3\n4\n5\n" }, "november");
  return root;
}

const OCTOBER = recapWindow({ month: "2026-10" });
const values = (metrics) =>
  Object.fromEntries(
    Object.entries(metrics).map(([name, m]) => [
      name,
      Object.fromEntries(
        Object.entries(m)
          .filter(([k]) => k !== "detail")
          .map(([k, x]) => [k, [x.value, x.previous, x.delta]]),
      ),
    ]),
  );

test("recap: each metric for the month, with the month before and the change", (t) => {
  const root = fixture(t);
  const r = buildRecap({ root, home, window: OCTOBER });
  assert.deepEqual(values(r.metrics), {
    spend: { usd: [9, 3, 6], sessions: [2, 1, 1] },
    git: {
      // September has no commit: unknown, not zero.
      commits: [2, null, null],
      files: [2, null, null],
      insertions: [6, null, null],
      deletions: [1, null, null],
    },
    verify: {
      runs: [4, 1, 3],
      pass: [2, 1, 1],
      fail: [1, 0, 1],
      incomplete: [1, 0, 1],
      notConfigured: [0, 0, 0],
      signed: [3, 1, 2],
    },
    harness: { runs: [3, 5, -2], verified: [2, 5, -3], costUsd: [9, 5, 4], tripWires: [1, 0, 1] },
    sprints: { grades: [2, 1, 1], passed: [1, 0, 1], sentBack: [1, 1, 0] },
    memory: { lessons: [2, 1, 1], claims: [1, 0, 1] },
    guides: { admitted: [1, 1, 0], pinned: [1, 0, 1] },
  });
  assert.deepEqual(
    r.metrics.harness.detail.fired.map((f) => [f.metric, f.since]),
    [["costUsd", "oct-2"]],
    "the cost trip wire first fired on the second $3 run",
  );
  assert.deepEqual(r.metrics.memory.detail, {
    lessons: ["lsn_oct1", "lsn_oct2"],
    claimsByKind: { fact: 1 },
  });
  assert.deepEqual(
    r.metrics.guides.detail.admitted.map((g) => g.id),
    ["g2"],
  );
  assert.equal(r.metrics.spend.detail.complete, true);
  assert.equal(r.sources.missing.length, 0, JSON.stringify(r.sources));
  assert.equal(r.sources.read.length, 7);

  const page = renderRecap(r);
  assert.ok(page.startsWith(`# ${BRAND.brand} recap — 2026-10\n`));
  assert.match(page, /\| Spend, estimated USD \| \$9\.00 \| \$3\.00 \| \+\$6\.00 \|/);
  assert.match(page, /\| Commits \| 2 \| n\/a \| n\/a \|/);
  assert.match(page, /\| · sent back \| 1 \| 1 \| ±0 \|/);
  assert.match(page, /\| Harness runs \| 3 \| 5 \| -2 \|/);
  assert.match(page, /costUsd drifted from its baseline 1: first fired/);
  assert.match(page, /- admitted g2: Run the linter/);
  assert.match(page, /- pinned g1: when the task touches migrations: Re-read the schema/);
  assert.match(page, /Absent: none\./);
});

test("recap: a month with records in only some sources omits the rest", (t) => {
  const root = fixture(t);
  const r = buildRecap({ root, home, window: recapWindow({ month: "2026-11" }) });
  assert.deepEqual(values(r.metrics), {
    spend: { usd: [3, 9, -6], sessions: [1, 2, -1] },
    git: { commits: [1, 2, -1], files: [1, 2, -1], insertions: [5, 6, -1], deletions: [0, 1, -1] },
  });
  assert.equal(r.sources.read.length, 7, "every source was read, five had nothing in November");
  const page = renderRecap(r);
  for (const absent of ["Verify runs", "Harness", "Sprint", "Lessons", "Guides", "## Memory"])
    assert.ok(!page.includes(absent), `${absent} is left out`);

  const empty = buildRecap({ root, home, window: recapWindow({ month: "2026-12" }) });
  assert.deepEqual(empty.metrics, {});
  assert.match(renderRecap(empty), /No records in this window\./);
});

test("recap: absent sources are listed, never counted as zero", (t) => {
  const root = real(mkdtempSync(join(tmpdir(), "forge-recap-bare-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = buildRecap({ root, home, window: OCTOBER });
  assert.deepEqual(r.metrics, {});
  assert.deepEqual(r.sources.read, []);
  assert.equal(r.sources.missing.length, 7);
  assert.match(renderRecap(r), /Sources read: none\.\nAbsent: Claude Code session logs/);
});

test("recap: an injected reader shows the pure core — n/a only when the earlier window is empty", () => {
  const readers = {
    a: {
      label: "a",
      load: () => (s) =>
        s.start === Date.parse(OCTOBER.window.since) ? { counts: { n: 3 } } : null,
    },
    b: { label: "b", load: () => () => ({ counts: { n: 0.1 + 0.2 } }) },
    c: { label: "c", load: () => null },
    d: {
      label: "d",
      load: () => {
        throw new Error("corrupt");
      },
    },
  };
  const r = buildRecap({ root: "/nowhere", home: "/nowhere", window: OCTOBER, readers });
  assert.deepEqual(r.metrics, {
    a: { n: { value: 3, previous: null, delta: null } },
    b: { n: { value: 0.3, previous: 0.3, delta: 0 } },
  });
  assert.deepEqual(r.sources, { read: ["a", "b"], missing: ["c", "d (unreadable: corrupt)"] });
});

test("recapWindow: last full month, month-to-date, a named month, year rollover, since/until", () => {
  const iso = (...a) => new Date(...a).toISOString();
  const nov15 = new Date(2026, 10, 15, 9, 30).getTime();
  assert.deepEqual(recapWindow({ now: nov15 }), {
    window: { label: "2026-10", since: iso(2026, 9, 1), until: iso(2026, 10, 1) },
    previous: { label: "2026-09", since: iso(2026, 8, 1), until: iso(2026, 9, 1) },
  });
  const jan10 = new Date(2027, 0, 10, 8).getTime();
  assert.deepEqual(recapWindow({ now: jan10 }), {
    window: { label: "2026-12", since: iso(2026, 11, 1), until: iso(2027, 0, 1) },
    previous: { label: "2026-11", since: iso(2026, 10, 1), until: iso(2026, 11, 1) },
  });
  assert.deepEqual(recapWindow({ month: "2027-01" }).previous, {
    label: "2026-12",
    since: iso(2026, 11, 1),
    until: iso(2027, 0, 1),
  });
  // Month-to-date is compared with the same stretch of the month before.
  const mtd = recapWindow({ month: "this", now: jan10 });
  assert.deepEqual(mtd.window, {
    label: "2027-01 to date",
    since: iso(2027, 0, 1),
    until: new Date(jan10).toISOString(),
  });
  assert.equal(mtd.previous.since, iso(2026, 11, 1));
  assert.equal(
    Date.parse(mtd.previous.until) - Date.parse(mtd.previous.since),
    jan10 - new Date(2027, 0, 1).getTime(),
  );
  // A date-only --until includes that day; the earlier window has the same length.
  const custom = recapWindow({ since: "2026-10-05", until: "2026-10-20" });
  assert.equal(custom.window.label, "2026-10-05 – 2026-10-20");
  assert.equal(custom.window.since, iso(2026, 9, 5));
  assert.equal(custom.window.until, iso(2026, 9, 21));
  const len = Date.parse(custom.window.until) - Date.parse(custom.window.since);
  assert.equal(custom.previous.until, custom.window.since);
  assert.equal(Date.parse(custom.previous.since), Date.parse(custom.window.since) - len);
  assert.deepEqual(
    recapWindow({ since: "2026-11-01T06:00:00Z", now: nov15 }).window.until,
    new Date(nov15).toISOString(),
  );

  for (const [opts, re] of [
    [{ month: "2026-13" }, /YYYY-MM/],
    [{ month: "10-2026" }, /YYYY-MM/],
    [{ since: "2026-02-30" }, /date/],
    [{ since: "yesterday" }, /date/],
    [{ since: "2026-10-20", until: "2026-10-01" }, /after/],
    [{ month: "2026-10", since: "2026-10-01" }, /alternatives/],
    [{ until: "2026-10-01" }, /needs --since/],
  ])
    assert.throws(() => recapWindow(opts), re, JSON.stringify(opts));
});

test("estimateSpendFromLogs: until bounds the window; activeSessions counts sessions with a response", (t) => {
  const root = fixture(t);
  const est = estimateSpendFromLogs({
    root: null,
    home,
    project: root,
    since: Date.parse(OCTOBER.window.since),
    until: Date.parse(OCTOBER.window.until),
  });
  assert.equal(est.sessions, 3, "every session file of the folder");
  assert.equal(est.activeSessions, 2, "s1 is September's, m2 re-logged in s3 counts for s2");
  assert.equal(Math.round(est.totalCost * 100) / 100, 9);
});

/** Every file under the given folders, with its size and mtime. */
function snapshot(...dirs) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const s = statSync(p);
        out[p] = `${s.size}:${s.mtimeMs}`;
      }
    }
  };
  for (const d of dirs) walk(d);
  return out;
}

async function cli(t, root, ...args) {
  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => process.chdir(cwd));
  const lines = [];
  const log = t.mock.method(console, "log", (s) => lines.push(String(s)));
  const err = t.mock.method(process.stderr, "write", () => true);
  try {
    await handleRecap(["recap", ...args]);
  } finally {
    log.mock.restore();
    err.mock.restore();
    process.chdir(cwd);
  }
  return lines.join("\n");
}

test("forge recap --json --out: the JSON shape, the Markdown file, and nothing else written", async (t) => {
  const root = fixture(t);
  const before = snapshot(root, home);
  const out = await cli(t, root, "--month", "2026-10", "--json", "--out", "recap.md");
  const after = snapshot(root, home);
  const file = join(root, "recap.md");
  assert.deepEqual(
    Object.keys(after).filter((p) => before[p] !== after[p]),
    [file],
    "the --out file is the only change on disk",
  );
  assert.equal(Object.keys(before).length + 1, Object.keys(after).length);

  const json = JSON.parse(out);
  assert.deepEqual(Object.keys(json), ["window", "previous", "metrics", "sources"]);
  assert.deepEqual(Object.keys(json.sources), ["read", "missing"]);
  assert.deepEqual(json.window, OCTOBER.window);
  assert.deepEqual(json.previous, OCTOBER.previous);
  assert.deepEqual(json.metrics.spend.usd, { value: 9, previous: 3, delta: 6 });
  assert.deepEqual(json.metrics.git.commits, { value: 2, previous: null, delta: null });
  assert.equal(
    readFileSync(file, "utf8"),
    renderRecap(buildRecap({ root, home, window: OCTOBER })),
  );

  // A second run may replace its own recap, never another file.
  await cli(t, root, "--month", "2026-11", "--out", "recap.md");
  assert.ok(readFileSync(file, "utf8").startsWith(`# ${BRAND.brand} recap — 2026-11\n`));
  writeFileSync(join(root, "notes.md"), "mine\n");
  await assert.rejects(cli(t, root, "--out", "notes.md"), /not a recap/);
  assert.equal(readFileSync(join(root, "notes.md"), "utf8"), "mine\n");
});

test("forge recap: the human page, and the strict flags", async (t) => {
  const root = fixture(t);
  const page = await cli(t, root, "--since", "2026-10-01", "--until", "2026-10-31");
  assert.ok(page.startsWith(`# ${BRAND.brand} recap — 2026-10-01 – 2026-10-31\n`));
  assert.match(page, /\| Spend, estimated USD \| \$9\.00 \|/);
  await assert.rejects(cli(t, root, "--jsn"), UsageError);
  await assert.rejects(cli(t, root, "--until", "2026-10-01"), /together with --since/);
  await assert.rejects(cli(t, root, "2026-10"), /takes no arguments/);
  await assert.rejects(cli(t, root, "--month", "October"), /YYYY-MM/);
});
