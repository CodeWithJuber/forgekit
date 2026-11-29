// forge gantt — a JSON plan to an interactive Gantt chart. The schedule is computed in code:
// a working-day calendar (weekdays plus holidays) and the critical path by CPM (early and late
// start, slack). The page is one self-contained HTML file: no network, no dependency. It runs
// the same `computeSchedule` the CLI runs, serialised into the page, so a bar dragged in the
// browser reschedules its successors exactly as `forge gantt --json` would.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export const MAX_TASKS = 2000;
export const GENERATOR = "forge gantt";

/**
 * The schedule of a plan. Self-contained on purpose: it is serialised into the page with
 * Function.prototype.toString, so it may use nothing from this module's scope.
 *
 * A plan is `{title?, start?, workdays?, holidays?, tasks: [...]}` or a bare array of tasks.
 * A task is `{id, name?, start?, end?, days?, deps?, progress?, group?, owner?, milestone?}`:
 * `days` is in working days (0 for a milestone); without it, `start`..`end` sets the length,
 * else it is 1. `start` means "not before". Dates are YYYY-MM-DD.
 * @param {any} input
 * @param {{today?: string}} [opts]
 */
export function computeSchedule(input, opts = {}) {
  const DAY = 86400000;
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  /** @type {Record<string, number>} */
  const NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const plan = Array.isArray(input) ? { tasks: input } : input;
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.tasks))
    throw new Error("the plan needs a tasks array");
  if (plan.tasks.length === 0) throw new Error("the plan has no tasks");
  if (plan.tasks.length > 2000) throw new Error("the plan has more than 2000 tasks");
  const parse = (v, what) => {
    if (typeof v !== "string" || !ISO.test(v))
      throw new Error(`${what}: "${v}" is not a YYYY-MM-DD date`);
    const ms = Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10));
    if (new Date(ms).toISOString().slice(0, 10) !== v)
      throw new Error(`${what}: "${v}" is not a real date`);
    return ms;
  };
  const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);
  const workdays = (plan.workdays ?? [1, 2, 3, 4, 5]).map((d) => {
    const n = typeof d === "string" ? NAMES[d.slice(0, 3).toLowerCase()] : d;
    if (!Number.isInteger(n) || n < 0 || n > 6)
      throw new Error(`workdays: "${d}" is not a weekday`);
    return n;
  });
  if (!workdays.length) throw new Error("workdays is empty");
  const holidays = new Set((plan.holidays ?? []).map((h) => fmt(parse(h, "holidays"))));
  const isWork = (ms) => workdays.includes(new Date(ms).getUTCDay()) && !holidays.has(fmt(ms));

  const seen = new Set();
  const tasks = plan.tasks.map((t, i) => {
    if (!t || typeof t !== "object") throw new Error(`task ${i + 1} is not an object`);
    const id = String(t.id ?? "").trim();
    if (!id) throw new Error(`task ${i + 1} has no id`);
    if (seen.has(id)) throw new Error(`task id "${id}" is used twice`);
    seen.add(id);
    const deps = (typeof t.deps === "string" ? t.deps.split(",") : (t.deps ?? []))
      .map((d) => String(d).trim())
      .filter(Boolean);
    let progress = t.progress ?? 0;
    if (typeof progress !== "number" || !Number.isFinite(progress))
      throw new Error(`task "${id}": progress must be a number from 0 to 100`);
    progress = Math.max(0, Math.min(100, Math.round(progress)));
    if (t.days != null && (!Number.isInteger(t.days) || t.days < 0 || t.days > 10000))
      throw new Error(`task "${id}": days must be a whole number of working days`);
    return {
      id,
      name: String(t.name ?? id),
      group: t.group == null ? "" : String(t.group),
      owner: t.owner == null ? "" : String(t.owner),
      progress,
      deps,
      start: t.start == null ? null : parse(t.start, `task "${id}" start`),
      end: t.end == null ? null : parse(t.end, `task "${id}" end`),
      days: t.days ?? null,
      milestone: t.milestone === true || t.days === 0,
      index: i,
    };
  });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks)
    for (const d of t.deps) {
      if (!byId.has(d)) throw new Error(`task "${t.id}" depends on unknown task "${d}"`);
      if (d === t.id) throw new Error(`task "${t.id}" depends on itself`);
    }

  // Working days as an index from the anchor: the plan start, else the earliest task start,
  // else today. Index i is the i-th working day on or after the anchor.
  const starts = tasks.filter((t) => t.start != null).map((t) => /** @type {number} */ (t.start));
  const now = new Date();
  const today = opts.today
    ? parse(opts.today, "today")
    : Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const planStart = plan.start != null ? parse(plan.start, "start") : null;
  let anchor = planStart ?? (starts.length ? Math.min(...starts) : today);
  if (starts.length) anchor = Math.min(anchor, ...starts);
  const dates = [];
  for (let ms = anchor; dates.length === 0; ms += DAY) if (isWork(ms)) dates.push(ms);
  const at = (i) => {
    let guard = 0;
    while (dates.length <= i) {
      if (dates.length > 100000) throw new Error("the plan spans more than 100000 working days");
      let ms = dates[dates.length - 1] + DAY;
      while (!isWork(ms)) {
        ms += DAY;
        if (++guard > 400000) throw new Error("the calendar has no working days");
      }
      dates.push(ms);
    }
    return dates[i];
  };
  // The index of the first working day on or after ms (or, with back, on or before).
  const indexOf = (ms, back = false) => {
    let i = 0;
    while (at(i) < ms) i++;
    if (back && at(i) > ms) i--;
    return Math.max(0, i);
  };
  for (const t of tasks) {
    if (t.days == null)
      if (t.start != null && t.end != null) {
        if (t.end < t.start) throw new Error(`task "${t.id}" ends before it starts`);
        t.days = Math.max(1, indexOf(t.end, true) - indexOf(t.start) + 1);
      } else t.days = t.milestone ? 0 : 1;
    if (t.milestone) t.days = 0;
  }

  // Topological order (Kahn), in the plan's own order where there is a choice.
  const indeg = new Map(tasks.map((t) => [t.id, t.deps.length]));
  /** @type {Map<string, string[]>} */
  const succ = new Map(tasks.map((t) => [t.id, []]));
  for (const t of tasks) for (const d of t.deps) succ.get(d).push(t.id);
  const order = [];
  const ready = tasks.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (ready.length) {
    const id = /** @type {string} */ (ready.shift());
    order.push(id);
    for (const s of succ.get(id)) {
      indeg.set(s, indeg.get(s) - 1);
      if (indeg.get(s) === 0) ready.push(s);
    }
  }
  if (order.length < tasks.length) {
    const stuck = tasks.filter((t) => indeg.get(t.id) > 0).map((t) => t.id);
    throw new Error(`the dependencies form a cycle through: ${stuck.join(", ")}`);
  }

  const warnings = [];
  const es = new Map();
  const ef = new Map();
  for (const id of order) {
    const t = byId.get(id);
    // A task's own start, else the plan's start: an unconstrained task never begins before it.
    const own = t.start != null ? indexOf(t.start) : planStart != null ? indexOf(planStart) : 0;
    const after = t.deps.reduce((m, d) => Math.max(m, ef.get(d) + 1), 0);
    if (t.start != null && after > own)
      warnings.push(
        `"${t.id}" planned to start ${fmt(t.start)}, but its dependencies finish later: it starts ${fmt(at(after))}`,
      );
    const s = Math.max(own, after);
    es.set(id, s);
    ef.set(id, s + t.days - 1);
  }
  const lastIndex = Math.max(...tasks.map((t) => Math.max(ef.get(t.id), es.get(t.id) - 1)));
  const ls = new Map();
  const lf = new Map();
  for (const id of [...order].reverse()) {
    const t = byId.get(id);
    const f = succ.get(id).reduce((m, s) => Math.min(m, ls.get(s) - 1), lastIndex);
    lf.set(id, f);
    ls.set(id, f - t.days + 1);
  }
  const out = tasks.map((t) => {
    const s = es.get(t.id);
    const slack = ls.get(t.id) - s;
    return {
      id: t.id,
      name: t.name,
      group: t.group,
      owner: t.owner,
      progress: t.progress,
      deps: t.deps,
      days: t.days,
      milestone: t.milestone,
      start: fmt(at(s)),
      end: fmt(t.days ? at(ef.get(t.id)) : at(s)),
      es: s,
      ef: ef.get(t.id),
      ls: ls.get(t.id),
      lf: lf.get(t.id),
      slack,
      critical: slack === 0,
    };
  });
  const firstIndex = Math.min(...out.map((t) => t.es));
  // A milestone sits at the start of its day, so a trailing one ends the project there.
  const endIndex = Math.max(...out.map((t) => (t.milestone ? t.es : t.ef)));
  const critical = order.filter((id) => out[byId.get(id).index].critical);
  return {
    title: typeof plan.title === "string" ? plan.title : "",
    start: fmt(at(firstIndex)),
    end: fmt(at(Math.max(endIndex, firstIndex))),
    workingDays: Math.max(endIndex, firstIndex) - firstIndex + 1,
    workdays,
    holidays: [...holidays].sort(),
    tasks: out,
    criticalPath: critical,
    warnings,
  };
}

