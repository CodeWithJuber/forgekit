// forge gantt: the schedule (working days, CPM, critical path) and the self-contained page.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { computeSchedule, fromBatch, GENERATOR, mayWrite, toHtml } from "../src/gantt.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
const dir = () => mkdtempSync(join(tmpdir(), "forge-gantt-"));
const TODAY = "2026-11-29";

// Monday 30 Nov 2026, with Wednesday and Thursday off.
const PLAN = {
  title: "Website relaunch",
  start: "2026-11-30",
  holidays: ["2026-12-02", "2026-12-03"],
  tasks: [
    { id: "brief", days: 2, progress: 100, group: "Plan" },
    { id: "ia", days: 3, deps: ["brief"], group: "Plan" },
    { id: "design", days: 5, deps: ["ia"], group: "Build" },
    { id: "copy", days: 4, deps: ["ia"], group: "Build" },
    { id: "dev", days: 6, deps: ["design"], group: "Build" },
    { id: "seo", days: 2, deps: ["copy"], group: "Build" },
    { id: "qa", days: 3, deps: ["dev", "seo"], group: "Launch" },
    { id: "launch", days: 0, deps: ["qa"], group: "Launch" },
  ],
};
const get = (s, id) => s.tasks.find((t) => t.id === id);

/** The text between the first `open` and the next `close` in our own generated page. */
const between = (s, open, close) => {
  const from = s.indexOf(open);
  const to = s.indexOf(close, from + open.length);
  assert.ok(from >= 0 && to > from, `${open} block`);
  return s.slice(from + open.length, to);
};

test("CPM on working days: dates skip weekends and holidays, slack and the critical path", () => {
  const s = computeSchedule(PLAN, { today: TODAY });
  const row = (id) => {
    const t = get(s, id);
    return [t.start, t.end, t.days, t.slack];
  };
  assert.deepEqual(row("brief"), ["2026-11-30", "2026-12-01", 2, 0]);
  assert.deepEqual(row("ia"), ["2026-12-04", "2026-12-08", 3, 0]); // after the holidays
  assert.deepEqual(row("design"), ["2026-12-09", "2026-12-15", 5, 0]); // over a weekend
  assert.deepEqual(row("copy"), ["2026-12-09", "2026-12-14", 4, 5]);
  assert.deepEqual(row("seo"), ["2026-12-15", "2026-12-16", 2, 5]);
  assert.deepEqual(row("dev"), ["2026-12-16", "2026-12-23", 6, 0]);
  assert.deepEqual(row("qa"), ["2026-12-24", "2026-12-28", 3, 0]); // waits for both deps
  assert.deepEqual(row("launch"), ["2026-12-29", "2026-12-29", 0, 0]);
  assert.equal(get(s, "launch").milestone, true);
  assert.deepEqual(s.criticalPath, ["brief", "ia", "design", "dev", "qa", "launch"]);
  assert.equal(s.start, "2026-11-30");
  assert.equal(s.end, "2026-12-29", "the launch milestone ends the project");
  assert.equal(s.workingDays, 20);
  assert.deepEqual(s.warnings, []);
});

test("start..end sets the length; a start on a day off moves to the next working day", () => {
  const s = computeSchedule(
    [
      { id: "a", start: "2026-12-05", end: "2026-12-11" }, // Sat → Fri: Mon..Fri
      { id: "b", start: "2026-12-07", end: "2026-12-07" },
    ],
    { today: TODAY },
  );
  assert.deepEqual(
    [get(s, "a").start, get(s, "a").end, get(s, "a").days],
    ["2026-12-07", "2026-12-11", 5],
  );
  assert.equal(get(s, "b").days, 1);
});

test("workdays by name: a Sunday-to-Thursday week", () => {
  const s = computeSchedule(
    {
      workdays: ["sun", "mon", "tue", "wed", "thu"],
      tasks: [{ id: "a", start: "2026-12-03", days: 3 }],
    },
    { today: TODAY },
  );
  // Thu 3 Dec, then Fri and Sat are off: Sun 6, Mon 7.
  assert.deepEqual([get(s, "a").start, get(s, "a").end], ["2026-12-03", "2026-12-07"]);
  assert.deepEqual(s.workdays, [0, 1, 2, 3, 4]);
});

test("a planned start earlier than the dependencies allow is moved, with a warning", () => {
  const s = computeSchedule(
    {
      tasks: [
        { id: "a", start: "2026-12-07", days: 5 },
        { id: "b", start: "2026-12-08", deps: "a" },
      ],
    },
    { today: TODAY },
  );
  assert.equal(get(s, "b").start, "2026-12-14");
  assert.match(s.warnings[0], /"b" planned to start 2026-12-08.*starts 2026-12-14/);
});

test("a later start is a 'not before' date: the task gets slack, not a new path", () => {
  const s = computeSchedule(
    {
      tasks: [
        { id: "a", start: "2026-12-07", days: 10 },
        { id: "b", start: "2026-12-09", days: 2 },
      ],
    },
    { today: TODAY },
  );
  assert.equal(get(s, "b").start, "2026-12-09");
  assert.equal(get(s, "b").slack, 6);
  assert.deepEqual(s.criticalPath, ["a"]);
});

