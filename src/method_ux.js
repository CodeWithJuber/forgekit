// forge method — the agentic-UX gate. `checkUx()` is PURE and deterministic (no I/O, no clock):
// it reads the author's own declaration in `intent/<change>/agent-ux.json` (goal contract,
// grants, exposure, per-action autonomy, preview, approval card, states, stop, handoff, memory,
// disclosure, failure UX, cost, metrics, launch gates) and returns FAIL/WEAK/PASS. It never calls a model and never
// claims the agent's UX is good — a PASS is only "no deterministic objection", the same stance as
// `checkValue()` (src/method_value.js). Every run prints what it cannot verify (`notVerified`).
//
// Reuses the deterministic text checks so the vocabulary matches the other gates: PLACEHOLDER
// (sdlc), NEEDS (sdlc_spec) and the scan depth cap MAX_DEPTH (method_value). The scan itself is
// re-implemented below because method_value.js does not export it.
import { MAX_DEPTH } from "./method_value.js";
import { PLACEHOLDER } from "./sdlc.js";
import { NEEDS } from "./sdlc_spec.js";

/** Matrix rows, least to most consequential. */
export const CONSEQUENCES = Object.freeze(["low", "moderate", "high", "critical"]);
/** Matrix columns, most to least reversible. */
export const REVERSIBILITY = Object.freeze(["easy", "costly", "difficult", "irreversible"]);
/** Oversight levels, least to most strict. A declared level may be stricter than the matrix
 *  minimum, never looser. */
export const OVERSIGHT_ORDER = Object.freeze([
  "autonomous-audit",
  "bounded",
  "approve-before-commit",
  "human-led",
  "do-not-automate",
]);

/** The minimum oversight per consequence × reversibility. Hand-set, copied from the autonomy
 *  matrix in "Agentic UX Best Practices for December 2026" (evidence cutoff 2026-11-30), which
 *  calls it "a proposed synthesis, not a validated scoring standard" and "a starting default,
 *  not a safety guarantee". Read 2026-11-30. */
export const AUTONOMY_MATRIX = Object.freeze({
  low: Object.freeze({
    easy: "autonomous-audit",
    costly: "bounded",
    difficult: "bounded",
    irreversible: "approve-before-commit",
  }),
  moderate: Object.freeze({
    easy: "bounded",
    costly: "bounded",
    difficult: "approve-before-commit",
    irreversible: "approve-before-commit",
  }),
  high: Object.freeze({
    easy: "approve-before-commit",
    costly: "approve-before-commit",
    difficult: "human-led",
    irreversible: "human-led",
  }),
  critical: Object.freeze({
    easy: "human-led",
    costly: "human-led",
    difficult: "human-led",
    irreversible: "human-led",
  }),
});

/** Action categories that need approve-before-commit or stricter whatever the matrix says.
 *  Hand-set from the spec (FR-B3): money, data loss, messages to others, identity, sharing
 *  across accounts and publishing are commitments the agent must not cross alone. */
export const HARD_CATEGORIES = Object.freeze([
  "payment",
  "delete",
  "external-send",
  "identity",
  "cross-account-share",
  "publish",
]);

/** Mechanisms that actually enforce a boundary. "prompt" is accepted in `enforcedBy` but never
 *  counts on its own: an instruction to the agent is not a permission. */
export const ENFORCEMENT = Object.freeze([
  "permission",
  "sandbox",
  "policy",
  "denylist",
  "approval-gate",
]);

/** States that say honestly that a run failed or was stopped. "failed" is the report's own
 *  word (its state-model principle); "stopped-with-residual-effects" is its 10-state model. */
export const FAILURE_STATES = Object.freeze(["stopped-with-residual-effects", "failed"]);

/** The 11-field case contract a handoff carries, from the December-2026 report's handoff
 *  section. */
export const HANDOFF_FIELDS = Object.freeze([
  "goal",
  "verified-facts",
  "constraints",
  "action-ledger",
  "current-state",
  "escalation-reason",
  "evidence",
  "residual-risk",
  "next-decision",
  "receiving-owner",
  "user-communication",
]);
/** Fewer handoff fields than this is WEAK. Hand-set (spec FR-B4): two may be folded elsewhere. */
export const HANDOFF_MIN = 9;

