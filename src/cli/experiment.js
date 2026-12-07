// The `experiment` command: plan and read an A/B test and a funnel with the maths in
// src/experiment.js (visitors per arm, a sample-ratio-mismatch check, two arms compared with a
// fixed-sample interval and an anytime-valid one, funnel conversion with exact intervals, and a
// UTM link linter). The handler only parses the arguments and prints; it reads the files it is
// given and nothing else, and calls no network or model. Imported directly, not through
// ./shared.js: this module is also published on its own in a standalone package, and shared.js
// reads a variable only the full CLI has.
import { readFileSync, statSync } from "node:fs";
import { commandLine } from "../brand.js";
import * as E from "../experiment.js";
import { paint } from "../fmt.js";

const CMD = commandLine("experiment");

const out = (x) => console.log(JSON.stringify(x, null, 2));

// ── Reading the arguments ────────────────────────────────────────────────────

/** A decimal number, optionally signed, with an exponent, optionally ending in "%". */
const DECIMAL = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?%?$/i;
/** A whole number, or one grouped in thousands with commas (10,234). */
const PLAIN_COUNT = /^\d+$/;
const GROUPED_COUNT = /^\d{1,3}(?:,\d{3})+$/;

/**
 * A number from the command line: 0.05, 5%, 1e-3. "5%" is 0.05. The maths module checks the
 * range and names the field, so this only refuses text that is not a number at all.
 * @param {string} label what to call it in an error
 * @param {string} raw
 * @param {{percent?: boolean}} [o]
 */
function number(label, raw, { percent = true } = {}) {
  const t = String(raw).trim();
  if (!DECIMAL.test(t) || (!percent && t.endsWith("%")))
    throw new Error(
      `${label} must be a number${percent ? " such as 0.05 or 5%" : " such as 2 or 0.5"}, got ${JSON.stringify(raw)}`,
    );
  return t.endsWith("%") ? Number(t.slice(0, -1)) / 100 : Number(t);
}

/**
 * A count from the command line or a file: digits only, or thousands grouped with commas when
 * `grouped`. Never coerced from anything else: "12.5", "1e3" and "-3" are refused.
 * @param {string} label
 * @param {string} raw
 * @param {{grouped?: boolean}} [o]
 */
function count(label, raw, { grouped = true } = {}) {
  const t = String(raw).trim();
  if (!PLAIN_COUNT.test(t) && !(grouped && GROUPED_COUNT.test(t)))
    throw new Error(`${label} must be a whole number such as 1200, got ${JSON.stringify(raw)}`);
  return Number(t.replaceAll(",", ""));
}

/** `--a 120/2400`: conversions/visitors. */
function arm(name, raw) {
  if (raw === undefined)
    throw new Error(`--${name} is required: conversions/visitors, such as 120/2400`);
  const parts = String(raw).split("/");
  if (parts.length !== 2)
    throw new Error(
      `--${name} must be conversions/visitors, such as 120/2400, got ${JSON.stringify(raw)}`,
    );
  return {
    conversions: count(`--${name} conversions`, parts[0]),
    visitors: count(`--${name} visitors`, parts[1]),
  };
}

/**
 * The largest file `funnel` or `utm` reads: enough for the most links lintUtm takes, each at
 * its longest, with a line break. Derived from the maths module's caps, not tuned; it stops a
 * wrong path from loading a huge file into memory.
 */
export const MAX_FILE_BYTES = E.MAX_URLS * (E.MAX_URL_LENGTH + 2);

/** A text file, size-checked first, with a leading byte order mark removed. */
function readText(path, what) {
  let size;
  try {
    size = statSync(path).size;
  } catch (err) {
    throw new Error(`cannot read the ${what} ${path}: ${/** @type {Error} */ (err).message}`);
  }
  if (size > MAX_FILE_BYTES)
    throw new Error(`the ${what} ${path} is ${size} bytes; the most read is ${MAX_FILE_BYTES}`);
  try {
    return readFileSync(path, "utf8").replace(/^﻿/, "");
  } catch (err) {
    throw new Error(`cannot read the ${what} ${path}: ${/** @type {Error} */ (err).message}`);
  }
}

/** `visit:10000,cart:1200,paid:210`: the name is everything before the last colon. */
function funnelFromSpec(text) {
  return text.split(",").map((piece, i) => {
    const at = piece.lastIndexOf(":");
    if (at < 0)
      throw new Error(
        `funnel step ${i + 1} must be name:count, such as cart:1200, got ${JSON.stringify(piece)}`,
      );
    return {
      name: piece.slice(0, at).trim(),
      count: count(`the count of funnel step ${i + 1}`, piece.slice(at + 1), { grouped: false }),
    };
  });
}

/**
 * A JSON array of {name, count}, passed on as it is: the maths module checks each step and
 * names the bad one, and counts stay JSON numbers (never coerced from strings).
 */
