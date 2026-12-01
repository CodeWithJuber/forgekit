// forge dash — the local dashboard (docs/plans/substrate-v2/08-dashboard-ux.md, P7):
// a read-mostly lens on the .forge/ stores. DATA (dashData → one JSON payload) is
// separated from SERVING (serve → a node:http stdlib server) so the payload is
// testable without sockets. One self-contained HTML page (src/dash.html — inline
// CSS/JS, no CDN, no framework, no build step), localhost-only by default, zero
// runtime deps. POST /api/harness/runs starts the local, policy-gated executor.
// Two separate ledger actions are append-only: ratify mints a decision claim
// and retract records a tombstone with a reason.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fchmodSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appIconPng, dashManifest } from "./app_icon.js";
import { impact, load as loadAtlas } from "./atlas.js";
import { BRAND } from "./brand.js";
import { estimateSpendFromLogs } from "./cost_report.js";
import { dashHarness } from "./dash_harness.js";
import { runAllViews } from "./data_views.js";
import { authorTrust, claimText, retrieve, val, validOutcome } from "./ledger.js";
import {
  getClaimByPrefix,
  loadClaims,
  ratify,
  repoLedger,
  stats,
  tombstone,
} from "./ledger_store.js";
import { read as readMetrics, summarize } from "./metrics.js";
import { board as standupBoard } from "./standup.js";
import { clamp01, epochDay, gitAuthor, MS_PER_DAY } from "./util.js";

/** A claim is contested when its val sits in this band AND it carries ≥1 oracle
 *  contradiction — genuinely disputed, not merely fresh (a fresh claim is 0.5 with
 *  no evidence at all). Spec: 08-dashboard-ux.md §1, Ledger panel. */
export const CONTESTED_BAND = [0.4, 0.6];

/** Payload caps — the dashboard is a lens, not an export format. */
const CLAIM_CAP = 200;
const RECENT_CAP = 20;

const emptyLedger = () => ({
  stats: {
    total: 0,
    tombstoned: 0,
    byKind: {},
    val: { dormant: 0, uncertain: 0, trusted: 0 },
  },
  claims: [],
  contested: [],
  trust: {},
});

/** The row shape every ledger table in the UI renders — id8 is the handle the
 *  provenance affordance (`forge ledger blame <id8>`) is built from. */
const claimRow = (c, nowDay) => ({
  id8: c.id.slice(0, 8),
  kind: c.kind,
  val: Number(val(c, nowDay).toFixed(3)),
  evidenceCount: (c.evidence ?? []).filter(validOutcome).length,
  author: c.provenance?.author ?? "",
  tombstoned: Boolean(c.tombstone),
  text: claimText(c).slice(0, 140),
});

function ledgerSection(root, nowDay) {
  const dir = repoLedger(root);
  const all = loadClaims(dir);
  const claims = all
    .map((c) => claimRow(c, nowDay))
    .sort((a, b) => b.val - a.val || (a.id8 < b.id8 ? -1 : 1))
    .slice(0, CLAIM_CAP);
  const contested = all
    .filter((c) => {
      if (c.tombstone) return false;
      const v = val(c, nowDay);
      if (v < CONTESTED_BAND[0] || v > CONTESTED_BAND[1]) return false;
      return (c.evidence ?? []).some((e) => validOutcome(e) && e.result === "contradict");
    })
    .map((c) => claimRow(c, nowDay));
  return {
    stats: stats(dir, nowDay),
    claims,
    contested,
    trust: authorTrust(all),
  };
}

function metricsSection(root) {
  const recent = readMetrics(root)
    .slice(-RECENT_CAP)
    .map((e) => ({
      t: e.t ?? 0,
      stage: e.stage ?? "",
      outcome: e.outcome ?? "",
      savedEstimate: Number.isFinite(e.savedEstimate) ? e.savedEstimate : 0,
    }));
  return { stages: summarize(root), recent };
}

/**
 * One JSON payload for the whole page — everything /api/data serves. Corrupt or
 * missing stores degrade to empty sections; this NEVER throws (a broken .forge/
 * must not take down the lens that would let you see it's broken).
 * @param {string} root
 * @param {{nowDay?: number}} [opts]
 */
export function dashData(root, { nowDay = epochDay() } = {}) {
  // A section that could not be read degrades to empty — but SAYS so (review A11): an
  // unreadable store must never render as a healthy, empty one.
  /** @type {{section: string, error: string}[]} */
  const errors = [];
  const failed = (section, e) =>
    errors.push({ section, error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 200) });
  let ledger = emptyLedger();
  try {
    ledger = ledgerSection(root, nowDay);
  } catch (e) {
    failed("ledger", e);
  }
  let metrics = { stages: {}, recent: [] };
  try {
    metrics = metricsSection(root);
  } catch (e) {
    failed("metrics", e);
  }
  let atlas = { built: false, symbols: 0, files: 0 };
  try {
    const a = loadAtlas(root);
    if (a)
      atlas = {
        built: true,
        symbols: a.symbols?.length ?? 0,
        files: a.files ?? 0,
      };
  } catch (e) {
    failed("atlas", e);
  }
  let spend = null;
  try {
    spend = estimateSpendFromLogs({ root });
  } catch (e) {
    failed("spend", e);
  }
  // First-run signal for the empty-state copy: a truly untouched .forge/ has no
  // ledger claims AND no metrics events. `metrics.recent` is capped but only ever
  // empty when zero events exist, so it doubles as the metrics-count check — no
  // extra read, and (like everything above) it never throws.
  const meta = {
    empty:
      errors.length === 0 &&
      (ledger?.stats?.total ?? 0) === 0 &&
      (metrics?.recent?.length ?? 0) === 0,
    forgeDir: join(root, ".forge"),
    ...(errors.length ? { errors } : {}),
  };
  return { repo: basename(root), nowDay, meta, ledger, metrics, atlas, spend };
}