/** A forge batch plan as Gantt tasks: one working day per unit, its dependencies, its progress. */
export async function fromBatch(root, id, today) {
  const B = await import("./batch.js");
  const p = B.loadPlan(root, id);
  const st = B.status(root, id);
  const prog = new Map(
    st.units.map((u) => [u.unit, u.check === "pass" ? 100 : u.commits ? 50 : 0]),
  );
  return {
    title: `batch ${id}: ${p.change}`,
    start: today,
    tasks: p.units.map((u) => ({
      id: u.id,
      name: `${u.id} (${u.owns.length} file${u.owns.length === 1 ? "" : "s"})`,
      deps: u.dependsOn,
      days: 1,
      progress: prog.get(u.id) ?? 0,
      group: `batch ${id}`,
    })),
  };
}

/** The intent/ changes as Gantt tasks: intent, spec and plan per change, from their commit dates. */
export async function fromSdlc(root, today) {
  const S = await import("./sdlc.js");
  const { changes } = S.status(root);
  if (!changes.length) throw new Error("no intent/ changes here (forge sdlc intent starts one)");
  const day = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : null);
  const before = (d) =>
    new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const tasks = [];
  for (const c of changes) {
    const at = {
      intent: day(c.committed.intent),
      spec: day(c.committed.spec),
      plan: day(c.committed.plan),
    };
    const stages = ["intent", "spec", "plan"].filter((s) => at[s] || c.stage === s);
    stages.forEach((s, i) => {
      // Commit dates are history, not a plan, so no dependencies: each stage runs until the
      // day before the next one was committed, and the current stage runs until today.
      const start = at[s] ?? today;
      const next = stages[i + 1];
      const end = next ? (at[next] ? before(at[next]) : today) : s === "plan" ? start : today;
      tasks.push({
        id: `${c.change}/${s}`,
        name: `${s}.md`,
        start,
        // ISO dates compare as strings; Math.max would turn them into NaN.
        end: end.localeCompare(start) < 0 ? start : end,
        progress: next || s === "plan" ? 100 : 0,
        group: c.change,
      });
    });
  }
  return { title: "AI-SDLC changes", workdays: [0, 1, 2, 3, 4, 5, 6], tasks };
}

