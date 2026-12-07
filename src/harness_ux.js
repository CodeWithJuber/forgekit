// forge harness ux and forge harness revert — the supervised harness as the person delegating
// to it meets it: how often approvals are granted, denied or left to expire and how long they
// wait, how runs end (done, needs input, partial, stopped, failed), how often a person stops or
// undoes a run. Every rate carries its numerator and denominator so a reader can recompute it,
// and a zero denominator gives null, never 0. uxReport is pure over plain arrays; harnessUx
// reads the existing records (recorded runs, the approval store, the pause record) and the
// revert log, the one new store, which recordRevert appends to.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { harnessPaused, recordedRuns } from "./harness_controls.js";
import { approvalStore } from "./harness_policy.js";
import { readPlanRecords } from "./plan_gate.js";
import { redactSecrets } from "./secrets.js";
import { privateWorkspaceFile } from "./workspace_preference.js";

/**
 * Every harness run status → the state a person sees. The terminal statuses are the ones
 * src/harness_loop.js closes a run with (statusError, close) and src/harness_trace.js writes on
 * recovery; `running` stays running. A status not listed here counts as failed and is named in
 * the report, never dropped.
 */
export const END_STATES = Object.freeze({
  running: "running",
  done: "done",
  approval_pending: "needs input",
  budget_exhausted: "partial",
  recovered: "partial",
  interrupted: "partial",
  approval_denied: "stopped",
  // An approval nobody answered in time is a person not proceeding, not the agent failing.
  approval_timeout: "stopped",
  killed: "stopped",
  checkpoint_failed: "failed",
  drift: "failed",
  harness_failed: "failed",
  hook_veto: "failed",
  invalid_reply: "failed",
  operation_timeout: "failed",
  provider_accounting_failed: "failed",
  provider_failed: "failed",
  stuck_repeat: "failed",
  tool_timeout: "failed",
  verification_failed: "failed",
});

/** The user-facing states, in the order a report shows them. */
export const USER_STATES = Object.freeze([
  "done",
  "needs input",
  "partial",
  "stopped",
  "failed",
  "running",
]);

// Hand-set by the wave-10 spec (FR-C4, 2026-11-30): below this many samples a declared limit
// reads "too few samples" and never trips. A rate over a handful of runs is noise, not a signal.
export const UX_MIN_SAMPLES = 20;

/** The limits `.forge/controls.json` may declare under `ux` (fractions), and the rate each caps. */
export const UX_LIMITS = Object.freeze({
  reversionMax: "reversionRate",
  denialMax: "denialRate",
  needsInputMax: "needsInputRate",
});

const TRIP_FIX = `lower the profile's stage in harness/policy.yaml so its agent proposes instead of acting, or stop supervised runs: ${BRAND.cli} harness pause --reason "<why>"`;
const LIMIT_SHAPE = "reversionMax, denialMax, needsInputMax";

/**
 * Victor Yocco's proposed thresholds, "Designing For Agentic AI: Practical UX Patterns For
 * Control, Consent, And Accountability", Smashing Magazine, 2026-02-11 (read 2026-11-30). The
 * author's benchmarks, not validated thresholds: printed for reference when no limit is
 * declared, never applied.
 */
export const YOCCO_PROPOSALS = Object.freeze({
  label: "proposed (Yocco 2026), not validated; printed for reference, never applied",
  source: "https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/",
  items: Object.freeze([
    Object.freeze({
      metric: "reversion rate",
      proposal: "above 5% for a task: disable automation for that task",
      here: "reversionRate, declared as ux.reversionMax: 0.05",
    }),
    Object.freeze({
      metric: "plan acceptance",
      proposal: "plans accepted without edit ÷ plans shown, target above 85%",
      here: "nearest is acceptanceRate, but a granted approval is not an unedited plan",
    }),
    Object.freeze({
      metric: "override frequency",
      proposal: '"handle it myself" ÷ plans shown above 10% triggers a model review',
      here: "no counterpart; the harness records no take-over",
    }),
    Object.freeze({
      metric: "escalation frequency",
      proposal: "agent requests for help ÷ tasks, healthy range 5-15%",
      here: "nearest is needsInputRate, declared as ux.needsInputMax: 0.15",
    }),
  ]),
});

