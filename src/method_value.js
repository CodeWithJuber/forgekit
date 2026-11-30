// forge method — the uniqueness/value/pain-point gate (phase 1 of the product-development
// pipeline). `checkValue()` is PURE and deterministic: it structures and scores the author's own
// evidence for `intent/<change>/value.json` and returns FAIL/WEAK/PASS. It never calls a model and
// never claims an idea is good — a PASS is only "no deterministic objection", exactly like
// `forge sdlc analyze` with no CRITICAL gaps. Honesty rules: author-declared confidence can only
// be LOWERED (never raised); evidence counts as evidence only when its typed ref resolves (the
// `forge ledger` rule), else inference; every run prints what it cannot verify (`notVerified`).
//
// Reuses the deterministic text checks from the spec-driven toolchain so the vocabulary matches:
// PLACEHOLDER/sections (sdlc), VAGUE/VAGUE_RE/MEASURED/NEEDS (sdlc_spec).
import { PLACEHOLDER } from "./sdlc.js";
import { MEASURED, NEEDS, VAGUE_RE } from "./sdlc_spec.js";

/** RICE impact is a fixed scale (Intercom): minimal .25, low .5, medium 1, high 2, massive 3.
 *  Hand-set; the author picks one of these, nothing in between. */
export const IMPACT_VALUES = Object.freeze([0.25, 0.5, 1, 2, 3]);

/** Metric names that count things without tying them to value — flagged WEAK unless the author
 *  names a `valueAction` (what valuable action the number represents) or sets `vanityOverride`.
 *  Hand-set, matched as whole words, case-insensitive; a heuristic, deliberately short. */
export const VANITY_METRICS = Object.freeze([
  "page views",
  "pageviews",
  "impressions",
  "downloads",
  "registered users",
  "sign-ups",
  "signups",
  "likes",
  "followers",
  "hits",
]);

/** What the gate can never verify — printed on every run so a PASS is never read as "good idea". */
export const NOT_VERIFIED = Object.freeze([
  "a market exists, or its size",
  "quotes and numbers in the evidence are real",
  "the metric measures the right thing",
  "the insight is actually unique",
  "any Kano class came from a real survey",
]);

const EVIDENCE_KINDS = new Set(["observed", "committed", "stated", "secondary", "assumption"]);
const ALT_KINDS = new Set(["tool", "manual", "competitor", "do-nothing"]);
const COMMITMENTS = new Set(["none", "time", "reputation", "money"]);
const GIT_OID = /^[0-9a-f]{7,64}$/i;
const HUMAN_REF = /^[^@\s]+@[^@\s]+$/; // name@id

const str = (v) => (typeof v === "string" ? v.trim() : "");
const has = (v) => str(v).length > 0;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A fresh non-global copy, so a shared /g regex's lastIndex never leaks between calls. */
const hit = (re, s) => new RegExp(re.source, re.flags.replace("g", "")).test(s);
// A number with a unit (sdlc_spec MEASURED) OR a bare percentage — MEASURED's `%\b` misses a
// trailing "80%", and a target/cost is often a percentage.
const PERCENT = /\d+(?:\.\d+)?\s*%/;
const measured = (s) => MEASURED.test(s) || PERCENT.test(s);