const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const sha = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

/** The page's stylesheet: light and dark tokens, with a fallback where light-dark() is missing. */
const CSS = `
:root {
  --bg-l: #fbfaf7; --bg-d: #15171a; --fg-l: #1f2328; --fg-d: #e6e3dc;
  --muted-l: #5d636b; --muted-d: #a2a7ad; --line-l: #e4e1d9; --line-d: #2c3036;
  --off-l: #f0ede5; --off-d: #1d2024; --bar-l: #3d6b8f; --bar-d: #7fb0d6;
  --done-l: #1f4766; --done-d: #b9d9f0; --crit-l: #b4442b; --crit-d: #f08c70;
  --today-l: #c2185b; --today-d: #ff7aa8; --sel-l: #e8b931; --sel-d: #f5d56a;
  --bg: var(--bg-l); --fg: var(--fg-l); --muted: var(--muted-l); --line: var(--line-l);
  --off: var(--off-l); --bar: var(--bar-l); --done: var(--done-l); --crit: var(--crit-l);
  --today: var(--today-l); --sel: var(--sel-l);
  @media (prefers-color-scheme: dark) {
    --bg: var(--bg-d); --fg: var(--fg-d); --muted: var(--muted-d); --line: var(--line-d);
    --off: var(--off-d); --bar: var(--bar-d); --done: var(--done-d); --crit: var(--crit-d);
    --today: var(--today-d); --sel: var(--sel-d);
  }
  @supports (color: light-dark(white, black)) {
    --bg: light-dark(var(--bg-l), var(--bg-d)); --fg: light-dark(var(--fg-l), var(--fg-d));
    --muted: light-dark(var(--muted-l), var(--muted-d)); --line: light-dark(var(--line-l), var(--line-d));
    --off: light-dark(var(--off-l), var(--off-d)); --bar: light-dark(var(--bar-l), var(--bar-d));
    --done: light-dark(var(--done-l), var(--done-d)); --crit: light-dark(var(--crit-l), var(--crit-d));
    --today: light-dark(var(--today-l), var(--today-d)); --sel: light-dark(var(--sel-l), var(--sel-d));
  }
  color-scheme: light dark;
  accent-color: var(--bar);
  --row: 36px; --label: min(260px, 42vw);
}
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.4 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--line); }
h1 { font-size: 17px; margin: 0; flex: 1 1 auto; }
.meta { color: var(--muted); }
.tools { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
button, select, input { font: inherit; color: inherit; }
.tools button, .tools select { padding: 4px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); }
.tools button:disabled { opacity: .5; }
details.help { padding: 0 16px; color: var(--muted); }
details.help summary { cursor: pointer; padding: 6px 0; }
.editor { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: end; padding: 8px 16px; border-bottom: 1px solid var(--line); }
.editor[hidden] { display: none; }
.editor label { display: grid; gap: 2px; color: var(--muted); font-size: 12px; }
.editor input { padding: 3px 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); }
.editor input[type=number] { width: 6em; }
.editor strong { align-self: center; }
.chart { position: relative; overflow: auto; max-height: calc(100dvh - 120px); }
@media (prefers-reduced-motion: no-preference) { .chart { scroll-behavior: smooth; } }
.grid { display: grid; grid-template-columns: var(--label) var(--tw); position: relative; }
.cell { height: var(--row); border-bottom: 1px solid var(--line); }
.label { position: sticky; left: 0; z-index: 3; background: var(--bg); border-right: 1px solid var(--line);
  display: flex; align-items: center; gap: 6px; padding: 0 10px; overflow: hidden; white-space: nowrap; }
.label .name { overflow: hidden; text-overflow: ellipsis; }
.label .who, .label .tag { color: var(--muted); font-size: 12px; }
.label .tag { color: var(--crit); }
.label.group { font-weight: 600; }
.head { position: sticky; top: 0; z-index: 4; background: var(--bg); }
.head.label { z-index: 5; font-weight: 600; }
.ticks { position: relative; overflow: hidden; }
.tick { position: absolute; top: 17px; bottom: 0; padding: 1px 4px; font-size: 11px; color: var(--muted); border-left: 1px solid var(--line); white-space: nowrap; }
.month { position: absolute; top: 0; padding: 1px 4px; font-size: 11px; font-weight: 600; white-space: nowrap; }
.track { position: relative; }
.off { position: absolute; top: 0; bottom: 0; background: var(--off); }
.bar { position: absolute; top: 7px; height: calc(var(--row) - 14px); border-radius: 5px; border: 1px solid var(--bar); padding: 0;
  background: color-mix(in srgb, var(--bar) 35%, var(--bg)); overflow: hidden; cursor: grab;
  touch-action: none; -webkit-user-select: none; user-select: none; }
.bar.critical { background: color-mix(in srgb, var(--crit) 30%, var(--bg)); border: 2px solid var(--crit); }
.bar .fill { position: absolute; inset: 0 auto 0 0; background: var(--bar); }
.bar.critical .fill { background: var(--crit); }
.bar.dragging { cursor: grabbing; opacity: .85; z-index: 6; }
.bar:focus-visible, .bar.selected { outline: 3px solid var(--sel); outline-offset: 2px; }
.bar .grip { position: absolute; top: 0; right: 0; width: 8px; height: 100%; cursor: ew-resize; }
.bar.milestone { width: 18px !important; height: 18px; top: 9px; border-radius: 2px; rotate: 45deg; background: var(--fg); border-color: var(--fg); }
.bar.milestone.critical { background: var(--crit); }
.summary { position: absolute; top: 14px; height: 8px; background: var(--muted); border-radius: 2px; opacity: .6; }
.arrows { position: absolute; left: var(--label); top: var(--row); pointer-events: none; z-index: 2; overflow: visible; }
.arrows path { fill: none; stroke: var(--muted); stroke-width: 1.5; }
.arrows path.critical { stroke: var(--crit); stroke-width: 2; }
.today { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--today); z-index: 2; pointer-events: none; }
.tip { position: fixed; z-index: 10; padding: 2px 6px; border-radius: 4px; background: var(--fg); color: var(--bg); font-size: 12px; pointer-events: none; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.warn { margin: 0; padding: 6px 16px; color: var(--crit); font-size: 13px; }
`;