test("without any start, the plan starts today (or the next working day)", () => {
  const s = computeSchedule([{ id: "a" }], { today: TODAY }); // a Sunday
  assert.equal(get(s, "a").start, "2026-11-30");
  assert.equal(get(s, "a").days, 1);
});

test("bad plans fail with a reason", () => {
  const bad = (plan, re) => assert.throws(() => computeSchedule(plan, { today: TODAY }), re);
  bad({}, /tasks array/);
  bad({ tasks: [] }, /no tasks/);
  bad([{ name: "x" }], /has no id/);
  bad([{ id: "a" }, { id: "a" }], /used twice/);
  bad([{ id: "a", deps: ["zz"] }], /unknown task "zz"/);
  bad([{ id: "a", deps: ["a"] }], /depends on itself/);
  bad(
    [
      { id: "a", deps: ["c"] },
      { id: "b", deps: ["a"] },
      { id: "c", deps: ["b"] },
    ],
    /cycle through: a, b, c/,
  );
  bad([{ id: "a", start: "2026-02-30" }], /not a real date/);
  bad([{ id: "a", start: "30/11/2026" }], /not a YYYY-MM-DD date/);
  bad([{ id: "a", days: 1.5 }], /whole number/);
  bad([{ id: "a", progress: "half" }], /progress/);
  bad([{ id: "a", start: "2026-12-09", end: "2026-12-01" }], /ends before it starts/);
  bad({ workdays: [], tasks: [{ id: "a" }] }, /workdays is empty/);
  bad({ workdays: ["funday"], tasks: [{ id: "a" }] }, /not a weekday/);
  bad({ holidays: ["2026-13-01"], tasks: [{ id: "a" }] }, /holidays/);
  bad({ tasks: Array.from({ length: 2001 }, (_, i) => ({ id: `t${i}` })) }, /more than 2000/);
});

test("progress is clamped to 0..100 and deps may be a comma list", () => {
  const s = computeSchedule(
    [
      { id: "a", progress: 140 },
      { id: "b", progress: -3, deps: "a, " },
    ],
    { today: TODAY },
  );
  assert.equal(get(s, "a").progress, 100);
  assert.equal(get(s, "b").progress, 0);
  assert.deepEqual(get(s, "b").deps, ["a"]);
});

test("the page runs the same scheduler: its source is embedded verbatim", () => {
  const html = toHtml(PLAN, { today: TODAY });
  assert.ok(html.includes(computeSchedule.toString().replace(/\r\n/g, "\n")));
  const embedded = new Function(`return (${computeSchedule.toString()})`)();
  assert.deepEqual(embedded(PLAN, { today: TODAY }), computeSchedule(PLAN, { today: TODAY }));
});

test("the page is self-contained: a CSP that allows only its own script and style", () => {
  const html = toHtml(PLAN, { today: TODAY });
  const script = between(html, "<script>", "</script>");
  const style = between(html, "<style>", "</style>");
  const hash = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /^default-src 'none';/);
  assert.ok(csp.includes(`script-src ${hash(script)}`), "script hash");
  assert.ok(csp.includes(`style-src ${hash(style)}`), "style hash");
  assert.ok(html.includes(`<meta name="generator" content="${GENERATOR}">`));
  assert.doesNotMatch(html, /\s(?:src|href)=/);
  assert.doesNotMatch(html.replaceAll("http://www.w3.org/2000/svg", ""), /https?:\/\//);
});

test("plan text cannot break out of the page", () => {
  const html = toHtml(
    {
      title: '<img src=x onerror="alert(1)">',
      tasks: [{ id: "a", name: "</script><script>alert(1)</script>" }],
    },
    { today: TODAY },
  );
  assert.equal(html.match(/<\/script>/g).length, 2); // the data block and the app script only
  assert.ok(html.includes("<title>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; · Gantt</title>"));
  const data = html.match(/<script type="application\/json" id="plan">([\s\S]*?)<\/script>/)[1];
  assert.equal(JSON.parse(data).tasks[0].name, "</script><script>alert(1)</script>");
});

test("toHtml refuses a bad plan before writing anything", () => {
  assert.throws(() => toHtml([{ id: "a", deps: ["b"] }]), /unknown task/);
});

test("mayWrite: only a missing file or a page this command wrote", () => {
  const d = dir();
  assert.equal(mayWrite(join(d, "new.html")), true);
  writeFileSync(join(d, "mine.html"), toHtml(PLAN, { today: TODAY }));
  assert.equal(mayWrite(join(d, "mine.html")), true);
  writeFileSync(join(d, "other.html"), "<!doctype html><p>someone's page</p>");
  assert.equal(mayWrite(join(d, "other.html")), false);
});

