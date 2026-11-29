// forge quota plan — which task to do next, on which agent and model, so the work finishes
// before a usage limit does. The rules, deterministic and explained per task:
//   - a task starts only when its estimated cost, with a 30% margin, fits under the wrap-up line
//     (85%) of every window of that agent; otherwise a cheaper model, another agent with room,
//     or after the reset;
//   - at 85% the agent finishes what it holds and checkpoints; nothing large starts;
//   - room that a reset would throw away goes to small tasks first (use it, not lose it);
//   - Fable only for tasks marked hard and worth it, and within its share of the weekly limit;
//   - a task another session holds a live claim on is left alone.
// Costs start as size-class guesses (labelled as such) and are replaced by what finished tasks
// actually used once three of a size are on record.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { priceOf } from "./model_tiers.js";

export const WRAP_AT = 85;
export const STOP_AT = 95;
export const MARGIN = 1.3;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
export const LEASE_MS = 3 * HOUR;

/** Default cost of a task in percent of a window, by size, for a mid-tier model (a guess). */
export const SIZE_COST = {
  S: { "5h": 3, "7d": 0.5, day: 2 },
  M: { "5h": 10, "7d": 1.5, day: 6 },
  L: { "5h": 30, "7d": 5, day: 20 },
};
/** How long a task of each size usually runs (a guess), for "after the reset" decisions. */
export const SIZE_MINUTES = { S: 15, M: 45, L: 120 };

/** The agents and models forge can route to. Capability: 1 light, 2 standard, 3 strong, 4 top. */
export function defaultAgents() {
  const sonnet = priceOf("sonnet")?.outCost || 15;
  const weight = (fam) => Math.max(0.1, (priceOf(fam)?.outCost || sonnet) / sonnet);
  return {
    claude: [
      { model: "haiku", capability: 1, weight: weight("haiku") },
      { model: "sonnet", capability: 2, weight: 1 },
      { model: "opus", capability: 3, weight: weight("opus") },
      { model: "fable", capability: 4, weight: weight("fable"), fable: true },
    ],
    codex: [{ model: "default", capability: 3, weight: 1 }],
    gemini: [{ model: "default", capability: 2, weight: 1 }],
    kimi: [{ model: "default", capability: 2, weight: 1 }],
  };
}

// ── The queue ───────────────────────────────────────────────────────────────

const QUEUE = join(".forge", "quota", "queue.json");
const CLAIMS = join(".forge", "quota", "claims.jsonl");

/** @typedef {{id: string, title: string, value: number, size: "S"|"M"|"L", hard: boolean,
 *   approved: boolean, done: boolean, agent?: string, notes?: string, added: string,
 *   status?: string, branch?: string, ran?: string}} Task */

/** @returns {Task[]} */
export function readQueue(root) {
  try {
    const q = JSON.parse(readFileSync(join(root, QUEUE), "utf8"));
    return Array.isArray(q?.tasks) ? q.tasks : [];
  } catch {
    return [];
  }
}

function writeQueue(root, tasks) {
  const file = join(root, QUEUE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`);
}

const nextId = (tasks) =>
  `q${String(tasks.reduce((m, t) => Math.max(m, Number(t.id.slice(1)) || 0), 0) + 1).padStart(3, "0")}`;

/**
 * Add a task. Not approved unless asked: the autopilot runs only approved tasks.
 * @param {string} root
 * @param {string} title
 * @param {{value?: number, size?: string, hard?: boolean, approved?: boolean, agent?: string, notes?: string}} [o]
 */
export function addTask(root, title, o = {}) {
  const t = String(title).replace(/\s+/g, " ").trim().slice(0, 300);
  if (!t) throw new Error("a task needs a title");
  const value = o.value ?? 3;
  if (!(Number.isInteger(value) && value >= 1 && value <= 5)) throw new Error("--value is 1 to 5");
  const size = (o.size ?? "M").toUpperCase();
  if (!["S", "M", "L"].includes(size)) throw new Error("--size is S, M or L");
  if (o.agent && !Object.hasOwn(defaultAgents(), o.agent))
    throw new Error(`unknown agent ${o.agent}`);
  const tasks = readQueue(root);
  /** @type {Task} */
  const task = {
    id: nextId(tasks),
    title: t,
    value,
    size: /** @type {"S"|"M"|"L"} */ (size),
    hard: Boolean(o.hard),
    approved: Boolean(o.approved),
    done: false,
    ...(o.agent ? { agent: o.agent } : {}),
    ...(o.notes ? { notes: String(o.notes).slice(0, 2000) } : {}),
    added: new Date().toISOString(),
  };
  tasks.push(task);
  writeQueue(root, tasks);
  return task;
}

/** Set fields on one task (approve, done, value...). */
export function updateTask(root, id, patch) {
  const tasks = readQueue(root);
  const t = tasks.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id} in the queue`);
  Object.assign(t, patch);
  writeQueue(root, tasks);
  return t;
}

