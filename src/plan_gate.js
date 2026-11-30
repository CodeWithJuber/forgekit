// The plan review gate (spec FR-005..FR-008, FR-013; intent/2026-11-30-plan-review-gate).
//
// A handshake, not a wait: when the agent asks to leave plan mode (Claude Code's ExitPlanMode
// permission dialog) with a plan that needs approval, the hook denies once with the review card.
// The person replies `approve` in the chat; the prompt hook records that. The agent calls
// ExitPlanMode again with the same plan, and the matching approval allows it once. No hook ever
// waits for a person, so there is nothing to time out or orphan. Codex has no ExitPlanMode: its
// Stop hook only puts the card in front of the person.
//
// Everything above the record store is pure: plain data in, plain data out, no clock, no fs.
// The hook entry (src/cortex_hook_main.js) gives it the payload, the records and the time. The
// record store at the bottom is the one I/O edge: one private JSON file per workspace holding
// hashes, counts and redacted notes — never the plan text and never the card.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  CARD_MAX_LINES,
  CARD_MIN_LINES,
  renderCard,
  reviewPlan,
  SHORT_HASH_CHARS,
} from "./plan_review.js";
import { redactSecrets } from "./secrets.js";
import { privateWorkspaceFile } from "./workspace_preference.js";

/** How the gate behaves (FR-008): `off` never looks, `risky` (the default) denies a plan that
 *  needs approval, `always` denies every plan until approved, `native` records the review but
 *  leaves the decision to Claude Code's own dialog. */
export const PLAN_REVIEW_POLICIES = Object.freeze(["off", "risky", "always", "native"]);
/** The policy when nothing (or nothing valid) is set: fail toward review, never toward off. */
export const DEFAULT_PLAN_POLICY = "risky";
/** Minutes an approval stays usable (FR-007). Hand-set, 2026-11-30. */
export const PLAN_APPROVAL_MINUTES = 30;
/** The longest FORGE_PLAN_APPROVAL_MINUTES may ask for: one day. Hand-set, 2026-11-30. */
export const PLAN_APPROVAL_MAX_MINUTES = 1440;
/** Characters of the person's notes kept on a record, after redaction. Hand-set, 2026-11-30. */
export const PLAN_NOTES_MAX_CHARS = 500;
/** Records kept per workspace; the oldest go first. Hand-set, 2026-11-30. */
export const PLAN_RECORDS_MAX = 500;
/** The largest JSON reply the gate prints for a deny, a block or the approval context. It is
 *  at most the PermissionRequest, Stop and UserPromptSubmit caps in hooks/budget.json
 *  (test/plan_gate.test.js holds that), so the launcher never has to cut a decision. An allow
 *  is larger when the plan is: it must echo the input, and the launcher passes a decision
 *  through whole. Hand-set, 2026-11-30. */
export const PLAN_REPLY_MAX_BYTES = 6000;
/** Who may record a decision: the chat reply, a terminal, the dashboard. */
export const PLAN_DECIDERS = Object.freeze(["prompt", "cli", "dash"]);
/** The folder under the private state home that holds the records. */
export const PLAN_RECORDS_CATEGORY = "plan-reviews";

/** The last line of a deny: what the agent must do with the card. */
export const PLAN_DENY_LINE =
  "Show this card to the person verbatim and stop. Do not call ExitPlanMode again until the person replies.";
/** The last line of a Codex Stop block (Codex continues the turn with this as the prompt). */
export const PLAN_STOP_LINE =
  "Show this plan review card to the person verbatim, then stop and wait for their reply. Do not start on the plan until they approve.";

const MINUTE_MS = 60_000;
const HASH_RE = /^[0-9a-f]{64}$/;
/** The fewest hex characters a short hash may have to name a review. */
const MIN_HASH_PREFIX = 8;
const SESSION_MAX_CHARS = 200;

/** @typedef {"off"|"risky"|"always"|"native"} PlanPolicy */
/** @typedef {{kind: "review", session: string, hash: string, at: string, risky: number,
 *    steps: number, policy: PlanPolicy}} ReviewRecord */
/** @typedef {{kind: "approval", session: string, hash: string, at: string, notes: string,
 *    by: string, used: boolean}} ApprovalRecord */
/** @typedef {{kind: "rejection", session: string, hash: string, at: string, notes: string,
 *    by: string}} RejectionRecord */
/** @typedef {ReviewRecord|ApprovalRecord|RejectionRecord} PlanRecord */
/** @typedef {{kind: "allow", updatedInput: Record<string, any>, consume: ApprovalRecord}
 *    | {kind: "deny", message: string, pending: ReviewRecord}
 *    | {kind: "none", context?: string, pending?: ReviewRecord, consume?: ApprovalRecord}}
 *    GateDecision */