test("fromBatch: one working day per unit, its dependencies, and its progress", async () => {
  const root = dir();
  const id = "migrate-logger-1a2b";
  mkdirSync(join(root, ".forge", "batch", id), { recursive: true });
  writeFileSync(
    join(root, ".forge", "batch", id, "plan.json"),
    JSON.stringify({
      change: "migrate the logger",
      base: "HEAD",
      units: [
        { id: "u01-core", owns: ["src/a.js", "src/b.js"], reads: [], dependsOn: [], checks: [] },
        { id: "u02-cli", owns: ["src/cli.js"], reads: [], dependsOn: ["u01-core"], checks: [] },
      ],
    }),
  );
  writeFileSync(
    join(root, ".forge", "batch", id, "checks.json"),
    JSON.stringify({ "u01-core": { pass: true } }),
  );
  const plan = await fromBatch(root, id, "2026-11-30");
  assert.deepEqual(
    plan.tasks.map((t) => [t.id, t.name, t.deps, t.days, t.progress]),
    [
      ["u01-core", "u01-core (2 files)", [], 1, 100],
      ["u02-cli", "u02-cli (1 file)", ["u01-core"], 1, 0],
    ],
  );
  const s = computeSchedule(plan, { today: TODAY });
  assert.deepEqual(s.criticalPath, ["u01-core", "u02-cli"]);
  assert.equal(get(s, "u02-cli").start, "2026-12-01");
});

test("cli: writes the page, prints the schedule, and refuses another file", () => {
  const d = dir();
  writeFileSync(join(d, "plan.json"), JSON.stringify(PLAN));
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "gantt", ...a], { cwd: d, encoding: "utf8" });
  const made = run("plan.json", "--today", TODAY);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /wrote gantt\.html: 8 tasks, 2026-11-30 → 2026-12-29, 20 working days/);
  assert.match(made.stdout, /critical path: brief → ia → design → dev → qa → launch/);
  assert.ok(readFileSync(join(d, "gantt.html"), "utf8").startsWith("<!doctype html>"));
  assert.equal(run("plan.json", "--today", TODAY).status, 0, "replaces its own page");
  const json = run("plan.json", "--json", `--today=${TODAY}`);
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).tasks.length, 8);
  writeFileSync(join(d, "index.html"), "<p>mine</p>");
  const refused = run("plan.json", "--out", "index.html");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr + refused.stdout, /was not written by/);
  assert.equal(readFileSync(join(d, "index.html"), "utf8"), "<p>mine</p>");
  writeFileSync(join(d, "cycle.json"), JSON.stringify([{ id: "a", deps: ["a"] }]));
  assert.equal(run("cycle.json").status, 1);
  writeFileSync(join(d, "broken.json"), "{");
  assert.match(run("broken.json").stderr, /not JSON/);
  assert.match(run("missing.json").stderr, /no such file/);
  assert.equal(run().status, 1);
  assert.equal(run("--from", "nope").status, 1);
  assert.match(run("--from", "sdlc").stderr, /no intent\/ changes/);
});

test("cli --from sdlc: each change's stages from intent/, the current one running to today", () => {
  const d = dir();
  mkdirSync(join(d, "intent", "2026-11-29-pricing"), { recursive: true });
  writeFileSync(join(d, "intent", "2026-11-29-pricing", "intent.md"), "# Intent\n");
  const r = spawnSync(
    process.execPath,
    [CLI, "gantt", "--from", "sdlc", "--json", "--today", TODAY],
    {
      cwd: d,
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.deepEqual(
    s.tasks.map((t) => [t.id, t.group, t.start, t.end, t.progress]),
    [["2026-11-29-pricing/intent", "2026-11-29-pricing", TODAY, TODAY, 0]],
  );
});

test("plan.start holds back unconstrained tasks even when another task starts earlier", () => {
  const s = computeSchedule(
    {
      start: "2026-06-01",
      tasks: [
        { id: "a", start: "2026-05-04", days: 1 },
        { id: "b", days: 1 },
      ],
    },
    { today: TODAY },
  );
  assert.equal(get(s, "a").start, "2026-05-04");
  assert.equal(get(s, "b").start, "2026-06-01");
});

test("a trailing milestone is inside the project's end", () => {
  const s = computeSchedule(
    [
      { id: "work", start: "2026-03-02", days: 2 },
      { id: "done", days: 0, deps: ["work"] },
    ],
    { today: TODAY },
  );
  assert.equal(get(s, "done").start, "2026-03-04");
  assert.equal(s.end, "2026-03-04");
});

test("the page's hashes are over LF-only text, whatever the checkout's line endings", () => {
  const html = toHtml(PLAN, { today: TODAY });
  const script = between(html, "<script>", "</script>");
  assert.ok(!script.includes("\r"), "no CR in the hashed script");
  assert.ok(!between(html, "<style>", "</style>").includes("\r"));
});

test("the page compares task ids trimmed, as the schedule does", () => {
  const html = toHtml(PLAN, { today: TODAY });
  assert.match(html, /const same = \(t, id\) => String\(t\.id\)\.trim\(\) === id;/);
  assert.doesNotMatch(html, /String\(x\.id\) === /);
});
