// The workspace permission broker (FR-007): one place where an agent's "may I?" becomes a
// decision. A driver (or Claude Code's PermissionRequest hook, through `brokerRoute`) calls
// `request`; the broker answers it from policy when it can, else shows it to the person as a
// `permission.request` draft and waits for `answer`, the session closing, or the timeout.
//
// Order of a request:
//   1. Deny first: permission_hook.js `protectedCall` (forgekit's protect-paths guard through
//      src/guard_api.js, on the call and on the paths it really names, plus `.git` and the
//      injected `protect` patterns), then the injected `deny` policy. A deny here is final and is
//      never shown to the person (only a `permission.resolved` by "policy" is recorded, under a
//      fresh id, so the log keeps the audit trail). Calls that never prompt (Read, Grep, an
//      accept-edits edit, a repository allow rule) are denied by the same check in the
//      PreToolUse hook, which notes them here (`notePolicyDeny`).
//   2. "Allow for this session" memory: the exact (tool, argsHash) pair the person allowed.
//   3. At most MAX_PENDING requests wait per session; past it, deny by policy.
//   4. Otherwise ask: `argsHash` is canonicalArgsHash(tool, input) of the input AS RECEIVED. The
//      store redacts the stored input afterwards, so the stored copy may not re-hash; the
//      broker keeps the received input in memory for the life of the request, and an answer is
//      bound to `requestId` + `argsHash`. An allow can only approve exactly what was shown.
//      When the caller stops waiting (the hook's HTTP request closes), the request resolves as
//      a deny by "timeout" and is never remembered for the session.
//
// Tool call ids: Claude Code's PermissionRequest payload has no tool_use_id ("like PreToolUse
// hooks, but without tool_use_id"), so `toolCallId` is set only when the caller has one. Without
// it, the session manager links a request to the latest `tool.call` with the same tool and
// argsHash.
//
// ExitPlanMode is a plan: the broker reviews `input.plan`, emits a `plan` draft carrying the
// plan hash and needsApproval, and asks with `requestId` = that hash, so one
// `permission.resolved` answers both (src/workspace/status.js relies on this).
//
// Pure decision rules; the clock (`now`), the event sink (`onEvent`) and the deny policy are
// injected. Timers are the only side effect.

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { isAbsolute } from "node:path";
import { Worker } from "node:worker_threads";
import { BRAND } from "../brand.js";
import { HARD_CATEGORIES, minimumOversight, OVERSIGHT_ORDER } from "../method_ux.js";
import {
  canonicalArgsHash,
  DECISIONS,
  ID_MAX,
  LINE_MAX,
  makeEvent,
  NAME_MAX,
  PATH_MAX,
  SESSION_ID_RE,
  validateEvent,
} from "./events.js";
import {
  CHECK_INPUT_MAX_BYTES,
  protectedCall,
  protectedPathRule,
  uncheckableInput,
} from "./permission_hook.js";

// ── How long a request waits ──────────────────────────────────────────────────────────────

/** Seconds a request waits for the person (FORGE_WS_APPROVAL_SECONDS). Hand-set, 2026-11-30:
 *  two minutes is long enough to read a diff and short enough that a forgotten tab does not
 *  hold an agent for long. */
export const APPROVAL_SECONDS_DEFAULT = 120;
/** The shortest wait the variable may ask for: less cannot be read. Hand-set, 2026-11-30. */
export const APPROVAL_SECONDS_MIN = 5;
/** The longest wait: 30 minutes (spec FR-007). Hand-set, 2026-11-30. */
export const APPROVAL_SECONDS_MAX = 1800;

/**
 * The approval wait in seconds from FORGE_WS_APPROVAL_SECONDS: a whole number, clamped to
 * APPROVAL_SECONDS_MIN..APPROVAL_SECONDS_MAX; anything else is the default.
 * @param {Record<string, string|undefined>} [env]
 * @returns {number}
 */
export function approvalSeconds(env = process.env) {
  const raw = String(env?.FORGE_WS_APPROVAL_SECONDS ?? "").trim();
  if (!/^\d+$/.test(raw)) return APPROVAL_SECONDS_DEFAULT;
  return Math.min(APPROVAL_SECONDS_MAX, Math.max(APPROVAL_SECONDS_MIN, Number(raw)));
}

// ── Risk: the harness classes and the autonomy matrix ─────────────────────────────────────

/** The harness risk classes, in harness_policy.js's order. Copied, not imported, because
 *  harness_policy.js pulls in file I/O; test/workspace_broker.test.js pins the lists equal. */
export const RISK_CLASSES = Object.freeze([
  "read",
  "write-local",
  "write-external",
  "execute",
  "spend",
  "communicate",
  "delete",
]);

/** Classes whose calls are approved one at a time, never "for this session" (spec, Areas of
 *  concern: payments, deletes, external sends and publishing stay per-call). */
export const NEVER_SESSION_RISKS = Object.freeze([
  "spend",
  "delete",
  "communicate",
  "write-external",
]);

/** The matrix cell (consequence, reversibility) and hard category of each class. Hand-set,
 *  2026-11-30, the same cells as the wave-11 plan review's RISK_BASE_CELLS so a plan step and a
 *  tool call of one class get one minimum. */