/** @typedef {{kind: "block", reason: string, pending: ReviewRecord}
 *    | {kind: "none", pending?: ReviewRecord, consume?: ApprovalRecord}} StopDecision */

/** @param {unknown} v @returns {Record<string, any>} */
const obj = (v) => (v !== null && typeof v === "object" && !Array.isArray(v) ? v : {});
/** @param {unknown} v */
const str = (v) => (typeof v === "string" ? v : "");
/** @param {string} s */
const jsonBytes = (s) => Buffer.byteLength(JSON.stringify(s));
/** @param {unknown} at */
const atMs = (at) => (typeof at === "string" ? Date.parse(at) : Number.NaN);
/** @param {number} now */
const isoOf = (now) => new Date(now).toISOString();

// ── settings ──────────────────────────────────────────────────────────────────────────────

/** @param {unknown} v @returns {PlanPolicy|null} */
function policyName(v) {
  const s = str(v).trim().toLowerCase();
  return /** @type {any} */ (PLAN_REVIEW_POLICIES).includes(s)
    ? /** @type {PlanPolicy} */ (s)
    : null;
}

/**
 * The gate's policy: FORGE_PLAN_REVIEW, else `planReview` in the forge config, else `risky`.
 * A set but unknown value is `risky` — a typo never turns review off.
 * @param {NodeJS.ProcessEnv|Record<string, any>} [env] @param {Record<string, any>} [config]
 * @returns {PlanPolicy}
 */
export function planPolicy(env, config) {
  const fromEnv = env ? str(env.FORGE_PLAN_REVIEW).trim() : "";
  if (fromEnv) return policyName(fromEnv) ?? DEFAULT_PLAN_POLICY;
  const fromConfig = obj(config).planReview;
  if (fromConfig !== undefined && fromConfig !== null && fromConfig !== "")
    return policyName(fromConfig) ?? DEFAULT_PLAN_POLICY;
  return DEFAULT_PLAN_POLICY;
}

/**
 * Minutes an approval stays usable: FORGE_PLAN_APPROVAL_MINUTES as a whole number, clamped to
 * 1..PLAN_APPROVAL_MAX_MINUTES; anything else is the default.
 * @param {NodeJS.ProcessEnv|Record<string, any>} [env] @returns {number}
 */
export function approvalMinutes(env) {
  const raw = env ? str(env.FORGE_PLAN_APPROVAL_MINUTES).trim() : "";
  if (!/^-?\d+$/.test(raw)) return PLAN_APPROVAL_MINUTES;
  return Math.min(PLAN_APPROVAL_MAX_MINUTES, Math.max(1, Number.parseInt(raw, 10)));
}

/**
 * Is this environment an agent session (Claude Code's own CLAUDECODE, or a forgekit hook,
 * which cortex.sh marks with FORGE_HOOK=1)? A decision recorded from a terminal is refused
 * there: the agent must never approve its own plan.
 * @param {NodeJS.ProcessEnv|Record<string, any>} [env] @returns {boolean}
 */
export function agentSessionDetected(env) {
  if (!env) return false;
  const hook = str(env.FORGE_HOOK).trim();
  return str(env.CLAUDECODE) !== "" || (hook !== "" && hook !== "0");
}

/** @param {unknown} notes */
function cleanNotes(notes) {
  return redactSecrets(str(notes)).trim().slice(0, PLAN_NOTES_MAX_CHARS);
}

/**
 * The person's reply to a card (FR-006): exactly `approve`, or a first line starting with
 * `approve:` (any case) whose rest is the notes. "approved", "approve it" and "I approve" are
 * ordinary chat, so nothing approves by accident.
 * @param {unknown} prompt @returns {{approve: true, notes: string}|null}
 */
export function isApprovalReply(prompt) {
  const text = str(prompt).trim();
  if (/^approve$/i.test(text)) return { approve: true, notes: "" };
  const m = /^approve:/i.exec(text);
  if (!m) return null;
  return { approve: true, notes: cleanNotes(text.slice(m[0].length)) };
}

// ── decisions ─────────────────────────────────────────────────────────────────────────────

/** @param {PlanRecord|any} r @param {string} session @param {string} hash */
const samePlan = (r, session, hash) => r?.session === session && r?.hash === hash;

/**
 * The approval that lets this plan through: the newest decision for this session and hash must
 * be an approval, unused, written no more than `minutes` ago (and not in the future).
 * @param {unknown} records @param {string} session @param {string} hash @param {number} now
 * @param {number} minutes @returns {ApprovalRecord|null}
 */
