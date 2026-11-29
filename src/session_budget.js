// forge session budget — time and tool-call budget warnings for a host session, the harness
// change LangChain paired with its loop and completion checks: an agent that knows how much of
// its budget is gone stops exploring and heads for verification while there is still time to
// fix what verification finds. Off unless FORGE_SESSION_MINUTES (wall clock from session start)
// or FORGE_SESSION_TURNS (tool calls) is a positive number. At 50%, 75% and 90% of each, one
// nudge, once — a jump past two thresholds says only the higher one.
//
// State is three kinds of small files under .forge/sessions/ (pruned with the rest after 7
// days): `<sid>.clock` (the start time, written once), `<sid>.calls` (one byte appended per tool
// call, so concurrent hooks never lose a count) and one marker per threshold said, created
// exclusively so two parallel tool calls cannot both say it.
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sessionPath } from "./cortex_hook.js";

export const THRESHOLDS = [50, 75, 90];

/** A positive number from an env value, or null (unset, empty, zero, negative, not a number). */
const positive = (v) => {
  const n = Number(String(v ?? "").trim());
  return String(v ?? "").trim() && Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The highest threshold each budget has crossed, with what is left of it. Pure.
 * @param {{calls?: number, elapsedMs?: number, turns?: number|null, minutes?: number|null}} o
 * @returns {{kind: "minutes"|"turns", pct: number, left: string}[]}
 */
export function budgetCrossings({ calls = 0, elapsedMs = 0, turns = null, minutes = null }) {
  const out = [];
  const add = (kind, used, limit, left) => {
    const crossed = THRESHOLDS.filter((p) => used * 100 >= p * limit);
    if (crossed.length) out.push({ kind, pct: crossed[crossed.length - 1], left });
  };
  if (minutes) {
    const leftMin = Math.max(0, Math.ceil((minutes * 60000 - elapsedMs) / 60000));
    add("minutes", elapsedMs, minutes * 60000, `${leftMin} min`);
  }
  if (turns) {
    const n = Math.max(0, Math.floor(turns - calls));
    add("turns", calls, turns, `${n} tool call${n === 1 ? "" : "s"}`);
  }
  return out;
}

/** Write the session's start time once (SessionStart does; a first tool call does if not). */
export function startClock(root, sid, now = Date.now()) {
  try {
    mkdirSync(join(root, ".forge", "sessions"), { recursive: true });
    writeFileSync(sessionPath(root, sid, "clock"), String(now), { flag: "wx" });
  } catch {}
}

/** Create a marker exclusively: true for the one caller that created it. */
function claim(path) {
  try {
    closeSync(openSync(path, "wx"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Count this tool call and return the nudge it earns, or "". `deliver: false` (an event whose
 * context the host drops) counts the call but says nothing and marks nothing, so the next event
 * that can show it does.
 * @param {string} root @param {string} sid
 * @param {{env?: NodeJS.ProcessEnv, now?: number, deliver?: boolean}} [o]
 */
export function sessionBudget(
  root,
  sid,
  { env = process.env, now = Date.now(), deliver = true } = {},
) {
  const minutes = positive(env.FORGE_SESSION_MINUTES);
  const turns = positive(env.FORGE_SESSION_TURNS);
  if (!minutes && !turns) return "";
  let calls = 0;
  let started = now;
  try {
    mkdirSync(join(root, ".forge", "sessions"), { recursive: true });
    const counter = sessionPath(root, sid, "calls");
    appendFileSync(counter, ".");
    calls = statSync(counter).size;
    startClock(root, sid, now);
    started = Number(readFileSync(sessionPath(root, sid, "clock"), "utf8")) || now;
  } catch {
    return "";
  }
  if (!deliver) return "";
  const lines = [];
  for (const c of budgetCrossings({ calls, elapsedMs: now - started, turns, minutes })) {
    const marker = (/** @type {number} */ pct) =>
      `${sessionPath(root, sid, "budget")}-${c.kind}-${pct}`;
    if (!claim(marker(c.pct))) continue;
    // A jump past two thresholds says only the higher one, and the lower one never comes later.
    for (const lower of THRESHOLDS.filter((p) => p < c.pct)) claim(marker(lower));
    lines.push(
      `${c.pct}% of this session's budget used (${c.left} left): finish the required work and head for verification.`,
    );
  }
  return lines.join("\n");
}
