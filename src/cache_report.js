// forge cache report — prompt-cache efficiency, measured from Claude Code's own session logs.
//
// On agent work most tokens are the prefix sent again on every turn: system prompt, tool
// schemas, CLAUDE.md, the conversation so far. A provider cache bills a reused prefix at a
// tenth of the input price (cost_report.js CACHE_PRICE_RATIO), but only while it stays
// byte-identical and is reused within its TTL. This module reads the logged `usage` of every
// response and reports, per session and in total: the hit ratio, what was paid against what
// the same tokens would have cost uncached, the prefill/decode split, and each cache-busting
// turn with the cause the log can show. Nothing is guessed: a model no price list knows is
// counted in tokens and left out of every dollar figure.

import { BRAND } from "./brand.js";
import { CACHE_PRICE_RATIO, claudeLogFiles, readLogEntries, usageTokens } from "./cost_report.js";
import { fetchPriceCatalog } from "./model_catalog.js";
import { resolveModelPrice } from "./model_tiers.js";

const DAY_MS = 86_400_000;

/**
 * When a turn counts as a cache bust. The prefix changed when the turn wrote far more to the
 * cache than this chain usually does AND read far less than the cache held after the turn
 * before it. "Held" is that turn's read plus its write (what a warm next turn reads back), not
 * its read alone, so a bust right after another bust is still seen.
 *   writes > max(medianFactor × running median of the earlier turns' writes, minTokens)
 *   reads  < readDrop × (previous turn's reads + writes)
 */
export const BUST_RULE = Object.freeze({ medianFactor: 2, minTokens: 5000, readDrop: 0.5 });

/** Anthropic's two cache lifetimes. A turn's writes carry one or the other (usage.cache_creation). */
export const CACHE_TTL_MS = Object.freeze({ "5m": 5 * 60_000, "1h": 60 * 60_000 });

/** The causes a bust can be given, most specific first. */
export const BUST_CAUSES = Object.freeze([
  "compaction",
  "model-switch",
  "ttl-expired",
  "unexplained",
]);

/** Lines that mark a compaction in a Claude Code log: the boundary line, the summary message
 *  that replaces the history, and the `summary` line older versions wrote. */
const isCompaction = (e) =>
  e.type === "summary" ||
  e.isCompactSummary === true ||
  (e.type === "system" && e.subtype === "compact_boundary");

/** @typedef {ReturnType<typeof usageTokens>} Tokens */
/**
 * @typedef {{id: string, session: string, chain: string, at: number, model: string,
 *   t: Tokens, compacted: boolean}} Turn
 */

const writesOf = (/** @type {Tokens} */ t) => t.cacheWrite5mTokens + t.cacheWrite1hTokens;
const inputOf = (/** @type {Tokens} */ t) => t.inTokens + writesOf(t) + t.cacheReadTokens;

/**
 * Every priced-able response in the logs, once each, grouped into chains: a session's own turns
 * ("main") and each subagent's ("agent-<id>", from its transcript). A chain is what shares a
 * cache prefix, so busts are looked for within one. A compaction marker is attached to the next
 * response of its chain. Undated responses are dropped (they have no place in a window or a gap);
 * so are synthetic ones (model `<synthetic>`, an API error Claude Code logs itself) and empty ones.
 * @param {{home?: string, project?: string}} opts
 * @returns {Map<string, Map<string, Turn[]>>} session → chain → turns in time order
 */
