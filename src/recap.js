// forge recap — a month of Claude Code work on this repo, from local files only: the session
// transcripts Claude Code keeps (sessions, active days and hours, prompts, tool calls, model
// mix and an estimated cost) beside what forgekit recorded for the same month (commits, verify
// verdicts, ledger claims, decisions). Anthropic's own monthly recap is built from claude.ai
// chats; this one covers the coding sessions. Months are UTC. Nothing leaves the machine.
import { execFileSync } from "node:child_process";
import { CACHE_PRICE_RATIO, usageTokens } from "./cost_report.js";
import { listDecisions } from "./decide.js";
import { resolveModelPrice } from "./model_tiers.js";
import { claudeProjectsDir, forEachTranscriptLine, projectSlug } from "./transcripts.js";
import { readVerifyEvents } from "./verify.js";

const IDLE_GAP_MS = 30 * 60 * 1000;
const MS_PER_DAY = 86_400_000;

/** "YYYY-MM" for a date, UTC. */
export const monthOf = (d = new Date()) => new Date(d).toISOString().slice(0, 7);

/** [start, end) of a "YYYY-MM" month as epoch ms, UTC. Throws on a malformed month. */
export function monthRange(month) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month));
  if (!m) throw new Error(`month must be YYYY-MM, got "${month}"`);
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, 1);
  const end = Date.UTC(Number(m[1]), Number(m[2]), 1);
  return { start, end };
}

/** A user line that is something a person typed, not a tool result or a meta line. */
function isPrompt(entry) {
  if (entry.type !== "user" || entry.isMeta) return false;
  const c = entry.message?.content;
  if (typeof c === "string") return c.trim().length > 0;
  return (
    Array.isArray(c) &&
    c.some((b) => b?.type === "text") &&
    !c.some((b) => b?.type === "tool_result")
  );
}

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
 * Everything the transcripts say about one month.
 * @param {{month: string, project?: string|null, dir?: string}} opts
 */
export function transcriptMonth({ month, project = null, dir = claudeProjectsDir() }) {
  const { start, end } = monthRange(month);
  const sessionTimes = new Map();
  const days = new Set();
  const tools = new Map();
  const tokens = new Map();
  const seenMessages = new Set();
  let prompts = 0;
  const add = (model, t) => {
    const acc = tokens.get(model) ?? {
      inTokens: 0,
      outTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      cacheReadTokens: 0,
    };
    for (const k of Object.keys(acc)) acc[k] += t[k] ?? 0;
    tokens.set(model, acc);
  };
  const { found } = forEachTranscriptLine(
    (e) => {
      const ts = Date.parse(e.timestamp ?? "");
      if (!Number.isFinite(ts) || ts < start || ts >= end) return;
      const sid = e.sessionId ?? "unknown";
      if (!sessionTimes.has(sid)) sessionTimes.set(sid, []);
      sessionTimes.get(sid).push(ts);
      days.add(new Date(ts).toISOString().slice(0, 10));
      if (isPrompt(e)) prompts++;
      if (e.type !== "assistant" || !e.message) return;
      const content = Array.isArray(e.message.content) ? e.message.content : [];
      for (const b of content)
        if (b?.type === "tool_use" && b.name) tools.set(b.name, (tools.get(b.name) ?? 0) + 1);
      const usage = e.message.usage;
      const id = e.message.id ?? e.requestId;
      if (!usage || (id && seenMessages.has(id))) return;
      if (id) seenMessages.add(id);
      add(e.message.model ?? "unknown", usageTokens(usage));
      // The advisor's own calls are billed at its rate and logged as usage iterations.
      for (const it of Array.isArray(usage.iterations) ? usage.iterations : [])
        if (it?.type === "advisor_message" && it.model) add(it.model, usageTokens(it));
    },
    { dir, project: project ?? undefined },
  );
  let active = 0;
  for (const times of sessionTimes.values()) active += activeMs(times.sort((a, b) => a - b));
  return {
    found,
    sessions: sessionTimes.size,
    activeDays: days.size,
    activeHours: Math.round((active / 3_600_000) * 10) / 10,
    prompts,
    tools: [...tools.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, calls]) => ({ name, calls })),
    tokens,
  };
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

/**
 * Price each model's tokens; an unpriced model is listed, never billed at a guess.
 * @param {Map<string, Record<string, number>>} tokens
 * @param {{root?: string, date?: string}} [opts]
 */
export function priceModels(tokens, { root, date } = {}) {
  let total = 0;
  const unpriced = [];
  const models = [];
  for (const [model, u] of tokens) {
    const cost = costOf(model, u, { root, date });
    if (cost === null) unpriced.push(model);
    else total += cost;
    models.push({ model, cost, inTokens: u.inTokens, outTokens: u.outTokens });
  }
  models.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  return { total: Math.round(total * 100) / 100, models, unpriced };
}

