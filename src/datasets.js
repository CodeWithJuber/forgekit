// forge datasets — the tables `forge sheet` exports and `forge data` views aggregate, as flat
// rows. Each row carries a `day` (YYYY-MM-DD, UTC) so a view can keep a recent window. The
// transcript tables read Claude Code's local session logs (this repo's, or every project's);
// the rest read what forgekit itself recorded. Read-only; nothing leaves the machine.
import { CACHE_PRICE_RATIO, usageTokens } from "./cost_report.js";
import { listDecisions } from "./decide.js";
import { resolveModelPrice } from "./model_tiers.js";
import { claudeProjectsDir, forEachTranscriptLine, projectSlug } from "./transcripts.js";
import { readVerifyEvents } from "./verify.js";

export const DATASETS = ["months", "sessions", "spend", "verify", "ledger", "decisions"];

const MS_PER_DAY = 86_400_000;
const IDLE_GAP_MS = 30 * 60 * 1000;

/** Active time from sorted timestamps: gaps longer than the idle limit don't count. */
export function activeMs(times) {
  let total = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 0 && gap <= IDLE_GAP_MS) total += gap;
  }
  return total;
}

/**
 * USD for one model's tokens at its published rates (cache writes and reads at the ratios the
 * spend estimate uses), or null when nothing prices the model.
 * @param {string} model
 * @param {Record<string, number>} u usageTokens()-shaped counts
 * @param {{root?: string, date?: string}} [opts]
 */
export function costOf(model, u, { root, date } = {}) {
  const p = resolveModelPrice(model, { root, date });
  if (!p) return null;
  return (
    (u.inTokens * p.inCost +
      u.outTokens * p.outCost +
      u.cacheWrite5mTokens * p.inCost * CACHE_PRICE_RATIO.write5m +
      u.cacheWrite1hTokens * p.inCost * CACHE_PRICE_RATIO.write1h +
      u.cacheReadTokens * p.inCost * CACHE_PRICE_RATIO.read) /
    1_000_000
  );
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const round2 = (n) => Math.round(n * 100) / 100;

/** One pass over the transcripts: per-session and per-day-per-model figures. */
function collectTranscripts(root, { allProjects = false, dir = claudeProjectsDir() } = {}) {
  const sessions = new Map();
  const spend = new Map();
  const seen = new Set();
  forEachTranscriptLine(
    (e, where) => {
      const ts = Date.parse(e.timestamp ?? "");
      if (!Number.isFinite(ts)) return;
      const sid = e.sessionId ?? "unknown";
      const s = sessions.get(sid) ?? {
        session: sid,
        project: where.project,
        times: [],
        prompts: 0,
        toolCalls: 0,
      };
      sessions.set(sid, s);
      s.times.push(ts);
      const c = e.message?.content;
      if (e.type === "user" && !e.isMeta) {
        if (
          typeof c === "string"
            ? c.trim()
            : Array.isArray(c) &&
              c.some((b) => b?.type === "text") &&
              !c.some((b) => b?.type === "tool_result")
        )
          s.prompts++;
      }
      if (e.type !== "assistant" || !e.message) return;
      if (Array.isArray(c)) s.toolCalls += c.filter((b) => b?.type === "tool_use").length;
      const usage = e.message.usage;
      const id = e.message.id ?? e.requestId;
      if (!usage || (id && seen.has(id))) return;
      if (id) seen.add(id);
      const add = (model, t) => {
        const key = `${isoDay(ts)}\u0000${model}`;
        const acc = spend.get(key) ?? {
          day: isoDay(ts),
          model,
          inTokens: 0,
          outTokens: 0,
          cacheWrite5mTokens: 0,
          cacheWrite1hTokens: 0,
          cacheReadTokens: 0,
        };
        for (const k of [
          "inTokens",
          "outTokens",
          "cacheWrite5mTokens",
          "cacheWrite1hTokens",
          "cacheReadTokens",
        ])
          acc[k] += t[k] ?? 0;
        spend.set(key, acc);
      };
      add(e.message.model ?? "unknown", usageTokens(usage));
      for (const it of Array.isArray(usage.iterations) ? usage.iterations : [])
        if (it?.type === "advisor_message" && it.model) add(it.model, usageTokens(it));
    },
    { dir, project: allProjects ? undefined : projectSlug(root) },
  );
  return { sessions, spend };
}

function sessionRows(collected) {
  return [...collected.sessions.values()]
    .map((s) => {
      const times = s.times.sort((a, b) => a - b);
      return {
        day: isoDay(times[0]),
        session: s.session,
        project: s.project,
        start: new Date(times[0]).toISOString(),
        end: new Date(times[times.length - 1]).toISOString(),
        activeMinutes: Math.round(activeMs(times) / 60_000),
        prompts: s.prompts,
        toolCalls: s.toolCalls,
      };
    })
    .sort((a, b) => (a.start < b.start ? -1 : 1));
}

function spendRows(collected, root) {
  return [...collected.spend.values()]
    .map((s) => {
      const cost = costOf(s.model, s, { root });
      return {
        day: s.day,
        model: s.model,
        inTokens: s.inTokens,
        outTokens: s.outTokens,
        cacheWriteTokens: s.cacheWrite5mTokens + s.cacheWrite1hTokens,
        cacheReadTokens: s.cacheReadTokens,
        costUsd: cost === null ? null : round2(cost),
      };
    })
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.model < b.model ? -1 : 1));
}