export function readCacheTurns({ home, project } = {}) {
  /** @type {Map<string, Map<string, Turn[]>>} */
  const sessions = new Map();
  const seen = new Set();
  for (const file of claudeLogFiles({ home, project })) {
    /** @type {Set<string>} chains whose next response follows a compaction */
    const pending = new Set();
    for (const e of readLogEntries(file.path)) {
      if (!e || typeof e !== "object") continue;
      const chain = e.isSidechain === true ? `agent-${e.agentId ?? "sidechain"}` : "main";
      if (isCompaction(e)) {
        pending.add(chain);
        continue;
      }
      const usage = e.message?.usage ?? e.usage;
      if (!usage || typeof usage !== "object") continue;
      const compacted = pending.delete(chain);
      const id = e.message?.id ?? e.requestId ?? null;
      if (id) {
        if (seen.has(id)) continue; // the same response on another line, or re-logged on resume
        seen.add(id);
      }
      const model = String(e.message?.model ?? e.model ?? "");
      const at = Date.parse(e.timestamp ?? "");
      const t = usageTokens(usage);
      if (model === "<synthetic>" || !Number.isFinite(at) || inputOf(t) + t.outTokens === 0)
        continue;
      const session = String(e.sessionId ?? file.path);
      const chains = sessions.get(session) ?? new Map();
      sessions.set(session, chains);
      const list = chains.get(chain) ?? [];
      chains.set(chain, list);
      list.push({
        id: id ?? `${file.path}#${list.length}`,
        session,
        chain,
        at,
        model,
        t,
        compacted,
      });
    }
  }
  for (const chains of sessions.values())
    for (const list of chains.values()) list.sort((a, b) => a.at - b.at);
  return sessions;
}

/** Insert into an ascending array, keeping it sorted. */
function insertSorted(arr, v) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  arr.splice(lo, 0, v);
}

const medianSorted = (arr) =>
  arr.length % 2 ? arr[(arr.length - 1) >> 1] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2;

/**
 * The cache-busting turns of one chain, by BUST_RULE, each with its likely cause. The cause is
 * the first of BUST_CAUSES the record supports: a compaction marker before the turn; a model
 * other than the previous turn's (each model has its own cache); a pause longer than the TTL of
 * the last write (`ttl-expired`); else `unexplained` (the prefix itself changed: an instruction
 * file, the tool list, the system prompt). `causes` lists every one that applies.
 * @param {Turn[]} turns one chain, in time order
 * @returns {{index: number, turn: Turn, prev: Turn, median: number, held: number,
 *   ttl: "5m"|"1h", gapMs: number, cause: string, causes: string[]}[]}
 */
export function findBusts(turns) {
  const out = [];
  const writes = [];
  /** @type {"5m"|"1h"} */
  let ttl = "5m";
  for (let i = 0; i < turns.length; i++) {
    const cur = turns[i];
    if (i > 0) {
      const prev = turns[i - 1];
      const median = medianSorted(writes);
      const held = prev.t.cacheReadTokens + writesOf(prev.t);
      const w = writesOf(cur.t);
      if (
        w > Math.max(BUST_RULE.medianFactor * median, BUST_RULE.minTokens) &&
        cur.t.cacheReadTokens < BUST_RULE.readDrop * held
      ) {
        const gapMs = cur.at - prev.at;
        const causes = [];
        if (cur.compacted) causes.push("compaction");
        if (cur.model !== prev.model) causes.push("model-switch");
        if (gapMs > CACHE_TTL_MS[ttl]) causes.push("ttl-expired");
        if (!causes.length) causes.push("unexplained");
        out.push({ index: i, turn: cur, prev, median, held, ttl, gapMs, cause: causes[0], causes });
      }
    }
    insertSorted(writes, writesOf(cur.t));
    // The lifetime of what the cache now holds: that of the latest turn that wrote to it.
    if (cur.t.cacheWrite1hTokens > 0) ttl = "1h";
    else if (cur.t.cacheWrite5mTokens > 0) ttl = "5m";
  }
  return out;
}

/** A zeroed accumulator of tokens and dollars. */
const emptyTotals = () => ({
  turns: 0,
  tokens: { uncached: 0, write5m: 0, write1h: 0, read: 0, output: 0 },
  // Dollar sums cover priced turns only; `pricedTokens` says how much of the input that is.
  cost: { paid: 0, noCache: 0, prefill: 0, decode: 0 },
  pricedInput: 0,
  busts: 0,
  bustTokens: 0,
  bustCost: 0,
  bustExtraCost: 0,
});

/**
 * Add one turn to an accumulator, priced by `price` (null: tokens only).
 * @param {ReturnType<typeof emptyTotals>} acc
 * @param {Turn} turn
 * @param {{inCost: number, outCost: number}|null} price per million tokens
 */
