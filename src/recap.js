// forge recap — a month of agent work, from evidence. Every number is counted from a record on
// disk by the reader that already owns that record (spend from Claude Code's logs, verdicts from
// the verifier's event log, runs from the harness's own records, …); nothing is estimated by a
// model, and nothing is written. Each metric is compared with the window before; when that
// window has no records of a source, its numbers are unknown ("n/a"), never 0. A source with no
// record in the window is left out of the page, and the footer names what was read and what was
// absent.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { claudeLogFolder, estimateSpendFromLogs } from "./cost_report.js";
import { readPlaybook } from "./guides.js";
import { harnessRunRecords } from "./harness_trace.js";
import { mergedLessons } from "./ledger_read.js";
import { loadClaims, repoLedger } from "./ledger_store.js";
import { lessonsDir, load as loadLessons } from "./lessons_store.js";
import { readSprintState } from "./sprint_harness.js";
import { tripWires } from "./tripwires.js";
import { ledgerOnly } from "./util.js";
import { readVerifyEvents } from "./verify.js";

const DAY = 86_400_000;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const ym = (t) => ymd(t).slice(0, 7);
const days = (start, end) => `${ymd(start)} – ${ymd(Math.max(start, end - 1))}`;
/** @returns {{label: string, since: string, until: string}} since inclusive, until exclusive */
const span = (label, start, end) => ({
  label,
  since: new Date(start).toISOString(),
  until: new Date(end).toISOString(),
});

/** "YYYY-MM-DD" is that day's local midnight (the next one for an `--until`, so the day is
 *  included); anything else must be an ISO date-time. */
function instant(text, flag, end) {
  const bad = () =>
    new Error(`--${flag} must be a date (YYYY-MM-DD) or an ISO date-time, got "${text}"`);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    const day = new Date(y, mo, d);
    if (day.getMonth() !== mo || day.getDate() !== d) throw bad();
    return new Date(y, mo, d + (end ? 1 : 0)).getTime();
  }
  const t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(text)) ? Date.parse(String(text)) : NaN;
  if (!Number.isFinite(t)) throw bad();
  return t;
}

/**
 * The window a recap counts and the one it is compared with, in local time. Default: the last
 * full calendar month, compared with the month before it. `month: "YYYY-MM"` names one;
 * `month: "this"` is month-to-date, compared with the same stretch of the month before.
 * `since`/`until` (dates or ISO date-times; `until` defaults to now) give any window, compared
 * with the window of the same length just before it.
 * @param {{month?: string, since?: string, until?: string, now?: number}} [opts]
 */
export function recapWindow({ month, since, until, now = Date.now() } = {}) {
  if (since !== undefined || until !== undefined) {
    if (month !== undefined) throw new Error("--month and --since/--until are alternatives");
    if (since === undefined) throw new Error("--until needs --since");
    const start = instant(since, "since", false);
    const end = until === undefined ? now : instant(until, "until", true);
    if (!(end > start)) throw new Error("--until must be after --since");
    const before = start - (end - start);
    return {
      window: span(days(start, end), start, end),
      previous: span(days(before, start), before, start),
    };
  }
  let y = new Date(now).getFullYear();
  let m = new Date(now).getMonth() - (month === "this" ? 0 : 1);
  if (month !== undefined && month !== "this") {
    const p = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month));
    if (!p) throw new Error(`--month must be YYYY-MM or "this", got "${month}"`);
    [y, m] = [Number(p[1]), Number(p[2]) - 1];
  }
  const start = new Date(y, m, 1).getTime();
  const prev = new Date(y, m - 1, 1).getTime();
  if (month === "this") {
    const prevEnd = Math.min(prev + Math.max(0, now - start), start);
    return {
      window: span(`${ym(start)} to date`, start, Math.max(start, now)),
      previous: span(days(prev, prevEnd), prev, prevEnd),
    };
  }
  return {
    window: span(ym(start), start, new Date(y, m + 1, 1).getTime()),
    previous: span(ym(prev), prev, start),
  };
}

const r2 = (x) => Math.round(x * 100) / 100;
/** @param {unknown} at an ISO string or epoch ms */
const within = (at, { start, end }) => {
  const t = typeof at === "number" ? at : Date.parse(String(at ?? ""));
  return t >= start && t < end;
};
const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 256 * 1024 * 1024,
  });
/** Whole seconds as an ISO instant git's date parser reads. */
const gitDate = (sec) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");