/** What this report cannot see, printed on every run. */
export const UX_NOT_VERIFIED = Object.freeze([
  "whether a granted approval was read (dwell time is a proxy)",
  `undo that happened outside ${BRAND.pkg} (only \`harness revert\` counts)`,
]);

/** What each metric counts, carried beside its number. */
export const UX_METRICS = Object.freeze({
  acceptanceRate: "approvals granted ÷ approvals decided (granted, denied or expired)",
  denialRate: "approvals denied ÷ approvals decided",
  expiryRate: "approvals that expired before anyone decided ÷ approvals decided",
  approvalsPerRun: "approvals asked by recorded runs ÷ recorded runs",
  needsInputRate: "runs that ended waiting for a person (approval_pending) ÷ runs that ended",
  interruptionRate: "runs that ended killed, or ended while the harness is paused ÷ recorded runs",
  reversionRate: `runs that ended done and were undone with ${BRAND.cli} harness revert ÷ runs that ended done`,
  dwell:
    "time from an approval's request to a person's grant or denial (nearest rank; expired approvals have no decision)",
});

/** What each plan review metric counts (spec FR-011), carried beside its number. */
export const PLAN_METRICS = Object.freeze({
  plansReviewed: "plan review cards shown (one per review record)",
  planAcceptance:
    "plans approved as first shown, with no revision before the approval ÷ plans decided (approved or rejected)",
  revisionsBeforeApproval:
    "mean number of other plans reviewed in a session since its previous decision and before the approved plan (0 is approved first time)",
  planOverrides: "plans rejected ÷ plans decided",
  medianPlanDecisionMs:
    "median time from a plan's card to the person's decision (nearest rank; n is the decisions timed)",
});

const list = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" && v ? v : null);
/** Milliseconds from a number or an ISO date; NaN otherwise. */
const time = (v) => (typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN);
const rate = (key, num, den) => ({
  num,
  den,
  value: den > 0 ? num / den : null,
  counts: UX_METRICS[key],
});
/** The value at rank ceil(q·n) of an ascending list: always a value that was observed. */
const nearestRank = (sorted, q) =>
  sorted.length ? sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] : null;

/** An approval's outcome: the person's decision first, then the store's status. */
function outcome(a) {
  const decided = isObj(a.decision) ? a.decision.status : undefined;
  if (decided === "granted" || a.status === "granted" || a.status === "consumed") return "granted";
  if (decided === "denied" || a.status === "denied") return "denied";
  if (a.status === "expired") return "expired";
  if (a.status === "pending") return "pending";
  return null;
}

/** A plan metric: `{num, den, value}`, value null when den is 0. */
const planRate = (key, num, den, value = den > 0 ? num / den : null) => ({
  num,
  den,
  value,
  counts: PLAN_METRICS[key],
});

/**
 * The plan review metrics from the plan record store's rows (reviews, approvals, rejections).
 * A plan is a session and a plan hash; its decision is the newest approval or rejection of it.
 * Rows that are not records are skipped.
 * @param {any} records
 */
function planMetrics(records) {
  const rows = list(records).filter(
    (r) => isObj(r) && typeof r.session === "string" && Number.isFinite(time(r.at)),
  );
  const key = (r) => `${r.session}\u0000${r.hash}`;
  const reviews = rows.filter((r) => r.kind === "review");
  /** @type {Map<string, any>} */
  const decision = new Map();
  for (const r of rows)
    if (
      (r.kind === "approval" || r.kind === "rejection") &&
      time(r.at) >= (decision.get(key(r)) ? time(decision.get(key(r)).at) : -Infinity)
    )
      decision.set(key(r), r);
  let approved = 0,
    rejected = 0,
    unrevised = 0,
    revisions = 0;
  const waits = [];
  for (const [k, d] of decision) {
    const own = reviews.filter((r) => key(r) === k && time(r.at) <= time(d.at));
    if (own.length) waits.push(time(d.at) - Math.max(...own.map((r) => time(r.at))));
    if (d.kind === "rejection") {
      rejected++;
      continue;
    }
    approved++;
    // The revision chain of this plan starts after the session's previous decision on another
    // plan: an earlier task decided in the same session is not a revision of this one.
    let start = -Infinity;
    for (const [k2, d2] of decision)
      if (k2 !== k && d2.session === d.session && time(d2.at) < time(d.at))
        start = Math.max(start, time(d2.at));
    const before = new Set(
      reviews
        .filter(
          (r) =>
            r.session === d.session &&
            r.hash !== d.hash &&
            time(r.at) > start &&
            time(r.at) <= time(d.at),
        )
        .map((r) => r.hash),
    );
    revisions += before.size;
    // FR-011: accepted means approved as first shown, with no revision before it.
    if (before.size === 0) unrevised++;
  }
  const decided = approved + rejected;
  waits.sort((x, y) => x - y);
  return {
    plansReviewed: planRate(
      "plansReviewed",
      reviews.length,
      reviews.length,
      reviews.length || null,
    ),
    planAcceptance: planRate("planAcceptance", unrevised, decided),
    revisionsBeforeApproval: planRate("revisionsBeforeApproval", revisions, approved),
    planOverrides: planRate("planOverrides", rejected, decided),
    medianPlanDecisionMs: planRate(
      "medianPlanDecisionMs",
      nearestRank(waits, 0.5) ?? 0,
      waits.length,
      nearestRank(waits, 0.5),
    ),
  };
}