/** The page's script: render from the plan, edit it, recompute, undo, export. */
const CLIENT = String.raw`
const plan = JSON.parse(document.getElementById("plan").textContent);
const $ = (s) => document.querySelector(s);
const DAY = 86400000;
const undo = [];
let state = plan;
let sched;
let zoom = "day";
let selected = null;
const live = $("#live");
const say = (m) => { live.textContent = m; setTimeout(() => { if (live.textContent === m) live.textContent = ""; }, 1500); };
const ms = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const nice = (d) => new Date(ms(d)).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const localToday = () => { const n = new Date(); return iso(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); };
const tasksOf = (p) => (Array.isArray(p) ? p : p.tasks);
const same = (t, id) => String(t.id).trim() === id;
const raw = (id) => tasksOf(state).find((t) => same(t, id));

function commit(mutate, message) {
  const before = JSON.stringify(state);
  const next = JSON.parse(before);
  try { mutate(next); computeSchedule(next, { today: localToday() }); }
  catch (e) { say(e.message); render(); return; }
  undo.push(before);
  if (undo.length > 100) undo.shift();
  state = next;
  render();
  if (message) say(message());
}

function setStart(id, date) {
  commit((p) => {
    const t = tasksOf(p).find((x) => same(x, id));
    const cur = sched.tasks.find((x) => x.id === id);
    t.days = cur.days; delete t.end; t.start = date;
    // Dragged before its dependencies allow: it follows them instead of keeping a stale date.
    const got = computeSchedule(p, { today: localToday() }).tasks.find((x) => x.id === id);
    if (got.start > date) delete t.start;
  }, () => { const t = sched.tasks.find((x) => x.id === id); return t.start === date ? t.name + " starts " + nice(t.start) : t.name + " cannot start before its dependencies finish: starts " + nice(t.start); });
}
function setDays(id, days) {
  commit((p) => {
    const t = tasksOf(p).find((x) => same(x, id));
    delete t.end; t.days = Math.max(1, days);
  }, () => { const t = sched.tasks.find((x) => x.id === id); return t.name + ": " + t.days + " working days, ends " + nice(t.end); });
}
// The next or previous working day from a date, by the plan's calendar.
function stepWork(date, dir) {
  const work = sched.workdays; const hol = new Set(sched.holidays);
  let t = ms(date);
  do t += dir * DAY; while (!work.includes(new Date(t).getUTCDay()) || hol.has(iso(t)));
  return iso(t);
}

function render() {
  sched = computeSchedule(state, { today: localToday() });
  const col = zoom === "day" ? 30 : 7;
  const row = 36;
  const first = ms(sched.start) - 3 * DAY;
  const last = ms(sched.end) + (zoom === "day" ? 10 : 28) * DAY;
  const span = Math.round((last - first) / DAY) + 1;
  const x = (d) => Math.round((ms(d) - first) / DAY) * col;
  document.title = (sched.title || "Plan") + " · Gantt";
  $("#title").textContent = sched.title || "Plan";
  $("#meta").textContent = nice(sched.start) + " → " + nice(sched.end) + " · " + sched.workingDays + " working days · critical path: " + sched.criticalPath.length + " task" + (sched.criticalPath.length === 1 ? "" : "s");
  $("#undo").disabled = undo.length === 0;
  $("#warn").textContent = sched.warnings.join(" · ");
  $("#warn").hidden = !sched.warnings.length;

  const rows = [];
  const groups = [];
  for (const t of sched.tasks) if (!groups.includes(t.group)) groups.push(t.group);
  for (const g of groups) {
    const members = sched.tasks.filter((t) => t.group === g);
    if (g) rows.push({ group: g, from: members.reduce((m, t) => (t.start < m ? t.start : m), members[0].start), to: members.reduce((m, t) => (t.end > m ? t.end : m), members[0].end) });
    for (const t of members) rows.push({ task: t });
  }
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.style.setProperty("--tw", span * col + "px");
  const cell = (cls, text) => { const d = document.createElement("div"); d.className = "cell " + cls; if (text != null) d.textContent = text; grid.append(d); return d; };
  cell("label head", "Task");
  const ticks = cell("ticks head");
  const off = [];
  let lastMonth = null;
  for (let i = 0; i < span; i++) {
    const t = first + i * DAY; const d = new Date(t);
    const day = d.getUTCDate();
    const work = sched.workdays.includes(d.getUTCDay()) && !sched.holidays.includes(iso(t));
    if (!work) off.push(i);
    // Two lines: the month where it starts (and at the left edge), then each day, or each
    // Monday when zoomed out to weeks.
    if (day === 1 || i === 0) {
      // A month that starts right after the left edge replaces the edge's label.
      if (lastMonth && i * col - lastMonth.at < 72) lastMonth.el.remove();
      const m = document.createElement("span");
      m.className = "month";
      m.style.left = i * col + "px";
      m.textContent = d.toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
      ticks.append(m);
      lastMonth = { el: m, at: i * col };
    }
    const label = zoom === "day" || d.getUTCDay() === 1 ? String(day) : null;
    if (label == null) continue;
    const k = document.createElement("span");
    k.className = "tick";
    k.style.left = i * col + "px";
    k.textContent = label;
    ticks.append(k);
  }
  const offStrips = (track) => { for (const i of off) { const s = document.createElement("div"); s.className = "off"; s.style.left = i * col + "px"; s.style.width = col + "px"; track.append(s); } };
  const yOf = new Map();
  rows.forEach((r, n) => {
    if (r.group) {
      const l = cell("label group"); l.textContent = r.group;
      const tr = cell("track"); offStrips(tr);
      const s = document.createElement("div"); s.className = "summary";
      s.style.left = x(r.from) + "px"; s.style.width = x(r.to) - x(r.from) + col + "px";
      tr.append(s);
      return;
    }
    const t = r.task;
    yOf.set(t.id, n);
    const l = cell("label");
    const name = document.createElement("span"); name.className = "name"; name.textContent = t.name; l.append(name);
    if (t.owner) { const w = document.createElement("span"); w.className = "who"; w.textContent = t.owner; l.append(w); }
    if (t.critical) { const c = document.createElement("span"); c.className = "tag"; c.textContent = "critical"; l.append(c); }
    const tr = cell("track"); offStrips(tr);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "bar" + (t.critical ? " critical" : "") + (t.milestone ? " milestone" : "") + (selected === t.id ? " selected" : "");
    b.dataset.id = t.id;
    b.style.left = x(t.start) + (t.milestone ? -9 : 0) + "px";
    b.style.width = x(t.end) - x(t.start) + col + "px";
    b.setAttribute("aria-label", t.name + (t.milestone ? ", milestone " + nice(t.start) : ", " + nice(t.start) + " to " + nice(t.end) + ", " + t.days + " working days, " + t.progress + "% done") + (t.critical ? ", on the critical path" : ", " + t.slack + " days of slack") + ". Arrow keys move it" + (t.milestone ? "" : ", Shift and arrow keys change its length") + ".");
    if (!t.milestone) {
      const f = document.createElement("span"); f.className = "fill"; f.style.width = t.progress + "%"; b.append(f);
      const g = document.createElement("span"); g.className = "grip"; b.append(g);
    }
    tr.append(b);
  });
  // Dependency arrows: from the end of each dependency to the start of the task.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "arrows");
  svg.setAttribute("width", String(span * col));
  svg.setAttribute("height", String(rows.length * row));
  svg.setAttribute("aria-hidden", "true");
  for (const t of sched.tasks)
    for (const d of t.deps) {
      const a = sched.tasks.find((s) => s.id === d);
      const x1 = x(a.end) + (a.milestone ? 0 : col); const y1 = yOf.get(a.id) * row + row / 2;
      const x2 = x(t.start) - (t.milestone ? 9 : 0); const y2 = yOf.get(t.id) * row + row / 2;
      // Room for an elbow: out, down, in. Back to back: out, down to the gap between the rows,
      // back left past the start, down, and in, so the line never doubles over itself.
      const route = x2 - x1 >= 14
        ? "M" + x1 + "," + y1 + " H" + (x1 + 7) + " V" + y2
        : "M" + x1 + "," + y1 + " h7 V" + (y2 + (y2 > y1 ? -row / 2 : row / 2)) + " H" + (x2 - 9) + " V" + y2;
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", route + " H" + (x2 - 1) + " m-5,-4 l5,4 l-5,4");
      if (a.critical && t.critical && a.ef + 1 === t.es) p.setAttribute("class", "critical");
      svg.append(p);
    }
  grid.append(svg);
  const today = localToday();
  if (ms(today) >= first && ms(today) <= last) {
    const line = document.createElement("div"); line.className = "today"; line.title = "today";
    line.style.left = "calc(var(--label) + " + (x(today) + col / 2) + "px)";
    grid.append(line);
  }
  const chart = $("#chart");
  const keep = { left: chart.scrollLeft, top: chart.scrollTop };
  chart.replaceChildren(grid);
  chart.scrollLeft = keep.left; chart.scrollTop = keep.top;
  editor();
  if (selected && document.activeElement === document.body) chart.querySelector('[data-id="' + CSS.escape(selected) + '"]')?.focus({ preventScroll: true });
}

function editor() {
  const ed = $("#editor");
  const t = selected && sched.tasks.find((x) => x.id === selected);
  ed.hidden = !t;
  if (!t) return;
  $("#ed-name").textContent = t.name;
  $("#ed-start").value = t.start;
  $("#ed-days").value = String(t.days);
  $("#ed-days").disabled = t.milestone;
  $("#ed-progress").value = String(t.progress);
}

// Pointer: drag a bar to move it, drag its right edge to change its length. The bar follows
// the pointer with a transform; the plan changes once, on release.
let drag = null;
$("#chart").addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".bar");
  if (!b || e.button !== 0) return;
  const t = sched.tasks.find((x) => x.id === b.dataset.id);
  drag = { b, t, x0: e.clientX, resize: e.target.classList.contains("grip"), moved: false, width: b.offsetWidth };
  b.setPointerCapture(e.pointerId);
});
$("#chart").addEventListener("pointermove", (e) => {
  if (!drag || !drag.b.hasPointerCapture(e.pointerId)) return;
  const dx = e.clientX - drag.x0;
  if (!drag.moved && Math.abs(dx) < 4) return;
  drag.moved = true;
  drag.b.classList.add("dragging");
  const col = zoom === "day" ? 30 : 7;
  const days = Math.round(dx / col);
  if (drag.resize) drag.b.style.width = Math.max(col, drag.width + days * col) + "px";
  else drag.b.style.translate = days * col + "px 0";
  drag.days = days;
  const tip = $("#tip");
  tip.hidden = false; tip.style.left = e.clientX + 12 + "px"; tip.style.top = e.clientY + 12 + "px";
  tip.textContent = drag.resize ? "ends " + nice(iso(ms(drag.t.end) + days * DAY)) : "starts " + nice(iso(ms(drag.t.start) + days * DAY));
});
$("#chart").addEventListener("lostpointercapture", () => {
  if (!drag) return;
  const { t, moved, resize, b } = drag;
  const days = drag.days || 0;
  drag = null;
  $("#tip").hidden = true;
  b.classList.remove("dragging");
  if (!moved) { selected = t.id; render(); return; }
  if (!days) { render(); return; }
  if (resize) {
    let end = iso(ms(t.end) + days * DAY);
    if (!t.milestone) setDays(t.id, workingBetween(t.start, end));
  } else {
    let start = iso(ms(t.start) + days * DAY);
    const work = sched.workdays; const hol = new Set(sched.holidays);
    while (!work.includes(new Date(ms(start)).getUTCDay()) || hol.has(start)) start = iso(ms(start) + DAY);
    selected = t.id;
    setStart(t.id, start);
  }
});
function workingBetween(a, b) {
  if (b < a) return 1;
  let n = 0; const work = sched.workdays; const hol = new Set(sched.holidays);
  for (let t = ms(a); t <= ms(b); t += DAY) if (work.includes(new Date(t).getUTCDay()) && !hol.has(iso(t))) n++;
  return Math.max(1, n);
}
$("#chart").addEventListener("keydown", (e) => {
  const b = e.target.closest(".bar");
  if (!b || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  e.preventDefault();
  const t = sched.tasks.find((x) => x.id === b.dataset.id);
  const dir = e.key === "ArrowRight" ? 1 : -1;
  selected = t.id;
  if (e.shiftKey && !t.milestone) setDays(t.id, t.days + dir);
  else setStart(t.id, stepWork(t.start, dir));
  $("#chart").querySelector('[data-id="' + CSS.escape(t.id) + '"]')?.focus({ preventScroll: true });
});
// Enter or Space on a focused bar opens the fields, the way to edit without dragging.
$("#chart").addEventListener("click", (e) => {
  const b = e.target.closest(".bar");
  if (!b || e.detail !== 0) return;
  selected = b.dataset.id; render(); $("#ed-start").focus();
});
$("#ed-start").addEventListener("change", (e) => { if (e.target.value) setStart(selected, e.target.value); });
$("#ed-days").addEventListener("change", (e) => { const n = parseInt(e.target.value, 10); if (n >= 1) setDays(selected, n); });
$("#ed-progress").addEventListener("change", (e) => {
  const n = Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0));
  commit((p) => { tasksOf(p).find((x) => same(x, selected)).progress = n; }, () => "progress " + n + "%");
});
$("#ed-close").addEventListener("click", () => { const id = selected; selected = null; render(); $("#chart").querySelector('[data-id="' + CSS.escape(id) + '"]')?.focus(); });
function doUndo() { if (!undo.length) return; state = JSON.parse(undo.pop()); render(); say("undone"); }
$("#undo").addEventListener("click", doUndo);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest("input")) { e.preventDefault(); doUndo(); }
});
$("#zoom").addEventListener("change", (e) => { zoom = e.target.value; render(); });
$("#today").addEventListener("click", () => { const line = $(".today"); if (line) $("#chart").scrollTo({ left: Math.max(0, line.offsetLeft - $("#chart").clientWidth / 2) }); else say("today is outside the plan"); });
$("#export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2) + "\n"], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = ((sched.title || "plan").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "plan") + ".json";
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  say("plan exported");
});
render();
`;

