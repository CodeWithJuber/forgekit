// forge cache report — hit ratio, savings, prefill/decode and cache busts, counted from
// fixture Claude Code logs written into the sandboxed $HOME (test/_setup.js).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BUST_RULE,
  cacheReport,
  findBusts,
  readCacheTurns,
  renderCacheReport,
} from "../src/cache_report.js";
import { handleCache } from "../src/cli/cache.js";
import { CACHE_PRICE_RATIO, claudeLogFolder, estimateSpendFromLogs } from "../src/cost_report.js";
import { resolveModelPrice } from "../src/model_tiers.js";

const MIN = 60_000;
const DAY = 86_400_000;
// Relative to the real clock: the CLI handler reads the window from Date.now().
const NOW = Date.now();
const T0 = NOW - 2 * DAY;
const OPUS = "claude-opus-4-8";
const SONNET = "claude-sonnet-4-6";

// A project folder whose real path names the log folder, as Claude Code names it from its cwd
// (the native realpath, so a TMPDIR behind a symlink or a Windows short name still matches).
const project = realpathSync.native(mkdtempSync(join(tmpdir(), "forge-cache-project-")));
const logDir = join(homedir(), ".claude", "projects", claudeLogFolder(project));

/** One main-chain response of session A: [minutes after T0, model, uncached, writes, reads, out]. */
const MAIN = [
  [0, OPUS, 10, 20000, 0, 500], //  1 cold start
  [1, OPUS, 5, 2000, 20000, 400], //  2 warm
  [2, OPUS, 5, 1500, 22000, 300], //  3 warm
  [20, OPUS, 5, 24000, 0, 300], //  4 bust: 18 min idle > 5 min TTL
  [21, OPUS, 5, 1000, 24000, 200], //  5 warm
  [22, SONNET, 5, 25000, 0, 200], //  6 bust: model switch
  [23, SONNET, 5, 1000, 25000, 200], //  7 warm
  [24, SONNET, 5, 9000, 3000, 300], //  8 bust: after a compaction
  [25, SONNET, 5, 800, 12000, 200], //  9 warm
  [26, SONNET, 5, 13000, 2000, 100], // 10 bust: nothing explains it
];
/** A subagent of session A, interleaved in time: its cold start is not a bust of the main chain. */
const AGENT = [
  [1.5, OPUS, 3, 8000, 0, 100],
  [2.5, OPUS, 3, 500, 8000, 100],
];

const usageOf = ([, , uncached, writes, reads, out]) => ({
  input_tokens: uncached,
  cache_creation_input_tokens: writes,
  cache_read_input_tokens: reads,
  output_tokens: out,
});
const line = (o) => `${JSON.stringify(o)}\n`;
const response = (session, id, row, extra = {}) =>
  line({
    type: "assistant",
    sessionId: session,
    timestamp: new Date(T0 + row[0] * MIN).toISOString(),
    message: { id, model: row[1], usage: usageOf(row) },
    ...extra,
  });

mkdirSync(join(logDir, "sess-a", "subagents"), { recursive: true });
{
  let a = "";
  MAIN.forEach((row, i) => {
    if (i === 7)
      a +=
        line({ type: "system", subtype: "compact_boundary", sessionId: "sess-a" }) +
        line({ type: "user", isCompactSummary: true, sessionId: "sess-a" });
    a += response("sess-a", `a${i + 1}`, row, { isSidechain: false });
    if (i === 1) a += response("sess-a", "a2", row); // one response, logged on two lines
  });
  // An API error Claude Code logs itself: not a response, never priced.
  a += line({
    type: "assistant",
    sessionId: "sess-a",
    timestamp: new Date(T0 + 27 * MIN).toISOString(),
    message: { id: "syn1", model: "<synthetic>", usage: usageOf([0, "", 0, 0, 0, 0]) },
  });
  writeFileSync(join(logDir, "sess-a.jsonl"), a);
  writeFileSync(
    join(logDir, "sess-a", "subagents", "agent-x1.jsonl"),
    AGENT.map((row, i) =>
      response("sess-a", `x${i + 1}`, row, { isSidechain: true, agentId: "x1" }),
    ).join(""),
  );
  // Session B, ten days old: outside the default window.
  writeFileSync(
    join(logDir, "sess-b.jsonl"),
    line({
      type: "assistant",
      sessionId: "sess-b",
      timestamp: new Date(NOW - 10 * DAY).toISOString(),
      message: { id: "b1", model: OPUS, usage: usageOf([0, OPUS, 100, 1000, 0, 50]) },
    }),
  );
  // Session C: a model no price list knows — counted in tokens, left out of every $.
  writeFileSync(
    join(logDir, "sess-c.jsonl"),
    line({
      type: "assistant",
      sessionId: "sess-c",
      timestamp: new Date(NOW - DAY).toISOString(),
      message: { id: "c1", model: "mystery-model-x", usage: usageOf([0, "", 1000, 0, 0, 10]) },
    }),
  );
}