/**
 * Lightweight summary — counts and status only (no full claim list).
 * @param {string} root
 * @param {{nowDay?: number}} [opts]
 */
export function dashSummary(root, { nowDay = epochDay() } = {}) {
  let ledgerStats = emptyLedger().stats;
  let contested = 0;
  try {
    const dir = repoLedger(root);
    ledgerStats = stats(dir, nowDay);
    const all = loadClaims(dir);
    contested = all.filter((c) => {
      if (c.tombstone) return false;
      const v = val(c, nowDay);
      if (v < CONTESTED_BAND[0] || v > CONTESTED_BAND[1]) return false;
      return (c.evidence ?? []).some((e) => validOutcome(e) && e.result === "contradict");
    }).length;
  } catch {}
  let atlasBuilt = false;
  try {
    atlasBuilt = Boolean(loadAtlas(root));
  } catch {}
  let metricEvents = 0;
  try {
    metricEvents = readMetrics(root).length;
  } catch {}
  return {
    claims: ledgerStats.total,
    tombstoned: ledgerStats.tombstoned,
    contested,
    atlasBuilt,
    metricEvents,
  };
}

// --- dash v2: history / memory-browser / radar / timeline lenses -----------
// Each is a pure, self-contained payload builder that NEVER throws — a corrupt or
// missing store degrades to an empty section, same discipline as dashData.

/** Payload caps for the v2 lenses. */
const HISTORY_CAP_DAYS = 90;
const CLAIM_BROWSE_BUDGET = 50;
const TIMELINE_CAP = 60;
const FRESH_HALF_LIFE_DAYS = 45;

const metricDay = (e) => Math.floor((Number.isFinite(e?.t) ? e.t : 0) / MS_PER_DAY);

/**
 * Metrics history bucketed by day and by stage, capped to the last `capDays` days
 * (I4 trend lens). The window anchors on the latest observed day (or nowDay), so a
 * repo whose clock and nowDay disagree still yields its real trailing window.
 * @param {string} root
 * @param {{nowDay?: number, capDays?: number}} [opts]
 */
export function historyData(root, { nowDay = epochDay(), capDays = HISTORY_CAP_DAYS } = {}) {
  let events = [];
  try {
    events = readMetrics(root);
  } catch {}
  const anchor = events.reduce((m, e) => Math.max(m, metricDay(e)), nowDay);
  const floor = anchor - capDays;
  const buckets = new Map();
  const stages = new Map();
  let totalEvents = 0;
  let totalSaved = 0;
  for (const e of events) {
    const day = metricDay(e);
    if (day <= floor) continue;
    const saved = Number.isFinite(e.savedEstimate) ? e.savedEstimate : 0;
    const outcome = e.outcome || "";
    const b = buckets.get(day) ?? { day, events: 0, saved: 0, byOutcome: {} };
    b.events++;
    b.saved += saved;
    if (outcome) b.byOutcome[outcome] = (b.byOutcome[outcome] ?? 0) + 1;
    buckets.set(day, b);
    const stage = e.stage || "";
    const s = stages.get(stage) ?? {
      events: 0,
      saved: 0,
      byOutcome: {},
      series: new Map(),
    };
    s.events++;
    s.saved += saved;
    if (outcome) s.byOutcome[outcome] = (s.byOutcome[outcome] ?? 0) + 1;
    const sp = s.series.get(day) ?? { day, events: 0, saved: 0 };
    sp.events++;
    sp.saved += saved;
    s.series.set(day, sp);
    stages.set(stage, s);
    totalEvents++;
    totalSaved += saved;
  }
  const bucketList = [...buckets.values()].sort((a, b) => a.day - b.day);
  const stageObj = {};
  for (const [name, s] of [...stages.entries()].sort((a, b) => b[1].events - a[1].events))
    stageObj[name] = {
      events: s.events,
      saved: s.saved,
      byOutcome: s.byOutcome,
      series: [...s.series.values()].sort((a, b) => a.day - b.day),
    };
  return {
    window: capDays,
    from: bucketList.length ? bucketList[0].day : null,
    to: bucketList.length ? bucketList[bucketList.length - 1].day : null,
    buckets: bucketList,
    stages: stageObj,
    totals: { events: totalEvents, saved: totalSaved },
  };
}

/** Pure recency factor (0..1) from a claim's mint day — a freshness bar to sit next
 *  to the val (confidence) bar in the memory browser. val already folds decay; this
 *  exposes age on its own so a stale-but-trusted claim reads honestly. */
const freshness = (c, nowDay) => {
  const t = c.provenance?.t;
  if (!Number.isFinite(t)) return 0;
  return clamp01(2 ** (-Math.max(0, nowDay - t) / FRESH_HALF_LIFE_DAYS));
};

const claimBrowseRow = (c, nowDay, score) => ({
  ...claimRow(c, nowDay),
  fresh: Number(freshness(c, nowDay).toFixed(3)),
  score: score == null ? null : Number(score.toFixed(4)),
});

/**
 * Memory browser: ranked claims for the given query (Eq.3 rel×rec×val via `retrieve`)
 * or, with no query, the whole live ledger sorted by val. Optional kind filter.
 * @param {string} root
 * @param {{q?: string, kind?: string, nowDay?: number, budget?: number}} [opts]
 */
export function claimsData(
  root,
  { q = "", kind = "", nowDay = epochDay(), budget = CLAIM_BROWSE_BUDGET } = {},
) {
  let all = [];
  try {
    all = loadClaims(repoLedger(root));
  } catch {}
  const query = String(q ?? "").trim();
  const wantKind = String(kind ?? "").trim();
  const candidates = wantKind ? all.filter((claim) => claim.kind === wantKind) : all;
  let ranked;
  if (query) {
    // Retrieval also scores recency and confidence. Only lexical hits belong in
    // search results; applying the display cap earlier can hide older matches.
    ranked = retrieve(query, candidates, { nowDay, budget: candidates.length }).filter(
      ({ rel }) => rel > 0,
    );
  } else {
    ranked = candidates
      .filter((c) => !c.tombstone)
      .map((claim) => ({ claim, score: null }))
      .sort(
        (a, b) => val(b.claim, nowDay) - val(a.claim, nowDay) || (a.claim.id < b.claim.id ? -1 : 1),
      );
  }
  const rows = ranked
    .slice(0, budget)
    .map(({ claim, score }) => claimBrowseRow(claim, nowDay, score));
  return {
    q: query,
    kind: wantKind,
    total: all.length,
    count: rows.length,
    rows,
  };
}