/** Every string value in the object tree, with a dotted path, for the placeholder/NEEDS scan. */
function strings(node, path = "", out = []) {
  if (typeof node === "string") out.push([path, node]);
  else if (Array.isArray(node)) node.forEach((v, i) => strings(v, `${path}[${i}]`, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) strings(v, path ? `${path}.${k}` : k, out);
  return out;
}

/**
 * @typedef {{field: string, message: string}} Issue
 * @param {any} value the parsed value.json
 * @param {{file?: (p: string) => boolean, git?: (oid: string) => boolean}} [resolve]
 * @returns {{verdict: "pass"|"weak"|"fail", fails: Issue[], weaknesses: Issue[],
 *   evidence: {resolved: number, inference: number}, score: {rice: number|null, confidence: number},
 *   notVerified: string[]}}
 */
export function checkValue(value, resolve = {}) {
  const fileOk = typeof resolve.file === "function" ? resolve.file : () => false;
  const gitOk = typeof resolve.git === "function" ? resolve.git : () => false;
  /** @type {Issue[]} */ const fails = [];
  /** @type {Issue[]} */ const weak = [];
  const v = value && typeof value === "object" ? value : {};
  const fail = (field, message) => fails.push({ field, message });
  const warn = (field, message) => weak.push({ field, message });

  // ── FR-002: placeholders and NEEDS markers anywhere are a hard FAIL ──────────────────────────
  for (const [path, s] of strings(v)) {
    if (PLACEHOLDER.test(s)) fail(path, "placeholder text — fill it in");
    if (hit(NEEDS, s)) fail(path, "an unresolved [NEEDS CLARIFICATION] marker");
  }

  // ── Required fields ──────────────────────────────────────────────────────────────────────────
  const pain = v.pain ?? {};
  for (const k of ["statement", "who", "job"])
    if (!has(pain[k])) fail(`pain.${k}`, "required");
  const alts = Array.isArray(v.alternatives) ? v.alternatives : [];
  if (!alts.length) fail("alternatives", "name at least one alternative (including do-nothing)");
  const insight = v.insight ?? {};
  if (!has(insight.statement)) fail("insight.statement", "required");
  const early = v.earlyAdopter ?? {};
  if (!has(early.segment)) fail("earlyAdopter.segment", "required");
  const evidence = Array.isArray(v.evidence) ? v.evidence : [];
  if (!evidence.length) fail("evidence", "give at least one evidence item");
  const metric = v.metric ?? {};
  if (!has(metric.name)) fail("metric.name", "required");
  if (!has(metric.valueAction) && !has(metric.target))
    fail("metric.valueAction", "name the valuable action the metric counts");
  const score = v.score ?? {};
  const reach = num(score.reach);
  const impact = score.impact;
  const effort = num(score.effortPersonMonths);
  if (reach === null) fail("score.reach", "a number of people/events per period");
  if (!IMPACT_VALUES.includes(impact))
    fail("score.impact", `one of ${IMPACT_VALUES.join(", ")}`);
  if (effort === null || effort <= 0) fail("score.effortPersonMonths", "a number greater than 0");

  // ── Field-shape FAILs ────────────────────────────────────────────────────────────────────────
  const ids = new Set();
  evidence.forEach((e, i) => {
    const id = str(e?.id);
    if (id && ids.has(id)) fail(`evidence[${i}].id`, `duplicate id "${id}"`);
    if (id) ids.add(id);
    const d = str(e?.date);
    if (d && (!ISO_DATE.test(d) || Number.isNaN(Date.parse(d))))
      fail(`evidence[${i}].date`, "not an ISO YYYY-MM-DD date");
    else if (d && d > new Date().toISOString().slice(0, 10))
      fail(`evidence[${i}].date`, "is in the future");
    if (e?.kind && !EVIDENCE_KINDS.has(e.kind))
      fail(`evidence[${i}].kind`, `one of ${[...EVIDENCE_KINDS].join(", ")}`);
    if (e?.commitment && !COMMITMENTS.has(e.commitment))
      fail(`evidence[${i}].commitment`, `one of ${[...COMMITMENTS].join(", ")}`);
  });
  const dc = num(score.declaredConfidence);
  if (score.declaredConfidence !== undefined && (dc === null || dc < 0 || dc > 1))
    fail("score.declaredConfidence", "a number from 0 to 1");

  // ── FR-004: evidence resolution (evidence vs inference) ──────────────────────────────────────
  let resolved = 0;
  for (const e of evidence) {
    const m = /^([a-z][a-z0-9-]*):(.+)$/i.exec(str(e?.ref));
    const ok =
      e?.kind !== "assumption" &&
      !!m &&
      ((m[1] === "git" && GIT_OID.test(m[2]) && gitOk(m[2])) ||
        (m[1] === "file" && fileOk(m[2])) ||
        (m[1] === "human" && HUMAN_REF.test(m[2])));
    if (ok) resolved++;
  }

  // ── FR-003: WEAK signals (only when nothing above FAILed) ────────────────────────────────────
  if (!fails.length) {
    if (alts.length < 2) warn("alternatives", "fewer than two alternatives considered");
    if (!alts.some((a) => a?.kind === "do-nothing" || a?.kind === "manual"))
      warn("alternatives", "no do-nothing or manual alternative — the real baseline");
    for (const a of alts)
      if (a?.kind && !ALT_KINDS.has(a.kind))
        warn("alternatives", `unknown alternative kind "${a.kind}"`);
    const altNames = new Set(alts.map((a) => str(a?.name).toLowerCase()).filter(Boolean));
    const differs = Array.isArray(insight.differsFrom) ? insight.differsFrom : [];
    if (!differs.some((n) => altNames.has(str(n).toLowerCase())))
      warn("insight.differsFrom", "does not name a listed alternative it differs from");

    const strong = evidence.filter((e) => e?.kind === "observed" || e?.kind === "committed");
    if (!strong.length) warn("evidence", "no observed or committed evidence — only claims");
    const whos = new Set(evidence.map((e) => str(e?.who).toLowerCase()).filter(Boolean));
    if (whos.size < 3) warn("evidence", "fewer than three distinct people behind the evidence");
    if (!evidence.some((e) => e?.commitment && e.commitment !== "none"))
      warn("evidence", "no one paid anything (time/money/reputation) — the Mom Test");

    const mname = str(metric.name).toLowerCase();
    const vanity = VANITY_METRICS.some((w) => hit(new RegExp(`\\b${w}\\b`, "i"), mname));
    if (vanity && !has(metric.valueAction) && !has(metric.vanityOverride))
      warn("metric.name", "looks like a vanity metric — tie it to a valuable action");
    if (has(metric.target) && !measured(str(metric.target)))
      warn("metric.target", "no number with a unit");
    if (!has(metric.baseline)) warn("metric.baseline", "no baseline to measure the change against");

    if (has(pain.workaroundCost) && !measured(str(pain.workaroundCost)))
      warn("pain.workaroundCost", "no measured cost (time/money)");
    for (const [field, s] of [
      ["pain.statement", str(pain.statement)],
      ["insight.statement", str(insight.statement)],
    ])
      if (VAGUE_RE.test(s) && !measured(s))
        warn(field, "a vague word with no measure");
  }

  // ── FR-005: score ───────────────────────────────────────────────────────────────────────────
  const strongWhos = new Set(
    evidence
      .filter((e) => e?.kind === "observed" || e?.kind === "committed")
      .map((e) => str(e?.who).toLowerCase())
      .filter(Boolean),
  );
  const paid = evidence.some(
    (e) =>
      (e?.kind === "observed" || e?.kind === "committed") &&
      (e?.commitment === "money" || e?.commitment === "time"),
  );
  let computed = 0.5;
  if (strongWhos.size >= 3) computed = paid ? 1 : 0.8;
  const declared = dc === null ? 1 : dc;
  const confidence = Math.min(declared, computed);
  const rice =
    reach !== null && IMPACT_VALUES.includes(impact) && effort !== null && effort > 0
      ? Math.round(((reach * impact * confidence) / effort) * 100) / 100
      : null;

  const verdict = fails.length ? "fail" : weak.length ? "weak" : "pass";
  return {
    verdict,
    fails,
    weaknesses: weak,
    evidence: { resolved, inference: evidence.length - resolved },
    score: { rice, confidence },
    notVerified: [...NOT_VERIFIED],
  };
}