/** Preview elements an approve-before-commit action needs (spec FR-B4). Hand-set. */
export const PREVIEW_FOR_APPROVAL = Object.freeze([
  "assumptions",
  "recovery-limits",
  "omitted-safeguards",
]);
/** Approval-card elements and options without which an approval is uninformed (spec FR-B4). */
export const APPROVAL_SHOWS = Object.freeze([
  "actor",
  "action",
  "target",
  "material-values",
  "recovery-limit",
]);
export const APPROVAL_OPTIONS = Object.freeze(["modify", "reject", "stop"]);
/** Kinds of uncertainty; numeric confidence alone hides which one is high. */
export const UNCERTAINTY_KINDS = Object.freeze(["goal", "epistemic", "execution"]);
/** Grant durations that never end. Hand-set: the spec's "always"/"forever" plus synonyms. */
export const OPEN_ENDED_DURATIONS = Object.freeze([
  "always",
  "forever",
  "permanent",
  "indefinite",
  "unlimited",
]);

/** The four memory scopes, kept apart and never promoted silently: session context first, then
 *  the durable ones (project/workspace, personal, shared organisational). Hand-set from "Best
 *  Practices for Agentic UX as of December 2026" (.docx, section "Security Boundaries and
 *  Persistent Memory Governance"), read 2026-11-30. */
export const MEMORY_SCOPES = Object.freeze(["session", "project", "personal", "shared"]);
/** The four error-UX standards: name the exact failed step, keep and show partial work, tell an
 *  unexecuted non-event from an executed error, and give every error a next path. Hand-set from
 *  the .docx above (section "Error Recovery, Precision Rollback, and Cognitive Debt"), read
 *  2026-11-30. */
export const FAILURE_UX = Object.freeze(["failed-step", "partial-work", "non-events", "next-path"]);
/** Limits at which to escalate early, before frustration builds. Hand-set from the .docx above
 *  (section "Asynchronous Human-on-the-Loop Oversight and Early Escalation"), which reports the
 *  Taobao field experiment (arXiv:2605.14830, via the .docx, not read first-hand), read
 *  2026-11-30. */
export const ESCALATE_EARLY = Object.freeze(["capability", "ambiguity"]);
const DURABLE_SCOPES = MEMORY_SCOPES.filter((s) => s !== "session");

/** Victor Yocco's proposed thresholds — author benchmarks, not validated. Source: "Designing For
 *  Agentic AI: Practical UX Patterns For Control, Consent, And Accountability", Smashing
 *  Magazine, 2026-02-11 (https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/),
 *  read 2026-11-30. The author: "representative benchmarks ... adjust them based on your
 *  specific domain risk". Printed for reference; the gate never checks against them. */
export const YOCCO_PROPOSALS = Object.freeze([
  Object.freeze({
    metric: "plan acceptance",
    rule: "plans accepted without edit ÷ plans shown: target above 85%",
  }),
  Object.freeze({
    metric: "override frequency",
    rule: '"handle it myself" ÷ plans shown: above 10% triggers a review',
  }),
  Object.freeze({
    metric: "reversion rate",
    rule: "undone actions ÷ actions, per task: above 5% disables automation for that task",
  }),
]);

/** What the gate can never verify — printed on every run so a PASS is never read as "safe". */
export const NOT_VERIFIED_UX = Object.freeze([
  "people understand the approval card (a comprehension test)",
  "the enforcement layer enforces what is declared",
  "stop reaches remote jobs, scheduled work and subagents (an end-to-end drill)",
  "recovery reaches a safe state against real dependencies (failure injection)",
  "the thresholds suit this domain and its users",
  "the supervised journey is accessible (assistive-technology testing)",
]);

const str = (v) => (typeof v === "string" ? v.trim() : "");
const has = (v) => str(v).length > 0;
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
/** A list of trimmed, lower-cased strings (non-strings dropped). */
const words = (v) =>
  arr(v)
    .map((x) => str(x).toLowerCase())
    .filter(Boolean);
/** A control is declared when it is described (a non-empty string) or simply `true`. */
const declared = (v) => v === true || has(v);
/** A metric threshold or baseline is declared as a non-empty string or a finite number. */
const stated = (v) => has(v) || (typeof v === "number" && Number.isFinite(v));
/** A fresh non-global copy, so a shared /g regex's lastIndex never leaks between calls. */
const hit = (re, s) => new RegExp(re.source, re.flags.replace("g", "")).test(s);
const rank = (o) => OVERSIGHT_ORDER.indexOf(o);
const APPROVE = rank("approve-before-commit");

/** Every string value in the object tree, with a dotted path, for the placeholder/NEEDS scan.
 *  Iterative with the MAX_DEPTH cap, so a pathologically deep input can neither overflow the
 *  stack nor run unbounded (the same scan as method_value.js, which does not export it). */