function tripwire(thresholds, rates) {
  /** @type {Record<string, any>[]} */
  const limits = [];
  if (thresholds !== undefined && thresholds !== null && !isObj(thresholds))
    limits.push({
      key: "ux",
      limit: thresholds,
      state: "invalid",
      fix: `make ux an object of fractions from 0 to 1: { ${LIMIT_SHAPE} }`,
    });
  else
    for (const key of Object.keys(thresholds ?? {})) {
      const limit = thresholds[key];
      if (!Object.hasOwn(UX_LIMITS, key)) {
        limits.push({ key, limit, state: "invalid", fix: `unknown limit; use ${LIMIT_SHAPE}` });
        continue;
      }
      if (typeof limit !== "number" || !(limit >= 0 && limit <= 1)) {
        limits.push({
          key,
          limit,
          state: "invalid",
          fix: `set ux.${key} to a fraction from 0 to 1 (0.05 is 5%)`,
        });
        continue;
      }
      const metric = UX_LIMITS[key];
      const { num, den, value } = rates[metric];
      const row = { key, limit, metric, num, den, value };
      if (den < UX_MIN_SAMPLES) limits.push({ ...row, state: "too few samples" });
      else if (value > limit) limits.push({ ...row, state: "exceeded", fix: TRIP_FIX });
      else limits.push({ ...row, state: "ok" });
    }
  return {
    declared: limits.length > 0,
    minSamples: UX_MIN_SAMPLES,
    tripped: limits.some((l) => l.state === "exceeded"),
    invalid: limits.some((l) => l.state === "invalid"),
    limits,
  };
}

/**
 * The UX report over plain records. Malformed rows are skipped and counted, never thrown on.
 * @param {{runs?: any, approvals?: any, reverts?: any, plans?: any, paused?: any, thresholds?: any}} [input]
 *   runs: {id, status, updatedAt}; approvals: approval-store rows plus `decision: {status, at}`
 *   (the decision record, or null); plans: the plan record store's rows; reverts: {runId, reason, by, at}; paused: the pause record
 *   or null; thresholds: `.forge/controls.json` `ux`.
 */