function funnelFromJson(text, file) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `the funnel file ${file} is not valid JSON: ${/** @type {Error} */ (err).message}`,
    );
  }
  if (!Array.isArray(data))
    throw new Error(`the funnel file ${file} must hold a JSON array of {"name", "count"}`);
  return data;
}

/** A CSV of name,count rows; a first row whose count is not a number is a header. */
async function funnelFromCsv(text, file) {
  const { parseCsv } = await import("../csv.js");
  let rows;
  try {
    rows = parseCsv(text);
  } catch (err) {
    throw new Error(`the funnel file ${file}: ${/** @type {Error} */ (err).message}`);
  }
  const isCount = (cell) => PLAIN_COUNT.test(cell.trim()) || GROUPED_COUNT.test(cell.trim());
  if (rows.length && !isCount(rows[0][1] ?? "")) rows = rows.slice(1);
  return rows.map((r, i) => {
    if (r.length !== 2)
      throw new Error(
        `the funnel file ${file}, row ${i + 1}: needs two columns (name,count), got ${r.length}`,
      );
    return { name: r[0].trim(), count: count(`the funnel file ${file}, row ${i + 1} count`, r[1]) };
  });
}

// ── Printing ─────────────────────────────────────────────────────────────────

/** Text from a file or a link, safe to print: control and format characters become "?". */
const safe = (s) => String(s).replace(/[\p{Cc}\p{Cf}]/gu, "?");
/** Three significant digits, without trailing zeros. */
const sig = (x) => String(Number(x.toPrecision(3)));
const pct = (x) => `${sig(x * 100)}%`;
const signed = (s, x) => (x > 0 ? `+${s}` : s);
const points = (x) => `${signed(sig(x * 100), x)} points`;
const lift = (x) => signed(pct(x), x);
const whole = (n) => n.toLocaleString("en-US");
/** Two significant digits, so a p-value just above a threshold does not print as the threshold. */
const pValue = (p) => (p >= 1e-4 ? String(Number(p.toPrecision(2))) : p.toExponential(1));
const level = (alpha) => `${Number(((1 - alpha) * 100).toPrecision(4))}%`;
const how = (text) => console.log(paint(`  How: ${text}`, "dim"));

function printSize(r) {
  const per =
    r.perArm.a === r.perArm.b
      ? `${whole(r.perArm.a)} visitors per arm, ${whole(r.total)} in total.`
      : `${whole(r.perArm.a)} visitors in A and ${whole(r.perArm.b)} in B, ${whole(r.total)} in total.`;
  console.log(`  ${per}`);
  console.log(
    `  That finds a change from ${pct(r.pA)} to ${pct(r.pB)} (${lift(r.relativeDifference)} relative, ${points(r.difference)}) ${pct(r.power)} of the time, with a ${pct(r.alpha)} false-positive rate (two-sided).`,
  );
  how(
    "the two-proportion z test with a pooled variance and the normal approximation, no continuity correction (Fleiss, Levin and Paik 2003). Decide the size before the test starts and read the result once it is reached.",
  );
}

function printSrm(r, weights) {
  const split = weights ? "the planned split" : "an equal split";
  console.log(
    r.mismatch
      ? `  ${paint("Sample ratio mismatch", "err")}: the traffic does not match ${split} (p = ${pValue(r.pValue)}, below ${r.threshold}). Find the cause before reading any result.`
      : `  ${paint("No sample ratio mismatch", "ok")}: the traffic fits ${split} (p = ${pValue(r.pValue)}, threshold ${r.threshold}).`,
  );
  r.observed.forEach((seen, i) => {
    const share = r.expectedCounts[i] / r.total;
    console.log(
      `    arm ${String(i + 1).padEnd(3)} ${whole(seen).padStart(12)} seen  ${whole(Math.round(r.expectedCounts[i])).padStart(12)} expected (${pct(share)})`,
    );
  });
  for (const w of r.warnings) console.log(`  ${paint("!", "warn")} ${w}`);
  how(
    `Pearson's chi-square goodness-of-fit test, ${r.df} degree${r.df === 1 ? "" : "s"} of freedom, against ${split}. ${r.threshold} is the threshold Harness and Kameleoon document; a mismatch means the assignment or the tracking is broken, so the comparison cannot be trusted.`,
  );
}

const VERDICT = {
  "b-better": "B converts better",
  "a-better": "A converts better",
  "no-difference": "No clear difference between A and B",
};
const ANYTIME = {
  "b-better": "B is better even allowing for looks at every point",
  "a-better": "A is better even allowing for looks at every point",
  "keep-running": "keep running; the interval that allows for every look still includes 0",
};

