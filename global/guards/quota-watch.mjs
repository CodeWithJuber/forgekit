#!/usr/bin/env node
// The note quota-watch.sh adds when a Claude usage window is filling up. It says what is true
// (how full, when it resets) and what forge's quota plan does at that level, once per band
// (70, 85, 95, 100%) per session, and again every 30 minutes while a window is at 85% or more.
// It never blocks and never fails loudly.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BANDS = [70, 85, 95, 100];
const REPEAT_MS = 30 * 60000;

/** The band a percentage falls in (0 below the first). */
export const bandOf = (used) => BANDS.filter((b) => used >= b).pop() ?? 0;

const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const until = (ms, now) => {
  const m = Math.max(0, Math.round((ms - now) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

/**
 * The note for these windows, or "" when nothing is worth saying. Facts, then the plan's rule.
 * @param {{window: string, used: number, resetsAt: number|null}[]} windows
 * @param {number} now
 */
export function noteFor(windows, now) {
  const live = windows.filter((w) => w.used !== null && !(w.resetsAt && w.resetsAt <= now));
  const top = live.reduce((a, w) => (!a || w.used > a.used ? w : a), null);
  if (!top || top.used < 70) return "";
  const names = { "5h": "5-hour", "7d": "weekly" };
  const parts = live
    .sort((a, b) => b.used - a.used)
    .map((w) => `${names[w.window] ?? w.window} window ${Math.round(w.used)}%${w.resetsAt ? ` (resets ${clock(w.resetsAt)} UTC, in ${until(w.resetsAt, now)})` : ""}`);
  const rule =
    top.used >= 95
      ? "At this level forge's quota plan stops starting work: commit what works and write what is left with `forge handoff`."
      : top.used >= 85
        ? "At this level forge's quota plan finishes the task in hand, commits, and checkpoints with `forge handoff`; nothing large starts."
        : "Large tasks may not fit before the reset; `forge quota plan` shows which agent or model has room.";
  return `forge quota: Claude ${parts.join("; ")}. ${rule}`;
}

async function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) raw += chunk;
  let hook = {};
  try {
    hook = JSON.parse(raw);
  } catch {}
  const here = dirname(fileURLToPath(import.meta.url));
  const Q = await import(pathToFileURL(join(here, "..", "..", "src", "quota.js")).href);
  const now = Date.now();
  const latest = new Map();
  for (const s of Q.readSnapshots()) if (s.agent === "claude") latest.set(s.window, s);
  const windows = [...latest.values()];
  const note = noteFor(windows, now);
  if (!note) return;
  // Once per band per session, and again every 30 minutes at 85% or more.
  const top = Math.max(...windows.filter((w) => !(w.resetsAt && w.resetsAt <= now)).map((w) => w.used));
  const band = bandOf(top);
  const sid = String(hook.session_id ?? "unknown").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "unknown";
  const stateFile = join(Q.usageDir(), "watch", `${sid}.json`);
  let last = { band: 0, at: 0 };
  try {
    if (existsSync(stateFile)) last = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {}
  const repeat = band >= 85 && now - (last.at ?? 0) >= REPEAT_MS;
  if (band <= (last.band ?? 0) && !repeat) return;
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ band, at: now }));
  const event = hook.hook_event_name === "PostToolUse" ? "PostToolUse" : "UserPromptSubmit";
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: note } }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main().catch((err) => process.stderr.write(`forge quota-watch: skipped (${err?.message ?? err})\n`));
