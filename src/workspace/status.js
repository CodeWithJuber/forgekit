// Workspace status rules (FR-003). A session's status is a function of its event list and a
// `now` the caller passes in: no clock and no I/O here, so the board, the SSE stream and the
// tests all compute the same answer from the same log.
//
// Rules, first match wins:
//   1. The run has ended (its last `session.ended` comes after its last `session.started`):
//      - `completed` is `done` only when the LAST `verify` after the last `tool.call` (after
//        the last `session.started` when there is no tool call) says PASS. Anything else is
//        `finished_unverified`, and the reason names the verdict or "no verify". A `verify`
//        that lands after `session.ended` counts: verify runs when a run finishes (FR-019).
//      - `cancelled` and `budget` are `cancelled`; `failed` and `crashed` are `failed`.
//   2. A permission request with no later resolution, or a latest `plan` with
//      `needsApproval: true` and no later `permission.resolved` whose `requestId` is the
//      plan's `hash`, is `needs_you`. Only the current run counts (events after the last end).
//   3. No activity for `stallSeconds` is `stalled`.
//   4. Otherwise `working`.
//
// Edge cases, each pinned by a test:
//   - A PASS followed by a `tool.call` no longer counts: the code changed after it was checked,
//     so a run that then completes is `finished_unverified` ("no verify"). An earlier PASS
//     never rescues a later FAIL either: only the LAST verify in the window decides.
//   - Requests and plans of an earlier run (before the last `session.ended`) are ignored once a
//     session is resumed; and once a run has ended, its unanswered requests are not pending.
//   - A `now` earlier than the last event (clock skew between the writer and the caller) reads
//     as no silence at all: `working`, never `stalled`.
//   - Without `now` the stall rule is skipped.
//
// `status` events are what forgekit says about the run, not the agent doing something: they
// are ignored by the rules and are not activity, so a server that records status changes can
// never keep a silent agent looking alive (or flip it between stalled and working).

/** @typedef {"needs_you"|"working"|"stalled"|"done"|"finished_unverified"|"failed"|"cancelled"} Status */
/** @typedef {{status: Status, reason: string, pending: string[]}} StatusResult */
/**
 * @typedef {{agent: string|null, model: string|null, mode: string|null, branch: string|null,
 *   worktree: string|null, startedAt: string|null, lastEventAt: string|null, turns: number,
 *   toolCalls: number, costUsd: number|null, tokens: {input: number, output: number}}} Summary
 */

/** @type {readonly Status[]} */
export const STATUSES = Object.freeze([
  "needs_you",
  "working",
  "stalled",
  "done",
  "finished_unverified",
  "failed",
  "cancelled",
]);

// Hand-set: five minutes. A test suite or a long model turn can stay quiet for a few minutes
// without anything being wrong; past five the person should look. Callers pass their own
// `stallSeconds` to change it.
export const STALL_SECONDS = 300;

const isEvent = (e) => e !== null && typeof e === "object" && !Array.isArray(e);
const isCount = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;

function lastIndexOf(list, kind) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === kind) return i;
  return -1;
}

/** The latest activity (any event but `status`) as `{ms, at}`, or null. */
function lastActivity(list) {
  let best = null;
  for (const e of list) {
    if (e.kind === "status" || typeof e.at !== "string") continue;
    const ms = Date.parse(e.at);
    if (Number.isFinite(ms) && (!best || ms >= best.ms)) best = { ms, at: e.at };
  }
  return best;
}

/** @returns {StatusResult} */
function endedStatus(list, end, started) {
  const reason = typeof end.reason === "string" ? end.reason : "failed";
  if (reason === "cancelled" || reason === "budget")
    return { status: "cancelled", reason, pending: [] };
  if (reason !== "completed") return { status: "failed", reason, pending: [] };
  const lastCall = lastIndexOf(list, "tool.call");
  let verdict = null;
  for (let i = (lastCall >= 0 ? lastCall : started) + 1; i < list.length; i++)
    if (list[i].kind === "verify") verdict = String(list[i].verdict);
  if (verdict === "PASS") return { status: "done", reason: "verify PASS", pending: [] };
  return {
    status: "finished_unverified",
    reason: verdict ? `verify ${verdict}` : "no verify",
    pending: [],
  };
}