function monthRows(sessions, spend) {
  const months = new Map();
  const month = (day) => {
    const m = day.slice(0, 7);
    const r = months.get(m) ?? {
      day: `${m}-01`,
      month: m,
      sessions: 0,
      activeHours: 0,
      prompts: 0,
      toolCalls: 0,
      costUsd: 0,
    };
    months.set(m, r);
    return r;
  };
  for (const s of sessions) {
    const r = month(s.day);
    r.sessions++;
    r.activeHours += s.activeMinutes / 60;
    r.prompts += s.prompts;
    r.toolCalls += s.toolCalls;
  }
  for (const s of spend) month(s.day).costUsd += s.costUsd ?? 0;
  return [...months.values()]
    .map((r) => ({
      ...r,
      activeHours: Math.round(r.activeHours * 10) / 10,
      costUsd: round2(r.costUsd),
    }))
    .sort((a, b) => (a.month < b.month ? -1 : 1));
}

async function ledgerRows(root) {
  try {
    const { loadClaims, repoLedger } = await import("./ledger_store.js");
    const { claimText } = await import("./ledger.js");
    return loadClaims(repoLedger(root)).map((c) => ({
      day: isoDay(Number(c.provenance?.t ?? 0) * MS_PER_DAY),
      id: String(c.id).slice(0, 12),
      kind: c.kind,
      text: claimText(c).slice(0, 200),
    }));
  } catch {
    return [];
  }
}

/**
 * The rows of one dataset.
 * @param {string} root
 * @param {string} name one of DATASETS
 * @param {{allProjects?: boolean, dir?: string}} [opts]
 * @returns {Promise<Record<string, any>[]>}
 */
export async function datasetRows(root, name, opts = {}) {
  if (!DATASETS.includes(name))
    throw new Error(`unknown dataset "${name}" — one of ${DATASETS.join(", ")}`);
  if (name === "verify")
    return readVerifyEvents(root).map((e) => ({
      day: String(e.finishedAt ?? e.startedAt ?? "").slice(0, 10),
      runId: e.runId,
      finishedAt: e.finishedAt ?? null,
      status: e.status ?? "unknown",
      suites: Array.isArray(e.suites) ? e.suites.length : 0,
      authenticated: Boolean(e.authenticated),
    }));
  if (name === "ledger") return ledgerRows(root);
  if (name === "decisions")
    return listDecisions(root, { limit: Number.MAX_SAFE_INTEGER }).map((d) => ({
      day: d.date,
      id: d.id,
      text: d.text,
    }));
  const collected = collectTranscripts(root, opts);
  if (name === "sessions") return sessionRows(collected);
  if (name === "spend") return spendRows(collected, root);
  return monthRows(sessionRows(collected), spendRows(collected, root));
}