/**
 * Add the open tasks of a forge sdlc change (tasks.md), in order, as queue tasks; ones already
 * queued (same title) are skipped. Earlier tasks get a higher value, so the order holds.
 * @param {string} root
 * @param {{id: string, text: string, done: boolean}[]} open tasks from readTasks
 */
export function importTasks(root, open) {
  const have = new Set(readQueue(root).map((t) => t.title));
  const added = [];
  open.forEach((t, i) => {
    const title = `${t.id} ${t.text}`.slice(0, 300);
    if (t.done || have.has(title)) return;
    added.push(addTask(root, title, { value: Math.max(1, 5 - Math.floor(i / 3)), size: "M" }));
  });
  return added;
}

// ── Claims: one session per task ───────────────────────────────────────────

/** Record a claim event: claimed (with a lease), released, done or checkpointed. */
export function claim(root, task, by, state = "claimed", { now = Date.now(), usage = null } = {}) {
  if (!["claimed", "released", "done", "checkpointed"].includes(state))
    throw new Error(`bad claim state ${state}`);
  const file = join(root, CLAIMS);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(
    file,
    `${JSON.stringify({ at: new Date(now).toISOString(), task, by: String(by).slice(0, 120), state, until: state === "claimed" ? new Date(now + LEASE_MS).toISOString() : null, ...(usage ? { usage } : {}) })}\n`,
  );
}

/** The live claims: the latest event per task, when it is an unexpired claim. */
export function liveClaims(root, now = Date.now()) {
  /** @type {Map<string, any>} */
  const last = new Map();
  if (!existsSync(join(root, CLAIMS))) return last;
  for (const line of readFileSync(join(root, CLAIMS), "utf8").split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (typeof e.task === "string") last.set(e.task, e);
    } catch {}
  }
  for (const [k, e] of last)
    if (e.state !== "claimed" || Date.parse(e.until) <= now) last.delete(k);
  return last;
}

/**
 * What finished tasks actually used, per agent, window and size: the median of the recorded
 * usage deltas once there are three, else null.
 */