export function uxReport({ runs, approvals, reverts, plans, paused = null, thresholds } = {}) {
  const endStates = Object.fromEntries(USER_STATES.map((s) => [s, 0]));
  const byStatus = new Map();
  const stateOf = new Map();
  const pausedAt = isObj(paused) ? time(paused.at) : NaN;
  let total = 0,
    skippedRuns = 0,
    interrupted = 0;
  for (const r of list(runs)) {
    const id = isObj(r) ? text(r.id) : null;
    if (!id) {
      skippedRuns++;
      continue;
    }
    const status = text(r.status) ?? "unknown";
    const state = Object.hasOwn(END_STATES, status) ? END_STATES[status] : "failed";
    total++;
    endStates[state]++;
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
    stateOf.set(id, state);
    // Interrupted: stopped by a person, a caller or the kill switch, or ended under a pause.
    if (
      status === "killed" ||
      (state !== "running" && Number.isFinite(pausedAt) && time(r.updatedAt) >= pausedAt)
    )
      interrupted++;
  }
  const ended = total - endStates.running;
  const statuses = [...byStatus]
    .map(([status, n]) => ({
      status,
      state: Object.hasOwn(END_STATES, status) ? END_STATES[status] : "failed",
      runs: n,
    }))
    .sort((a, b) => b.runs - a.runs || (a.status < b.status ? -1 : 1));
  const unknownStatuses = statuses
    .filter((s) => !Object.hasOwn(END_STATES, s.status))
    .map(({ status, runs: n }) => ({ status, runs: n }))
    .sort((a, b) => (a.status < b.status ? -1 : 1));

  const counts = { granted: 0, denied: 0, expired: 0, pending: 0 };
  const dwell = [];
  let skippedApprovals = 0,
    ofRecordedRuns = 0;
  for (const a of list(approvals)) {
    const o = isObj(a) ? outcome(a) : null;
    if (!o) {
      skippedApprovals++;
      continue;
    }
    counts[o]++;
    if (stateOf.has(a.runId)) ofRecordedRuns++;
    if (o === "granted" || o === "denied") {
      const ms = (isObj(a.decision) ? time(a.decision.at) : NaN) - time(a.at);
      if (Number.isFinite(ms) && ms >= 0) dwell.push(ms);
    }
  }
  dwell.sort((x, y) => x - y);

  const reverted = new Set();
  let revertLines = 0,
    skippedReverts = 0;
  for (const v of list(reverts)) {
    const id = isObj(v) ? text(v.runId) : null;
    if (!id) {
      skippedReverts++;
      continue;
    }
    revertLines++;
    reverted.add(id);
  }
  let revertedDone = 0;
  for (const id of reverted) if (stateOf.get(id) === "done") revertedDone++;

  const decided = counts.granted + counts.denied + counts.expired;
  const rates = {
    acceptanceRate: rate("acceptanceRate", counts.granted, decided),
    denialRate: rate("denialRate", counts.denied, decided),
    expiryRate: rate("expiryRate", counts.expired, decided),
    approvalsPerRun: rate("approvalsPerRun", ofRecordedRuns, total),
    needsInputRate: rate("needsInputRate", endStates["needs input"], ended),
    interruptionRate: rate("interruptionRate", interrupted, total),
    reversionRate: rate("reversionRate", revertedDone, endStates.done),
  };
  return {
    runs: { total, running: endStates.running, ended, skipped: skippedRuns },
    endStates,
    statuses,
    unknownStatuses,
    approvals: {
      total: decided + counts.pending,
      decided,
      ...counts,
      ofRecordedRuns,
      skipped: skippedApprovals,
    },
    rates,
    plans: planMetrics(plans),
    dwell: {
      n: dwell.length,
      medianMs: nearestRank(dwell, 0.5),
      p90Ms: nearestRank(dwell, 0.9),
      counts: UX_METRICS.dwell,
    },
    reverts: {
      lines: revertLines,
      runs: reverted.size,
      ofDoneRuns: revertedDone,
      ofOtherRuns: reverted.size - revertedDone,
      skipped: skippedReverts,
    },
    paused: isObj(paused)
      ? { at: String(paused.at ?? ""), reason: String(paused.reason ?? "") }
      : null,
    tripwire: tripwire(thresholds, rates),
    proposals: {
      label: YOCCO_PROPOSALS.label,
      source: YOCCO_PROPOSALS.source,
      items: YOCCO_PROPOSALS.items.map((p) => ({ ...p })),
    },
    notVerified: [...UX_NOT_VERIFIED],
  };
}

// ── The records on disk ─────────────────────────────────────────────────────

/** The private harness workspace that holds the approval store (approvals/) and reverts.jsonl. */
const harnessHome = (root) => privateWorkspaceFile(root, "harness").replace(/\.json$/, "");

function decisionRecord(file) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || st.size > 4096) throw new Error("Invalid approval decision record");
  const d = JSON.parse(readFileSync(file, "utf8"));
  return { status: d?.status, at: d?.at };
}

/** Every approval with its decision record. One corrupt record is skipped, not fatal. */
function readApprovals(root, now) {
  const store = approvalStore(root, { now: () => now });
  const dir = join(harnessHome(root), "approvals");
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!/^[a-f0-9]{64}\.json$/.test(f)) continue;
    const id = f.slice(0, -5);
    try {
      out.push({ ...store.get(id), decision: decisionRecord(join(dir, `${id}.decision`)) });
    } catch (err) {
      out.push({ unreadable: String(err?.message ?? err) });
    }
  }
  return out;
}

