// Search metrics import for `discover-audit`: reads CSV files a person exports from Google Search
// Console, Bing Webmaster Tools and Google Analytics 4, and reports the numbers, current period
// against a previous one. No API, no credential, no network: the input is a file.
//
// Sources checked 2026-11-30 (see intent/2026-11-30-search-metrics-import/spec.md):
//   Search Console metrics and definitions:
//     https://support.google.com/webmasters/answer/7576553
//     https://support.google.com/webmasters/answer/7042828
//   Bing Webmaster Tools: https://learn.microsoft.com/en-us/bingwebmaster/getting-started
//   GA4 CSV download: no official page describing the file was reachable.
// None of these pages publishes the column names of the exported files. The names below are what
// the exports are commonly seen to contain, so they are UNCONFIRMED by documentation: the Bing
// columns and the GA4 comment lines and columns especially. A file that does not match is
// rejected with the list of expected headers, never read as the wrong kind.
//
// Limit: English headers only (the tools localise them) and a full-stop decimal point.

import { readFileSync } from "node:fs";

/**
 * @typedef {"gsc-queries"|"gsc-pages"|"bing"|"ga4-landing"} Kind
 * @typedef {{ key: string, [metric: string]: string|number|null }} Row
 * @typedef {{ kind: Kind, keyName: string, comments: string[], has: { keyEvents: boolean, revenue: boolean }, rows: Row[] }} Export
 */

/** @type {Record<Kind, { pillar: "SEO"|"SXO", keys: string[], required: string[], optional: string[] }>} */
const KINDS = {
  "gsc-queries": {
    pillar: "SEO",
    keys: ["Top queries", "Query"],
    required: ["Clicks", "Impressions", "CTR", "Position"],
    optional: [],
  },
  "gsc-pages": {
    pillar: "SEO",
    keys: ["Top pages", "Page"],
    required: ["Clicks", "Impressions", "CTR", "Position"],
    optional: [],
  },
  bing: {
    pillar: "SEO",
    keys: ["Query", "Page"],
    required: ["Clicks", "Impressions", "CTR", "Avg Impression Position"],
    optional: ["Avg Click Position"],
  },
  "ga4-landing": {
    pillar: "SXO",
    keys: ["Landing page", "Landing page + query string", "Landing page + query string and other"],
    required: ["Sessions"],
    optional: ["Key events", "Conversions", "Total revenue", "Engaged sessions"],
  },
};

/** Row cursor used while scanning: the cells of one row and the 1-based line it started on. */
/** @typedef {{ cells: string[], line: number }} ScanRow */

/** @param {string} text @returns {ScanRow[]} */
function scan(text, firstLine = 1) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  /** @type {ScanRow[]} */
  const out = [];
  /** @type {string[]} */
  let cells = [];
  let field = "";
  let quoted = false;
  let sawQuote = false;
  let line = firstLine;
  let rowLine = firstLine;
  let quoteLine = firstLine;
  const endField = () => {
    cells.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    // A row of one empty cell is a blank line, unless that cell was written as "".
    if (!(cells.length === 1 && cells[0] === "" && !sawQuote)) out.push({ cells, line: rowLine });
    cells = [];
    sawQuote = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
      sawQuote = true;
      quoteLine = line;
    } else if (c === ",") endField();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
    } else field += c;
  }
  if (quoted) throw new Error(`unterminated quote opened on line ${quoteLine}`);
  if (field !== "" || cells.length || sawQuote) endRow();
  return out;
}

/**
 * RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes, CRLF, a leading BOM.
 * Blank lines are dropped.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  return scan(text).map((r) => r.cells);
}

/**
 * @param {string} raw the cell text
 * @param {number} line
 * @param {string} column
 */