/**
 * The self-contained page. The plan is embedded as JSON (with `<` escaped), and a
 * Content-Security-Policy allows only this page's own script and style, so nothing loads.
 * @param {any} plan
 * @param {{today?: string}} [opts]
 */
export function toHtml(plan, opts = {}) {
  const s = computeSchedule(plan, opts); // throws on a bad plan before anything is written
  const title = s.title || "Plan";
  const json = JSON.stringify(plan)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  // The HTML parser turns CRLF into LF before the browser hashes an inline script, so the
  // hash is taken over LF-only text (a CRLF checkout would otherwise get a blank page).
  const lf = (t) => t.replace(/\r\n?/g, "\n");
  const script = lf(`\n${computeSchedule.toString()}\n${CLIENT}`);
  const style = lf(CSS);
  const csp = `default-src 'none'; script-src ${sha(script)}; style-src ${sha(style)}; img-src data:`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="generator" content="${GENERATOR}">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${esc(title)} · Gantt</title>
<style>${style}</style>
</head>
<body>
<header>
  <h1 id="title">${esc(title)}</h1>
  <span class="meta" id="meta">${esc(s.start)} → ${esc(s.end)}</span>
  <div class="tools">
    <label>Zoom <select id="zoom"><option value="day">Days</option><option value="week">Weeks</option></select></label>
    <button type="button" id="today">Today</button>
    <button type="button" id="undo" disabled>Undo</button>
    <button type="button" id="export">Export JSON</button>
  </div>
</header>
<details class="help"><summary>How to edit</summary>
  <p>Drag a bar to move it, or drag its right edge to change its length. Click a bar to edit its start, length and progress in the fields above the chart.
  With a bar focused, the arrow keys move it one working day and Shift with the arrow keys changes its length. Ctrl+Z (Cmd+Z) undoes. Moving a task moves the tasks that depend on it; a task cannot start before its dependencies finish. Export JSON saves the edited plan.</p>
</details>
<p class="warn" id="warn" hidden></p>
<section class="editor" id="editor" aria-label="Selected task" hidden>
  <strong id="ed-name"></strong>
  <label>Start <input type="date" id="ed-start"></label>
  <label>Working days <input type="number" id="ed-days" min="1" step="1"></label>
  <label>Progress % <input type="number" id="ed-progress" min="0" max="100" step="5"></label>
  <button type="button" id="ed-close">Done</button>
</section>
<main class="chart" id="chart" aria-label="Gantt chart"><noscript><p class="warn">The chart needs JavaScript. The plan is in this file as JSON.</p></noscript></main>
<div class="tip" id="tip" hidden></div>
<div class="visually-hidden" id="live" aria-live="polite"></div>
<script type="application/json" id="plan">${json}</script>
<script>${script}</script>
</body>
</html>
`;
}

/** True when `file` is missing, or is a page this command wrote (and may be replaced). */
export function mayWrite(file) {
  if (!existsSync(file)) return true;
  return readFileSync(file, "utf8").includes(`<meta name="generator" content="${GENERATOR}">`);
}