/** The revert log's rows; a torn line reads as null so the report counts it as skipped. */
function readReverts(file) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isFile()) throw new Error("Refusing a revert log that is not a plain file");
  const rows = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      rows.push(null);
    }
  }
  return rows;
}

/** The runs a person recorded as undone (`harness revert`): {runId, reason, by, at} rows, torn
 *  lines left out. Read-only; `forge traces analyze` counts them as human corrections. */
export function harnessReverts(root) {
  return readReverts(join(harnessHome(root), "reverts.jsonl")).filter(
    (v) => isObj(v) && typeof v.runId === "string",
  );
}

/**
 * The UX report for this workspace, from its recorded runs, approvals, pause and reverts, with
 * the limits declared in `.forge/controls.json` `ux`.
 * @param {string} root
 * @param {{now?: number, config?: any}} [o]
 */
export function harnessUx(root, { now = Date.now(), config } = {}) {
  const cfgFile = join(root, ".forge", "controls.json");
  let cfg = config;
  if (cfg === undefined) {
    try {
      cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, "utf8")) : null;
    } catch {
      throw new Error(".forge/controls.json is not valid JSON");
    }
  }
  return {
    root,
    config: existsSync(cfgFile) ? ".forge/controls.json" : null,
    ...uxReport({
      runs: recordedRuns(root),
      approvals: readApprovals(root, now),
      reverts: readReverts(join(harnessHome(root), "reverts.jsonl")),
      plans: readPlanRecords(root),
      paused: harnessPaused(root),
      thresholds: isObj(cfg) ? cfg.ux : undefined,
    }),
  };
}

/**
 * The "plans" block of `harness ux`: one line per plan metric, value then num/den.
 * @param {ReturnType<typeof uxReport>["plans"]} plans @returns {string[]}
 */
export function planLines(plans) {
  const pct = (v) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  const fmt = {
    plansReviewed: (v) => (v === null ? "—" : String(v)),
    planAcceptance: pct,
    revisionsBeforeApproval: (v) => (v === null ? "—" : v.toFixed(2)),
    planOverrides: pct,
    medianPlanDecisionMs: (v) => (v === null ? "—" : `${(v / 1000).toFixed(1)} s`),
  };
  const label = {
    plansReviewed: "plans reviewed",
    planAcceptance: "plan acceptance",
    revisionsBeforeApproval: "revisions per plan",
    planOverrides: "plan overrides",
    medianPlanDecisionMs: "plan decision median",
  };
  return Object.keys(fmt).map((k) => {
    const m = plans[k];
    return `  ${label[k].padEnd(21)} ${fmt[k](m.value).padEnd(9)} ${`${m.num}/${m.den}`.padEnd(10)} ${m.counts}`;
  });
}

/**
 * Record that a person undid a run's work: one line in the private harness workspace's
 * reverts.jsonl. A run is recorded once; a second revert returns the first.
 * @param {string} root
 * @param {{runId?: string, reason?: string, by?: string, now?: number}} [o]
 */
export function recordRevert(root, { runId, reason, by = "", now = Date.now() } = {}) {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why)
    throw new Error(
      `Say why the run's work was undone: ${BRAND.cli} harness revert <runId> --reason "<why>"`,
    );
  if (typeof runId !== "string" || !recordedRuns(root).some((r) => r.id === runId))
    throw new Error(
      `No recorded run "${String(runId).slice(0, 120)}": list run ids with ${BRAND.cli} harness sample --rate 100 --days 365`,
    );
  const dir = harnessHome(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (realpathSync.native(dir) !== dir) throw new Error("Refusing symlinked harness private state");
  const log = join(dir, "reverts.jsonl");
  // Check, then append: two reverts racing can both land, and the report counts distinct runs.
  const prior = readReverts(log).find((v) => isObj(v) && v.runId === runId);
  if (prior) return { recorded: false, revert: prior, log, note: "already recorded" };
  const row = {
    runId,
    reason: redactSecrets(why, { entropy: false }).slice(0, 500),
    by: String(by ?? "")
      .trim()
      .slice(0, 80),
    at: new Date(now).toISOString(),
  };
  appendFileSync(log, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  return { recorded: true, revert: row, log };
}