function freshApproval(records, session, hash, now, minutes) {
  if (!Array.isArray(records)) return null;
  let newest = null;
  for (const r of records) {
    if (!samePlan(r, session, hash) || (r.kind !== "approval" && r.kind !== "rejection")) continue;
    if (!Number.isFinite(atMs(r.at))) continue;
    if (!newest || atMs(r.at) >= atMs(newest.at)) newest = r;
  }
  if (newest?.kind !== "approval" || newest.used === true) return null;
  const age = Number(now) - atMs(newest.at);
  return age >= 0 && age <= minutes * MINUTE_MS ? newest : null;
}

/** @param {string} session @param {ReturnType<typeof reviewPlan>} review
 *  @param {PlanPolicy} policy @param {number} now @returns {ReviewRecord} */
const reviewRecord = (session, review, policy, now) => ({
  kind: "review",
  session,
  hash: review.hash,
  at: isoOf(now),
  risky: review.risky.length,
  steps: review.steps.length,
  policy,
});

/**
 * The card plus one closing line, at the longest card that keeps the JSON string within
 * `maxBytes`. Past the shortest card the text is cut, and the closing line always survives.
 * @param {ReturnType<typeof reviewPlan>} review @param {string} tail @param {number} maxBytes
 */
function fittedCard(review, tail, maxBytes) {
  for (let lines = CARD_MAX_LINES; lines >= CARD_MIN_LINES; lines--) {
    const text = `${renderCard(review, { maxLines: lines })}\n\n${tail}`;
    if (jsonBytes(text) <= maxBytes) return text;
  }
  const end = `\n…(the card was cut to fit the hook budget)\n\n${tail}`;
  let card = renderCard(review, { maxLines: CARD_MIN_LINES });
  while (card && jsonBytes(card + end) > maxBytes)
    card = card.slice(0, Math.max(0, card.length - 200));
  return card + end;
}

/** Room for the message inside a reply envelope (the envelope's own bytes, generously). */
const MESSAGE_MAX_BYTES = PLAN_REPLY_MAX_BYTES - 200;

/**
 * What to answer Claude Code's ExitPlanMode permission dialog (FR-005, FR-008).
 * @param {{event?: any, policy?: string, records?: unknown, now?: number, plan?: string,
 *   minutes?: number}} o — `plan` is the plan text when the caller read it from
 *   `tool_input.planFilePath`; by default it is `tool_input.plan`.
 * @returns {GateDecision & {review?: ReturnType<typeof reviewPlan>}}
 */
export function planGateDecision({ event, policy, records, now, plan, minutes } = {}) {
  const ev = obj(event);
  if (ev.tool_name !== "ExitPlanMode") return { kind: "none" };
  const pol = policyName(policy) ?? DEFAULT_PLAN_POLICY;
  if (pol === "off") return { kind: "none" };
  const session = str(ev.session_id);
  const input = obj(ev.tool_input);
  const text = typeof plan === "string" ? plan : str(input.plan);
  const clock = Number(now);
  // No session to match a reply to, no plan to review, or no clock to date a record by:
  // Claude Code's own dialog decides.
  if (!session || !text.trim() || !Number.isFinite(clock)) return { kind: "none" };
  const review = reviewPlan(text);
  if (pol === "native") {
    const card = fittedCard(review, "", MESSAGE_MAX_BYTES).trimEnd();
    return { kind: "none", context: card, pending: reviewRecord(session, review, pol, clock) };
  }
  const consume = freshApproval(
    records,
    session,
    review.hash,
    clock,
    Number.isFinite(minutes) ? Number(minutes) : PLAN_APPROVAL_MINUTES,
  );
  if (consume) return { kind: "allow", updatedInput: input, consume, review };
  if (pol === "always" || review.needsApproval)
    return {
      kind: "deny",
      message: fittedCard(review, PLAN_DENY_LINE, MESSAGE_MAX_BYTES),
      pending: reviewRecord(session, review, pol, clock),
      review,
    };
  return { kind: "none", review };
}

/**
 * The last `<proposed_plan>` block of an assistant message — Codex's plan-mode output — with
 * both tags on lines of their own, so prose that merely names the tag is not a plan.
 * @param {unknown} message @returns {string}
 */
export function lastProposedPlan(message) {
  const text = str(message).replace(/\r\n?/g, "\n");
  let last = "";
  for (const m of text.matchAll(
    /^[ \t]*<proposed_plan>[ \t]*$([\s\S]*?)^[ \t]*<\/proposed_plan>[ \t]*$/gm,
  ))
    last = m[1];
  return last.trim();
}