const RADAR_RINGS = ["adopt", "trial", "assess", "hold"];
const RADAR_ORDER = { hold: 0, assess: 1, trial: 2, adopt: 3 };

/**
 * Radar rings read straight from the `.forge/radar.json` cache (hooks/dash never
 * fetch — radar.js owns the network). Tolerant of shape drift; a missing or
 * unparseable cache degrades to an empty, present:false panel (a clean 200).
 * @param {string} root
 */
export function radarData(root) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(root, ".forge", "radar.json"), "utf8"));
  } catch {
    return { present: false, t: null, deps: [], counts: {} };
  }
  const depsRaw = raw?.deps ?? {};
  const entries = Array.isArray(depsRaw)
    ? depsRaw.map((d) => [d?.name, d])
    : Object.entries(depsRaw);
  const counts = {};
  const deps = [];
  for (const [name, d] of entries) {
    if (!name || typeof d !== "object" || d == null) continue;
    const ring = RADAR_RINGS.includes(d.ring) ? d.ring : "assess";
    const score = Number.isFinite(d.score) ? Number(d.score.toFixed(3)) : null;
    counts[ring] = (counts[ring] ?? 0) + 1;
    // radar.js writes `installed` (the pinned version) + `reasons` (evidence strings);
    // tolerate the older `version`/`evidence` shape too so a stale cache still renders.
    const version =
      typeof d.installed === "string"
        ? d.installed
        : typeof d.version === "string"
          ? d.version
          : "";
    const reasons = Array.isArray(d.reasons)
      ? d.reasons
      : d.evidence && typeof d.evidence === "object"
        ? d.evidence
        : [];
    deps.push({
      name: String(name),
      ring,
      score,
      version,
      latest: typeof d.latest === "string" ? d.latest : "",
      reasons,
    });
  }
  deps.sort(
    (a, b) =>
      RADAR_ORDER[a.ring] - RADAR_ORDER[b.ring] ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (a.name < b.name ? -1 : 1),
  );
  return {
    present: true,
    t: Number.isFinite(raw?.t) ? raw.t : null,
    deps,
    counts,
  };
}

/**
 * Session timeline drawn from the DURABLE ledger (mint + tombstone events), newest
 * first — not the ephemeral session logs that clear between sessions.
 * @param {string} root
 * @param {{cap?: number}} [opts]
 */
export function timelineData(root, { cap = TIMELINE_CAP } = {}) {
  let all = [];
  try {
    all = loadClaims(repoLedger(root));
  } catch {}
  const events = [];
  for (const c of all) {
    const id8 = c.id.slice(0, 8);
    const mintT = c.provenance?.t;
    if (Number.isFinite(mintT))
      events.push({
        day: mintT,
        type: "mint",
        kind: c.kind,
        id8,
        author: c.provenance?.author ?? "",
        text: claimText(c).slice(0, 120),
      });
    if (c.tombstone && Number.isFinite(c.tombstone.t))
      events.push({
        day: c.tombstone.t,
        type: "retract",
        kind: c.kind,
        id8,
        author: c.tombstone.author ?? "",
        text: c.tombstone.reason
          ? String(c.tombstone.reason).slice(0, 120)
          : claimText(c).slice(0, 120),
      });
  }
  events.sort((a, b) => b.day - a.day || (a.id8 < b.id8 ? -1 : 1));
  return { count: Math.min(events.length, cap), events: events.slice(0, cap) };
}

const HTML_PATH = join(dirname(fileURLToPath(import.meta.url)), "dash.html");

const VIEWS_TTL_MS = 60_000;

const sendJson = (res, code, body, headers = {}) => {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
};

/**
 * The page's Content-Security-Policy. The page renders ledger text that agents and teammates
 * wrote, and holds the write token, so an injected script is the worst case. Only the page's
 * own inline script runs (it carries a per-start nonce), the page may talk only to this
 * server, and nothing can be loaded from or sent to anywhere else.
 * @param {string} nonce
 */
export function pagePolicy(nonce) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    // The web app manifest, so a browser can install the dashboard as a desktop app.
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Small JSON body reader for dashboard actions — capped so a runaway client can't buffer
 *  unbounded bytes into a localhost convenience server. */
const BODY_CAP = 64 * 1024;
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      if (body === null) return; // over the cap: drain, buffer nothing, so the 413 can be sent
      body += chunk;
      if (body.length > BODY_CAP) {
        body = null;
        reject(Object.assign(new Error("body too large"), { code: "BODY_TOO_LARGE" }));
      }
    });
    req.on("end", () => resolve(body ?? ""));
    req.on("error", reject);
  });

/** The two writes (08-dashboard-ux.md §2), both append-only: ratify mints a decision
 *  claim with the HUMAN as author (gitAuthor — nothing auto-ratifies), retract appends
 *  a tombstone record with a reason. Body: {id: <prefix ≥2 chars>, reason?}. */
async function handleWrite(root, pathname, req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: "bad JSON body" });
  }
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (id.length < 2)
    return sendJson(res, 400, {
      error: 'body must be {"id": "<claim id-prefix (≥2 chars)>"}',
    });
  const dir = repoLedger(root);
  const author = gitAuthor();
  const t = epochDay();
  if (pathname === "/api/ratify") {
    const r = ratify(dir, id, { author, t });
    return sendJson(res, r.ok ? 200 : 404, r);
  }
  const hit = getClaimByPrefix(dir, id);
  if (!hit) return sendJson(res, 404, { ok: false, reason: `no claim matching ${id}` });
  const reason = typeof body.reason === "string" ? body.reason : "";
  const r = tombstone(dir, hit.id, { author, reason, t });
  return sendJson(res, r.ok ? 200 : 400, { ...r, id: hit.id });
}

