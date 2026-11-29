// forge quota — how much of each coding agent's plan limits is left, read from what the agents
// themselves write on this machine. Nothing is fetched and no private endpoint is called:
//   - Claude Code: the status line receives `rate_limits.five_hour` and `.seven_day`
//     (`used_percentage`, `resets_at`, since v2.1.80); forge's status line saves each change to
//     <state>/usage/claude.jsonl. A 429 also lands in the transcript with
//     `rateLimits: {rateLimitType, resetsAt}`: that window is full until it resets.
//   - Claude Fable 5.2 has no local field: on Max/Ultra it draws from the weekly limit (up to
//     half of it), so its share is estimated from this week's transcripts, weighted by price.
//   - Codex: the newest rollout's `token_count.rate_limits.primary/secondary`
//     (`used_percent`, `window_minutes`, `resets_at`).
//   - Gemini CLI and Kimi fetch their quota over the network only (/stats, /usage), so a value
//     read there is recorded with `forge quota note` and shown as reported.
// Every window says where its number came from and whether it is exact or an estimate.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { priceOf } from "./model_tiers.js";
import { claudeProjectsDir } from "./transcripts.js";
import { userStateDir } from "./util.js";

export const AGENTS = ["claude", "codex", "gemini", "kimi"];
const HOUR = 3600000;
const DAY = 24 * HOUR;
/** Snapshot files stay small: past this size the oldest half is dropped. */
const MAX_SNAPSHOT_BYTES = 512 * 1024;
/** A status line fires on every turn; a value that did not change is saved at most this often. */
const SAME_VALUE_EVERY_MS = 10 * 60000;
/** Transcripts and rollouts are read only this far back, and only their last bytes for limits. */
const LOOKBACK_MS = 8 * DAY;
const TAIL_BYTES = 512 * 1024;
const MAX_TRANSCRIPT_BYTES = 150 * 1024 * 1024;

/** Where forge keeps usage snapshots: the account's limits are per user, not per repo. */
export const usageDir = () => join(userStateDir(), "usage");