function addTurn(acc, turn, price) {
  const { t } = turn;
  acc.turns += 1;
  acc.tokens.uncached += t.inTokens;
  acc.tokens.write5m += t.cacheWrite5mTokens;
  acc.tokens.write1h += t.cacheWrite1hTokens;
  acc.tokens.read += t.cacheReadTokens;
  acc.tokens.output += t.outTokens;
  if (!price) return;
  const prefill =
    (t.inTokens * price.inCost +
      t.cacheWrite5mTokens * price.inCost * CACHE_PRICE_RATIO.write5m +
      t.cacheWrite1hTokens * price.inCost * CACHE_PRICE_RATIO.write1h +
      t.cacheReadTokens * price.inCost * CACHE_PRICE_RATIO.read) /
    1e6;
  const decode = (t.outTokens * price.outCost) / 1e6;
  acc.cost.prefill += prefill;
  acc.cost.decode += decode;
  acc.cost.paid += prefill + decode;
  acc.cost.noCache += (inputOf(t) * price.inCost) / 1e6 + decode;
  acc.pricedInput += inputOf(t);
}

const share = (part, whole) => (whole > 0 ? part / whole : null);

/** The derived view of an accumulator: hit ratio, savings, prefill/decode shares. */
function summarize(acc) {
  const k = acc.tokens;
  const input = k.uncached + k.write5m + k.write1h + k.read;
  const saved = acc.cost.noCache - acc.cost.paid;
  return {
    turns: acc.turns,
    tokens: { ...k, input },
    hitRatio: share(k.read, input),
    cost: {
      paid: acc.cost.paid,
      noCache: acc.cost.noCache,
      saved,
      savedShare: share(saved, acc.cost.noCache),
    },
    prefill: {
      tokens: input,
      tokenShare: share(input, input + k.output),
      cost: acc.cost.prefill,
      costShare: share(acc.cost.prefill, acc.cost.paid),
    },
    decode: {
      tokens: k.output,
      tokenShare: share(k.output, input + k.output),
      cost: acc.cost.decode,
      costShare: share(acc.cost.decode, acc.cost.paid),
    },
    pricedInputShare: share(acc.pricedInput, input),
    busts: {
      count: acc.busts,
      tokens: acc.bustTokens,
      cost: acc.bustCost,
      extraCost: acc.bustExtraCost,
    },
  };
}

const iso = (ms) => new Date(ms).toISOString();

/**
 * The cache report for one project's Claude Code logs over the last `days` days.
 * Busts are found over each chain's whole history (so a window's first turn still has the
 * turn before it), then kept when the busting turn falls in the window.
 * @param {{root?: string, home?: string, project?: string, days?: number, now?: number,
 *   date?: string, fetchImpl?: Function}} [opts] `project` is the working directory whose log
 *   folder is read (default `root`); `root` is where the price-catalog cache lives; `now`,
 *   `date` and `fetchImpl` are test seams passed to the pricing.
 */