const CELLS = Object.freeze({
  read: ["low", "easy", null],
  "write-local": ["low", "costly", null],
  "write-external": ["moderate", "costly", null],
  execute: ["moderate", "costly", null],
  spend: ["high", "costly", "payment"],
  communicate: ["moderate", "irreversible", "external-send"],
  delete: ["moderate", "costly", null],
});

/** Claude Code's built-in tools by class. Hand-set, 2026-11-30, from the tools reference. A
 *  tool not listed (an MCP tool, a new built-in) has no class: it is never guessed safe. */
const TOOL_RISKS = Object.freeze({
  Read: "read",
  Glob: "read",
  Grep: "read",
  LS: "read",
  NotebookRead: "read",
  WebSearch: "read",
  WebFetch: "read",
  Edit: "write-local",
  MultiEdit: "write-local",
  Write: "write-local",
  NotebookEdit: "write-local",
  TodoWrite: "write-local",
  Bash: "execute",
  Task: "execute",
  Agent: "execute",
});

/** What a shell command does beyond running locally, strictest first. Hand-set, 2026-11-30.
 *  Static and conservative: a false alarm costs one more click, a miss a session-wide allow.
 *  @type {ReadonlyArray<readonly [string, RegExp]>} */
const SHELL_SIGNALS = Object.freeze([
  ["communicate", /\b(?:sendmail|mailx|mutt)\b|\bmail\s+-s\b|\bgh\s+(?:issue|pr)\s+comment\b/i],
  [
    "delete",
    /(?:^|[\s;&|(`/\\])(?:rm|rmdir|shred|unlink)(?:\.exe)?(?=\s|$)|\bgit\s+(?:clean\b|reset\s+--hard\b|branch\s+-D\b)|\s-delete\b|\bdrop\s+(?:table|database|schema)\b/i,
  ],
  [
    "write-external",
    /\bgit\s+push\b|\b(?:npm|pnpm|yarn)\s+publish\b|\bgh\s+(?:pr|release|repo|gist)\s+create\b|\bdocker\s+push\b|\b(?:scp|rsync|sftp|ssh)\b|\bcurl\b[^;&|\n]*(?:\s-X\s*(?:POST|PUT|PATCH|DELETE)\b|\s(?:-d|--data\S*|-F|--form|-T|--upload-file)\s)|\b(?:wrangler|vercel|netlify|fly)\s+deploy\b|\bterraform\s+apply\b|\bkubectl\s+(?:apply|delete)\b/i,
  ],
]);
/** Shell commands that put something in front of everyone: the "publish" hard category. */
const PUBLISH_RE =
  /\b(?:npm|pnpm|yarn)\s+publish\b|\bgh\s+release\s+create\b|\bdocker\s+push\b|\b(?:wrangler|vercel|netlify|fly)\s+deploy\b/i;

/**
 * May a call of this class and category be allowed for the whole session? Never for an
 * unknown class, a NEVER_SESSION_RISKS class or a HARD_CATEGORIES category.
 * @param {string|null} risk
 * @param {string|null} category
 */
export function sessionAllowed(risk, category) {
  if (!risk || !RISK_CLASSES.includes(risk) || NEVER_SESSION_RISKS.includes(risk)) return false;
  return !(category && HARD_CATEGORIES.includes(category));
}

/** The matrix minimum of a class, raised to approve-before-commit for a hard category. */
function cellMinimum(risk, category) {
  const [consequence, reversibility] = CELLS[risk];
  const base = minimumOversight(consequence, reversibility);
  if (!category || !HARD_CATEGORIES.includes(category)) return base;
  const floor = "approve-before-commit";
  return OVERSIGHT_ORDER.indexOf(base) >= OVERSIGHT_ORDER.indexOf(floor) ? base : floor;
}

/**
 * The risk class, matrix minimum and session rule of one tool call. A shell command is read
 * for deletes, external writes and sends; an unknown tool gets nulls and is not sessionable.
 * @param {string} tool
 * @param {unknown} input
 * @returns {{risk: string|null, minimum: string|null, category: string|null, sessionable: boolean}}
 */
export function classifyCall(tool, input) {
  let risk = Object.hasOwn(TOOL_RISKS, tool) ? TOOL_RISKS[tool] : null;
  if (!risk) return { risk: null, minimum: null, category: null, sessionable: false };
  let category = CELLS[risk][2];
  const command = /** @type {any} */ (input)?.command;
  if (tool === "Bash" && typeof command === "string") {
    const hit = SHELL_SIGNALS.find(([, re]) => re.test(command));
    if (hit) {
      risk = hit[0];
      category = CELLS[risk][2];
    }
    if (PUBLISH_RE.test(command)) category = "publish";
  }
  return {
    risk,
    minimum: cellMinimum(risk, category),
    category,
    sessionable: sessionAllowed(risk, category),
  };
}

// ── Deny first ────────────────────────────────────────────────────────────────────────────
// The check is in permission_hook.js, which the PreToolUse hook runs before every tool call;
// re-exported here as part of the broker's API.
export { CHECK_INPUT_MAX_BYTES, protectedCall, protectedPathRule, uncheckableInput };

// ── Plans ─────────────────────────────────────────────────────────────────────────────────

const HEX64_RE = /^[0-9a-f]{64}$/;
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
/** The plan hash, as the wave-11 plan review computes it: trailing whitespace on each line and
 *  at the end never changes it, so CRLF and LF agree. */
const planHash = (text) =>
  sha256(
    text
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")
      .trimEnd(),
  );

/** Without the wave-11 reviewer the plan is not read, so it is never called safe. */
function unreadReview(markdown) {
  const text = typeof markdown === "string" ? markdown : "";
  const steps = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, i) => ({ n: i + 1, text: line, risk: null, minimum: null }));
  return { hash: planHash(text), needsApproval: true, steps };
}

/** src/plan_review.js's reviewPlan when this install has it (wave 11), else null: a missing or
 *  broken reviewer leaves the plan unread, which needs approval. */
async function loadReviewPlan() {
  const spec = "../plan_review.js"; // a variable: the module is optional until wave 11 lands
  try {
    const mod = await import(spec);
    return typeof mod.reviewPlan === "function" ? mod.reviewPlan : null;
  } catch {
    return null;
  }
}

/** A review in the shape the broker needs; anything malformed is treated as unread. */
function planReview(reviewPlan, markdown) {
  const fallback = unreadReview(markdown);
  let review;
  try {
    review = reviewPlan ? reviewPlan(markdown) : fallback;
  } catch (err) {
    review = { ...fallback, error: String(/** @type {any} */ (err)?.message ?? err) };
  }
  const steps = Array.isArray(review?.steps) ? review.steps : fallback.steps;
  return {
    hash:
      typeof review?.hash === "string" && HEX64_RE.test(review.hash) ? review.hash : fallback.hash,
    needsApproval: typeof review?.needsApproval === "boolean" ? review.needsApproval : true,
    steps,
  };
}

/** The strictest step's class and minimum, or nulls when no step was classified. */
function strictestStep(steps) {
  let best = null;
  for (const s of steps) {
    const rank = OVERSIGHT_ORDER.indexOf(s?.minimum);
    if (rank >= 0 && (!best || rank > best.rank)) best = { rank, step: s };
  }
  if (!best) return { risk: null, minimum: null };
  const risk = RISK_CLASSES.includes(best.step.risk) ? best.step.risk : null;
  return { risk, minimum: best.step.minimum };
}

// ── The broker ────────────────────────────────────────────────────────────────────────────

/** Answered request ids kept per session to tell "already answered" from "unknown". Hand-set,
 *  2026-11-30: far more than one session asks; past it the oldest go (still refused). */
const ANSWERED_KEEP = 2000;

/**
 * @typedef {{decision: "allow_once"|"allow_session"|"deny", reason: string,
 *   by: "person"|"policy"|"timeout"}} Decision
 * @typedef {{requestId: string, tool: string, argsHash: string, risk: string|null,
 *   minimum: string|null, sessionable: boolean, expiresAt: string, toolCallId?: string}}
 *   PendingView what `pending()` lists; the input lives in the permission.request event
 * @typedef {{tool: string, input: Record<string, unknown>, toolCallId?: string, cwd?: string}}
 *   CallRequest
 * @typedef {{decision: string, argsHash?: string, reason?: string}} Answer
 */

const decided = (decision, reason, by) => /** @type {Decision} */ ({ decision, reason, by });
const isPlain = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const shortText = (s) => (typeof s === "string" && s.trim() ? s.trim().slice(0, LINE_MAX) : "");

/** Requests that may wait for the person at once in one session. Hand-set, 2026-11-30: Claude
 *  Code asks one call at a time and parallel tool calls are a handful; an agent with more
 *  waiting is looping, and a person cannot review that many anyway. */
export const MAX_PENDING = 16;
const STOPPED_WAITING = "the agent stopped waiting for an answer";
const SESSION_CLOSED = "session closed";

// ── Deny first, off the event loop ────────────────────────────────────────────────────────
// The broker runs on the dashboard's event loop, and a deny-first check must never stall the
// dashboard. So the check runs off the event loop, in a worker thread with a time budget, after
// a size cap (permission_hook.js uncheckableInput) that bounds the work any single call can
// cause. A check that overruns, fails or cannot start denies the call. When all MAX_PENDING
// workers are busy, checks wait in a bounded FIFO queue (CHECK_QUEUE_MAX, at most
// CHECK_QUEUE_WAIT_MS); only a full queue or an expired wait denies.

/** How long one deny-first check may run before the call is denied. Hand-set, 2026-11-30:
 *  checks normally finish in milliseconds; two seconds is far above that and short enough that
 *  a person is not kept waiting. */
export const CHECK_BUDGET_MS = 2000;
/** How long a new check worker may take to start (load the guard) before the call is denied.
 *  Hand-set, 2026-11-30: it starts in about 0.1 s; a loaded CI machine gets ample room. */
const CHECK_WORKER_START_MS = 15000;
/** Idle check workers kept warm. Hand-set: one; more start on demand, up to MAX_PENDING. */
const CHECK_WORKERS_IDLE = 1;

/** The module whose protectedCall the check workers run: the real deny-first check. */
const HOOK_MODULE_URL = new URL("./permission_hook.js", import.meta.url).href;
// Each job names its check module (HOOK_MODULE_URL unless a test passed checkModuleUrl); the
// worker imports each module once and accepts only file: and data: URLs. The real module is
// loaded before the worker reports ready, so its import never counts against a budget.
const CHECK_WORKER_URL = new URL(
  `data:text/javascript,${encodeURIComponent(`import { parentPort } from "node:worker_threads";
const modules = new Map();
const load = (url) => {
  if (!/^(?:file|data):/.test(String(url))) throw new Error("check module must be a file: or data: URL");
  if (!modules.has(url)) modules.set(url, import(url));
  return modules.get(url);
};
await load(${JSON.stringify(HOOK_MODULE_URL)});
parentPort.on("message", async (job) => {
  let reply;
  try {
    const { protectedCall } = await load(job.moduleUrl);
    reply = { reason: protectedCall(job.tool, job.input, { cwd: job.cwd, extra: job.extra }) };
  } catch (err) {
    reply = { error: String((err && err.message) || err) };
  }
  parentPort.postMessage(reply);
});
parentPort.postMessage({ ready: true });
`)}`,
);

/**
 * The check module URL a broker was given, as a string: a file: or data: URL only.
 * @param {unknown} raw
 * @returns {string}
 */
function checkModule(raw) {
  if (raw === undefined || raw === null) return HOOK_MODULE_URL;
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error("createBroker: checkModuleUrl must be a file: or data: URL");
  }
  if (url.protocol !== "file:" && url.protocol !== "data:")
    throw new Error("createBroker: checkModuleUrl must be a file: or data: URL");
  return url.href;
}

/** Checks that may wait for a free worker, first in first out. Hand-set, 2026-12-01: four
 *  sessions with a burst of parallel tool calls each stay far below it; past it the call is
 *  denied rather than queued without bound. */
export const CHECK_QUEUE_MAX = 64;
/** How long a check may wait in the queue for a worker before the call is denied. Hand-set,
 *  2026-12-01: a full set of workers drains in a few budgets; the check's own budget starts
 *  only when its worker starts. */
export const CHECK_QUEUE_WAIT_MS = 10_000;

/** Check workers shared by every broker in this process: at most MAX_PENDING checks run at
 *  once and up to CHECK_QUEUE_MAX wait their turn; idle workers are unref'd, so they never hold
 *  the process open. */
const checkPool = {
  idle: /** @type {any[]} */ ([]),
  running: 0,
  /** @type {{admit: (ok: boolean) => void, timer: ReturnType<typeof setTimeout>}[]} */
  queue: [],
};

function startCheckWorker() {
  const worker = new Worker(CHECK_WORKER_URL);
  worker.unref();
  const entry = { worker, ready: /** @type {Promise<boolean>} */ (Promise.resolve(false)) };
  const forget = () => {
    const at = checkPool.idle.indexOf(entry);
    if (at >= 0) checkPool.idle.splice(at, 1);
  };
  worker.on("error", forget); // a worker that failed is never reused
  worker.on("exit", forget);
  entry.ready = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), CHECK_WORKER_START_MS);
    worker.once("message", (m) => {
      clearTimeout(timer);
      resolve(m?.ready === true);
    });
    worker.once("exit", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  return entry;
}

/** A worker slot: at once when one is free, else after waiting in the queue up to `waitMs`
 *  (a reason string when the queue is full or the wait runs out). A slot is handed straight to
 *  the next waiter when its check ends, so `running` never exceeds MAX_PENDING. */
function takeSlot(waitMs) {
  if (checkPool.running < MAX_PENDING) {
    checkPool.running++;
    return Promise.resolve(/** @type {true|string} */ (true));
  }
  if (checkPool.queue.length >= CHECK_QUEUE_MAX)
    return Promise.resolve(`the check queue is full (${CHECK_QUEUE_MAX} waiting)`);
  return new Promise((resolve) => {
    const waiter = {
      admit: (ok) => resolve(ok ? true : `no check worker was free within ${waitMs} ms`),
      timer: setTimeout(() => {
        const at = checkPool.queue.indexOf(waiter);
        if (at >= 0) checkPool.queue.splice(at, 1);
        waiter.admit(false);
      }, waitMs),
    };
    checkPool.queue.push(waiter);
  });
}

/** Give the slot to the next waiter, or free it (and trim idle workers once the burst ends). */
function releaseSlot() {
  const next = checkPool.queue.shift();
  if (next) {
    clearTimeout(next.timer);
    next.admit(true);
    return;
  }
  checkPool.running--;
  while (checkPool.idle.length > CHECK_WORKERS_IDLE) checkPool.idle.pop().worker.terminate();
}

/**
 * Run protectedCall in a worker within CHECK_BUDGET_MS, after waiting for a free worker in
 * the queue when all MAX_PENDING are busy. The budget starts when the check is handed to its
 * worker, not while it waits.
 * @param {{tool: string, input: object, cwd: string|null, extra: string[], moduleUrl: string}} job
 * @param {number} [queueWaitMs] how long it may wait for a worker (CHECK_QUEUE_WAIT_MS)
 * @returns {Promise<{reason?: string|null, error?: string}>}
 */
async function runCheck(job, queueWaitMs = CHECK_QUEUE_WAIT_MS) {
  const slot = await takeSlot(queueWaitMs);
  if (slot !== true) return { error: slot };
  try {
    const entry = checkPool.idle.pop() ?? startCheckWorker();
    if (!(await entry.ready)) {
      entry.worker.terminate();
      return { error: "the check worker did not start" };
    }
    return await new Promise((resolve) => {
      const { worker } = entry;
      /** @type {ReturnType<typeof setTimeout>|undefined} */
      let timer;
      const done = (reply, reuse) => {
        clearTimeout(timer);
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onExit);
        // During a burst a healthy worker goes to the next queued check; releaseSlot trims the
        // spares once the queue is empty.
        if (reuse) checkPool.idle.push(entry);
        else worker.terminate();
        resolve(reply);
      };
      const onMessage = (m) =>
        done(
          m && typeof m === "object" ? m : { error: "the check worker answered nonsense" },
          true,
        );
      const onError = (err) => done({ error: `the check worker failed (${err?.message})` }, false);
      const onExit = () => done({ error: "the check worker exited" }, false);
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);
      timer = setTimeout(
        () => done({ error: `the check took longer than ${CHECK_BUDGET_MS} ms` }, false),
        CHECK_BUDGET_MS,
      );
      worker.postMessage(job);
    });
  } finally {
    releaseSlot();
  }
}

/**
 * A permission broker.
 * @param {{timeoutMs?: number, env?: Record<string, string|undefined>, now?: () => number,
 *   onEvent?: (draft: object) => unknown, protect?: readonly string[],
 *   deny?: (tool: string, input: Record<string, unknown>) => unknown,
 *   reviewPlan?: (markdown: unknown) => unknown, checkQueueWaitMs?: number,
 *   checkModuleUrl?: string|URL}} [opts]
 *   `timeoutMs`: how long a request waits (default approvalSeconds(env), env defaulting to
 *   process.env). `checkQueueWaitMs`: how long a deny-first check may wait for a free worker
 *   (default and at most CHECK_QUEUE_WAIT_MS). `checkModuleUrl`: FOR TESTS ONLY, a file: or
 *   data: URL of a module whose `protectedCall` the check worker runs instead of the real one
 *   (permission_hook.js, the default); the size cap always uses the real uncheckableInput.
 *   `onEvent` receives every draft, synchronously; the caller stores it.
 *   `protect` adds protected patterns (protectedPathRule). `deny` adds a policy after the
 *   protected paths: a string (the reason) or `true` denies, a throw denies. `reviewPlan`
 *   defaults to wave 11's src/plan_review.js when present.
 */
export function createBroker(opts = {}) {
  const {
    timeoutMs: wanted,
    env = process.env,
    now = Date.now,
    onEvent = () => undefined,
    protect = [],
    deny = null,
    reviewPlan = null,
    checkQueueWaitMs: wantedWait,
    checkModuleUrl,
  } = opts;
  protectedPathRule(protect); // throws now on a pattern the check could not read
  const moduleUrl = checkModule(checkModuleUrl); // throws on anything but file: or data:
  const timeoutMs =
    typeof wanted === "number" && Number.isFinite(wanted) && wanted > 0
      ? Math.min(wanted, APPROVAL_SECONDS_MAX * 1000)
      : approvalSeconds(env) * 1000;
  const queueWaitMs =
    typeof wantedWait === "number" && Number.isFinite(wantedWait) && wantedWait > 0
      ? Math.min(wantedWait, CHECK_QUEUE_WAIT_MS)
      : CHECK_QUEUE_WAIT_MS;
  /** @type {Promise<Function|null>|null} */
  let reviewer = reviewPlan ? Promise.resolve(reviewPlan) : null;
  /** @type {Map<string, Map<string, any>>} session → requestId → pending entry */
  const open = new Map();
  /** @type {Map<string, Set<string>>} session → answered request ids */
  const answered = new Map();
  /** @type {Map<string, Set<string>>} session → "tool\0argsHash" allowed for the session */
  const remembered = new Map();
  /** @type {Map<string, number>} session → how many times it was closed (see request) */
  const generations = new Map();
  let emitFailures = 0;
  let checking = 0;

  const bucket = (map, session, make) => {
    if (!map.has(session)) map.set(session, make());
    return map.get(session);
  };

  /** Hand a draft to the sink. False when it is invalid or the sink failed. */
  function emit(draft) {
    if (!validateEvent(draft, { draft: true }).ok) return false;
    try {
      const out = onEvent(draft);
      if (out && typeof (/** @type {any} */ (out).then) === "function")
        /** @type {Promise<unknown>} */ (out).then(undefined, () => {
          emitFailures++;
        });
      return true;
    } catch {
      emitFailures++;
      return false;
    }
  }

  /** Record a decision nobody was asked for (policy or memory), under a fresh id. */
  function settledByPolicy(decision, reason) {
    emit(
      makeEvent("permission.resolved", { requestId: randomUUID(), decision, reason, by: "policy" }),
    );
    return decided(decision, reason, "policy");
  }

  /** Resolve an open entry once: stop its timer, record it, answer the waiting caller. */
  function finish(entry, result) {
    const pending = open.get(entry.session);
    if (pending?.get(entry.requestId) !== entry) return false;
    pending.delete(entry.requestId);
    clearTimeout(entry.timer);
    entry.unlisten?.();
    const seen = bucket(answered, entry.session, () => new Set());
    seen.add(entry.requestId);
    if (seen.size > ANSWERED_KEEP) seen.delete(seen.values().next().value);
    emit(
      makeEvent("permission.resolved", {
        requestId: entry.requestId,
        decision: result.decision,
        reason: result.reason,
        by: result.by,
      }),
    );
    entry.resolve(result);
    return true;
  }

  async function policyDeny(tool, input, cwd) {
    const tooLarge = uncheckableInput(input);
    if (tooLarge) return tooLarge;
    checking++;
    let out;
    try {
      out = await runCheck({ tool, input, cwd, extra: [...protect], moduleUrl }, queueWaitMs);
    } catch (err) {
      out = { error: String(/** @type {any} */ (err)?.message ?? err) };
    } finally {
      checking--;
    }
    if (out.error)
      return `the deny-first check did not finish (${out.error}); denied to fail closed`;
    if (typeof out.reason === "string" && out.reason) return out.reason;
    if (!deny) return null;
    try {
      const out = deny(tool, input);
      if (out === true) return "denied by the workspace policy";
      return typeof out === "string" && out ? out.slice(0, LINE_MAX) : null;
    } catch {
      return "the workspace deny policy failed";
    }
  }

  /**
   * Ask for a decision on one tool call. Never rejects.
   * @param {string} session
   * @param {CallRequest} call `cwd`: where the call's relative paths point (for symlinks)
   * @param {{signal?: AbortSignal}} [wait] `signal`: aborted when the caller stops waiting; the
   *   request then resolves as a deny by "timeout" and is never remembered
   * @returns {Promise<Decision>}
   */
  async function request(session, call, { signal } = {}) {
    const { tool, input, toolCallId, cwd } = call ?? /** @type {any} */ ({});
    if (typeof session !== "string" || !session || session.length > ID_MAX)
      return decided("deny", "malformed request: session", "policy");
    if (typeof tool !== "string" || !tool || tool.length > NAME_MAX)
      return decided("deny", "malformed request: tool", "policy");
    if (!isPlain(input)) return decided("deny", "malformed request: input", "policy");
    let argsHash;
    try {
      argsHash = canonicalArgsHash(tool, input);
    } catch {
      return decided("deny", "malformed request: input is not JSON data", "policy");
    }

    // The check and the plan review are awaited: a close() meanwhile must not leave a request
    // for a dead session waiting for its full timeout, so each await is followed by this.
    const generation = generations.get(session) ?? 0;
    const closedMeanwhile = () => (generations.get(session) ?? 0) !== generation;
    const where = typeof cwd === "string" && isAbsolute(cwd) ? cwd : null;
    const denied = await policyDeny(tool, input, where);
    if (closedMeanwhile()) return decided("deny", SESSION_CLOSED, "policy");
    if (denied) return settledByPolicy("deny", denied);
    if (signal?.aborted) return decided("deny", STOPPED_WAITING, "timeout");
    if (remembered.get(session)?.has(`${tool}\0${argsHash}`))
      return settledByPolicy("allow_session", "allowed for this session");

    let requestId = randomUUID();
    let { risk, minimum, sessionable } = classifyCall(tool, input);
    const drafts = [];
    if (tool === "ExitPlanMode") {
      reviewer ??= loadReviewPlan();
      const review = planReview(await reviewer, input.plan);
      if (closedMeanwhile()) return decided("deny", SESSION_CLOSED, "policy");
      requestId = review.hash;
      ({ risk, minimum } = strictestStep(review.steps));
      sessionable = false;
      if (open.get(session)?.has(requestId))
        return settledByPolicy("deny", "this plan is already waiting for an answer");
      drafts.push(
        makeEvent("plan", {
          entries: review.steps.map((s) => ({ text: String(s?.text ?? ""), status: "pending" })),
          hash: review.hash,
          needsApproval: review.needsApproval,
        }),
      );
    }
    if (signal?.aborted) return decided("deny", STOPPED_WAITING, "timeout");
    if ((open.get(session)?.size ?? 0) >= MAX_PENDING)
      return settledByPolicy(
        "deny",
        `too many requests are waiting for the person (${MAX_PENDING}); answer those first`,
      );
    const expiresAt = new Date(now() + timeoutMs).toISOString();
    const callId =
      typeof toolCallId === "string" && toolCallId && toolCallId.length <= ID_MAX
        ? toolCallId
        : undefined;
    drafts.push(
      makeEvent("permission.request", {
        requestId,
        ...(callId ? { toolCallId: callId } : {}),
        tool,
        input,
        argsHash,
        risk,
        minimum,
        expiresAt,
      }),
    );
    if (!drafts.every(emit)) {
      // Under the request's own id: a plan draft that did get stored is answered by it.
      const reason = "the request could not be recorded for the person";
      emit(makeEvent("permission.resolved", { requestId, decision: "deny", reason, by: "policy" }));
      return decided("deny", reason, "policy");
    }

    answered.get(session)?.delete(requestId); // the same plan, asked again
    return new Promise((resolve) => {
      const entry = {
        session,
        requestId,
        tool,
        input, // as received: the hash binds to it, the stored copy is redacted
        argsHash,
        risk,
        minimum,
        sessionable,
        expiresAt,
        toolCallId: callId,
        resolve,
        timer: /** @type {any} */ (null),
        unlisten: /** @type {(() => void)|null} */ (null),
      };
      bucket(open, session, () => new Map()).set(requestId, entry);
      entry.timer = setTimeout(
        () => finish(entry, decided("deny", "timed out", "timeout")),
        timeoutMs,
      );
      if (signal) {
        const stop = () => finish(entry, decided("deny", STOPPED_WAITING, "timeout"));
        signal.addEventListener("abort", stop, { once: true });
        entry.unlisten = () => signal.removeEventListener("abort", stop);
      }
    });
  }

  /**
   * Record a deny the PreToolUse hook made locally (the call never reached a prompt), so the
   * session log keeps it: a `permission.resolved` by "policy" under a fresh id. Asks nobody.
   * @param {string} session
   * @param {{tool: string, reason: string}} note
   * @returns {boolean} whether it was recorded
   */
  function notePolicyDeny(session, { tool, reason } = /** @type {any} */ ({})) {
    if (typeof session !== "string" || !session || session.length > ID_MAX) return false;
    const what = typeof tool === "string" && tool ? `${tool.slice(0, NAME_MAX)}: ` : "";
    const why = shortText(reason) || "protected path";
    return emit(
      makeEvent("permission.resolved", {
        requestId: randomUUID(),
        decision: "deny",
        reason: `${what}${why}`,
        by: "policy",
      }),
    );
  }

  /**
   * The person's answer. Refused for an unknown request, the wrong session, a second answer,
   * an unknown decision or an argsHash that is not the one shown.
   * @param {string} session
   * @param {string} requestId
   * @param {Answer} reply
   * @returns {{ok: true, decision: string}|{ok: false, error: string}}
   */
  function answer(session, requestId, reply) {
    const { decision, argsHash, reason } = reply ?? /** @type {any} */ ({});
    const entry = open.get(session)?.get(requestId);
    if (!entry) {
      if (answered.get(session)?.has(requestId)) return { ok: false, error: "already answered" };
      for (const [other, pending] of open)
        if (other !== session && pending.has(requestId))
          return { ok: false, error: "the request belongs to another session" };
      return { ok: false, error: "unknown request" };
    }
    if (!DECISIONS.includes(decision))
      return { ok: false, error: `decision must be one of ${DECISIONS.join(", ")}` };
    if (typeof argsHash !== "string" || argsHash !== entry.argsHash)
      return { ok: false, error: "argsHash does not match the request that was shown" };
    const given = shortText(reason);
    let result;
    if (decision === "deny") result = decided("deny", given || "denied by the person", "person");
    else if (decision === "allow_session" && !entry.sessionable) {
      const what =
        entry.tool === "ExitPlanMode" ? "plans" : `${entry.risk ?? "unclassified"} calls`;
      result = decided(
        "allow_once",
        `allow for this session is not offered for ${what}; allowed once`,
        "person",
      );
    } else if (decision === "allow_session") {
      bucket(remembered, session, () => new Set()).add(`${entry.tool}\0${entry.argsHash}`);
      result = decided("allow_session", given || "allowed for this session", "person");
    } else result = decided("allow_once", given || "allowed once", "person");
    finish(entry, result);
    return { ok: true, decision: result.decision };
  }

  /**
   * The open requests of one session, oldest first. No input: it is in the request event.
   * @param {string} session
   * @returns {PendingView[]}
   */
  function pending(session) {
    return [...(open.get(session)?.values() ?? [])].map((e) => ({
      requestId: e.requestId,
      tool: e.tool,
      argsHash: e.argsHash,
      risk: e.risk,
      minimum: e.minimum,
      sessionable: e.sessionable,
      expiresAt: e.expiresAt,
      ...(e.toolCallId ? { toolCallId: e.toolCallId } : {}),
    }));
  }

  /**
   * Deny every open request of a session ("session closed") and forget its allows.
   * @param {string} session
   */
  function close(session) {
    for (const entry of [...(open.get(session)?.values() ?? [])])
      finish(entry, decided("deny", SESSION_CLOSED, "policy"));
    generations.set(session, (generations.get(session) ?? 0) + 1);
    open.delete(session);
    remembered.delete(session);
    answered.delete(session);
  }

  return {
    request,
    answer,
    pending,
    close,
    notePolicyDeny,
    timeoutMs,
    /** Drafts the sink refused or failed to take (for health checks). */
    get emitFailures() {
      return emitFailures;
    },
    /** Deny-first checks of this broker still running in a worker. */
    get checksRunning() {
      return checking;
    },
  };
}

// ── The hook route ────────────────────────────────────────────────────────────────────────

/** The header the hook sends the session token in. */
export const BROKER_TOKEN_HEADER = `x-${BRAND.cli}-ws-token`;
/** The header the hook names its session in; the body's `session` must be the same. */
export const BROKER_SESSION_HEADER = `x-${BRAND.cli}-ws-session`;
/** The largest hook request body. Hand-set, 2026-11-30: a Write of a large generated file
 *  carries the whole file, and refusing it would deny the call; 4 MiB covers real files and
 *  still bounds what one loopback client can make the server hold. */
export const BROKER_BODY_MAX_BYTES = 4 * 1024 * 1024;
const BODY_FIELDS = new Set([
  "session",
  "tool_name",
  "tool_input",
  "tool_use_id",
  "cwd",
  "policy_deny",
]);
const REFUSED = "wrong session or token"; // one text for both, so neither is told apart

const digest = (s) => createHash("sha256").update(String(s)).digest();
/** Constant-time token comparison: both sides hashed and compared whatever they are, so
 *  neither the length nor an unknown session shows in the timing. */
const sameToken = (got, want) => {
  const known = typeof want === "string" && want.length > 0;
  const equal = timingSafeEqual(digest(got), digest(known ? want : ""));
  return known && equal;
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

/** The request body as text, or a status code: 413 over the cap, 400 when it breaks. */
function readCapped(req, max) {
  return new Promise((resolve) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > max) return resolve(413);
    const chunks = [];
    let size = 0;
    let done = false;
    const end = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > max) {
        req.resume();
        end(413);
      } else chunks.push(c);
    });
    req.on("end", () => end(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => end(400));
  });
}

/** Claude Code's PermissionRequest hook output for a broker decision. */
export function permissionReply(decision, toolInput) {
  const allow = decision.decision === "allow_once" || decision.decision === "allow_session";
  return {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: allow
        ? { behavior: "allow", updatedInput: toolInput }
        : { behavior: "deny", message: decision.reason || "denied" },
    },
  };
}

/**
 * The handler behind `POST /api/ws/hook/permission` (mounted by the dash routes on loopback).
 *
 * Before the body is read: the session id in BROKER_SESSION_HEADER and its token in
 * BROKER_TOKEN_HEADER (401 when either is missing; 403, one text, for a wrong token or an
 * unknown session; constant-time). Then a JSON body of at most `maxBytes`: `{session,
 * tool_name, tool_input, tool_use_id?, cwd?, policy_deny?}`, `session` equal to the header.
 * With `policy_deny` (the hook denied the call locally) it records the deny and answers
 * `{ok: true}`; otherwise it waits for the broker (its timeout bounds the wait) and answers
 * with Claude Code's PermissionRequest JSON. If the client goes away first, the request is
 * resolved as a deny by "timeout". Errors are JSON 4xx; never a hang.
 * @param {ReturnType<typeof createBroker>} broker
 * @param {{token: string|((session: string) => string|null|undefined), maxBytes?: number}} opts
 *   `token`: one token for every session, or the expected token of the named session
 * @returns {(req: import("node:http").IncomingMessage,
 *   res: import("node:http").ServerResponse) => Promise<void>}
 */
export function brokerRoute(broker, { token, maxBytes = BROKER_BODY_MAX_BYTES }) {
  const expected = (session) => {
    if (typeof token !== "function") return token;
    if (!SESSION_ID_RE.test(session)) return null;
    try {
      return token(session);
    } catch {
      return null;
    }
  };
  return async (req, res) => {
    try {
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return sendJson(res, 405, { error: "POST only" });
      }
      const got = req.headers[BROKER_TOKEN_HEADER];
      const named = req.headers[BROKER_SESSION_HEADER];
      if (typeof got !== "string" || !got || typeof named !== "string" || !named) {
        req.resume();
        return sendJson(res, 401, { error: "missing session or token" });
      }
      if (!sameToken(got, expected(named))) {
        req.resume();
        return sendJson(res, 403, { error: REFUSED });
      }
      const text = await readCapped(req, maxBytes);
      if (text === 413) {
        res.setHeader("connection", "close");
        return sendJson(res, 413, { error: `body over ${maxBytes} bytes` });
      }
      if (typeof text !== "string") return sendJson(res, 400, { error: "body could not be read" });
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return sendJson(res, 400, { error: "body is not JSON" });
      }
      if (!isPlain(body)) return sendJson(res, 400, { error: "body must be an object" });
      const extra = Object.keys(body).find((k) => !BODY_FIELDS.has(k));
      if (extra) return sendJson(res, 400, { error: `unknown field ${extra}` });
      const { session, tool_name: tool, tool_input: input, tool_use_id: useId, cwd } = body;
      const note = body.policy_deny;
      if (session !== named)
        return sendJson(res, 400, { error: "session does not match the session header" });
      if (typeof session !== "string" || !SESSION_ID_RE.test(session))
        return sendJson(res, 400, { error: "session must be a session id" });
      if (typeof tool !== "string" || !tool || tool.length > NAME_MAX)
        return sendJson(res, 400, { error: "tool_name must be a tool name" });
      if (!isPlain(input)) return sendJson(res, 400, { error: "tool_input must be an object" });
      if (useId !== undefined && (typeof useId !== "string" || !useId || useId.length > ID_MAX))
        return sendJson(res, 400, { error: "tool_use_id must be an id" });
      if (
        cwd !== undefined &&
        (typeof cwd !== "string" || cwd.length > PATH_MAX || !isAbsolute(cwd))
      )
        return sendJson(res, 400, { error: "cwd must be an absolute path" });
      if (note !== undefined && (typeof note !== "string" || !note))
        return sendJson(res, 400, { error: "policy_deny must be a reason" });

      if (note !== undefined) {
        broker.notePolicyDeny(session, { tool, reason: note });
        return sendJson(res, 200, { ok: true });
      }
      // The hook gave up (Claude Code's timeout, or the run ended): resolve, never remember.
      const gone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) gone.abort();
      });
      const call = {
        tool,
        input,
        ...(useId ? { toolCallId: useId } : {}),
        ...(cwd ? { cwd } : {}),
      };
      const decision = await broker.request(session, call, { signal: gone.signal });
      if (gone.signal.aborted || res.destroyed) return;
      return sendJson(res, 200, permissionReply(decision, input));
    } catch {
      if (!res.headersSent) return sendJson(res, 500, { error: "the broker failed" });
      res.destroy();
    }
  };
}