const RUN_PATH = "/api/harness/runs";
const PLAN_PATH = "/api/plans/decision";
const WRITE_ROUTES = new Set(["/api/ratify", "/api/retract", RUN_PATH, PLAN_PATH]);

// Access control. The dashboard is a local convenience server with no login screen; access is
// bound to the OS user who started it, in layers:
//  1. EVERY route (reads too) answers only requests addressed to it: the Host header must name
//     the loopback interface AND the port it listens on, so a web page that re-points its own
//     domain at 127.0.0.1 (DNS rebinding) is refused.
//  2. A LAUNCH LINK opens a session. The server mints a one-time launch code (32 random bytes)
//     at start and every LAUNCH_CODE_TTL_MS / 2; each is valid once, for LAUNCH_CODE_TTL_MS.
//     The CLI prints http://<host>:<port>/#k=<code>, and the newest link is kept in a 0600 file
//     in a 0700 folder only this user owns (launchDir; never FORGE_HOME, which other users may
//     share), so only the user who started the dashboard can print a new one (`forge dash
//     --url`). The code rides in the URL
//     fragment, so no request line, Referer or server log carries it. The page posts it once to
//     SESSION_PATH and gets an HttpOnly, SameSite=Strict session cookie and the write token,
//     which it keeps in memory only. The page itself carries no token and no data.
//  3. Every other /api/ route needs that session cookie: the project data, the coding-agent
//     workspace (except the agent's own hook, which has a per-session token of its own) and
//     every write. Writes and the workspace routes also need the write token in the
//     `x-forge-token` header, compared in constant time.
//  4. A reloaded page with a live cookie gets the token again from SESSION_TOKEN_PATH. It is
//     answered only to a same-origin fetch from exactly this origin (an Origin, when sent, must
//     be this scheme and Host), so another web page, which cannot read that reply, still cannot
//     write. A browser sends a host's cookies to every port on it, so the cookie is the
//     credential that matters; only a launch link from the private file issues one.
//  5. A browser write must also come from EXACTLY this origin (http, loopback host, same port).
// A non-loopback bind is refused unless the caller passes `allowRemote: true`; with it the Host
// allow-list is skipped (its valid names are unknowable here), the launch link, cookie and token
// are kept, and the read APIs and the page are served to the network.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
/** The route the page posts its launch code to, for the session cookie and the write token. */
export const SESSION_PATH = "/api/session";
/** The route a reloaded page asks, with its session cookie, for the write token again. */
export const SESSION_TOKEN_PATH = "/api/session/token";
/** How long a launch code stays valid. Hand-set, 2026-12-01: time to open the printed link, and
 *  short enough that a link left in terminal scrollback soon stops working. A new code is minted
 *  every half of it, so `forge dash --url` prints one with at least half its life left. */
export const LAUNCH_CODE_TTL_MS = 10 * 60_000;
/** Live sessions one dashboard keeps (one per browser that opened a link); the oldest goes first.
 *  Hand-set, 2026-12-01. */
export const DASH_SESSIONS_MAX = 16;
/** Unspent launch codes kept at once: the newest, and older ones a printed link may still hold. */
const LAUNCH_CODES_MAX = 4;
/** A launch code: 32 random bytes, base64url. */
const LAUNCH_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The private folder for launch files, from per-user locations only. FORGE_HOME is not used:
 * other users may share it. POSIX: `$XDG_RUNTIME_DIR/<pkg>-dash` when XDG_RUNTIME_DIR is an
 * absolute path to a real folder this user owns with mode 0700; else
 * `$XDG_STATE_HOME/<pkg>/dash` (absolute only), else `~/.local/state/<pkg>/dash`. Windows:
 * `<profile>\AppData\Local\<pkg>\dash`, where %LOCALAPPDATA% points by default, private by
 * the profile's access control lists. It is built from the home folder, not read from
 * LOCALAPPDATA: test processes sandbox the home folder (test/_setup.js), so no test writes a
 * launch file into a real profile.
 */
export function launchDir() {
  const pkg = BRAND.pkg;
  if (process.platform === "win32") return join(homedir(), "AppData", "Local", pkg, "dash");
  const run = process.env.XDG_RUNTIME_DIR;
  if (run && isAbsolute(run)) {
    let st;
    try {
      st = lstatSync(run, { throwIfNoEntry: false });
    } catch {
      st = undefined; // not even readable: not ours to use
    }
    if (st?.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o777) === 0o700)
      return join(run, `${pkg}-dash`);
  }
  const state = process.env.XDG_STATE_HOME;
  const base = state && isAbsolute(state) ? state : join(homedir(), ".local", "state");
  return join(base, pkg, "dash");
}

/** The private file that holds the newest launch link of this user's dashboard on `port`.
 *  @param {number} port */
export function launchFile(port) {
  return join(launchDir(), `launch-${port}.json`);
}

/** Is this stat private to this user: on POSIX no group or other bits and owned by this uid
 *  (Windows: the profile's access control lists decide). */
function privateStat(st) {
  if (process.platform === "win32") return true;
  const uid = process.getuid?.();
  return (st.mode & 0o077) === 0 && (uid === undefined || st.uid === uid);
}

/** The session cookie's name. One per port: a browser sends a host's cookies to all its ports.
 *  @param {number} port */
export const sessionCookieName = (port) => `${BRAND.cli}_dash_${port}`;
export const TOKEN_HEADER = "x-forge-token";
const NONCE_PLACEHOLDER = "__FORGE_DASH_NONCE__";