export function cacheReport({
  root = process.cwd(),
  home,
  project = root,
  days = 7,
  now = Date.now(),
  date,
  fetchImpl,
} = {}) {
  const since = now - days * DAY_MS;
  const sessions = readCacheTurns({ home, project });
  const inWindow = (/** @type {Turn} */ t) => t.at >= since && t.at < now;
  const models = new Set();
  for (const chains of sessions.values())
    for (const list of chains.values()) for (const t of list) if (inWindow(t)) models.add(t.model);
  // One catalog lookup for the whole report, however many models the logs name.
  const priceCatalog = models.size ? fetchPriceCatalog({ root, fetchImpl }) : null;
  /** @type {Map<string, {inCost: number, outCost: number}|null>} */
  const prices = new Map();
  for (const m of [...models].sort()) {
    const p = resolveModelPrice(m, { root, date, priceCatalog });
    prices.set(m, p ? { inCost: p.inCost, outCost: p.outCost } : null);
  }
  const total = emptyTotals();
  const rows = [];
  const allBusts = [];
  for (const [id, chains] of sessions) {
    const acc = emptyTotals();
    const busts = [];
    let first = Infinity;
    let last = -Infinity;
    const used = new Set();
    let agents = 0;
    for (const [chain, list] of chains) {
      const shown = list.filter(inWindow);
      if (!shown.length) continue;
      if (chain !== "main") agents += 1;
      for (const t of shown) {
        addTurn(acc, t, prices.get(t.model) ?? null);
        addTurn(total, t, prices.get(t.model) ?? null);
        used.add(t.model);
        first = Math.min(first, t.at);
        last = Math.max(last, t.at);
      }
      for (const b of findBusts(list)) {
        if (!inWindow(b.turn)) continue;
        const price = prices.get(b.turn.model) ?? null;
        const w5 = b.turn.t.cacheWrite5mTokens;
        const w1 = b.turn.t.cacheWrite1hTokens;
        const cost = price
          ? ((w5 * CACHE_PRICE_RATIO.write5m + w1 * CACHE_PRICE_RATIO.write1h) * price.inCost) / 1e6
          : null;
        // What the same tokens would have cost read back from a warm cache instead.
        const extraCost =
          cost === null ? null : cost - ((w5 + w1) * CACHE_PRICE_RATIO.read * price.inCost) / 1e6;
        const row = {
          session: id,
          chain,
          turn: b.index + 1,
          at: iso(b.turn.at),
          gapSeconds: Math.round(b.gapMs / 1000),
          model: b.turn.model,
          previousModel: b.prev.model,
          rewriteTokens: w5 + w1,
          readTokens: b.turn.t.cacheReadTokens,
          heldTokens: b.held,
          medianWriteTokens: b.median,
          ttl: b.ttl,
          cause: b.cause,
          causes: b.causes,
          cost,
          extraCost,
        };
        busts.push(row);
        for (const a of [acc, total]) {
          a.busts += 1;
          a.bustTokens += row.rewriteTokens;
          a.bustCost += cost ?? 0;
          a.bustExtraCost += extraCost ?? 0;
        }
      }
    }
    if (!acc.turns) continue;
    busts.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    allBusts.push(...busts);
    rows.push({
      id,
      started: iso(first),
      ended: iso(last),
      agents,
      models: [...used].sort(),
      ...summarize(acc),
      bustEvents: busts,
    });
  }
  rows.sort((a, b) => (a.started < b.started ? -1 : a.started > b.started ? 1 : 0));
  const unpriced = [...prices].filter(([, p]) => !p).map(([m]) => m);
  /** @type {Record<string, number>} */
  const byCause = {};
  for (const c of BUST_CAUSES) byCause[c] = allBusts.filter((b) => b.cause === c).length;
  return {
    window: { days, since: iso(since), until: iso(now) },
    project,
    rule: BUST_RULE,
    priceRatio: CACHE_PRICE_RATIO,
    basis: "estimate: logged tokens × published per-token prices (not an invoice)",
    complete: unpriced.length === 0,
    unpriced,
    totals: { sessions: rows.length, ...summarize(total), bustsByCause: byCause },
    sessions: rows,
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const pct = (v) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(1)}%`);
const usd = (v) => (v === null || v === undefined ? "n/a" : `$${v.toFixed(2)}`);
const num = (n) => Math.round(n).toLocaleString("en-US");
const mtok = (n) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${n}`;
const minute = (isoText) => `${isoText.slice(0, 10)} ${isoText.slice(11, 16)}`;

/** Rows printed before the rest is left to --json. */
const SHOW = 15;

/**
 * Plain-text rendering of cacheReport. Numbers only: no log content is ever printed.
 * @param {ReturnType<typeof cacheReport>} r
 */
export function renderCacheReport(r) {
  const t = r.totals;
  const lines = [
    `Prompt cache — last ${r.window.days} day(s), ${minute(r.window.since)} to ${minute(r.window.until)} UTC`,
  ];
  if (!t.sessions) {
    lines.push(
      "",
      `  no Claude Code responses logged for ${r.project} in this window`,
      "  (logs are read from ~/.claude/projects/<this folder>/; widen the window with --days)",
    );
    return lines.join("\n");
  }
  lines.push(
    `  ${t.sessions} session(s) · ${num(t.turns)} response(s)`,
    "",
    `  hit ratio  ${pct(t.hitRatio)} of ${mtok(t.tokens.input)} input tokens read from the cache (written ${mtok(t.tokens.write5m + t.tokens.write1h)}, uncached ${mtok(t.tokens.uncached)})`,
    `  paid       ${usd(t.cost.paid)} · uncached it would be ${usd(t.cost.noCache)} · saved ${usd(t.cost.saved)} (${pct(t.cost.savedShare)})`,
    `  prefill    ${pct(t.prefill.tokenShare)} of tokens · ${pct(t.prefill.costShare)} of cost (${usd(t.prefill.cost)})`,
    `  decode     ${pct(t.decode.tokenShare)} of tokens · ${pct(t.decode.costShare)} of cost (${usd(t.decode.cost)})`,
    `  busts      ${t.busts.count} · ${mtok(t.busts.tokens)} tokens re-written · ${usd(t.busts.cost)} (${usd(t.busts.extraCost)} more than reading them back)`,
  );
  if (t.busts.count)
    lines.push(
      `             ${BUST_CAUSES.filter((c) => t.bustsByCause[c])
        .map((c) => `${c} ${t.bustsByCause[c]}`)
        .join(" · ")}`,
    );
  lines.push("", "  session   started (UTC)     resp.  agents  hit     paid      saved     busts");
  for (const s of r.sessions.slice(0, SHOW))
    lines.push(
      `  ${s.id.slice(0, 8).padEnd(8)}  ${minute(s.started)}  ${String(s.turns).padStart(5)}  ${String(s.agents).padStart(6)}  ${pct(s.hitRatio).padStart(6)}  ${usd(s.cost.paid).padStart(8)}  ${usd(s.cost.saved).padStart(8)}  ${String(s.busts.count).padStart(5)}`,
    );
  if (r.sessions.length > SHOW)
    lines.push(`  (+${r.sessions.length - SHOW} more sessions — --json lists every one)`);
  const busts = r.sessions
    .flatMap((s) => s.bustEvents)
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.rewriteTokens - a.rewriteTokens);
  if (busts.length) {
    lines.push(
      "",
      "  costliest busts      session   chain           turn   re-written  cost     cause",
    );
    for (const b of busts.slice(0, SHOW))
      lines.push(
        `  ${minute(b.at)}     ${b.session.slice(0, 8).padEnd(8)}  ${b.chain.slice(0, 14).padEnd(14)}  ${`#${b.turn}`.padStart(5)}  ${num(b.rewriteTokens).padStart(10)}  ${usd(b.cost).padStart(7)}  ${b.cause}${b.cause === "ttl-expired" ? ` (${Math.round(b.gapSeconds / 60)} min idle, ${b.ttl} TTL)` : b.cause === "model-switch" ? ` (${b.previousModel} → ${b.model})` : ""}`,
      );
    if (busts.length > SHOW)
      lines.push(`  (+${busts.length - SHOW} more — --json lists every one)`);
    if (t.bustsByCause.unexplained)
      lines.push(
        "",
        `  unexplained: the prefix itself changed (an instruction file, the tool list, the system prompt) — \`${BRAND.cli} cache prefix\` checks what ${BRAND.cli} emits`,
      );
  }
  lines.push(
    "",
    `  rule: a bust writes > max(${BUST_RULE.medianFactor}× the chain's median write, ${num(BUST_RULE.minTokens)}) and reads < ${BUST_RULE.readDrop * 100}% of what the cache held after the turn before`,
    `  prices: cache write ${CACHE_PRICE_RATIO.write5m}× input (5 min) / ${CACHE_PRICE_RATIO.write1h}× (1 h), read ${CACHE_PRICE_RATIO.read}× — ${r.basis}`,
  );
  if (r.unpriced.length)
    lines.push(`  unpriced (tokens counted, left out of every $): ${r.unpriced.join(", ")}`);
  return lines.join("\n");
}