function printCompare(r) {
  const conf = level(r.alpha);
  const tone = r.verdict === "no-difference" ? "warn" : "ok";
  console.log(
    `  ${paint(VERDICT[r.verdict], tone)}: B ${pct(r.b.rate)} (${whole(r.b.conversions)} of ${whole(r.b.visitors)}), A ${pct(r.a.rate)} (${whole(r.a.conversions)} of ${whole(r.a.visitors)}).`,
  );
  const d = r.difference;
  console.log(
    `  Difference B − A: ${points(d.estimate)}, ${conf} interval ${points(d.lower)} to ${points(d.upper)}; p = ${pValue(r.pValue)}.`,
  );
  if (r.relativeLift)
    console.log(
      `  Relative lift: ${lift(r.relativeLift.estimate)}, ${conf} interval ${lift(r.relativeLift.lower)} to ${lift(r.relativeLift.upper)}.`,
    );
  for (const n of r.notes) console.log(`  ${paint("·", "dim")} ${n}`);
  console.log(
    `  If you looked at the results more than once: ${ANYTIME[r.anytime.verdict]} (${points(r.anytime.lower)} to ${points(r.anytime.upper)}).`,
  );
  how(
    "the difference interval is Newcombe's hybrid score interval (Wilson limits joined by MOVER) and the p-value is the pooled two-proportion z test; both hold for one look at a size fixed in advance. The every-look interval joins each arm's anytime-valid bounds at alpha/4 and stays valid however often you check, if each visitor counted already had the full time to convert.",
  );
}

function printFunnel(r) {
  const steps = r.steps;
  const first = steps[0];
  const last = steps[steps.length - 1];
  const conf = level(r.alpha);
  if (r.biggestDrop) {
    const prev = steps[r.biggestDrop.index - 1];
    console.log(
      `  Biggest drop: ${safe(prev.name)} → ${safe(r.biggestDrop.name)}, where ${pct(r.biggestDrop.rate)} continue and ${whole(r.biggestDrop.lost)} people are lost.`,
    );
  } else console.log("  No step loses anyone.");
  console.log(
    `  Overall: ${pct(r.overall.rate)} of ${safe(first.name)} reach ${safe(last.name)} (${conf} interval ${pct(r.overall.lower)} to ${pct(r.overall.upper)}).`,
  );
  const width = Math.min(24, Math.max(4, ...steps.map((s) => safe(s.name).length)));
  const cell = (x) => (x ? `${pct(x.rate)} (${pct(x.lower)}–${pct(x.upper)})` : "");
  console.log(
    paint(
      `    ${"step".padEnd(width)} ${"people".padStart(12)}  ${"from previous".padEnd(26)} from start`,
      "dim",
    ),
  );
  for (const s of steps)
    console.log(
      `    ${safe(s.name).slice(0, width).padEnd(width)} ${whole(s.count).padStart(12)}  ${cell(s.fromPrevious).padEnd(26)} ${s === first ? "" : cell(s.fromStart)}`.trimEnd(),
    );
  how(
    `exact Clopper–Pearson ${conf} intervals for each step's conversion. A step with more people than the step before is refused: the steps must count the same people over the same dates.`,
  );
}

function printUtm(r, lines) {
  const bad = r.urls.filter((u) => u.issues.length);
  const withErrors = bad.filter((u) => u.issues.some((i) => i.severity === "error")).length;
  console.log(
    bad.length || r.findings.length
      ? `  ${r.urls.length} link${r.urls.length === 1 ? "" : "s"}: ${paint(`${withErrors} with errors`, withErrors ? "err" : "ok")}, ${bad.length - withErrors} with warnings only, ${r.findings.length} finding${r.findings.length === 1 ? "" : "s"} across links.`
      : `  ${paint(`All ${r.urls.length} link${r.urls.length === 1 ? "" : "s"} pass`, "ok")}.`,
  );
  const tone = { error: "err", warn: "warn", info: "dim" };
  for (const u of bad) {
    console.log(`\n  line ${u.line}: ${paint(safe(lines[u.index]).slice(0, 120), "dim")}`);
    // The module numbers links from 0 ("link 3"); here the line number above says which one.
    for (const i of u.issues)
      console.log(
        `    ${paint(i.severity.padEnd(5), tone[i.severity])} ${safe(i.message.replace(/^link \d+ /, "the link "))}`,
      );
  }
  if (r.findings.length) console.log("\n  across links:");
  for (const f of r.findings)
    console.log(
      `    ${paint(f.severity.padEnd(5), tone[f.severity])} ${safe(f.message)} ${paint(`(lines ${f.lines.join(", ")})`, "dim")}`,
    );
  how(
    "each link is checked against the nine campaign parameters Google Analytics 4 documents (support.google.com/analytics/answer/10917952); utm_source, utm_medium and utm_campaign are required, and values are case sensitive.",
  );
}

// ── The command ──────────────────────────────────────────────────────────────