function stringsOf(root) {
  const out = [];
  const stack = [[root, "", 0]];
  while (stack.length) {
    const [node, path, depth] = stack.pop();
    if (typeof node === "string") out.push([path, node]);
    else if (depth >= MAX_DEPTH) continue;
    else if (Array.isArray(node))
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], `${path}[${i}]`, depth + 1]);
    else if (node && typeof node === "object")
      for (const [k, val] of Object.entries(node))
        stack.push([val, path ? `${path}.${k}` : k, depth + 1]);
  }
  return out;
}

/**
 * The matrix minimum for one action, or null when either axis is unknown.
 * @param {unknown} consequence
 * @param {unknown} reversibility
 * @returns {string|null}
 */
export function minimumOversight(consequence, reversibility) {
  const c = typeof consequence === "string" ? consequence : "";
  const r = typeof reversibility === "string" ? reversibility : "";
  if (!CONSEQUENCES.includes(c) || !REVERSIBILITY.includes(r)) return null;
  return AUTONOMY_MATRIX[/** @type {keyof typeof AUTONOMY_MATRIX} */ (c)][
    /** @type {"easy"|"costly"|"difficult"|"irreversible"} */ (r)
  ];
}

/**
 * @typedef {{field: string, message: string}} Issue
 * @param {any} value the parsed agent-ux.json
 * @returns {{verdict: "pass"|"weak"|"fail", fails: Issue[], weaknesses: Issue[],
 *   actions: {name: string, declared: string|null, minimum: string|null}[],
 *   notVerified: string[]}}
 */