/** A short, stable label for a window length in minutes. */
export function windowLabel(minutes) {
  if (minutes === 300) return "5h";
  if (minutes === 10080) return "7d";
  if (minutes === 1440) return "day";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

const CLAUDE_WINDOWS = {
  five_hour: { label: "5h", minutes: 300 },
  seven_day: { label: "7d", minutes: 10080 },
  seven_day_opus: { label: "7d opus", minutes: 10080 },
  seven_day_sonnet: { label: "7d sonnet", minutes: 10080 },
};

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function appendBounded(file, line) {
  mkdirSync(join(file, ".."), { recursive: true });
  appendFileSync(file, `${line}\n`);
  try {
    if (statSync(file).size > MAX_SNAPSHOT_BYTES) {
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      writeFileSync(file, `${lines.slice(Math.floor(lines.length / 2)).join("\n")}\n`);
    }
  } catch {
    // keeping the file small is housekeeping; a failure here loses nothing that matters
  }
}

function lastLine(file) {
  try {
    const lines = readTail(file, 64 * 1024)
      .split("\n")
      .filter(Boolean);
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch {
    return null;
  }
}

/** The last `bytes` of a file as text (the whole file when it is smaller). */
function readTail(file, bytes) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    let pos = 0;
    while (pos < len) {
      const n = readSync(fd, buf, pos, len - pos, size - len + pos);
      if (!n) break;
      pos += n;
    }
    const text = buf.subarray(0, pos).toString("utf8");
    // A tail starts mid-line: drop the partial first line.
    return len < size ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/**
 * Save Claude Code's `rate_limits` from one status-line input, when it changed or every ten
 * minutes. Pure apart from the file; never throws (a status line must not break).
 * @param {any} input the status line's stdin JSON
 * @param {{dir?: string, now?: number}} [o]
 * @returns {boolean} whether a snapshot was written
 */
export function saveClaudeSnapshot(input, { dir = usageDir(), now = Date.now() } = {}) {
  try {
    const rl = input?.rate_limits;
    if (!rl || typeof rl !== "object") return false;
    /** @type {Record<string, {used: number, resetsAt: number}>} */
    const windows = {};
    for (const [key, v] of Object.entries(rl)) {
      const used = num(v?.used_percentage);
      const resets = num(v?.resets_at);
      if (used === null || resets === null) continue;
      windows[key] = { used: Math.round(used * 10) / 10, resetsAt: resets * 1000 };
    }
    if (!Object.keys(windows).length) return false;
    const file = join(dir, "claude.jsonl");
    const prev = lastLine(file);
    const same = prev && JSON.stringify(prev.windows) === JSON.stringify(windows);
    if (same && now - Date.parse(prev.at) < SAME_VALUE_EVERY_MS) return false;
    const model = typeof input?.model?.id === "string" ? input.model.id.slice(0, 80) : undefined;
    appendBounded(file, JSON.stringify({ at: new Date(now).toISOString(), model, windows }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Record a value read by hand (Gemini's /stats, Kimi's /usage, or any agent's own screen).
 * @param {string} agent
 * @param {string} window a label such as 5h, 7d or day
 * @param {number} used percent used, 0-100
 * @param {{resetsAt?: number|null, dir?: string, now?: number}} [o]
 */
export function noteSnapshot(
  agent,
  window,
  used,
  { resetsAt = null, dir = usageDir(), now = Date.now() } = {},
) {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(agent))
    throw new Error("the agent is a short lower-case name");
  if (!/^[a-z0-9 -]{1,20}$/i.test(window))
    throw new Error("the window is a label such as 5h, 7d or day");
  // A value read off a CLI's own screen: 0 to 100.
  if (!(Number.isFinite(used) && used >= 0 && used <= 100))
    throw new Error("used is a percentage, 0 to 100");
  // A value with no reset time would read as current forever; the CLI shows the time, so ask.
  if (resetsAt === null) throw new Error("say when the window resets (--resets)");
  if (!(Number.isFinite(resetsAt) && resetsAt > now))
    throw new Error("the reset time is in the past");
  appendBounded(
    join(dir, "reported.jsonl"),
    JSON.stringify({ at: new Date(now).toISOString(), agent, window, used, resetsAt }),
  );
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a torn line is skipped
    }
  }
  return out;
}

/**
 * Every snapshot as one flat list of {agent, window, used, resetsAt, at, source, minutes}.
 * @param {string} dir
 */
export function readSnapshots(dir = usageDir()) {
  const out = [];
  for (const s of readJsonl(join(dir, "claude.jsonl"))) {
    const at = Date.parse(s.at);
    if (!Number.isFinite(at) || !s.windows) continue;
    for (const [key, w] of Object.entries(s.windows)) {
      const meta = CLAUDE_WINDOWS[key] ?? { label: key.replace(/_/g, " "), minutes: null };
      out.push({
        agent: "claude",
        window: meta.label,
        minutes: meta.minutes,
        used: num(w?.used),
        resetsAt: num(w?.resetsAt),
        at,
        source: "status line",
        exact: true,
      });
    }
  }
  for (const s of readJsonl(join(dir, "reported.jsonl"))) {
    const at = Date.parse(s.at);
    if (!Number.isFinite(at)) continue;
    out.push({
      agent: String(s.agent),
      window: String(s.window),
      minutes: null,
      used: num(s.used),
      resetsAt: num(s.resetsAt),
      at,
      source: "reported",
      exact: false,
    });
  }
  return out.filter((s) => s.used !== null);
}

/** Recent files under `dir` (recursively), newest first, modified after `since`. */
function recentFiles(dir, since, test) {
  const out = [];
  const walk = (d, depth) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 5) walk(p, depth + 1);
      else if (e.isFile() && test(e.name)) {
        try {
          const m = statSync(p).mtimeMs;
          if (m >= since) out.push({ file: p, mtime: m });
        } catch {}
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Find an object with `rateLimitType` and `resetsAt` anywhere in a parsed entry. */
function findRateLimits(v, depth = 0) {
  if (!v || typeof v !== "object" || depth > 6) return null;
  if (typeof v.rateLimitType === "string" && num(v.resetsAt) !== null) return v;
  for (const x of Object.values(v)) {
    const hit = findRateLimits(x, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Limits Claude Code hit, from the transcripts' 429 entries: each window is full until it resets.
 * @param {{projectsDir?: string, now?: number}} [o]
 * @returns {{window: string, minutes: number|null, resetsAt: number, at: number}[]}
 */
export function claudeLimitHits({ projectsDir = claudeProjectsDir(), now = Date.now() } = {}) {
  /** @type {Map<string, {window: string, minutes: number|null, resetsAt: number, at: number}>} */
  const latest = new Map();
  for (const { file } of recentFiles(projectsDir, now - LOOKBACK_MS, (n) => n.endsWith(".jsonl"))) {
    let text;
    try {
      text = readTail(file, TAIL_BYTES);
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.includes('"rateLimits"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const rl = findRateLimits(entry);
      if (!rl) continue;
      const meta = CLAUDE_WINDOWS[rl.rateLimitType] ?? { label: rl.rateLimitType, minutes: null };
      const resetsAt = rl.resetsAt * 1000;
      const at = Date.parse(entry.timestamp) || 0;
      const prev = latest.get(meta.label);
      if (!prev || resetsAt > prev.resetsAt)
        latest.set(meta.label, { window: meta.label, minutes: meta.minutes, resetsAt, at });
    }
  }
  return [...latest.values()];
}

/** The model family of a model id, or null. */
export const familyOf = (model) =>
  String(model ?? "").match(/fable|opus|sonnet|haiku/)?.[0] ?? null;

/**
 * Claude Fable's share of this week's Claude usage, estimated from the transcripts: tokens per
 * model family weighted by price, since Fable draws from the weekly limit faster than the rest.
 * @param {{projectsDir?: string, now?: number}} [o]
 */
export function fableShare({ projectsDir = claudeProjectsDir(), now = Date.now() } = {}) {
  const since = now - 7 * DAY;
  /** @type {Record<string, number>} */
  const byFamily = {};
  const seen = new Set();
  let bytes = 0;
  for (const { file } of recentFiles(projectsDir, since, (n) => n.endsWith(".jsonl"))) {
    let text;
    try {
      const size = statSync(file).size;
      if (bytes + size > MAX_TRANSCRIPT_BYTES) break;
      bytes += size;
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const t = Date.parse(e.timestamp);
      if (e.type !== "assistant" || !(t >= since)) continue;
      const id = e.message?.id ?? e.uuid;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const fam = familyOf(e.message?.model);
      const u = e.message?.usage;
      if (!fam || !u) continue;
      const p = priceOf(fam) ?? { inCost: 0, outCost: 0 };
      const cost =
        ((num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0)) * p.inCost +
        (num(u.output_tokens) ?? 0) * p.outCost;
      byFamily[fam] = (byFamily[fam] ?? 0) + cost;
    }
  }
  const total = Object.values(byFamily).reduce((a, b) => a + b, 0);
  return { share: total ? (byFamily.fable ?? 0) / total : 0, weighted: byFamily, since };
}

/**
 * Codex's windows from the newest rollout that carries them.
 * @param {{sessionsDir?: string, now?: number}} [o]
 */
export function codexWindows({
  sessionsDir = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"),
  now = Date.now(),
} = {}) {
  for (const { file } of recentFiles(sessionsDir, now - LOOKBACK_MS, (n) =>
    /^rollout-.*\.jsonl$/.test(n),
  ).slice(0, 12)) {
    let text;
    try {
      text = readTail(file, TAIL_BYTES);
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limits"')) continue;
      let e;
      try {
        e = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      const rl = e?.payload?.rate_limits;
      if (!rl || typeof rl !== "object") continue;
      const at = Date.parse(e.timestamp) || now;
      const out = [];
      for (const key of ["primary", "secondary"]) {
        const w = rl[key];
        const used = num(w?.used_percent);
        const minutes = num(w?.window_minutes);
        if (used === null || minutes === null) continue;
        const resets = num(w?.resets_at);
        out.push({
          agent: "codex",
          window: windowLabel(minutes),
          minutes,
          used,
          resetsAt: resets === null ? null : resets * 1000,
          at,
          source: "rollout",
          exact: true,
        });
      }
      if (out.length)
        return { windows: out, plan: typeof rl.plan_type === "string" ? rl.plan_type : null };
    }
  }
  return { windows: [], plan: null };
}

/**
 * Burn rate in percent per hour, from snapshots of the same window instance (same reset time)
 * in the last hour; null when there are not two points.
 */
export function burnRate(snaps, now) {
  const recent = snaps.filter((s) => s.at >= now - HOUR).sort((a, b) => a.at - b.at);
  if (recent.length < 2) return null;
  const a = recent[0];
  const b = recent[recent.length - 1];
  const hours = (b.at - a.at) / HOUR;
  if (hours < 5 / 60) return null;
  return Math.max(0, (b.used - a.used) / hours);
}

/**
 * One window's state now: a window whose reset time passed starts again at 0; a limit hit
 * counts as 100% until it resets. Projection: when 100% is reached at the current burn rate, and
 * how much would be left unused at reset.
 * @param {{agent: string, window: string, minutes: number|null, used: number, resetsAt: number|null, at: number, source: string, exact: boolean}} latest
 * @param {number|null} rate percent per hour
 * @param {number} now
 */
export function project(latest, rate, now) {
  const reset = latest.resetsAt !== null && latest.resetsAt <= now;
  const used = reset ? 0 : latest.used;
  const resetsAt = reset ? null : latest.resetsAt;
  const left = Math.max(0, 100 - used);
  const hitsAt = rate && rate > 0 ? now + (left / rate) * HOUR : null;
  const atReset =
    resetsAt !== null && rate !== null
      ? Math.min(100, used + rate * ((resetsAt - now) / HOUR))
      : null;
  let verdict;
  if (used >= 100) verdict = "full";
  else if (hitsAt !== null && (resetsAt === null || hitsAt < resetsAt))
    verdict = "runs out before reset";
  else if (atReset !== null && atReset < 80) verdict = "headroom left at reset";
  else verdict = "on track";
  return { ...latest, used, resetsAt, rate, hitsAt, atReset, verdict, wasReset: reset };
}

/**
 * Every agent's windows now.
 * @param {{now?: number, dir?: string, projectsDir?: string, codexDir?: string, fable?: boolean}} [o]
 */
export function quotaStatus({
  now = Date.now(),
  dir = usageDir(),
  projectsDir,
  codexDir,
  fable = true,
} = {}) {
  /** @type {Map<string, any[]>} */
  const byKey = new Map();
  const put = (s) => {
    const k = `${s.agent}|${s.window}`;
    const list = byKey.get(k) ?? [];
    list.push(s);
    byKey.set(k, list);
  };
  for (const s of readSnapshots(dir)) put(s);
  const codex = codexWindows({ now, ...(codexDir ? { sessionsDir: codexDir } : {}) });
  for (const s of codex.windows) put(s);
  const windows = [];
  for (const list of byKey.values()) {
    list.sort((a, b) => a.at - b.at);
    const latest = list[list.length - 1];
    const sameInstance = list.filter((s) => s.resetsAt === latest.resetsAt);
    windows.push(project(latest, burnRate(sameInstance, now), now));
  }
  // A 429 in a transcript: that window is full until it resets, whatever the last snapshot said.
  const hits = claudeLimitHits({ now, ...(projectsDir ? { projectsDir } : {}) });
  for (const h of hits) {
    if (h.resetsAt <= now) continue;
    const i = windows.findIndex((w) => w.agent === "claude" && w.window === h.window);
    const full = {
      agent: "claude",
      window: h.window,
      minutes: h.minutes,
      used: 100,
      resetsAt: h.resetsAt,
      at: h.at,
      source: "limit hit",
      exact: true,
      rate: null,
      hitsAt: h.at,
      atReset: 100,
      verdict: "full",
      wasReset: false,
    };
    if (i < 0) windows.push(full);
    else if (h.at >= windows[i].at) windows[i] = full;
  }
  const notes = [];
  const weekly = windows.find((w) => w.agent === "claude" && w.window === "7d");
  if (fable) {
    const f = fableShare({ now, ...(projectsDir ? { projectsDir } : {}) });
    if (f.share > 0)
      windows.push({
        agent: "claude",
        window: "7d fable",
        minutes: 10080,
        // Fable may use up to half the weekly limit on Max and Ultra; this is its estimated share.
        used: weekly ? Math.round(weekly.used * f.share * 10) / 10 : null,
        cap: 50,
        resetsAt: weekly?.resetsAt ?? null,
        at: now,
        source: "estimate",
        exact: false,
        rate: null,
        hitsAt: null,
        atReset: null,
        verdict: weekly ? "estimate" : "needs the weekly window",
        share: Math.round(f.share * 1000) / 10,
        wasReset: false,
      });
  }
  if (!windows.some((w) => w.agent === "claude" && w.source === "status line"))
    notes.push(
      "Claude: no status-line snapshot yet. forge's status line saves rate_limits (Claude Code 2.1.80+, Pro/Max/Ultra); with your own status line, pipe its input to `forge quota record`.",
    );
  if (!codex.windows.length) notes.push("Codex: no rollout with rate_limits in the last 8 days.");
  for (const a of ["gemini", "kimi"])
    if (!windows.some((w) => w.agent === a))
      notes.push(
        `${a[0].toUpperCase()}${a.slice(1)}: its quota is only shown in the CLI (${a === "gemini" ? "/stats" : "/usage"}); record it with \`forge quota note ${a} <window> <percent>\`.`,
      );
  windows.sort(
    (a, b) => AGENTS.indexOf(a.agent) - AGENTS.indexOf(b.agent) || a.window.localeCompare(b.window),
  );
  return { now, windows, codexPlan: codex.plan, notes };
}