const USAGE = {
  size: "size --baseline <p> --mde <x> [--absolute] [--alpha <a>] [--power <p>] [--ratio <r>]",
  srm: "srm <count> <count>… [--weights <a,b,…>]",
  compare: "compare --a <conversions>/<visitors> --b <conversions>/<visitors> [--alpha <a>]",
  funnel: "funnel <name>:<count>,… | <file.json|file.csv> [--alpha <a>]",
  utm: "utm <file with one link per line>",
};

async function run(sub, args, v) {
  const json = v.json === true;
  const alpha = v.alpha === undefined ? {} : { alpha: number("--alpha", v.alpha) };

  if (sub === "size") {
    if (args.length) throw new Error(`takes no positional arguments, got ${args.join(" ")}`);
    if (v.baseline === undefined) throw new Error("--baseline is required: the control's rate now");
    if (v.mde === undefined)
      throw new Error("--mde is required: the smallest change worth finding");
    const r = E.sampleSize({
      baseline: number("--baseline", v.baseline),
      mde: number("--mde", v.mde),
      relative: v.absolute !== true,
      ...alpha,
      ...(v.power === undefined ? {} : { power: number("--power", v.power) }),
      ...(v.ratio === undefined ? {} : { ratio: number("--ratio", v.ratio, { percent: false }) }),
    });
    return json ? out(r) : printSize(r);
  }

  if (sub === "srm") {
    if (args.length < 2) throw new Error("needs the visitors of each arm, at least two counts");
    const observed = args.map((a, i) => count(`count ${i + 1}`, a));
    const weights =
      v.weights === undefined
        ? undefined
        : String(v.weights)
            .split(",")
            .map((w, i) => number(`--weights entry ${i + 1}`, w));
    const r = E.srm({ observed, ...(weights ? { expected: weights } : {}) });
    if (r.mismatch) process.exitCode = 1;
    return json ? out({ observed, ...r }) : printSrm({ observed, ...r }, weights);
  }

  if (sub === "compare") {
    if (args.length)
      throw new Error(`takes --a and --b, not positional arguments (${args.join(" ")})`);
    const r = E.compare({ a: arm("a", v.a), b: arm("b", v.b), ...alpha });
    return json ? out(r) : printCompare(r);
  }

  if (sub === "funnel") {
    if (!args.length) throw new Error("needs steps as name:count,… or a .json or .csv file");
    const file = args.length === 1 && /\.(json|csv)$/i.test(args[0]) ? args[0] : null;
    const steps = file
      ? file.toLowerCase().endsWith(".json")
        ? funnelFromJson(readText(file, "funnel file"), file)
        : await funnelFromCsv(readText(file, "funnel file"), file)
      : funnelFromSpec(args.join(","));
    const r = E.funnel(steps, alpha);
    return json ? out(r) : printFunnel(r);
  }

  if (sub === "utm") {
    if (args.length !== 1) throw new Error("needs one file with one link per line");
    /** @type {string[]} */
    const links = [];
    /** @type {number[]} */
    const lineOf = [];
    readText(args[0], "link file")
      .split(/\r?\n/)
      .forEach((text, i) => {
        if (!text.trim()) return;
        links.push(text.trim());
        lineOf.push(i + 1);
      });
    if (!links.length) throw new Error(`the link file ${args[0]} has no links`);
    const res = E.lintUtm(links);
    const r = {
      file: args[0],
      ...res,
      urls: res.urls.map((u) => ({ line: lineOf[u.index], ...u })),
      findings: res.findings.map((f) => ({ ...f, lines: f.indexes.map((i) => lineOf[i]) })),
    };
    if (!r.ok) process.exitCode = 1;
    return json ? out(r) : printUtm(r, links);
  }
}

export async function handleExperiment(argv) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("experiment", argv);
  const v = parsed?.values ?? {};
  const sub = parsed?.sub ?? null;
  const pos = parsed?.positionals ?? [];
  if (!sub || !Object.hasOwn(USAGE, sub)) {
    process.stderr.write(
      `${CMD}: ${pos[0] ? `unknown form ${JSON.stringify(safe(pos[0]))}` : "say what to work out"}; one of:\n${Object.values(
        USAGE,
      )
        .map((u) => `  ${CMD} ${u} [--json]\n`)
        .join("")}`,
    );
    process.exitCode = 1;
    return;
  }
  try {
    await run(sub, pos.slice(1), v);
  } catch (err) {
    // Input the maths refuses (a TypeError or RangeError naming the field) and unreadable
    // files are usage errors: print them with the form's usage and exit 1.
    process.stderr.write(
      `${CMD} ${sub}: ${/** @type {Error} */ (err).message}\nusage: ${CMD} ${USAGE[sub]} [--json]\n`,
    );
    process.exitCode = 1;
  }
}
