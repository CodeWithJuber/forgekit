// Dashboard side of the plan review gate: list pending plan reviews and record the person's
// decision. Only hashes, counts and ages are served; no plan text or card is stored.
import {
  approvalMinutes,
  PLAN_GATE_LIMITS,
  pendingReviews,
  readPlanRecords,
  recordDecision,
} from "./plan_gate.js";
import { SHORT_HASH_CHARS } from "./plan_review.js";

const RECENT_MAX = 10;
const FIELDS = ["hash", "decision", "notes"];

/** What GET /api/plans returns.
 * @param {string} root @param {number} [now] */
export function plansData(root, now = Date.now()) {
  const records = readPlanRecords(root);
  const pending = pendingReviews(records, now, approvalMinutes(process.env)).map((r) => ({
    hash: r.hash,
    short: r.hash.slice(0, SHORT_HASH_CHARS),
    ageMs: r.ageMs,
    risky: r.risky,
    steps: r.steps,
    session: r.session.slice(0, 8),
    policy: r.policy,
  }));
  const recent = records
    .filter((r) => r.kind === "approval" || r.kind === "rejection")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, RECENT_MAX)
    .map((r) => ({
      short: r.hash.slice(0, SHORT_HASH_CHARS),
      decision: r.kind === "approval" ? "approve" : "reject",
      by: r.by,
      ageMs: Math.max(0, now - Date.parse(r.at)),
    }));
  return { pending, recent, limits: [...PLAN_GATE_LIMITS] };
}

/** POST /api/plans/decision: validate the body, then let the store decide. A hash that matches
 * no plan or several plans is a 409 with the store's message, never a guess.
 * @param {string} root @param {unknown} body
 * @returns {{code: number, body: Record<string, unknown>}} */
export function planDecision(root, body) {
  const b = /** @type {Record<string, unknown>} */ (body);
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(b).some((k) => !FIELDS.includes(k)) ||
    typeof b.hash !== "string" ||
    (b.decision !== "approve" && b.decision !== "reject") ||
    (b.notes !== undefined && typeof b.notes !== "string")
  )
    return {
      code: 400,
      body: { error: "Expected a plan hash, a decision (approve or reject) and optional notes." },
    };
  try {
    const rec = recordDecision(root, {
      hash: b.hash,
      decision: /** @type {string} */ (b.decision),
      notes: /** @type {string|undefined} */ (b.notes),
      by: "dash",
      minutes: approvalMinutes(process.env),
    });
    return {
      code: 200,
      body: { ok: true, decision: b.decision, short: rec.hash.slice(0, SHORT_HASH_CHARS) },
    };
  } catch (err) {
    const msg = String(/** @type {Error} */ (err)?.message ?? err);
    return {
      code: /locked/.test(msg) ? 503 : 409,
      body: { error: msg },
    };
  }
}
