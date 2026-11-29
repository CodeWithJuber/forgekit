// Trip wires over supervised runs (the six-layer playbook's observability layer: "every tool
// call, every dollar, every retry gets logged; a trip wire fires the moment behavior drifts").
// Each metric is compared with its own baseline (the median of the first `warmup` runs) and fed
// to a one-sided CUSUM (anchor.cusum): a single expensive run drains back to zero, a sustained
// rise — every run costing half again as much, denials creeping up — fires. Pure.
import { cusum } from "./anchor.js";

export const TRIP_METRICS = Object.freeze([
  "costUsd",
  "tokens",
  "toolCalls",
  "repairs",
  "denials",
  "jsonRepairs",
  "failed",
]);

/** One run's observable behaviour, from its record. */
export function runMetrics(record) {
  const events = record?.events ?? [];
  return {
    id: record?.id,
    at: record?.updatedAt ?? "",
    costUsd: Number(record?.usage?.costUsd) || 0,
    tokens: Number(record?.usage?.tokens) || 0,
    toolCalls: Number(record?.usage?.toolCalls) || 0,
    repairs: Number(record?.usage?.repairs) || 0,
    denials: events.filter((e) => e.type === "gate.denied").length,
    // A model whose replies need repair more and more often has drifted (src/json_repair.js).
    jsonRepairs: events.filter((e) => e.type === "json.repaired").length,
    failed: record?.status === "done" ? 0 : 1,
  };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
    : 0;
};

/**
 * Which metrics have drifted. Runs are taken in time order; the first `warmup` set the baseline.
 * The per-run signal is the relative excess over the baseline, capped at 1 (a count with a zero
 * baseline signals 1 whenever it is non-zero; `failed` signals its excess over the baseline rate).
 * @param {any[]} records run records
 * @param {{warmup?: number, k?: number, h?: number}} [opts]
 */
export function tripWires(records, { warmup = 5, k = 0.35, h = 1.0 } = {}) {
  const runs = (records ?? []).map(runMetrics).sort((a, b) => a.at.localeCompare(b.at));
  if (runs.length <= warmup) return { runs: runs.length, warmup, fired: [], watching: false };
  const base = runs.slice(0, warmup);
  const tail = runs.slice(warmup);
  const fired = [];
  for (const m of TRIP_METRICS) {
    const b =
      m === "failed"
        ? base.reduce((a, r) => a + r.failed, 0) / warmup
        : median(base.map((r) => r[m]));
    const signal = tail.map((r) => {
      const x = r[m];
      if (m === "failed") return Math.max(0, x - b);
      if (b <= 0) return x > 0 ? 1 : 0;
      return Math.min(1, Math.max(0, x / b - 1));
    });
    const c = cusum(signal, { k, h });
    if (c.alarm)
      fired.push({
        metric: m,
        baseline: Math.round(b * 1000) / 1000,
        since: tail[c.firstAlarm].id,
        at: tail[c.firstAlarm].at,
        statistic: Math.round(c.C.at(-1) * 100) / 100,
      });
  }
  return { runs: runs.length, warmup, fired, watching: true };
}