/** Request ids still waiting for the person in this run, plus whether a plan is waiting. */
function waitingFor(list, from) {
  const requests = new Set();
  let plan = null;
  let planAnswered = false;
  for (let i = from; i < list.length; i++) {
    const e = list[i];
    if (e.kind === "permission.request") requests.add(e.requestId);
    else if (e.kind === "plan") {
      plan = e;
      planAnswered = false;
    } else if (e.kind === "permission.resolved") {
      requests.delete(e.requestId);
      if (plan && e.requestId === plan.hash) planAnswered = true;
    }
  }
  const planWaiting = plan?.needsApproval === true && !planAnswered;
  const pending = [...requests].filter((id) => typeof id === "string");
  if (planWaiting && typeof plan.hash === "string") pending.push(plan.hash);
  return { requests: requests.size, planWaiting, pending };
}

/**
 * The FR-003 status of one session.
 * @param {readonly object[]} events the session's events in log order
 * @param {{now?: number, stallSeconds?: number}} [opts] `now` in epoch ms; without it the stall
 *   rule does not apply
 * @returns {StatusResult}
 */
export function statusOf(events, { now, stallSeconds = STALL_SECONDS } = {}) {
  /** @type {any[]} */
  const list = Array.isArray(events) ? events.filter(isEvent) : [];
  const started = lastIndexOf(list, "session.started");
  const ended = lastIndexOf(list, "session.ended");
  if (ended > started) return endedStatus(list, list[ended], started);

  const wait = waitingFor(list, ended + 1);
  if (wait.requests || wait.planWaiting) {
    const parts = [];
    if (wait.planWaiting) parts.push("plan waiting for approval");
    if (wait.requests)
      parts.push(`${wait.requests} permission request${wait.requests === 1 ? "" : "s"} waiting`);
    return { status: "needs_you", reason: parts.join("; "), pending: wait.pending };
  }

  const last = lastActivity(list);
  if (typeof now === "number" && Number.isFinite(now) && last) {
    const quiet = now - last.ms;
    if (quiet >= stallSeconds * 1000)
      return {
        status: "stalled",
        reason: `no event for ${Math.floor(quiet / 1000)}s`,
        pending: [],
      };
  }
  return { status: "working", reason: "running", pending: [] };
}

/**
 * Board-card facts for one session. Fields come from the latest `session.started`, `startedAt`
 * from the first; `turns` counts the person's messages; usage events are increments, so cost
 * and tokens are sums (cost stays null when no usage event reported one).
 * @param {readonly object[]} events
 * @returns {Summary}
 */
export function summarize(events) {
  /** @type {any[]} */
  const list = Array.isArray(events) ? events.filter(isEvent) : [];
  const starts = list.filter((e) => e.kind === "session.started");
  const first = starts[0];
  const latest = starts.at(-1);
  let turns = 0;
  let toolCalls = 0;
  let cost = null;
  let input = 0;
  let output = 0;
  for (const e of list) {
    if (e.kind === "message" && e.role === "user") turns++;
    else if (e.kind === "tool.call") toolCalls++;
    else if (e.kind === "usage") {
      if (isCount(e.costUsd)) cost = (cost ?? 0) + e.costUsd;
      if (isCount(e.inputTokens)) input += e.inputTokens;
      if (isCount(e.outputTokens)) output += e.outputTokens;
    }
  }
  const text = (x) => (typeof x === "string" ? x : null);
  return {
    agent: text(latest?.agent),
    model: text(latest?.model),
    mode: text(latest?.mode),
    branch: text(latest?.branch),
    worktree: text(latest?.worktree),
    startedAt: text(first?.at),
    lastEventAt: lastActivity(list)?.at ?? null,
    turns,
    toolCalls,
    // Micro-dollar rounding keeps 0.1 + 0.2 from showing as 0.30000000000000004 on a card.
    costUsd: cost === null ? null : Math.round(cost * 1e6) / 1e6,
    tokens: { input, output },
  };
}