/**
 * Codex's Stop (FR-013): a turn that ends with a proposed plan needing approval is continued
 * once with the card as the prompt, so the person sees it. `stop_hook_active` means this turn
 * was already continued: never again, so it can never loop.
 * @param {{event?: any, policy?: string, records?: unknown, now?: number, minutes?: number}} o
 * @returns {StopDecision}
 */
export function codexStopDecision({ event, policy, records, now, minutes } = {}) {
  const ev = obj(event);
  if (ev.stop_hook_active === true) return { kind: "none" };
  const pol = policyName(policy) ?? DEFAULT_PLAN_POLICY;
  if (pol === "off") return { kind: "none" };
  const text = lastProposedPlan(ev.last_assistant_message);
  const session = str(ev.session_id);
  const clock = Number(now);
  if (!text || !session || !Number.isFinite(clock)) return { kind: "none" };
  const review = reviewPlan(text);
  const pending = reviewRecord(session, review, pol, clock);
  if (pol === "native") return { kind: "none", pending };
  const approved = freshApproval(
    records,
    session,
    review.hash,
    clock,
    Number.isFinite(minutes) ? Number(minutes) : PLAN_APPROVAL_MINUTES,
  );
  if (approved) return { kind: "none", consume: approved };
  if (pol === "always" || review.needsApproval)
    return {
      kind: "block",
      reason: fittedCard(review, PLAN_STOP_LINE, MESSAGE_MAX_BYTES),
      pending,
    };
  return { kind: "none" };
}

/**
 * The context the prompt hook adds when the person approves (FR-006).
 * @param {{hash?: string, notes?: string}} approval @returns {string}
 */