/**
 * @typedef {{start: number, end: number}} Span
 * @typedef {{counts: Record<string, number>, detail?: any}} Section
 * @typedef {{label: string, load: (ctx: {root: string, home: string}) =>
 *   ((s: Span) => Section|null) | null}} Reader
 *   `load` returns null when the source is absent; the function it returns counts one window
 *   and returns null when the source holds no record in it.
 */

/** The sources, in page order. Each reuses the reader that owns its records. @type {Record<string, Reader>} */
export const READERS = {
  spend: {
    label: "Claude Code session logs of this folder (~/.claude/projects)",
    load: ({ root, home }) => {
      if (!existsSync(join(home, ".claude", "projects", claudeLogFolder(root)))) return null;
      return ({ start, end }) => {
        // No catalog cache root: the price lookup leaves nothing on disk.
        const est = estimateSpendFromLogs({
          root: null,
          home,
          project: root,
          since: start,
          until: end,
        });
        if (!est?.byModel.length) return null;
        return {
          counts: { usd: est.totalCost, sessions: est.activeSessions },
          detail: {
            basis: est.basis,
            complete: est.complete,
            unpriced: est.unpriced,
            byModel: est.byModel.map((m) => ({
              model: m.model,
              usd: m.cost === null ? null : r2(m.cost),
              inTokens: m.inTokens,
              outTokens: m.outTokens,
              cacheWriteTokens: m.cacheWriteTokens,
              cacheReadTokens: m.cacheReadTokens,
            })),
          },
        };
      };
    },
  },
  git: {
    label: "git log of the current branch",
    load: ({ root }) => {
      try {
        git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
      } catch {
        return null; // not a repository, or no commit yet
      }
      return ({ start, end }) => {
        const out = git(root, [
          "log",
          "--no-color",
          `--since=${gitDate(Math.ceil(start / 1000))}`,
          `--until=${gitDate(Math.ceil(end / 1000) - 1)}`,
          "--numstat",
          "--format=%x00%H",
        ]);
        const commits = out.split("\0").slice(1);
        if (!commits.length) return null;
        const files = new Set();
        let insertions = 0;
        let deletions = 0;
        for (const c of commits)
          for (const line of c.split("\n")) {
            const n = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
            if (!n) continue;
            insertions += Number(n[1]) || 0; // "-" is a binary file
            deletions += Number(n[2]) || 0;
            files.add(n[3]);
          }
        return { counts: { commits: commits.length, files: files.size, insertions, deletions } };
      };
    },
  },
  verify: {
    label: ".forge/verify-events.jsonl",
    load: ({ root }) => {
      const events = readVerifyEvents(root);
      if (!events.length) return null;
      return (s) => {
        const runs = events.filter((e) => within(e.finishedAt ?? e.startedAt, s));
        if (!runs.length) return null;
        const n = (status) => runs.filter((e) => e.status === status).length;
        return {
          counts: {
            runs: runs.length,
            pass: n("PASS"),
            fail: n("FAIL"),
            incomplete: n("INCOMPLETE"),
            notConfigured: n("NOT_CONFIGURED"),
            signed: runs.filter((e) => e.inCheckout).length,
          },
        };
      };
    },
  },
  harness: {
    label: "harness run records (forgekit state dir)",
    load: ({ root }) => {
      const records = harnessRunRecords(root);
      if (!records.length) return null;
      return (s) => {
        const runs = records.filter((r) => within(r.updatedAt, s));
        if (!runs.length) return null;
        // The trip wires over every run up to the window's end; an alarm counts in the window
        // where it first fired.
        const fired = tripWires(
          records.filter((r) => Date.parse(r.updatedAt) < s.end),
        ).fired.filter((f) => within(f.at, s));
        return {
          counts: {
            runs: runs.length,
            verified: runs.filter((r) => r.status === "done").length,
            costUsd: sum(runs, (r) => Number(r.usage?.costUsd) || 0),
            tripWires: fired.length,
          },
          ...(fired.length ? { detail: { fired } } : {}),
        };
      };
    },
  },
  sprints: {
    label: ".forge/app/state.json",
    load: ({ root }) => {
      const state = readSprintState(root);
      if (!state) return null;
      const grades = Object.entries(state.sprints ?? {}).flatMap(([n, sp]) =>
        (sp.attempts ?? []).map((a) => ({
          sprint: Number(n),
          attempt: a.attempt,
          pass: a.pass === true,
          scores: a.scores,
          at: a.at,
        })),
      );
      return (s) => {
        const graded = grades.filter((a) => within(a.at, s));
        if (!graded.length) return null;
        const passed = graded.filter((a) => a.pass).length;
        return {
          counts: { grades: graded.length, passed, sentBack: graded.length - passed },
          detail: { grades: graded },
        };
      };
    },
  },
  memory: {
    label: ".forge/ledger",
    load: ({ root }) => {
      const ledger = repoLedger(root);
      // A ledger read refreshes the ledger's derived cache, so only an existing ledger is read;
      // legacy lesson files count only where the legacy store is still on (FORGE_LEDGER_ONLY=0).
      const hasLedger = existsSync(join(ledger, "claims"));
      const legacy = !ledgerOnly() && existsSync(lessonsDir(root));
      if (!hasLedger && !legacy) return null;
      const lessons = hasLedger ? mergedLessons(root) : loadLessons(root);
      const claims = hasLedger ? loadClaims(ledger).filter((c) => c.kind !== "lesson") : [];
      // Both are dated by the UTC day they were made; a record of day 0 is undated.
      return (s) => {
        const added = lessons.filter((l) => l.createdDay > 0 && within(l.createdDay * DAY, s));
        const minted = claims.filter((c) => c.provenance?.t > 0 && within(c.provenance.t * DAY, s));
        if (!added.length && !minted.length) return null;
        const byKind = {};
        for (const c of minted) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
        return {
          counts: { lessons: added.length, claims: minted.length },
          detail: { lessons: added.map((l) => l.id), claimsByKind: byKind },
        };
      };
    },
  },
  guides: {
    label: ".forge/guides/playbook.json",
    load: ({ root }) => {
      const pb = readPlaybook(root);
      if (!pb.round && !pb.rules.length) return null;
      const rule = ({ id, text, trigger }) => ({ id, text, trigger });
      // Rules still in the playbook, by the dates the judge stamped on them.
      return (s) => {
        const admitted = pb.rules.filter((r) => within(r.admittedAt, s));
        const pinned = pb.rules.filter((r) => within(r.pinnedAt, s));
        if (!admitted.length && !pinned.length) return null;
        return {
          counts: { admitted: admitted.length, pinned: pinned.length },
          detail: { admitted: admitted.map(rule), pinned: pinned.map(rule) },
        };
      };
    },
  },
};

