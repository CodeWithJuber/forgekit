// squeeze — what a squeezed run leaves behind in the project: the full output it cut (so
// `recall <id>` can bring it back) and one savings row per run (so `gain` can say what
// squeezing saved). Both live under <root>/<state folder>/squeeze/ (BRAND.dir), which carries
// its own `.gitignore` so neither is ever committed.
//
// Raw output can hold whatever was on screen, credentials included, so it is passed through
// the secret redactor (src/secrets.js, the one detector the commit gate and the secret-redact
// guard use) BEFORE it is written; the file name is the SHA-256 of the redacted text. The
// store keeps the newest 200 files and at most 50 MB. The ledger row holds no command
// arguments and no content: when, which command (program + known subcommand), tokens in and
// out, exit status.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BRAND, commandLine } from "./brand.js";
import { redactSecrets } from "./secrets.js";

export const STORE_LIMITS = Object.freeze({
  maxFiles: 200,
  maxBytes: 50 * 1024 * 1024,
  ledgerBytes: 4 * 1024 * 1024, // past this the ledger keeps its newest rows
  ledgerKeep: 20000,
});

/** @param {string} root */
export const squeezeDir = (root) => join(root, BRAND.dir, "squeeze");
/** @param {string} root */
export const rawDir = (root) => join(squeezeDir(root), "raw");
/** @param {string} root */
export const gainPath = (root) => join(squeezeDir(root), "gain.jsonl");

/** A recall id: 12 hex characters of a SHA-256. */
export const RECALL_ID = /^[0-9a-f]{12}$/;

/** Create <state folder>/squeeze/ with a `*` .gitignore, so neither store is ever committed. */
function ensureDir(root) {
  const dir = squeezeDir(root);
  mkdirSync(join(dir, "raw"), { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore))
    writeFileSync(ignore, `# ${commandLine("squeeze")} state: never committed\n*\n`);
  return dir;
}

/**
 * Save the full output of a run, redacted, and return its id. The same output saves to the
 * same file (its time is refreshed, so it counts as new for pruning).
 * @param {string} root @param {string} text
 * @param {{maxFiles?: number, maxBytes?: number}} [limits]
 * @returns {{id: string, path: string, redacted: boolean}}
 */
export function saveRaw(root, text, limits = {}) {
  ensureDir(root);
  const safe = redactSecrets(String(text ?? ""));
  const id = createHash("sha256").update(safe).digest("hex").slice(0, 12);
  const path = join(rawDir(root), `${id}.log`);
  if (existsSync(path)) {
    const now = new Date();
    utimesSync(path, now, now);
  } else {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, safe, { mode: 0o600 });
    renameSync(tmp, path);
  }
  pruneRaw(rawDir(root), { ...STORE_LIMITS, ...limits });
  return { id, path, redacted: safe !== text };
}

/**
 * Keep the newest `maxFiles` files, and drop the oldest while the total is over `maxBytes`.
 * @param {string} dir @param {{maxFiles: number, maxBytes: number}} limits
 * @returns {number} files removed
 */
export function pruneRaw(dir, { maxFiles, maxBytes }) {
  let entries;
  try {
    entries = readdirSync(dir)
      .filter((n) => /^[0-9a-f]{12}\.log$/.test(n))
      .map((n) => {
        const st = statSync(join(dir, n));
        return { n, at: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => b.at - a.at || (a.n < b.n ? 1 : -1));
  } catch {
    return 0;
  }
  let total = 0;
  let removed = 0;
  entries.forEach((e, i) => {
    total += e.size;
    // The newest file always stays, however large: it is the one just written.
    if (i > 0 && (i >= maxFiles || total > maxBytes)) {
      try {
        unlinkSync(join(dir, e.n));
        removed++;
      } catch {}
    }
  });
  return removed;
}

/**
 * The saved output for an id, or null when the id is malformed or no longer stored.
 * @param {string} root @param {string} id
 */
export function recallRaw(root, id) {
  if (!RECALL_ID.test(String(id))) return null;
  try {
    return readFileSync(join(rawDir(root), `${id}.log`), "utf8");
  } catch {
    return null;
  }
}

/**
 * @typedef {{at: string, cmd: string, inTokens: number, outTokens: number,
 *   exit: number|null}} GainRow
 */

/**
 * Append one savings row. Only the documented fields are written, whatever `row` holds.
 * @param {string} root @param {GainRow} row
 */
export function appendGain(root, row) {
  ensureDir(root);
  const path = gainPath(root);
  /** @type {GainRow} */
  const clean = {
    at: String(row.at),
    cmd: String(row.cmd).slice(0, 40),
    inTokens: Math.max(0, Math.round(Number(row.inTokens) || 0)),
    outTokens: Math.max(0, Math.round(Number(row.outTokens) || 0)),
    exit: typeof row.exit === "number" ? row.exit : null,
  };
  appendFileSync(path, `${JSON.stringify(clean)}\n`, { mode: 0o600 });
  try {
    if (statSync(path).size > STORE_LIMITS.ledgerBytes) {
      const keep = readFileSync(path, "utf8").trim().split("\n").slice(-STORE_LIMITS.ledgerKeep);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${keep.join("\n")}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    }
  } catch {}
}

/** Every well-formed ledger row; a damaged line is skipped, never fatal. @param {string} root */
export function readGain(root) {
  let text = "";
  try {
    text = readFileSync(gainPath(root), "utf8");
  } catch {
    return [];
  }
  /** @type {GainRow[]} */
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (
        r &&
        typeof r.cmd === "string" &&
        Number.isFinite(r.inTokens) &&
        Number.isFinite(r.outTokens) &&
        !Number.isNaN(Date.parse(r.at))
      )
        rows.push(r);
    } catch {}
  }
  return rows;
}