/** Split a Host header value into {host, port}; null when it is missing or malformed. */
function parseHostHeader(value) {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  const m = /^(\[[0-9a-f:.]+\]|[^:[\]\s/]+)(?::(\d{1,5}))?$/.exec(raw);
  if (!m) return null;
  return { host: m[1].replace(/^\[|\]$/g, ""), port: m[2] ? Number(m[2]) : null };
}

/**
 * Is this request addressed to this server — a loopback name, on the port it listens on?
 * Applied to every route. A non-loopback bind is only possible with allowRemote (always true).
 * @param {{headers: Record<string, any>}} req
 * @param {{boundHost: string, port: number}} bound
 */
export function hostAllowed(req, { boundHost, port }) {
  if (!LOOPBACK_HOSTS.has(boundHost)) return true;
  const h = parseHostHeader(req.headers.host);
  if (!h || !LOOPBACK_HOSTS.has(h.host)) return false;
  return (h.port ?? 80) === port;
}

/**
 * May this request write? A live session cookie (bound.sessionOk) AND the write token in its
 * header, both compared in constant time, AND, when a browser sent them, exactly this server's
 * origin and a same-origin fetch (originAllowed).
 * @param {{headers: Record<string, any>}} req
 * @param {{boundHost: string, port: number, token: string,
 *   sessionOk?: (req: {headers: Record<string, any>}) => boolean}} bound
 */
export function writeAllowed(req, bound) {
  if (typeof bound.sessionOk !== "function" || !bound.sessionOk(req)) return false;
  const got = Buffer.from(String(req.headers[TOKEN_HEADER] ?? ""));
  const want = Buffer.from(String(bound.token ?? ""));
  if (!want.length || got.length !== want.length || !timingSafeEqual(got, want)) return false;
  return originAllowed(req, bound);
}

/**
 * Did a browser that sent an Origin or Sec-Fetch-Site send exactly this server's origin (scheme,
 * loopback host and port) and a same-origin fetch? A client that sends neither passes this layer.
 * @param {{headers: Record<string, any>}} req
 * @param {{boundHost: string, port: number}} bound
 */
function originAllowed(req, { boundHost, port }) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let u;
    try {
      u = new URL(String(origin));
    } catch {
      return false; // a malformed (or "null") Origin is never trusted
    }
    if (u.protocol !== "http:") return false;
    const oport = u.port ? Number(u.port) : 80;
    if (LOOPBACK_HOSTS.has(boundHost)) {
      const oh = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (!LOOPBACK_HOSTS.has(oh) || oport !== port) return false;
    } else if (u.host.toLowerCase() !== String(req.headers.host ?? "").toLowerCase()) return false;
  }
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  return true;
}

/**
 * May this request have the write token back (SESSION_TOKEN_PATH)? A live session cookie, a
 * fetch that is same-origin when the browser says (Sec-Fetch-Site), and an Origin, when sent,
 * that is exactly this origin: http and the Host the request was sent to.
 * @param {{headers: Record<string, any>}} req
 * @param {{sessionOk?: (req: {headers: Record<string, any>}) => boolean}} bound
 */