function toNumber(raw, line, column) {
  const t = raw.trim();
  if (t === "") return 0;
  const pct = t.endsWith("%");
  const body = (pct ? t.slice(0, -1) : t).trim();
  // Accept a plain decimal or a well-formed thousands grouping only. Stripping every comma
  // would read a decimal comma ("0,5", "1.234,5") as a different number without a warning.
  const plain = /^[-+]?(\d+\.?\d*|\.\d+)$/.test(body);
  const grouped = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(body);
  if (!plain && !grouped)
    throw new Error(`line ${line}, column "${column}": "${raw}" is not a number`);
  const n = Number(body.replace(/,/g, ""));
  return pct ? n / 100 : n;
}

function expectedHeaders() {
  return Object.entries(KINDS)
    .map(([kind, k]) => {
      const opt = k.optional.length ? `; optional: ${k.optional.join(", ")}` : "";
      return `  ${kind}: first column one of [${k.keys.join(" | ")}], then ${k.required.join(", ")}${opt}`;
    })
    .join("\n");
}

/** @param {string[]} header @returns {Kind|null} */
function detectKind(header) {
  const has = (/** @type {string} */ n) => header.includes(n);
  const key = header[0];
  const need = (/** @type {Kind} */ k) =>
    KINDS[k].required.every(has) && KINDS[k].keys.includes(key);
  if (has("Avg Impression Position")) return need("bing") ? "bing" : null;
  if (has("Sessions") && KINDS["ga4-landing"].keys.includes(key))
    return need("ga4-landing") ? "ga4-landing" : null;
  if (has("Position") && ["Top queries", "Query"].includes(key))
    return need("gsc-queries") ? "gsc-queries" : null;
  if (has("Position") && ["Top pages", "Page"].includes(key))
    return need("gsc-pages") ? "gsc-pages" : null;
  return null;
}

/**
 * Detect the kind of an export from its header row and parse its numbers.
 * Leading `#` lines (GA4) are skipped and returned in `comments`.
 * @param {string} text
 * @returns {Export}
 */