/** A local calendar day, YYYY-MM-DD. @param {number|string|Date} t */
export function localDay(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const SPARK = "_.:-=+*#%@";

/**
 * One ASCII character a day, `_` for a day with nothing saved, `@` for the day that saved most.
 * @param {number[]} values
 */
export function sparkline(values) {
  const max = Math.max(0, ...values);
  return values
    .map((v) =>
      v <= 0 || max <= 0 ? SPARK[0] : SPARK[Math.max(1, Math.ceil((v / max) * (SPARK.length - 1)))],
    )
    .join("");
}

const pct = (saved, input) => (input ? Math.round((saved / input) * 1000) / 10 : 0);

/**
 * Totals, a per-command breakdown, a daily table and the last-`days` sparkline.
 * @param {GainRow[]} rows @param {{now?: number, days?: number, history?: number}} [o]
 */
export function aggregateGain(rows, { now = Date.now(), days = 30, history = 20 } = {}) {
  const sum = (list) => {
    const inTokens = list.reduce((n, r) => n + r.inTokens, 0);
    const outTokens = list.reduce((n, r) => n + r.outTokens, 0);
    const saved = inTokens - outTokens;
    return { runs: list.length, inTokens, outTokens, saved, savedPct: pct(saved, inTokens) };
  };
  /** @type {Map<string, GainRow[]>} */
  const byCmd = new Map();
  /** @type {Map<string, GainRow[]>} */
  const byDay = new Map();
  for (const r of rows) {
    byCmd.set(r.cmd, [...(byCmd.get(r.cmd) ?? []), r]);
    const day = localDay(r.at);
    byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }
  const commands = [...byCmd]
    .map(([cmd, list]) => ({ cmd, ...sum(list) }))
    .sort((a, b) => b.saved - a.saved || b.runs - a.runs || (a.cmd < b.cmd ? -1 : 1));
  const daily = [...byDay]
    .map(([day, list]) => ({ day, ...sum(list) }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
  const window = [];
  const anchor = new Date(now);
  for (let k = days - 1; k >= 0; k--) {
    const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - k, 12);
    const day = localDay(d);
    window.push({ day, saved: daily.find((x) => x.day === day)?.saved ?? 0 });
  }
  return {
    totals: sum(rows),
    commands,
    daily,
    window: {
      from: window[0]?.day ?? "",
      to: window[window.length - 1]?.day ?? "",
      spark: sparkline(window.map((w) => w.saved)),
    },
    history: [...rows].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, history),
  };
}

const n = (x) => Number(x).toLocaleString("en-US");

/**
 * The text report: totals, the per-command table, the sparkline; `daily` adds the daily
 * table, `history` the most recent runs.
 * @param {ReturnType<typeof aggregateGain>} agg @param {{daily?: boolean, history?: boolean}} [o]
 */
export function renderGain(agg, { daily = false, history = false } = {}) {
  const t = agg.totals;
  if (!t.runs) return "No squeezed runs recorded in this project yet.";
  const out = [
    `${n(t.runs)} runs · ${n(t.inTokens)} → ${n(t.outTokens)} tokens · saved ${n(t.saved)} (${t.savedPct}%)`,
    "",
    "command                    runs        saved   saved %",
  ];
  for (const c of agg.commands)
    out.push(
      `${c.cmd.padEnd(24).slice(0, 24)} ${String(c.runs).padStart(6)} ${n(c.saved).padStart(12)} ${`${c.savedPct}%`.padStart(9)}`,
    );
  out.push("", `last 30 days ${agg.window.from} … ${agg.window.to}`, `  ${agg.window.spark}`);
  if (daily) {
    out.push("", "day          runs      in tokens     out tokens   saved %");
    for (const d of agg.daily)
      out.push(
        `${d.day} ${String(d.runs).padStart(6)} ${n(d.inTokens).padStart(14)} ${n(d.outTokens).padStart(14)} ${`${d.savedPct}%`.padStart(9)}`,
      );
  }
  if (history) {
    out.push("", "recent runs");
    for (const r of agg.history)
      out.push(
        `  ${r.at}  ${r.cmd.padEnd(20).slice(0, 20)} ${n(r.inTokens)} → ${n(r.outTokens)}  exit ${r.exit ?? "-"}`,
      );
  }
  return out.join("\n");
}