/** Commits on HEAD in [start, end), or null outside a git repo. */
function commitsIn(root, start, end) {
  try {
    const out = execFileSync(
      "git",
      [
        "log",
        `--since=${new Date(start).toISOString()}`,
        `--until=${new Date(end).toISOString()}`,
        "--format=%H",
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.split("\n").filter(Boolean).length;
  } catch {
    return null;
  }
}

async function ledgerClaimsIn(root, start, end) {
  try {
    const { loadClaims, repoLedger } = await import("./ledger_store.js");
    const from = Math.floor(start / MS_PER_DAY);
    const to = Math.floor(end / MS_PER_DAY);
    return loadClaims(repoLedger(root)).filter((c) => {
      const t = Number(c.provenance?.t ?? 0);
      return t >= from && t < to;
    }).length;
  } catch {
    return 0;
  }
}

/**
 * The whole recap for one month.
 * @param {string} root
 * @param {{month?: string, allProjects?: boolean, dir?: string}} [opts]
 */
export async function recap(root, { month = monthOf(), allProjects = false, dir } = {}) {
  const { start, end } = monthRange(month);
  const project = allProjects ? null : projectSlug(root);
  const t = transcriptMonth({ month, project, dir });
  const cost = priceModels(t.tokens, { root });
  const verdicts = {};
  for (const e of readVerifyEvents(root)) {
    const at = Date.parse(e.finishedAt ?? e.startedAt ?? "");
    if (Number.isFinite(at) && at >= start && at < end)
      verdicts[e.status ?? "unknown"] = (verdicts[e.status ?? "unknown"] ?? 0) + 1;
  }
  const decisions = listDecisions(root, { limit: Number.MAX_SAFE_INTEGER }).filter((d) =>
    String(d.date).startsWith(month),
  ).length;
  return {
    month,
    scope: allProjects ? "all projects" : project,
    transcriptsFound: t.found,
    sessions: t.sessions,
    activeDays: t.activeDays,
    activeHours: t.activeHours,
    prompts: t.prompts,
    toolCalls: t.tools.reduce((n, x) => n + x.calls, 0),
    topTools: t.tools.slice(0, 10),
    cost: {
      estimateUsd: cost.total,
      basis: "logged tokens × published per-token prices (not an invoice)",
      byModel: cost.models,
      unpriced: cost.unpriced,
    },
    repo: {
      commits: commitsIn(root, start, end),
      verify: verdicts,
      ledgerClaims: await ledgerClaimsIn(root, start, end),
      decisions,
    },
  };
}

/** Plain-text rendering for the terminal. */
export function renderRecap(r) {
  const lines = [
    `Recap ${r.month} (${r.scope}, UTC)`,
    "",
    `  sessions      ${r.sessions} over ${r.activeDays} day(s), about ${r.activeHours} active hour(s)`,
    `  prompts       ${r.prompts}`,
    `  tool calls    ${r.toolCalls}${
      r.topTools.length
        ? ` — ${r.topTools
            .slice(0, 5)
            .map((x) => `${x.name} ${x.calls}`)
            .join(", ")}`
        : ""
    }`,
    `  est. cost     $${r.cost.estimateUsd.toFixed(2)}${r.cost.unpriced.length ? ` (unpriced: ${r.cost.unpriced.join(", ")})` : ""}`,
  ];
  for (const m of r.cost.byModel.slice(0, 5))
    lines.push(
      `                ${m.model}: ${m.cost === null ? "unpriced" : `$${m.cost.toFixed(2)}`}`,
    );
  const v = Object.entries(r.repo.verify)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  lines.push(
    "",
    `  commits       ${r.repo.commits ?? "not a git repo"}`,
    `  verify runs   ${v || "none"}`,
    `  ledger claims ${r.repo.ledgerClaims}`,
    `  decisions     ${r.repo.decisions}`,
  );
  if (!r.transcriptsFound)
    lines.push("", "  No Claude Code transcripts found (CLAUDE_CONFIG_DIR or ~/.claude).");
  return lines.join("\n");
}

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/** A single self-contained HTML page (no scripts, no external requests). */
export function recapHtml(r) {
  const row = (k, v) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const tools = r.topTools.map((t) => row(t.name, t.calls)).join("");
  const models = r.cost.byModel
    .map((m) => row(m.model, m.cost === null ? "unpriced" : `$${m.cost.toFixed(2)}`))
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recap ${esc(r.month)}</title>
<style>
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1c1a;--muted:#6b675f;--line:#e3dfd6}
@media (prefers-color-scheme:dark){:root{--bg:#161513;--fg:#ecebe7;--muted:#a19c92;--line:#2e2c28}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 16px}
h1{font-size:1.6rem;margin:0 0 4px}p{color:var(--muted);margin:0 0 24px}
h2{font-size:1rem;margin:28px 0 8px}table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:6px 0;border-bottom:1px solid var(--line)}td{text-align:right;font-variant-numeric:tabular-nums}
</style></head><body><main>
<h1>Recap ${esc(r.month)}</h1><p>${esc(r.scope)} · months are UTC · cost is an estimate, not an invoice</p>
<h2>Sessions</h2><table>${row("Sessions", r.sessions)}${row("Active days", r.activeDays)}${row("Active hours", r.activeHours)}${row("Prompts", r.prompts)}${row("Tool calls", r.toolCalls)}${row("Estimated cost (USD)", `$${r.cost.estimateUsd.toFixed(2)}`)}</table>
<h2>Top tools</h2><table>${tools || row("none", "")}</table>
<h2>Models</h2><table>${models || row("none", "")}</table>
<h2>This repo</h2><table>${row("Commits", r.repo.commits ?? "not a git repo")}${Object.entries(
    r.repo.verify,
  )
    .map(([k, n]) => row(`Verify ${k}`, n))
    .join(
      "",
    )}${row("Ledger claims", r.repo.ledgerClaims)}${row("Decisions", r.repo.decisions)}</table>
</main></body></html>
`;
}