/**
 * Count every source over the window and the one before it.
 * @param {{root?: string, home?: string, window?: ReturnType<typeof recapWindow>, now?: number,
 *   readers?: Record<string, Reader>}} [opts] `window` is what recapWindow returns (default:
 *   the last full month before `now`); `readers` defaults to READERS.
 */
export function buildRecap({
  root = process.cwd(),
  home = homedir(),
  window,
  now = Date.now(),
  readers = READERS,
} = {}) {
  const w = window ?? recapWindow({ now });
  const spans = [w.window, w.previous].map((s) => ({
    start: Date.parse(s.since),
    end: Date.parse(s.until),
  }));
  const metrics = {};
  const read = [];
  const missing = [];
  for (const [name, { label, load }] of Object.entries(readers)) {
    let cur;
    let prev;
    try {
      const count = load({ root, home });
      if (!count) {
        missing.push(label);
        continue;
      }
      [cur, prev] = spans.map(count);
    } catch (e) {
      missing.push(`${label} (unreadable: ${e.message})`);
      continue;
    }
    read.push(label);
    if (!cur) continue;
    const m = {};
    for (const [k, v] of Object.entries(cur.counts)) {
      const p = prev ? prev.counts[k] : undefined;
      m[k] = {
        value: r2(v),
        previous: p === undefined ? null : r2(p),
        delta: p === undefined ? null : r2(v - p),
      };
    }
    metrics[name] = cur.detail ? { ...m, detail: cur.detail } : m;
  }
  return { window: w.window, previous: w.previous, metrics, sources: { read, missing } };
}

/** Row labels, in page order. */
const ROWS = {
  spend: { usd: "Spend, estimated USD", sessions: "Sessions" },
  git: {
    commits: "Commits",
    files: "Files changed",
    insertions: "Lines added",
    deletions: "Lines removed",
  },
  verify: {
    runs: "Verify runs",
    pass: "· PASS",
    fail: "· FAIL",
    incomplete: "· INCOMPLETE",
    notConfigured: "· NOT_CONFIGURED",
    signed: "· signed by this machine",
  },
  harness: {
    runs: "Harness runs",
    verified: "· done and verified",
    costUsd: "· cost, USD",
    tripWires: "· trip wires fired",
  },
  sprints: { grades: "Sprint grades", passed: "· passed", sentBack: "· sent back" },
  memory: { lessons: "Lessons added", claims: "Ledger claims added" },
  guides: { admitted: "Guides admitted", pinned: "Guides pinned" },
};
const MONEY = new Set(["usd", "costUsd"]);
const num = (k, v) =>
  MONEY.has(k)
    ? `$${v.toFixed(2)}`
    : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