const report = (days = 7) => cacheReport({ root: project, project, days, now: NOW });
const price = (model) => resolveModelPrice(model, { root: project });
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);

/** Expected tokens and dollars of a set of fixture rows, all 5-minute writes. */
function expected(rows) {
  const k = {
    uncached: 0,
    writes: 0,
    reads: 0,
    out: 0,
    paid: 0,
    noCache: 0,
    prefill: 0,
    decode: 0,
  };
  for (const [, model, uncached, writes, reads, out] of rows) {
    const p = price(model);
    k.uncached += uncached;
    k.writes += writes;
    k.reads += reads;
    k.out += out;
    const prefill =
      (uncached * p.inCost +
        writes * p.inCost * CACHE_PRICE_RATIO.write5m +
        reads * p.inCost * CACHE_PRICE_RATIO.read) /
      1e6;
    const decode = (out * p.outCost) / 1e6;
    k.prefill += prefill;
    k.decode += decode;
    k.paid += prefill + decode;
    k.noCache += ((uncached + writes + reads) * p.inCost) / 1e6 + decode;
  }
  return k;
}

test("cache report: hit ratio, paid vs uncached, prefill/decode shares — per session", () => {
  const r = report();
  const a = r.sessions.find((s) => s.id === "sess-a");
  assert.ok(a, "session A is reported");
  const k = expected([...MAIN, ...AGENT]);
  assert.equal(a.turns, MAIN.length + AGENT.length, "each response once; synthetic one skipped");
  assert.equal(a.agents, 1, "the subagent transcript is part of its session");
  assert.deepEqual(a.models, [OPUS, SONNET]);
  const input = k.uncached + k.writes + k.reads;
  assert.equal(a.tokens.input, input);
  assert.equal(a.tokens.read, k.reads);
  near(a.hitRatio, k.reads / input, "hit ratio = read / (read + creation + uncached)");
  near(a.cost.paid, k.paid, "paid");
  near(a.cost.noCache, k.noCache, "uncached price");
  near(a.cost.saved, k.noCache - k.paid, "saved");
  near(a.prefill.tokenShare, input / (input + k.out), "prefill token share");
  near(a.decode.tokenShare, k.out / (input + k.out), "decode token share");
  near(a.prefill.costShare, k.prefill / k.paid, "prefill cost share");
  near(a.decode.costShare, k.decode / k.paid, "decode cost share");
  near(a.prefill.costShare + a.decode.costShare, 1, "shares add up");
});

test("cache report: each bust is found with its turn, tokens, cost and cause", () => {
  const a = report().sessions.find((s) => s.id === "sess-a");
  const busts = a.bustEvents;
  assert.deepEqual(
    busts.map((b) => [b.chain, b.turn, b.cause]),
    [
      ["main", 4, "ttl-expired"],
      ["main", 6, "model-switch"],
      ["main", 8, "compaction"],
      ["main", 10, "unexplained"],
    ],
    "the subagent's cold start is not a bust of the main chain",
  );
  const [ttl, sw, compact] = busts;
  assert.equal(ttl.at, new Date(T0 + 20 * MIN).toISOString());
  assert.equal(ttl.gapSeconds, 18 * 60);
  assert.equal(ttl.ttl, "5m");
  assert.equal(ttl.rewriteTokens, 24000);
  const inCost = price(OPUS).inCost;
  near(ttl.cost, (24000 * inCost * CACHE_PRICE_RATIO.write5m) / 1e6, "re-write cost");
  near(
    ttl.extraCost,
    (24000 * inCost * (CACHE_PRICE_RATIO.write5m - CACHE_PRICE_RATIO.read)) / 1e6,
    "cost above a cache read",
  );
  assert.equal(sw.previousModel, OPUS);
  assert.equal(sw.model, SONNET);
  assert.deepEqual(compact.causes, ["compaction"], "one minute after the turn before: no TTL");
  assert.equal(a.busts.count, 4);
  assert.equal(a.busts.tokens, 24000 + 25000 + 9000 + 13000);
  const r = report();
  assert.deepEqual(r.totals.bustsByCause, {
    compaction: 1,
    "model-switch": 1,
    "ttl-expired": 1,
    unexplained: 1,
  });
  assert.match(renderCacheReport(r), /cache prefix/, "an unexplained bust points at the check");
});