export function checkUx(value) {
  /** @type {Issue[]} */ const fails = [];
  /** @type {Issue[]} */ const weak = [];
  const v = value && typeof value === "object" ? value : {};
  const fail = (field, message) => fails.push({ field, message });
  const warn = (field, message) => weak.push({ field, message });

  // ── Placeholders and NEEDS markers anywhere are a hard FAIL ─────────────────────────────────
  for (const [path, s] of stringsOf(v)) {
    if (PLACEHOLDER.test(s)) fail(path, "placeholder text — fill it in");
    if (hit(NEEDS, s)) fail(path, "an unresolved [NEEDS CLARIFICATION] marker");
  }

  // ── Goal contract ───────────────────────────────────────────────────────────────────────────
  const align = obj(v.align);
  for (const k of ["outcome", "completionEvidence", "owner"])
    if (!has(align[k])) fail(`align.${k}`, "required");

  // ── Actions: the matrix, hard categories, enforcement, the Rule of Two ──────────────────────
  // Rule of Two (the .docx, citing OWASP LLM guidance): untrusted input, sensitive data and an
  // external state change never meet in one run without isolation or per-action confirmation.
  // Safety fields fail closed: a value of the wrong type (the string "true", a lone category
  // string) would otherwise switch a rule off without a word.
  const boolOrAbsent = (val, field) => {
    if (val !== undefined && typeof val !== "boolean") fail(field, "true or false");
  };
  if (
    v.exposure !== undefined &&
    (!v.exposure || typeof v.exposure !== "object" || Array.isArray(v.exposure))
  )
    fail("exposure", "an object with untrustedInput and sensitiveData, each true or false");
  const exposure = obj(v.exposure);
  boolOrAbsent(exposure.untrustedInput, "exposure.untrustedInput");
  boolOrAbsent(exposure.sensitiveData, "exposure.sensitiveData");
  const ruleOfTwo = exposure.untrustedInput === true && exposure.sensitiveData === true;
  const actions = arr(v.actions);
  if (!actions.length) fail("actions", "declare at least one action the agent can take");
  const names = new Set();
  /** @type {{name: string, declared: string|null, minimum: string|null}[]} */ const table = [];
  /** @type {{i: number, a: any, level: number, rev: string}[]} */ const known = [];
  actions.forEach((raw, i) => {
    const a = obj(raw);
    const at = `actions[${i}]`;
    const name = str(a.name);
    const key = name.toLowerCase();
    if (key && names.has(key)) fail(`${at}.name`, `duplicate action name "${name}"`);
    if (key) names.add(key);
    const c = str(a.consequence);
    const r = str(a.reversibility);
    const o = str(a.oversight);
    if (!CONSEQUENCES.includes(c)) fail(`${at}.consequence`, `one of ${CONSEQUENCES.join(", ")}`);
    if (!REVERSIBILITY.includes(r))
      fail(`${at}.reversibility`, `one of ${REVERSIBILITY.join(", ")}`);
    boolOrAbsent(a.external, `${at}.external`);
    if (a.categories !== undefined && !Array.isArray(a.categories))
      fail(
        `${at}.categories`,
        `a list, e.g. ["payment"] — one of ${HARD_CATEGORIES.join(", ")} or others`,
      );
    const level = rank(o);
    if (level < 0) fail(`${at}.oversight`, `one of ${OVERSIGHT_ORDER.join(", ")}`);
    const minimum = minimumOversight(c, r);
    table.push({ name: name || at, declared: level < 0 ? null : o, minimum });
    if (level < 0) return;
    if (minimum && level < rank(minimum))
      fail(
        `${at}.oversight`,
        `"${o}" is below the matrix minimum "${minimum}" for ${c} consequence, ${r} reversibility`,
      );
    const hard = words(a.categories).filter((k) => HARD_CATEGORIES.includes(k));
    if (hard.length && level < APPROVE)
      fail(
        `${at}.oversight`,
        `a ${hard.join("/")} action needs approve-before-commit or stricter, not "${o}"`,
      );
    if (level >= APPROVE && !words(a.enforcedBy).some((k) => ENFORCEMENT.includes(k)))
      fail(
        `${at}.enforcedBy`,
        `name what enforces it (${ENFORCEMENT.join(", ")}) — an instruction to the agent is not a permission`,
      );
    if (
      ruleOfTwo &&
      a.external === true &&
      level < APPROVE &&
      !words(a.enforcedBy).includes("sandbox")
    )
      fail(
        `${at}.external`,
        `Rule of Two: untrusted input, sensitive data and this external state change meet in one run — isolate it (enforcedBy sandbox) or confirm each call (approve-before-commit or stricter), not "${o}"`,
      );
    known.push({ i, a, level, rev: r });
  });

  // ── Stop, states, handoff, memory, disclosure ───────────────────────────────────────────────
  const stop = obj(v.stop);
  if (!declared(stop.stop)) fail("stop.stop", "describe how a person stops the agent");
  if (!declared(stop.pause)) fail("stop.pause", "describe how a person pauses the agent");
  const states = words(v.states);
  if (!states.includes("blocked")) fail("states", 'no "blocked" state — say when the agent waits');
  if (!states.some((s) => FAILURE_STATES.includes(s)))
    fail("states", `no failure or stop state (${FAILURE_STATES.join(" or ")})`);
  const handoff = obj(v.handoff);
  const fields = new Set(words(handoff.fields).filter((f) => HANDOFF_FIELDS.includes(f)));
  if (!fields.has("receiving-owner"))
    fail("handoff.fields", "no receiving-owner — a handoff nobody accepts is a dropped case");
  const memory = obj(v.memory);
  if (memory.used === true) {
    for (const k of ["inspect", "correct", "forget"])
      if (!declared(memory[k])) fail(`memory.${k}`, `memory is used: say how a person can ${k} it`);
    if (memory.offMeansOff !== true)
      fail("memory.offMeansOff", "must be true — turning memory off must stop its use");
  }
  if (obj(v.disclosure).aiDisclosed !== true)
    fail("disclosure.aiDisclosed", "must be true — people are told they deal with an AI agent");

  // ── WEAK signals (only when nothing above FAILed) ───────────────────────────────────────────
  if (!fails.length) {
    if (known.length && known.every((k) => k.level >= APPROVE))
      warn(
        "actions",
        "every action needs approval — blanket confirmation is approval theater; let low-risk reversible actions run bounded",
      );
    for (const { i, a, rev } of known)
      if (rev !== "easy" && obj(a.recovery).tested !== true)
        warn(`actions[${i}].recovery.tested`, "untested recovery is unavailable — test it");
    if (known.some((k) => k.level === APPROVE)) {
      const shows = words(obj(v.preview).shows);
      const lack = PREVIEW_FOR_APPROVAL.filter((k) => !shows.includes(k));
      if (lack.length)
        warn(
          "preview.shows",
          `an approve-before-commit action, but the preview lacks ${lack.join(", ")}`,
        );
    }
    const approval = obj(v.approval);
    const card = words(approval.shows);
    const cardLack = APPROVAL_SHOWS.filter((k) => !card.includes(k));
    if (cardLack.length) warn("approval.shows", `the approval card lacks ${cardLack.join(", ")}`);
    const opts = words(approval.options);
    const optLack = APPROVAL_OPTIONS.filter((k) => !opts.includes(k));
    if (optLack.length)
      warn(
        "approval.options",
        `no ${optLack.join(", ")} option — a person must be able to change, refuse or stop the action, not only accept it`,
      );
    if (stop.reportsResidualEffects !== true)
      warn("stop.reportsResidualEffects", "a stop should report what it left behind");
    if (stop.reachesSubagents === false)
      warn("stop.reachesSubagents", "stop does not reach subagents — they keep running");
    if (fields.size < HANDOFF_MIN)
      warn(
        "handoff.fields",
        `${fields.size} of ${HANDOFF_FIELDS.length} handoff fields; missing ${HANDOFF_FIELDS.filter((f) => !fields.has(f)).join(", ")}`,
      );
    if (memory.used === true) {
      if (memory.forgetReceipt !== true)
        warn("memory.forgetReceipt", "no receipt that a forgotten fact is gone");
      if (memory.consentSeparateFromCompletion !== true)
        warn(
          "memory.consentSeparateFromCompletion",
          "consent to remember is bundled into finishing the task — ask separately",
        );
    }
    const unc = obj(v.uncertainty);
    const kinds = new Set(words(unc.kinds).filter((k) => UNCERTAINTY_KINDS.includes(k)));
    if (unc.numericConfidence === true && kinds.size < 2)
      warn(
        "uncertainty.kinds",
        "a single confidence number with fewer than two kinds of uncertainty",
      );
    if (!has(v.manualRoute)) warn("manualRoute", "no manual route when the agent cannot help");
    const metrics = arr(v.metrics);
    if (!metrics.length) warn("metrics", "no metrics — nothing tells you autonomy is working");
    metrics.forEach((m, i) => {
      if (!stated(obj(m).threshold)) warn(`metrics[${i}].threshold`, "no threshold");
      if (!has(obj(m).rationale)) warn(`metrics[${i}].rationale`, "no rationale for the threshold");
    });
    if (metrics.length && !metrics.some((m) => stated(obj(m).baseline)))
      warn("metrics", "no metric has a baseline to measure the change against");
    if (!arr(v.launchGates).length) warn("launchGates", "no launch gates");
    arr(v.grants).forEach((g, i) => {
      const d = str(obj(g).duration).toLowerCase();
      if (!d || OPEN_ENDED_DURATIONS.includes(d))
        warn(`grants[${i}].duration`, "an open-ended grant — give it an end");
      if (!has(obj(g).revocation)) warn(`grants[${i}].revocation`, "no way to revoke the grant");
    });
    // The fifth report (.docx): scoped memory, early escalation, failure UX, cost up front. An
    // absent section is WEAK, never FAIL, so a file written before these fields keeps its verdict.
    if (memory.used === true) {
      const scopes = words(memory.scopes);
      if (!scopes.includes("session") || !scopes.some((s) => DURABLE_SCOPES.includes(s)))
        warn(
          "memory.scopes",
          `name the session scope and at least one durable scope (${DURABLE_SCOPES.join(", ")}) — keep them apart and never promote a session remark into durable memory silently`,
        );
      if (memory.inferredLabelled !== true)
        warn(
          "memory.inferredLabelled",
          "label model-inferred facts apart from what the person declared",
        );
      if (memory.untrustedWritesGated !== true)
        warn(
          "memory.untrustedWritesGated",
          "gate memory writes from untrusted sources (pages, emails, tool output) — a stored injection taints later sessions",
        );
      if (memory.offTheRecord !== true)
        warn(
          "memory.offTheRecord",
          "offer a turn-level off-the-record switch, so a sensitive fact is used once and never stored",
        );
    }
    if (!words(handoff.escalatesOn).some((k) => ESCALATE_EARLY.includes(k)))
      warn(
        "handoff.escalatesOn",
        "escalate early, at capability or ambiguity limits, before frustration builds — late emotional escalations recover worse",
      );
    const failureUx = words(v.failureUx);
    const uxLack = FAILURE_UX.filter((k) => !failureUx.includes(k));
    if (uxLack.length)
      warn(
        "failureUx",
        `the failure UX lacks ${uxLack.join(", ")} — name the failed step, keep partial work, tell non-events from executed errors, give a next path`,
      );
    const cost = obj(v.cost);
    if (cost.metered === true && cost.disclosedBeforeRun !== true)
      warn("cost.disclosedBeforeRun", "a metered run must show its cost before it starts");
  }

  const verdict = fails.length ? "fail" : weak.length ? "weak" : "pass";
  return { verdict, fails, weaknesses: weak, actions: table, notVerified: [...NOT_VERIFIED_UX] };
}