export function learnedCost(root, agent, window, size) {
  if (!existsSync(join(root, CLAIMS))) return null;
  const sizes = new Map(readQueue(root).map((t) => [t.id, t.size]));
  const deltas = [];
  for (const line of readFileSync(join(root, CLAIMS), "utf8").split("\n")) {
    try {
      const e = JSON.parse(line);
      const d = e?.usage?.[agent]?.[window];
      if (e.state === "done" && sizes.get(e.task) === size && Number.isFinite(d) && d >= 0)
        deltas.push(d);
    } catch {}
  }
  if (deltas.length < 3) return null;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

// ── The decision ───────────────────────────────────────────────────────────

const fmtTime = (t) => (t ? new Date(t).toISOString().slice(11, 16) : "?");

/**
 * Plan the queue against the windows. Pure: everything it reads is passed in.
 * @param {{windows: any[], tasks: Task[], claims?: Map<string, any>, now?: number,
 *   agents?: Record<string, {model: string, capability: number, weight: number, fable?: boolean}[]>,
 *   me?: string, approvedOnly?: boolean, cost?: (agent: string, window: string, size: string) => number|null}} o
 */
export function planQuota({
  windows,
  tasks,
  claims = new Map(),
  now = Date.now(),
  agents = defaultAgents(),
  me = "",
  approvedOnly = false,
  cost,
}) {
  /** @type {Record<string, any[]>} */
  const byAgent = {};
  for (const w of windows) (byAgent[w.agent] ??= []).push(w);
  // Room left per agent and window, used up as tasks are assigned.
  /** @type {Record<string, Record<string, number>>} */
  const room = {};
  for (const [a, ws] of Object.entries(byAgent))
    room[a] = Object.fromEntries(ws.filter((w) => w.used !== null).map((w) => [w.window, w.used]));
  // Only agents with a window on record, or with no windows at all but configured, are offered.
  const offered = Object.keys(agents).filter((a) =>
    byAgent[a]?.some((w) => w.window !== "7d fable"),
  );
  const advice = [];
  for (const w of windows) {
    if (w.used === null || w.window === "7d fable") continue;
    const until = w.resetsAt ? ` (resets ${fmtTime(w.resetsAt)} UTC)` : "";
    if (w.used >= STOP_AT)
      advice.push(
        `${w.agent} ${w.window} at ${w.used}%${until}: stop starting work there; checkpoint what is open with \`forge handoff\`.`,
      );
    else if (w.used >= WRAP_AT)
      advice.push(
        `${w.agent} ${w.window} at ${w.used}%${until}: finish the task in hand and checkpoint; start nothing large.`,
      );
    else if (w.resetsAt && w.resetsAt - now < HOUR && w.used < 70)
      advice.push(
        `${w.agent} ${w.window} resets ${fmtTime(w.resetsAt)} UTC with ${Math.round(100 - w.used)}% unused: give it small tasks now.`,
      );
  }
  const costOf = (agent, window, size, weight) => {
    const learned = cost ? cost(agent, window, size) : null;
    const base =
      learned ??
      SIZE_COST[size][window] ??
      SIZE_COST[size][window.split(" ")[0]] ??
      SIZE_COST[size]["5h"];
    return { pct: base * weight * MARGIN, learned: learned !== null };
  };
  // A task whose run waits for review is not run again; one a run left partly done comes first.
  const open = tasks.filter(
    (t) => !t.done && t.status !== "review" && (!approvedOnly || t.approved),
  );
  const scored = [];
  const skipped = [];
  for (const t of open) {
    const c = claims.get(t.id);
    if (c && c.by !== me) {
      skipped.push({
        task: t,
        why: `claimed by ${c.by} until ${fmtTime(Date.parse(c.until))} UTC`,
      });
      continue;
    }
    const need = t.hard ? 3 : t.size === "S" ? 1 : 2;
    let best = null;
    const why = [];
    for (const agent of t.agent ? [t.agent] : offered) {
      const ws = (byAgent[agent] ?? []).filter((w) => w.window !== "7d fable" && w.used !== null);
      for (const m of (agents[agent] ?? [])
        .filter((x) => x.capability >= need)
        .sort((x, y) => x.weight - y.weight)) {
        if (m.fable && !(t.hard && t.value >= 4)) continue;
        let fits = true;
        let after = null;
        let scarce = 0;
        let learned = false;
        for (const w of ws) {
          const { pct, learned: l } = costOf(agent, w.window, t.size, m.weight);
          learned ||= l;
          const used = room[agent]?.[w.window] ?? w.used;
          scarce = Math.max(scarce, pct / Math.max(1, WRAP_AT - used));
          if (used + pct <= WRAP_AT) continue;
          // It does not fit now; it fits in a fresh window, so it waits for this one's reset.
          if (w.resetsAt && pct <= WRAP_AT) after = Math.max(after ?? 0, w.resetsAt);
          else fits = false;
        }
        if (m.fable) {
          const f = (byAgent[agent] ?? []).find((w) => w.window === "7d fable");
          const fpct = costOf(agent, "7d", t.size, m.weight).pct;
          if (f && f.used !== null && f.used + fpct > (f.cap ?? 50)) {
            why.push("Fable's weekly share is used up");
            fits = false;
          }
        }
        if (!fits) {
          why.push(`${agent}/${m.model} would pass ${WRAP_AT}%`);
          continue;
        }
        if (!ws.length) why.push(`${agent} has no window on record`);
        // Room a reset would throw away counts double: use it before it goes.
        const expiring = ws.some((w) => w.resetsAt && w.resetsAt - now < 2 * HOUR && w.used < 70);
        const mine = c && c.by === me;
        const partial = t.status === "partial";
        const score =
          (t.value * (mine || partial ? 3 : 1) * (expiring ? 1.5 : 1)) / Math.max(0.05, scarce);
        if (!best || score > best.score)
          best = { agent, model: m.model, score, after, learned, scarce };
        break; // the cheapest capable model that fits on this agent
      }
    }
    if (best) scored.push({ task: t, ...best });
    else
      skipped.push({
        task: t,
        why: [...new Set(why)].join("; ") || "no agent with a window on record",
      });
  }
  scored.sort((a, b) => (a.after ? 1 : 0) - (b.after ? 1 : 0) || b.score - a.score);
  // Hand out in order, taking each task's cost from the room left.
  const assigned = [];
  for (const s of scored) {
    const m = (agents[s.agent] ?? []).find((x) => x.model === s.model);
    const ws = (byAgent[s.agent] ?? []).filter((w) => w.window !== "7d fable" && w.used !== null);
    let fits = true;
    for (const w of ws) {
      const used = room[s.agent]?.[w.window] ?? w.used;
      if (!s.after && used + costOf(s.agent, w.window, s.task.size, m?.weight ?? 1).pct > WRAP_AT)
        fits = false;
    }
    if (!fits) {
      skipped.push({ task: s.task, why: `no room left on ${s.agent} after higher-value tasks` });
      continue;
    }
    for (const w of ws) {
      if (s.after) continue;
      room[s.agent][w.window] =
        (room[s.agent][w.window] ?? w.used) +
        costOf(s.agent, w.window, s.task.size, m?.weight ?? 1).pct;
    }
    assigned.push({
      task: s.task,
      agent: s.agent,
      model: s.model,
      when: s.after ? `after ${fmtTime(s.after)} UTC` : "now",
      estimate: s.learned ? "learned" : "size guess",
      why: `${s.task.hard ? "hard" : `size ${s.task.size}`}, value ${s.task.value}; ${s.agent}/${s.model} is the lightest model that fits`,
    });
  }
  return { assigned, skipped, advice, next: assigned.find((a) => a.when === "now") ?? null };
}