test("findBusts: the robust rule — a 1h TTL, back-to-back busts and small churn", () => {
  const turn = (at, writes, reads, { w1h = false, model = OPUS, compacted = false } = {}) => ({
    id: String(at),
    session: "s",
    chain: "main",
    at: at * MIN,
    model,
    compacted,
    t: {
      inTokens: 0,
      outTokens: 0,
      cacheWrite5mTokens: w1h ? 0 : writes,
      cacheWrite1hTokens: w1h ? writes : 0,
      cacheReadTokens: reads,
    },
  });
  // 1-hour writes: a 30-minute pause is not an expiry, so that bust is unexplained.
  const hour = findBusts([
    turn(0, 30000, 0, { w1h: true }),
    turn(1, 1000, 30000, { w1h: true }),
    turn(31, 32000, 0, { w1h: true }),
  ]);
  assert.deepEqual(
    hour.map((b) => [b.index, b.ttl, b.cause]),
    [[2, "1h", "unexplained"]],
  );
  // A bust right after a bust (the turn before read nothing) is still a bust.
  const twice = findBusts([
    turn(0, 30000, 0),
    ...[1, 2, 3, 4, 5].map((m) => turn(m, 1000, 29000 + m * 1000)),
    turn(12, 36000, 0),
    turn(20, 36500, 0),
  ]);
  assert.deepEqual(
    twice.map((b) => [b.index, b.cause]),
    [
      [6, "ttl-expired"],
      [7, "ttl-expired"],
    ],
  );
  // Below the floor, or with the cache read still warm: no bust.
  const quiet = findBusts([
    turn(0, 3000, 0),
    turn(1, BUST_RULE.minTokens - 1, 0),
    turn(2, 40000, 6000),
  ]);
  assert.deepEqual(quiet, [], "4999 is under the floor; 6000 read is over half of what was held");
});

test("cache report: the window, unpriced models and the totals", () => {
  const week = report(7);
  assert.equal(week.window.days, 7);
  assert.equal(week.window.until, new Date(NOW).toISOString());
  assert.deepEqual(
    week.sessions.map((s) => s.id),
    ["sess-a", "sess-c"],
    "ten-day-old session B is outside",
  );
  const month = report(30);
  assert.deepEqual(
    month.sessions.map((s) => s.id),
    ["sess-b", "sess-a", "sess-c"],
    "sorted by start",
  );
  assert.deepEqual(week.unpriced, ["mystery-model-x"]);
  assert.equal(week.complete, false);
  const c = week.sessions.find((s) => s.id === "sess-c");
  assert.equal(c.tokens.uncached, 1000, "an unpriced model's tokens are counted");
  assert.equal(c.cost.paid, 0, "and its dollars are not guessed");
  const a = week.sessions.find((s) => s.id === "sess-a");
  near(week.totals.cost.paid, a.cost.paid, "totals price what was priced");
  assert.equal(week.totals.sessions, 2);
  assert.equal(week.totals.tokens.uncached, a.tokens.uncached + 1000);
});

test("readCacheTurns: the older `summary` line also marks a compaction", () => {
  const other = realpathSync.native(mkdtempSync(join(tmpdir(), "forge-cache-old-")));
  const dir = join(homedir(), ".claude", "projects", claudeLogFolder(other));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "old.jsonl"),
    response("old", "o1", MAIN[0]) +
      line({ type: "summary", summary: "the conversation so far", leafUuid: "u1" }) +
      response("old", "o2", MAIN[1]) +
      response("old", "o3", MAIN[2]),
  );
  const turns = readCacheTurns({ project: other }).get("old")?.get("main") ?? [];
  assert.deepEqual(
    turns.map((t) => t.compacted),
    [false, true, false],
  );
});

test("cost estimate: subagent transcripts are billed with their session", () => {
  const est = estimateSpendFromLogs({ root: project, project });
  const opus = est.byModel.find((m) => m.model === OPUS);
  const rows = [...MAIN, ...AGENT].filter((r) => r[1] === OPUS);
  assert.equal(
    opus.cacheWriteTokens,
    rows.reduce((n, r) => n + r[3], 0) + 1000,
    "main chain, subagent and session B writes",
  );
  assert.equal(est.sessions, 3, "a subagent transcript is not a session of its own");
});

/** Run the CLI handler in `project`, returning what it printed. */
async function cli(args) {
  const cwd = process.cwd();
  const log = console.log;
  let out = "";
  console.log = (s) => {
    out += `${s}\n`;
  };
  process.chdir(project);
  try {
    await handleCache(["cache", ...args]);
  } finally {
    console.log = log;
    process.chdir(cwd);
  }
  return out;
}

test("forge cache --json: the same report as data; usage errors refused", async () => {
  const r = JSON.parse(await cli(["report", "--json", "--days", "30"]));
  assert.equal(r.window.days, 30);
  assert.equal(r.totals.sessions, 3);
  assert.equal(r.sessions.find((s) => s.id === "sess-a").busts.count, 4);
  const text = await cli(["--days", "30"]);
  assert.match(text, /hit ratio/);
  assert.doesNotMatch(text, /isCompactSummary|compact_boundary/, "numbers, never log content");
  await assert.rejects(cli(["--days", "0"]), /--days must be a whole number from 1 to 365/);
  await assert.rejects(cli(["report", "--days", "366"]), /--days must be a whole number/);
  await assert.rejects(cli(["bogus"]), /unknown form "bogus"/);
  await assert.rejects(cli(["prefix", "--days", "3"]), /--days applies to report/);
  await assert.rejects(cli(["--jsn"]), /--jsn/);
});