function reissueAllowed(req, bound) {
  if (typeof bound.sessionOk !== "function" || !bound.sessionOk(req)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  return (
    origin === undefined || origin === `http://${String(req.headers.host ?? "").toLowerCase()}`
  );
}

const digest = (s) => createHash("sha256").update(String(s)).digest();

/** The values a Cookie header gives `name` (a browser may send one name more than once). */
function cookieValues(header, name) {
  const out = [];
  for (const part of String(header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) out.push(part.slice(eq + 1).trim());
  }
  return out;
}

/**
 * The launch codes and the sessions of one dashboard (see "Access control" above), in memory.
 * Every comparison is constant-time over SHA-256 digests, and every candidate is compared.
 * @param {{ttlMs: number, now: () => number}} opts
 */
function launchAuth({ ttlMs, now }) {
  /** @type {{digest: Buffer, at: number}[]} unspent codes, oldest first */
  let codes = [];
  /** @type {Buffer[]} digests of the live session secrets, oldest first */
  const sessions = [];
  const live = (c, t) => t >= c.at && t - c.at < ttlMs;
  return {
    /** A new launch code, and when it stops working. */
    mint() {
      const t = now();
      const code = randomBytes(32).toString("base64url");
      codes = [...codes.filter((c) => live(c, t)), { digest: digest(code), at: t }].slice(
        -LAUNCH_CODES_MAX,
      );
      return { code, expiresAt: t + ttlMs };
    },
    /** Spend `got` if it is a live code: a new session secret for the cookie, else null. */
    redeem(got) {
      if (typeof got !== "string" || !LAUNCH_CODE_RE.test(got)) return null;
      const t = now();
      const d = digest(got);
      let hit = -1;
      codes.forEach((c, i) => {
        if (timingSafeEqual(c.digest, d) && live(c, t)) hit = i;
      });
      if (hit < 0) return null;
      codes.splice(hit, 1);
      const secret = randomBytes(32).toString("base64url");
      sessions.push(digest(secret));
      if (sessions.length > DASH_SESSIONS_MAX) sessions.shift();
      return secret;
    },
    /** Does the request carry a live session cookie of the dashboard on `port`? */
    sessionOk(req, port) {
      let ok = false;
      for (const value of cookieValues(req.headers.cookie, sessionCookieName(port))) {
        const d = digest(value);
        for (const s of sessions) ok = timingSafeEqual(s, d) || ok;
      }
      return ok;
    },
  };
}

/** Make `dir` a private folder: created 0700, an existing wider one tightened to 0700, and a
 *  symlink, a file or another user's folder in its place refused (never written through). */
function privateLaunchDir(dir) {
  const notReal = `the launch file folder ${dir} must be a real folder you own, not a symlink or a file`;
  const found = lstatSync(dir, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw new Error(notReal);
  if (!found) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) throw new Error(notReal);
  // mkdir's mode never changes a folder that exists, so it is always set here, new or not.
  chmodSync(dir, 0o700);
}

/** Save a launch record: a new temp file (created exclusively, 0600, checked on its open
 *  descriptor) renamed into place; a symlink or anything but a file at the launch file's path
 *  is refused. */
function writeLaunchFile(file, record) {
  const dir = dirname(file);
  privateLaunchDir(dir);
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found && !found.isFile())
    throw new Error(`the launch file ${file} must be a file, not a symlink or a folder`);
  const temp = join(dir, `.${randomUUID()}.tmp`);
  const create =
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0);
  try {
    const fd = openSync(temp, create, 0o600);
    try {
      fchmodSync(fd, 0o600);
      const st = fstatSync(fd);
      if (!st.isFile() || !privateStat(st))
        throw new Error(`the launch file ${temp} is not private after it was made`);
      writeFileSync(fd, `${JSON.stringify(record)}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * The newest launch link of the dashboard this user runs on `port`, from its private launch
 * file; null when there is no such file. Throws when the file or its folder is not private (a
 * symlink; on POSIX also group or other bits, or another owner) or does not hold a link to
 * that port.
 * @param {number} port
 * @returns {{link: string, port: number, expiresAt: number}|null}
 */
export function readLaunchLink(port) {
  const file = launchFile(port);
  const notPrivate = () =>
    new Error(
      `the launch file ${file} is not private to you (a symlink, open to others, or not yours); restart ${BRAND.cli} dash`,
    );
  const dir = lstatSync(dirname(file), { throwIfNoEntry: false });
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!dir || !st) return null;
  if (!dir.isDirectory() || !st.isFile() || !privateStat(dir)) throw notPrivate();
  // Opened without following a symlink where the platform can, then judged on the descriptor
  // itself: what is read is what was checked.
  let fd;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP" || code === "EMLINK") throw notPrivate();
    throw err;
  }
  let text;
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || !privateStat(opened)) throw notPrivate();
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const rec = JSON.parse(text);
  const saved = String(rec?.link ?? "");
  // Not a URL at all reads as about:blank, which the http: check below refuses.
  const u = new URL(URL.canParse(saved) ? saved : "about:blank");
  if (
    u.protocol !== "http:" ||
    Number(u.port || 80) !== port ||
    u.pathname !== "/" ||
    !u.hash.startsWith("#k=") ||
    !LAUNCH_CODE_RE.test(u.hash.slice(3)) ||
    !Number.isFinite(rec.expiresAt)
  )
    throw new Error(`the launch file ${file} does not hold a link to port ${port}`);
  return { link: u.href, port, expiresAt: rec.expiresAt };
}

/**
 * The dashboard server: GET / → the page, GET /api/data → dashData, GET
 * /api/history → metrics trends, GET /api/claims?q=&kind= → memory browser, GET
 * /api/radar → dependency rings (cache-only), GET /api/timeline → durable event
 * stream, GET /api/impact?target=X → blast radius (when an atlas exists).
 * GET /api/harness → private local setup and run summaries. POST /api/harness/runs →
 * local task intake; GET /api/plans and POST /api/plans/decision → the plan review gate
 * (src/dash_plan.js); POST /api/ratify and POST /api/retract → append-only ledger actions.
 * /api/ws/* → the coding-agent workspace (src/dash_ws.js, loaded on first use; its sessions
 * are cancelled when the server closes).
 * POST /api/session → the launch-code exchange (session cookie and write token); GET
 * /api/session/token → the write token again, for a reloaded page with a live cookie.
 * Localhost-only by default: a non-loopback host throws unless `allowRemote: true`, which also
 * logs a warning once. Every route checks the Host header; every /api/ route but those two and
 * the agent's hook needs a session from a launch link, and writes also need the write token
 * (see "Access control" above). The server's newest launch link
 * is `server.dashLaunchLink()` once it listens, and is saved to launchFile(port).
 * @param {string} root
 * @param {{port?: number, host?: string, allowRemote?: boolean, warn?: (msg: string) => void,
 *   workspace?: Record<string, unknown>, launchTtlMs?: number, now?: () => number}} [opts]
 *   `workspace`: options for src/dash_ws.js mountWorkspace (tests inject a fake agent `start`
 *   and `detect`); `launchTtlMs` and `now`: LAUNCH_CODE_TTL_MS and Date.now unless a test
 *   changes them
 * @returns {import("node:http").Server}
 */
export function serve(
  root,
  {
    port = 4242,
    host = "127.0.0.1",
    allowRemote = false,
    warn = console.error,
    workspace = {},
    launchTtlMs = LAUNCH_CODE_TTL_MS,
    now = Date.now,
  } = {},
) {
  const bindHost = String(host)
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!LOOPBACK_HOSTS.has(bindHost)) {
    if (allowRemote !== true)
      throw new Error(
        `refusing to bind the dashboard to non-loopback host "${host}": it would serve the ledger read APIs and the page to the network. Pass allowRemote: true to do this knowingly.`,
      );
    warn(
      `WARNING: the dashboard is bound to ${host}: its read APIs and its page are reachable from the network, with no Host allow-list. Writes still need a launch link's session and the write token.`,
    );
  }
  // The write token, minted at startup. The page gets it only by exchanging a launch code.
  const token = randomBytes(24).toString("hex");
  // read once at startup, self-contained; it carries no credential
  const nonce = randomBytes(16).toString("base64");
  const html = readFileSync(HTML_PATH, "utf8").replaceAll(NONCE_PLACEHOLDER, nonce);
  const boundHost = bindHost;
  const auth = launchAuth({ ttlMs: launchTtlMs, now });
  const linkHost = boundHost.includes(":") ? `[${boundHost}]` : boundHost;
  const listenPort = () => {
    const addr = server.address();
    return addr && typeof addr === "object" ? addr.port : port;
  };
  let launchLink = "";
  /** @type {string|null} the launch file, once this server has written it */
  let launchSaved = null;
  /** @type {ReturnType<typeof setInterval>|undefined} */
  let rotation;
  /** Mint a new launch code and save its link where only this user can read it. A file that
   *  cannot be written safely is not written: the link printed at start still works. Once
   *  close() has begun nothing is minted or saved (an exchange may still be in flight). */
  const relaunch = () => {
    if (closing) return;
    const { code, expiresAt } = auth.mint();
    launchLink = `http://${linkHost}:${listenPort()}/#k=${code}`;
    const file = launchFile(listenPort());
    try {
      writeLaunchFile(file, { version: 1, port: listenPort(), link: launchLink, expiresAt });
      launchSaved = file;
    } catch (err) {
      warn(
        `${BRAND.cli} dash: the launch file was not written (${/** @type {Error} */ (err).message}); \`${BRAND.cli} dash --url\` cannot print a new link.`,
      );
    }
  };
  const sessionOk = (req) => auth.sessionOk(req, listenPort());
  let launcher;
  /** @type {Promise<any>|undefined} the workspace routes, built on the first /api/ws/ request */
  let ws;
  let wsMount = null;
  let closing = false; // close() was called: the workspace routes answer 503 from then on
  /** @type {{at: number, body: Promise<any>}} */
  let viewsCache = { at: 0, body: Promise.resolve({ views: [] }) };
  const server = createServer((req, res) => {
    const addr = server.address();
    const bound = {
      boundHost,
      port: addr && typeof addr === "object" ? addr.port : port,
      token,
      sessionOk,
    };
    // Every route: refuse a request that is not addressed to this server (DNS rebinding).
    if (!hostAllowed(req, bound))
      return sendJson(res, 403, {
        error: "refused: the Host header does not name this loopback server (DNS-rebinding guard)",
      });
    let url;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      return sendJson(res, 400, { error: "malformed request URL" });
    }
    if (url.pathname.startsWith("/api/ws/")) {
      const stopping = () => sendJson(res, 503, { error: "the dashboard is stopping" });
      if (closing) return stopping();
      ws ??= import("./dash_ws.js").then(
        (m) =>
          (wsMount = m.mountWorkspace(root, {
            ...bound,
            address: addr && typeof addr === "object" ? addr.address : undefined,
            ...workspace,
          })),
      );
      // A request that arrived before close() but whose routes finish loading after it is
      // answered 503: close() already shut the new mount down.
      ws.then((mount) => (closing ? stopping() : mount.handle(req, res, url))).catch(() => {
        ws = wsMount ? ws : undefined; // a failed load is retried on the next request
        if (!res.headersSent) sendJson(res, 500, { error: "the workspace routes failed" });
      });
      return;
    }
    if (req.method === "GET" && url.pathname === SESSION_TOKEN_PATH)
      return reissueAllowed(req, bound)
        ? sendJson(res, 200, { token })
        : sendJson(res, 403, { error: "refused" });
    if (req.method === "POST" && url.pathname === SESSION_PATH) {
      // The launch-code exchange. Any refusal is the same answer, with no detail.
      const refuse = () => sendJson(res, 403, { error: "refused" });
      if (!originAllowed(req, bound)) return refuse();
      if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
        return sendJson(res, 415, { error: "Send a JSON body." });
      readBody(req)
        .then((text) => {
          let code;
          try {
            code = JSON.parse(text)?.code;
          } catch {
            code = undefined; // not JSON: no code, refused below like a wrong one
          }
          const secret = auth.redeem(code);
          if (!secret) return refuse();
          relaunch(); // a used code is gone; the owner can print a new link at once
          return sendJson(
            res,
            200,
            { token },
            {
              "set-cookie": `${sessionCookieName(bound.port)}=${secret}; HttpOnly; SameSite=Strict; Path=/`,
            },
          );
        })
        .catch(() => {
          if (!res.headersSent) sendJson(res, 413, { error: "The body is too large." });
        });
      return;
    }
    if (req.method === "POST" && WRITE_ROUTES.has(url.pathname)) {
      if (!writeAllowed(req, bound)) {
        sendJson(res, 403, {
          error: `write refused: open the dashboard from its launch link (${BRAND.cli} dash --url --port ${bound.port} prints a new one); writes need its session, the write token and this origin`,
        });
        return;
      }
      if (url.pathname === RUN_PATH) {
        if (!LOOPBACK_HOSTS.has(boundHost))
          return sendJson(res, 403, { error: "Start runs from a local dashboard." });
        if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
          return sendJson(res, 415, { error: "Send a JSON task." });
        launcher ??= import("./dash_run.js").then(({ createDashboardLauncher }) =>
          createDashboardLauncher(root),
        );
        Promise.all([readBody(req).then(JSON.parse), launcher])
          .then(([body, start]) => start(body, req.headers["idempotency-key"]))
          .then(({ code, body }) => sendJson(res, code, body))
          .catch(() => sendJson(res, 400, { error: "Invalid JSON task." }));
        return;
      }
      if (url.pathname === PLAN_PATH) {
        // Plan approvals are for the person at this machine, like starting a run.
        if (!LOOPBACK_HOSTS.has(boundHost))
          return sendJson(res, 403, { error: "Decide plans from a local dashboard." });
        if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
          return sendJson(res, 415, { error: "Send a JSON decision." });
        readBody(req)
          .then(JSON.parse)
          .then((body) => import("./dash_plan.js").then((m) => m.planDecision(root, body)))
          .then(({ code, body }) => sendJson(res, code, body))
          .catch((err) =>
            err?.code === "BODY_TOO_LARGE"
              ? sendJson(res, 413, { error: "The decision is too large." })
              : sendJson(res, 400, { error: "Invalid JSON decision." }),
          );
        return;
      }
      handleWrite(root, url.pathname, req, res).catch(() =>
        sendJson(res, 400, { error: "bad request body" }),
      );
      return;
    }
    if (req.method !== "GET")
      return sendJson(res, 404, {
        error: "Use GET for dashboard data or POST to an action endpoint.",
      });
    if (url.pathname === "/") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // The page holds the write token once a launch link is opened: never let another site
        // frame it (clickjacking), and never run a script it did not ship with (see pagePolicy).
        "x-frame-options": "DENY",
        "content-security-policy": pagePolicy(nonce),
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      return res.end(html);
    }
    // Installable as a desktop app (Chrome/Edge "Install app"): a manifest and its icons. No
    // service worker — nothing caches the page or the data it reads.
    if (url.pathname === "/manifest.webmanifest") {
      res.writeHead(200, {
        "content-type": "application/manifest+json; charset=utf-8",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      });
      return res.end(JSON.stringify(dashManifest(BRAND.brand)));
    }
    const icon = /^\/icon-(192|512)\.png$/.exec(url.pathname);
    if (icon) {
      res.writeHead(200, {
        "content-type": "image/png",
        "cache-control": "max-age=86400",
        "x-content-type-options": "nosniff",
      });
      return res.end(appIconPng(Number(icon[1])));
    }
    // Every other /api/ route carries project data: only a browser with a session gets it.
    if (url.pathname.startsWith("/api/") && !sessionOk(req))
      return sendJson(res, 403, {
        error: `refused: open the dashboard from its launch link (${BRAND.cli} dash --url --port ${bound.port} prints one)`,
      });
    if (url.pathname === "/api/data-views") {
      // Views read whole transcript folders; recompute at most once a minute.
      if (Date.now() - viewsCache.at > VIEWS_TTL_MS)
        viewsCache = { at: Date.now(), body: runAllViews(root) };
      viewsCache.body
        .then((body) => sendJson(res, 200, body))
        .catch((err) => {
          viewsCache.at = 0; // a failure is not cached: the next request tries again
          sendJson(res, 500, { error: String(err?.message ?? err) });
        });
      return;
    }
    if (url.pathname === "/api/standup")
      // Session titles are your own prompts: shown only to a dashboard bound to this machine.
      return sendJson(
        res,
        200,
        LOOPBACK_HOSTS.has(boundHost)
          ? standupBoard()
          : { error: "The standup board is shown only when the dashboard listens on loopback." },
      );
    if (url.pathname === "/api/harness")
      return sendJson(res, 200, dashHarness(root, LOOPBACK_HOSTS.has(boundHost)));
    if (url.pathname === "/api/plans")
      return import("./dash_plan.js").then((m) => sendJson(res, 200, m.plansData(root)));
    if (url.pathname === "/api/data") return sendJson(res, 200, dashData(root));
    if (url.pathname === "/api/history") return sendJson(res, 200, historyData(root));
    if (url.pathname === "/api/radar") return sendJson(res, 200, radarData(root));
    if (url.pathname === "/api/timeline") return sendJson(res, 200, timelineData(root));
    if (url.pathname === "/api/claims")
      return sendJson(
        res,
        200,
        claimsData(root, {
          q: url.searchParams.get("q") ?? "",
          kind: url.searchParams.get("kind") ?? "",
        }),
      );
    if (url.pathname === "/api/spend") {
      const spend = estimateSpendFromLogs({ root });
      // No logs is UNKNOWN spend, never $0 (review A10).
      return sendJson(
        res,
        200,
        spend || {
          available: false,
          reason: "no Claude session logs found — spend is unknown, not zero",
          totalCost: null,
          sessions: 0,
          byModel: [],
        },
      );
    }
    if (url.pathname === "/api/impact") {
      const target = url.searchParams.get("target");
      if (!target)
        return sendJson(res, 400, {
          error: "usage: /api/impact?target=<symbol|file>",
        });
      let atlas = null;
      try {
        atlas = loadAtlas(root);
      } catch {}
      if (!atlas)
        return sendJson(res, 404, {
          error: "no atlas — run `forge atlas build` first",
        });
      return sendJson(res, 200, impact(atlas, target));
    }
    return sendJson(res, 404, { error: "not found" });
  });
  // The first launch code, once the port is known (port 0 picks one), then a new one every half
  // of its life. Registered before listen(), so it runs before any caller's "listening" handler.
  server.once("listening", () => {
    relaunch();
    rotation = setInterval(relaunch, Math.max(1, Math.floor(launchTtlMs / 2)));
    rotation.unref?.();
  });
  server.listen(port, bindHost);
  // Stopping the dash stops the agents it started, whatever holds a connection open (an event
  // stream, a hook waiting for an answer): close() starts the workspace shutdown at once (deny,
  // SIGINT, end the streams), and its callback runs only once the agents have exited. The
  // shutdown is bounded (about the cancel grace plus two seconds), so `forge dash` can exit in
  // that callback on Ctrl+C without orphaning an agent.
  const closeServer = server.close.bind(server);
  server.close = (callback) => {
    closing = true;
    clearInterval(rotation);
    // A stopped dashboard leaves no link behind (only a file this server wrote is removed).
    if (launchSaved) {
      try {
        rmSync(launchSaved, { force: true });
      } catch (err) {
        warn(`${BRAND.cli} dash: the launch file ${launchSaved} was not removed: ${err}`);
      }
      launchSaved = null;
    }
    // Mounted: shut down now (the denials and SIGINT go out before this returns). Still
    // loading: shut the mount down the moment it exists. Never asked for: nothing to stop.
    const stopped = wsMount
      ? wsMount.shutdown()
      : ws
        ? ws.then(
            (mount) => mount.shutdown(),
            () => undefined,
          )
        : Promise.resolve();
    closeServer((err) => {
      stopped.then(() => callback?.(err));
    });
    return server;
  };
  // Exposed for tests: the browser gets the token only from the launch-code exchange.
  Object.defineProperty(server, "dashToken", { value: token, enumerable: false });
  // The newest launch link, for the CLI to print once the server listens ("" before that).
  Object.defineProperty(server, "dashLaunchLink", { value: () => launchLink, enumerable: false });
  return server;
}