export function readExport(text) {
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r\n|\n|\r/);
  const comments = [];
  let skipped = 0;
  while (skipped < lines.length) {
    const t = lines[skipped].trim();
    if (t === "") skipped++;
    else if (t.startsWith("#")) {
      comments.push(t.replace(/^#+\s*/, ""));
      skipped++;
    } else break;
  }
  const rows = scan(lines.slice(skipped).join("\n"), skipped + 1);
  if (!rows.length) throw new Error(`no header row found.\nExpected one of:\n${expectedHeaders()}`);
  const header = rows[0].cells.map((c) => c.trim());
  const kind = detectKind(header);
  if (!kind) {
    const key = header[0];
    const near = Object.entries(KINDS).find(([, k]) => k.keys.includes(key));
    const missing = near ? near[1].required.filter((n) => !header.includes(n)) : [];
    throw new Error(
      `unknown export: headers are [${header.join(", ")}]${missing.length ? ` (missing ${missing.join(", ")})` : ""}.\nExpected one of:\n${expectedHeaders()}`,
    );
  }
  const col = (/** @type {string} */ n) => header.indexOf(n);
  /** @type {Row[]} */
  const out = [];
  for (const r of rows.slice(1)) {
    // A short row would otherwise read its missing cells as zero. An empty cell is still 0.
    if (r.cells.length < header.length)
      throw new Error(
        `line ${r.line}: row has ${r.cells.length} cell${r.cells.length === 1 ? "" : "s"}, the header has ${header.length}`,
      );
    const num = (/** @type {string} */ name) =>
      col(name) < 0 ? null : toNumber(r.cells[col(name)] ?? "", r.line, name);
    const key = (r.cells[0] ?? "").trim();
    if (kind === "ga4-landing") {
      const events = num("Key events") ?? num("Conversions");
      out.push({
        key,
        sessions: num("Sessions") ?? 0,
        engagedSessions: num("Engaged sessions"),
        keyEvents: events,
        revenue: num("Total revenue"),
      });
    } else {
      out.push({
        key,
        clicks: num("Clicks") ?? 0,
        impressions: num("Impressions") ?? 0,
        ctr: num("CTR") ?? 0,
        position: num(kind === "bing" ? "Avg Impression Position" : "Position") ?? 0,
      });
    }
  }
  const has = {
    keyEvents: col("Key events") >= 0 || col("Conversions") >= 0,
    revenue: col("Total revenue") >= 0,
  };
  return { kind, keyName: header[0], comments, has, rows: out };
}

/**
 * The one function that touches the file system.
 * @param {string} path
 */
export function readExportFile(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`cannot read ${path}: ${/** @type {Error} */ (err).message}`);
  }
  try {
    return readExport(text);
  } catch (err) {
    throw new Error(`${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/** @param {Export} e */
function totalsOf(e) {
  const n = (/** @type {Row} */ r, /** @type {string} */ f) => Number(r[f] ?? 0);
  const sum = (/** @type {string} */ f) => e.rows.reduce((a, r) => a + n(r, f), 0);
  if (e.kind === "ga4-landing") {
    const sessions = sum("sessions");
    // A column the export lacks is null, never 0: zero would claim "no events" or "no revenue".
    const revenue = e.has.revenue ? sum("revenue") : null;
    return {
      rows: e.rows.length,
      sessions,
      keyEvents: e.has.keyEvents ? sum("keyEvents") : null,
      revenue,
      revenuePerSession: revenue === null ? null : sessions ? revenue / sessions : 0,
    };
  }
  const clicks = sum("clicks");
  const impressions = sum("impressions");
  // Weighted by impressions, the way Search Console averages position; a plain mean of rows
  // would let a query seen twice count as much as one seen ten thousand times.
  const weighted = e.rows.reduce((a, r) => a + n(r, "position") * n(r, "impressions"), 0);
  return {
    rows: e.rows.length,
    clicks,
    impressions,
    ctr: impressions ? clicks / impressions : 0,
    position: impressions ? weighted / impressions : 0,
  };
}

/** Key events only when every export being compared has them; otherwise sessions.
 * @param {Export} e @param {Export} [other] @returns {string} */
function mainMetric(e, other) {
  if (e.kind !== "ga4-landing") return "clicks";
  return e.has.keyEvents && (!other || other.has.keyEvents) ? "keyEvents" : "sessions";
}

/** @param {Export} e @returns {Map<string, number>} */
function byKey(e, metric = mainMetric(e)) {
  const m = new Map();
  for (const r of e.rows) {
    if (m.has(r.key)) throw new Error(`"${r.key}" appears more than once in one ${e.kind} export`);
    m.set(r.key, Number(r[metric] ?? 0));
  }
  return m;
}

/**
 * @param {Export} current
 * @param {Export} [previous] an export of the same kind for the earlier period
 */
export function compareExports(current, previous) {
  if (previous && previous.kind !== current.kind)
    throw new Error(
      `cannot compare a ${current.kind} export with a ${previous.kind} export: both files must be the same kind`,
    );
  const metric = mainMetric(current, previous);
  const cur = totalsOf(current);
  const prev = previous ? totalsOf(previous) : null;
  /** @type {Record<string, number>|null} */
  let delta = null;
  if (prev) {
    delta = {};
    for (const k of Object.keys(cur)) {
      const a = /** @type {Record<string, number>} */ (cur)[k];
      const b = /** @type {Record<string, number>} */ (prev)[k];
      if (typeof a === "number" && typeof b === "number") delta[k] = a - b;
    }
  }
  /** @type {{ key: string, metric: string, before: number, after: number, delta: number }[]} */
  let changes = [];
  if (previous) {
    // mainMetric already fell back to sessions when one export lacks key events, so both
    // sides here have the column.
    const before = byKey(previous, metric);
    const after = byKey(current, metric);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const b = before.get(key) ?? 0;
      const a = after.get(key) ?? 0;
      changes.push({ key, metric, before: b, after: a, delta: a - b });
    }
    changes = changes
      .filter((c) => c.delta !== 0)
      .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.key.localeCompare(y.key));
  }
  const top = [...current.rows]
    .sort((x, y) => Number(y[metric] ?? 0) - Number(x[metric] ?? 0) || x.key.localeCompare(y.key))
    .slice(0, 5);
  return {
    kind: current.kind,
    pillar: KINDS[current.kind].pillar,
    metric,
    keyName: current.keyName,
    comments: { current: current.comments, previous: previous ? previous.comments : [] },
    totals: { current: cur, previous: prev, delta },
    changes,
    top: { metric, rows: top },
    note:
      current.kind === "ga4-landing"
        ? "SXO: sessions, key events and revenue per landing page."
        : "SEO: lower position is better, so a negative position change is an improvement.",
  };
}

const num = (/** @type {number} */ n, digits = 0) =>
  n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (/** @type {number} */ n, digits = 0) => `${n > 0 ? "+" : ""}${num(n, digits)}`;
const pct = (/** @type {number} */ f) => `${num(f * 100, 1)}%`;

/**
 * Plain text lines in the style of the discover-audit output.
 * @param {ReturnType<typeof compareExports>} report
 * @returns {string[]}
 */
export function renderMetrics(report) {
  const t = report.totals;
  const c = /** @type {Record<string, number|null>} */ (t.current);
  const d = t.delta;
  const p = /** @type {Record<string, number|null>|null} */ (t.previous);
  const lines = [];
  const vs = p ? "against the previous period" : "no previous period given";
  lines.push(`  ${report.pillar} (${report.kind}): ${c.rows} rows read, ${vs}`);
  for (const [label, file] of /** @type {const} */ ([
    ["current", report.comments.current],
    ["previous", report.comments.previous],
  ])) {
    const dates = file.filter((x) => /date|period/i.test(x));
    if (dates.length) lines.push(`  ${label}: ${dates.join("; ")}`);
  }
  /** @param {string} name @param {string} text @param {string} [change] */
  const add = (name, text, change) =>
    lines.push(`  ${name.padEnd(18)} ${text}${change ? `  (${change})` : ""}`);
  /** @param {string} f @param {number} [digits] */
  const chg = (f, digits = 0) => {
    if (!d || !p) return undefined;
    if (d[f] === undefined) return "no change shown: column not in the previous export";
    const prev = p[f];
    const rel = prev ? `, ${signed((d[f] / prev) * 100, 1)}%` : "";
    return `${signed(d[f], digits)}${rel}`;
  };
  /** @param {string} name @param {string} f @param {number} digits */
  const addOpt = (name, f, digits) =>
    c[f] === null
      ? add(name, "not in export")
      : add(name, num(/** @type {number} */ (c[f]), digits), chg(f, digits));
  if (report.pillar === "SEO") {
    add("clicks", num(c.clicks), chg("clicks"));
    add("impressions", num(c.impressions), chg("impressions"));
    add("CTR", pct(c.ctr), d ? `${signed(d.ctr * 100, 1)} points` : undefined);
    add(
      "average position",
      num(c.position, 1),
      d ? `${signed(d.position, 1)}, lower is better` : "lower is better",
    );
  } else {
    add("sessions", num(c.sessions), chg("sessions"));
    addOpt("key events", "keyEvents", 0);
    addOpt("revenue", "revenue", 2);
    addOpt("revenue/session", "revenuePerSession", 2);
  }
  lines.push("", `  top ${report.top.rows.length} by ${report.metric}:`);
  for (const r of report.top.rows)
    lines.push(`    ${num(Number(r[report.metric] ?? 0)).padStart(8)}  ${r.key}`);
  if (p) {
    lines.push("", `  biggest changes in ${report.metric}:`);
    if (!report.changes.length) lines.push("    none");
    for (const x of report.changes.slice(0, 5))
      lines.push(
        `    ${signed(x.delta).padStart(8)}  ${x.key} (${num(x.before)} → ${num(x.after)})`,
      );
  }
  lines.push("", `  ${report.note}`);
  return lines;
}