export function approvalContext({ hash, notes } = {}) {
  const short = str(hash).slice(0, SHORT_HASH_CHARS);
  const said = cleanNotes(notes);
  return [
    `Plan review: the person approved the plan \`${short}\` by replying in the chat. Call ExitPlanMode again with the plan unchanged; a changed plan gets a new hash and a new review. Where there is no ExitPlanMode (Codex), go ahead with the plan as proposed.`,
    said ? `The person's notes: ${said}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The hook's stdout for a gate decision: Claude Code's PermissionRequest decision control, or
 * "" for no decision (Claude Code then shows its own dialog).
 * @param {{kind?: string, updatedInput?: any, message?: string}} d @returns {string}
 */
export function permissionReply(d) {
  const decision =
    d?.kind === "allow"
      ? { behavior: "allow", updatedInput: obj(d.updatedInput) }
      : d?.kind === "deny"
        ? { behavior: "deny", message: str(d.message) }
        : null;
  return decision
    ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } })
    : "";
}

/** The hook's stdout for a Codex Stop decision, or "" for none. @param {{kind?: string, reason?: string}} d */
export function stopReply(d) {
  return d?.kind === "block" ? JSON.stringify({ decision: "block", reason: str(d.reason) }) : "";
}

// ── the record store: the one I/O edge ─────────────────────────────────────────────────────

/** The private file that holds this workspace's records (0600 in a 0700 folder). */
export function planRecordsFile(root) {
  return privateWorkspaceFile(root, PLAN_RECORDS_CATEGORY);
}

/**
 * A record as it may be stored, or null: only hashes, counts, a time and redacted notes. Plan
 * text, cards and any other field are dropped.
 * @param {unknown} rec @returns {PlanRecord|null}
 */
function cleanRecord(rec) {
  const r = obj(rec);
  const session = str(r.session).slice(0, SESSION_MAX_CHARS);
  if (!session || !HASH_RE.test(str(r.hash)) || !Number.isFinite(atMs(r.at))) return null;
  const base = { session, hash: r.hash, at: r.at };
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  if (r.kind === "review") {
    const policy = policyName(r.policy);
    if (count(r.risky) === null || count(r.steps) === null || !policy) return null;
    return { kind: "review", ...base, risky: r.risky, steps: r.steps, policy };
  }
  if (r.kind !== "approval" && r.kind !== "rejection") return null;
  if (!PLAN_DECIDERS.includes(r.by)) return null;
  const decided = { ...base, notes: cleanNotes(r.notes), by: r.by };
  return r.kind === "approval"
    ? { kind: "approval", ...decided, used: r.used === true }
    : { kind: "rejection", ...decided };
}

/**
 * Every stored record, oldest first. A missing, unreadable or corrupt file — or a workspace
 * that cannot hold private state — reads as [], never a throw.
 * @param {string} root @returns {PlanRecord[]}
 */
export function readPlanRecords(root) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(planRecordsFile(root), "utf8"));
  } catch {
    return [];
  }
  const list = Array.isArray(doc?.records) ? doc.records : [];
  return /** @type {PlanRecord[]} */ (list.map(cleanRecord).filter(Boolean));
}

/** Write the whole list (the newest PLAN_RECORDS_MAX): temp file, then rename. */
function writeRecords(root, records) {
  const file = planRecordsFile(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, records: records.slice(-PLAN_RECORDS_MAX) }), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Add one record. Throws on a record that does not hold together (and on a failed write), so a
 * caller never believes something was stored that was not.
 * @param {string} root @param {unknown} record @returns {PlanRecord} what was stored
 */
export function appendPlanRecord(root, record) {
  const clean = cleanRecord(record);
  if (!clean) throw new Error("not a plan review record");
  writeRecords(root, [...readPlanRecords(root), clean]);
  return clean;
}

/**
 * Mark an approval used. True when this call used it; false when it was not there or already
 * used, so the caller never allows on an approval it could not spend.
 * @param {string} root @param {ApprovalRecord|any} approval @returns {boolean}
 */
export function consumeApproval(root, approval) {
  const records = readPlanRecords(root);
  const i = records.findIndex(
    (r) =>
      r.kind === "approval" &&
      !r.used &&
      samePlan(r, approval?.session, approval?.hash) &&
      r.at === approval?.at,
  );
  if (i < 0) return false;
  records[i] = { .../** @type {ApprovalRecord} */ (records[i]), used: true };
  writeRecords(root, records);
  return true;
}

/**
 * Reviews still waiting for the person, newest first: one per session and plan, and only when
 * no approval or rejection of that plan came after it. `ageMs` is how long it has waited.
 * @param {unknown} records @param {number} now
 * @returns {(ReviewRecord & {ageMs: number|null})[]}
 */
export function pendingReviews(records, now) {
  if (!Array.isArray(records)) return [];
  const key = (r) => `${r.session}\u0000${r.hash}`;
  /** @type {Map<string, number>} */
  const decided = new Map();
  for (const r of records)
    if ((r?.kind === "approval" || r?.kind === "rejection") && Number.isFinite(atMs(r.at)))
      decided.set(key(r), Math.max(decided.get(key(r)) ?? -Infinity, atMs(r.at)));
  const reviews = records
    .filter((r) => r?.kind === "review" && Number.isFinite(atMs(r.at)))
    .sort((a, b) => atMs(b.at) - atMs(a.at));
  const seen = new Set();
  const out = [];
  for (const r of reviews) {
    if (seen.has(key(r))) continue;
    seen.add(key(r));
    if ((decided.get(key(r)) ?? -Infinity) >= atMs(r.at)) continue;
    const age = Number(now) - atMs(r.at);
    out.push({ ...r, ageMs: Number.isFinite(age) ? age : null });
  }
  return out;
}

/**
 * Record the person's decision on a pending review (the chat reply, `harness plan
 * approve|reject`, the dashboard). `hash` may be the full hash or the card's short one;
 * `session`, when given, narrows the match. Throws when no single pending review matches.
 * @param {string} root
 * @param {{session?: string, hash?: string, decision?: string, notes?: string, by?: string,
 *   now?: number}} o
 * @returns {ApprovalRecord|RejectionRecord} the stored record
 */
export function recordDecision(root, { session, hash, decision, notes, by, now } = {}) {
  if (decision !== "approve" && decision !== "reject")
    throw new Error("a plan decision is approve or reject");
  const want = str(hash).trim().toLowerCase();
  // The edge of the store: with no time given, the decision is made now.
  const clock = Number.isFinite(now) ? Number(now) : Date.now();
  const open = pendingReviews(readPlanRecords(root), clock).filter(
    (r) =>
      want.length >= MIN_HASH_PREFIX &&
      r.hash.startsWith(want) &&
      (session === undefined || r.session === session),
  );
  if (open.length !== 1)
    throw new Error(
      open.length
        ? `${open.length} pending plan reviews match ${want}; give more of the hash`
        : `no pending plan review matches ${want || "(no hash)"}`,
    );
  const base = { session: open[0].session, hash: open[0].hash, at: isoOf(clock), notes, by };
  return /** @type {ApprovalRecord|RejectionRecord} */ (
    appendPlanRecord(
      root,
      decision === "approve"
        ? { kind: "approval", ...base, used: false }
        : { kind: "rejection", ...base },
    )
  );
}