const change = (k, d) =>
  d === null ? "n/a" : d === 0 ? "±0" : `${d > 0 ? "+" : "-"}${num(k, Math.abs(d))}`;
const tokens = (n) => (n >= 1e6 ? `${r2(n / 1e6)}M` : n >= 1e3 ? `${r2(n / 1e3)}k` : String(n));

/**
 * The recap as a Markdown page: the numbers with their change, then each section's details,
 * then the sources read and absent.
 * @param {ReturnType<typeof buildRecap>} recap
 */
export function renderRecap(recap) {
  const { window: w, previous: p, metrics: m, sources } = recap;
  const out = [
    `# ${BRAND.brand} recap — ${w.label}`,
    "",
    `${days(Date.parse(w.since), Date.parse(w.until))}, compared with ${p.label}. Every number is counted from a record on disk; a source with no record in the window is left out.`,
    "",
  ];
  const names = Object.keys(ROWS).filter((n) => m[n]);
  if (!names.length) out.push("No records in this window.", "");
  else {
    out.push(`| | ${w.label} | ${p.label} | change |`, "| --- | ---: | ---: | ---: |");
    for (const n of names)
      for (const [k, label] of Object.entries(ROWS[n])) {
        const x = m[n][k];
        if (!x) continue;
        const before = x.previous === null ? "n/a" : num(k, x.previous);
        out.push(`| ${label} | ${num(k, x.value)} | ${before} | ${change(k, x.delta)} |`);
      }
    out.push("");
  }
  const spend = m.spend?.detail;
  if (spend) {
    out.push("## Spend", "", `Basis: ${spend.basis}.`);
    if (!spend.complete)
      out.push(`Partial: no price for ${spend.unpriced.join(", ")}; left out of the total.`);
    out.push("");
    for (const b of spend.byModel)
      out.push(
        `- ${b.model}: ${b.usd === null ? "unpriced" : `$${b.usd.toFixed(2)}`} (${tokens(b.inTokens)} in, ${tokens(b.outTokens)} out, ${tokens(b.cacheWriteTokens)} cache write, ${tokens(b.cacheReadTokens)} cache read)`,
      );
    out.push("");
  }
  const fired = m.harness?.detail?.fired;
  if (fired) {
    out.push("## Trip wires", "");
    for (const f of fired)
      out.push(
        `- ${f.metric} drifted from its baseline ${f.baseline}: first fired ${f.at.slice(0, 10)} (run ${f.since})`,
      );
    out.push("");
  }
  if (m.sprints) {
    out.push("## Sprint grades", "");
    for (const g of m.sprints.detail.grades) {
      const scores = Object.entries(g.scores ?? {})
        .map(([d, v]) => `${d} ${v}`)
        .join(", ");
      out.push(
        `- sprint ${g.sprint}, attempt ${g.attempt}: ${g.pass ? "passed" : "sent back"}${scores ? ` (${scores})` : ""}, ${String(g.at).slice(0, 10)}`,
      );
    }
    out.push("");
  }
  if (m.memory) {
    const { lessons, claimsByKind } = m.memory.detail;
    out.push("## Memory", "");
    if (lessons.length) out.push(`- lessons: ${lessons.join(", ")}`);
    const kinds = Object.entries(claimsByKind).map(([k, v]) => `${k} ${v}`);
    if (kinds.length) out.push(`- ledger claims: ${kinds.join(", ")}`);
    out.push("");
  }
  if (m.guides) {
    const rule = (r) => `${r.id}: ${r.trigger ? `when ${r.trigger}: ` : ""}${r.text}`;
    out.push("## Guides", "");
    for (const r of m.guides.detail.admitted) out.push(`- admitted ${rule(r)}`);
    for (const r of m.guides.detail.pinned) out.push(`- pinned ${rule(r)}`);
    out.push("");
  }
  out.push(
    "---",
    "",
    `Sources read: ${sources.read.join("; ") || "none"}.`,
    `Absent: ${sources.missing.join("; ") || "none"}.`,
    "",
  );
  return out.join("\n");
}
