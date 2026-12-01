// The coding-agent workspace: sessions that run a vendor agent CLI under forgekit's supervision
// (spec FR-006, FR-008, FR-010; the dash routes in src/dash_ws.js are its only caller). It joins
// the parts: the store (the log), the driver (src/workspace/claude.js), the broker (decisions),
// the hook settings (FR-008), the worktree (isolation) and the budgets.
//
// One session, in order:
//   1. Validate everything (agent detected and available, mode, prompt, budget, base) before
//      anything is made. At most MAX_RUNNING runs at once.
//   2. Create the session (meta: what a board card needs), then the worktree when asked for
//      one (accept-edits always needs one), then a fresh 32-byte hook token (memory only) and
//      the private hook settings file under the user state dir (0700, outside the checkout).
//   3. Record the person's prompt as `message` (role user), then start the driver with the
//      caller's whole environment plus FORGE_WS_BROKER_URL, FORGE_WS_TOKEN, FORGE_WS_SESSION and
//      FORGE_WS_APPROVAL_SECONDS. The environment is never logged or stored.
//   4. Pump every driver draft into the store. Broker drafts go there through `onEvent`.
//
// One broker per session: the broker's `onEvent` carries no session id, so each session gets
// its own and `broker` (what the hook route calls) dispatches by the session the request names.
//
// Linking: Claude Code's PermissionRequest payload has no tool_use_id, so a request is linked to
// the latest tool call of its session with the same tool name and canonicalArgsHash and no
// request yet. A request that arrives before its call is linked when the call lands. The link
// is stored on the `permission.request` event when known at once, and is always in `get(id)
// .pending[].toolCallId`; no extra event is appended for it.
//
// Budgets (FR-010): a turn is one `usage` draft (the Claude driver emits exactly one per
// `result` line); USD is the sum of `usage.costUsd`, where null (no cost reported) never counts
// as zero; minutes is wall time from the start. On a breach: a `status` cancelled note naming the
// budget, cancel, and the driver's `session.ended` reason rewritten to `budget`.
//
// Stopping (`shutdown`): deny what waits and cancel every run at once (SIGINT; the driver sends
// SIGTERM after `cancelGraceMs`), SIGKILL a child still running SHUTDOWN_KILL_MARGIN_MS later,
// and resolve once the runs have ended, or at most one margin after that: about grace + 2 s.
//
// Sessions this workspace does not run: creating a workspace writes nothing to the store. A
// session whose run has not ended (no `session.ended` after its last `session.started`) and that
// is not live HERE reads as `detached`: its agent may be running under another dashboard on the
// same repository, or was lost. Only the person ends it, with close(): a `status` note and a
// `session.ended` (cancelled) are appended, and its hook folder and worktree are never touched,
// since another process may be using them. Worktrees are removed only for sessions live here.
// A session whose log cannot be read (a linked or unreadable file) reads as `unreadable`, and
// the rest of the board still loads. Neither status is in src/workspace/status.js: they are
// views of this workspace, never stored.

import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { approvalSeconds, createBroker } from "./broker.js";
import { CANCEL_GRACE_MS, startClaude } from "./claude.js";
import {
  canonicalArgsHash,
  LINE_MAX,
  MODES,
  makeEvent,
  NAME_MAX,
  SESSION_ID_RE,
} from "./events.js";
import { hookTimeoutSeconds, writeHookSettings } from "./permission_hook.js";
import { detectAgents } from "./providers.js";
import { statusOf, summarize } from "./status.js";
import {
  appendEvent,
  closeSession,
  createSession,
  getSession,
  listSessions,
  readEvents,
  sessionsDir,
} from "./store.js";
import {
  branchName,
  createWorktree,
  removeWorktree,
  resolveBase,
  worktreePath,
} from "./worktrees.js";

/** Runs at once. Hand-set, 2026-11-30: each agent CLI is a Node process of a few hundred MB
 *  that holds a model connection; four is what a laptop runs alongside an editor and a browser
 *  without the agents slowing each other (and the account's rate limit) down. */
export const MAX_RUNNING = 4;
/** The longest prompt, in UTF-16 units. Hand-set, 2026-11-30: half the event schema's
 *  TEXT_MAX, so a recorded prompt is never cut, and room for pasted logs or a diff. */
export const PROMPT_MAX = 32768;
/** How long detected agents are reused. Hand-set: `--version` costs a process start. */
export const AGENTS_TTL_MS = 60_000;
/** How long close() lets a run finish its turn after its input ends before it cancels.
 *  Hand-set, 2026-11-30: a turn mid-tool-call can need a few seconds to wrap up. */
export const CLOSE_GRACE_MS = 10_000;
/** The largest budget of each kind. Hand-set, 2026-11-30: a week of minutes (a timer cannot
 *  wait much past 24 days), and figures far past any real session for turns and USD. */
export const BUDGET_MAX = Object.freeze({ turns: 100_000, minutes: 10_080, usd: 100_000 });
/** Shutdown escalation: SIGKILL this long after the driver's SIGTERM (sent at the cancel grace),
 *  then wait this long again at most. Hand-set, 2026-11-30: a second is plenty for a process
 *  that honours SIGTERM to exit, and keeps Ctrl+C on the dash bounded to about grace + 2 s. */
export const SHUTDOWN_KILL_MARGIN_MS = 1000;
/** The hook route the child's PermissionRequest hook calls (mounted by src/dash_ws.js). */
export const HOOK_ROUTE = "/api/ws/hook/permission";

// Tool calls remembered per session for linking requests. Hand-set: far more than one turn's.
const CALLS_KEEP = 500;
const CREATE_FIELDS = new Set(["agent", "mode", "prompt", "model", "worktree", "base", "budget"]);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,127}$/;
const WHEN = new Set(["now", "next"]);
const DETACHED = Object.freeze({
  status: "detached",
  reason:
    "not running in this dashboard (the agent may be running in another dashboard, or was lost)",
  pending: Object.freeze([]),
});
const MARKED_ENDED = "marked ended by you; it was not running in this dashboard";

/** A refusal or failure with the HTTP status the dash route answers with. */
export class WorkspaceError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {Record<string, unknown>} [extra] added to the JSON error body (e.g. `id`)
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = "WorkspaceError";
    this.status = status;
    this.extra = extra;
  }
}

/**
 * @typedef {import("./events.js").EventDraft} EventDraft
 * @typedef {import("./claude.js").ClaudeRun} Run
 * @typedef {import("./providers.js").DetectedAgent} DetectedAgent
 * @typedef {{turns?: number, minutes?: number, usd?: number}} Budget
 * @typedef {{agent: string, mode: "plan"|"ask"|"accept-edits", prompt: string, model?: string|null,
 *   worktree?: boolean, base?: string|null, budget?: Budget|null}} CreateInput
 * @typedef {{toolCallId: string, tool: string, argsHash: string|null, linked: boolean}} Call
 * @typedef {{id: string, token: string, hookDir: string, budget: Budget,
 *   worktree: {path: string, branch: string}|null, broker: ReturnType<typeof createBroker>|null,
 *   run: Run|null, child: import("node:child_process").ChildProcess|null,
 *   done: Promise<void>|null, ended: boolean, stopping: boolean,
 *   closing: Promise<object>|null, budgetHit: string|null, turns: number, costUsd: number,
 *   timer: ReturnType<typeof setTimeout>|null, calls: Call[], links: Map<string, string>,
 *   waiting: Map<string, {tool: string, argsHash: string}>, lost: number}} Live
 */

const isPlain = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const bad = (message) => new WorkspaceError(400, message);
const messageOf = (err) => String(/** @type {any} */ (err)?.message ?? err).slice(0, LINE_MAX);

function checkBudget(budget) {
  if (budget === undefined || budget === null) return {};
  if (!isPlain(budget)) throw bad("budget must be an object of turns, minutes and usd");
  /** @type {Budget} */
  const out = {};
  for (const [key, value] of Object.entries(budget)) {
    if (!Object.hasOwn(BUDGET_MAX, key)) throw bad(`unknown budget ${key}`);
    if (value === undefined || value === null) continue;
    const ok =
      typeof value === "number" &&
      Number.isFinite(value) &&
      value > 0 &&
      value <= BUDGET_MAX[key] &&
      (key !== "turns" || Number.isSafeInteger(value));
    if (!ok)
      throw bad(
        `budget ${key} must be a positive ${key === "turns" ? "whole number" : "number"} up to ${BUDGET_MAX[key]}`,
      );
    out[key] = value;
  }
  return out;
}

/** The create input as checked values, or a 400. Nothing is made here. */
function checkCreate(input) {
  if (!isPlain(input)) throw bad("the session must be a JSON object");
  const extra = Object.keys(input).find((k) => !CREATE_FIELDS.has(k));
  if (extra) throw bad(`unknown field ${extra}`);
  const { agent, mode, prompt, model, worktree = false, base, budget } = input;
  if (typeof agent !== "string" || !agent || agent.length > NAME_MAX)
    throw bad("agent must name a detected agent");
  if (!MODES.includes(mode)) throw bad(`mode must be one of ${MODES.join(", ")}`);
  if (typeof prompt !== "string" || !prompt.trim()) throw bad("prompt must be non-empty text");
  if (prompt.length > PROMPT_MAX) throw bad(`prompt is longer than ${PROMPT_MAX} characters`);
  // The launch rules refuse it too (a CLI could read it as a flag); say so before anything runs.
  if (prompt.startsWith("-")) throw bad("prompt must not start with '-'");
  if (model !== undefined && model !== null && (typeof model !== "string" || !MODEL_RE.test(model)))
    throw bad("model must be a model name");
  if (typeof worktree !== "boolean") throw bad("worktree must be true or false");
  if (mode === "accept-edits" && !worktree)
    throw bad("an accept-edits session needs its own worktree (worktree: true)");
  if (base !== undefined && base !== null) {
    if (!worktree) throw bad("base needs worktree: true");
    if (typeof base !== "string") throw bad("base must be a branch, tag or commit");
  }
  return {
    agent,
    mode,
    prompt,
    model: model ?? null,
    worktree,
    base: base ?? null,
    budget: checkBudget(budget),
  };
}

/** Has this log's run not ended: no `session.ended` after its last `session.started`? */
function runOpen(events) {
  const kinds = events.map((e) => e.kind);
  const end = kinds.lastIndexOf("session.ended");
  return end < 0 || end < kinds.lastIndexOf("session.started");
}

function checkText(text) {
  if (typeof text !== "string" || !text.trim()) throw bad("text must be non-empty");
  if (text.length > PROMPT_MAX) throw bad(`text is longer than ${PROMPT_MAX} characters`);
}

/** A private folder: made 0700, and tightened to 0700 when it already exists wider (mkdir's
 *  mode never changes an existing folder, and a 022 umask leaves new parents 0755). A symlink,
 *  or anything that is not a folder, is refused. POSIX modes only; Windows has the profile ACL. */
function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`Refusing ${dir}: a symlink or not a folder`);
  if (process.platform !== "win32" && st.mode & 0o077) chmodSync(dir, 0o700);
}

/** Resolve within `ms`: true when `promise` settled first. */
function within(promise, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

/**
 * The workspace of one project root.
 * @param {{root: string, port: number, host?: string, env?: NodeJS.ProcessEnv,
 *   start?: (opts: Parameters<typeof startClaude>[0]) => Run,
 *   detect?: (opts: {env: NodeJS.ProcessEnv, projectRoot: string}) => Promise<DetectedAgent[]>,
 *   now?: () => number, closeGraceMs?: number, cancelGraceMs?: number}} opts
 *   `port`/`host`: where the dash listens, for the hook's broker URL (`host` "::1" for an IPv6
 *   loopback bind); `env`: the environment every agent child gets (plus the hook variables);
 *   `start`/`detect`: the driver and agent detection (tests inject fakes); `cancelGraceMs`: the
 *   driver's SIGINT-to-SIGTERM grace (default CANCEL_GRACE_MS). Creating a workspace writes
 *   nothing to the store.
 */
export function createWorkspace({
  root,
  port,
  host = "127.0.0.1",
  env = process.env,
  start = startClaude,
  detect = detectAgents,
  now = Date.now,
  closeGraceMs = CLOSE_GRACE_MS,
  cancelGraceMs = CANCEL_GRACE_MS,
}) {
  if (typeof root !== "string" || !root) throw new TypeError("createWorkspace needs a root");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw new TypeError("createWorkspace needs the dash port");
  const approvalSec = approvalSeconds(env);
  const hookHost = host === "::1" || host === "[::1]" ? "[::1]" : "127.0.0.1";
  const brokerUrl = `http://${hookHost}:${port}${HOOK_ROUTE}`;
  /** @type {Map<string, Live>} */
  const live = new Map();
  /** Sessions this workspace ran and closed: a repeat close() is theirs, not a stranger's. */
  const closedHere = new Set();
  let starting = 0;
  let stopped = false;
  /** @type {Promise<void>|null} */
  let stopping = null;
  /** @type {{at: number, list: Promise<DetectedAgent[]>}|null} */
  let detected = null;

  const append = (id, draft) => appendEvent(root, id, draft, { now });
  /** Store a pump draft; a failed write is counted (get(id).lost), never thrown at the pump. */
  function store(s, draft) {
    try {
      return append(s.id, draft);
    } catch {
      s.lost += 1;
      return null;
    }
  }

  const runningCount = () => [...live.values()].filter((s) => s.run && !s.ended).length;
  /** Does this session's run still take requests (live, not ending, closing or stopping)? */
  const accepting = (s) => Boolean(s.run && !s.ended && !s.closing && !s.stopping);
  const hooksDir = () => join(dirname(sessionsDir(root)), "hooks");

  /** Detected agents, reused for AGENTS_TTL_MS; a failed detection is not kept. */
  function agents() {
    if (!detected || now() - detected.at >= AGENTS_TTL_MS) {
      const list = Promise.resolve().then(() => detect({ env, projectRoot: root }));
      const entry = { at: now(), list };
      detected = entry;
      list.then(undefined, () => {
        if (detected === entry) detected = null;
      });
    }
    return detected.list;
  }

  // ── linking requests to tool calls ──────────────────────────────────────────────────────

  function noteCall(s, d) {
    /** @type {string|null} */
    let argsHash;
    try {
      argsHash = canonicalArgsHash(d.tool, d.input);
    } catch {
      argsHash = null; // an input that is not JSON data links to nothing
    }
    /** @type {Call} */
    const call = { toolCallId: d.toolCallId, tool: d.tool, argsHash, linked: false };
    for (const [requestId, w] of s.waiting)
      if (argsHash && w.tool === call.tool && w.argsHash === argsHash) {
        s.links.set(requestId, call.toolCallId);
        s.waiting.delete(requestId);
        call.linked = true;
        break;
      }
    s.calls.push(call);
    if (s.calls.length > CALLS_KEEP) s.calls.shift();
  }

  function claimCall(s, tool, argsHash) {
    for (let i = s.calls.length - 1; i >= 0; i--) {
      const c = s.calls[i];
      if (!c.linked && c.tool === tool && c.argsHash === argsHash) {
        c.linked = true;
        return c.toolCallId;
      }
    }
    return null;
  }

  /** The broker's sink. It throws when the draft cannot be stored, so the broker denies a
   *  request the person could never see. */
  function brokerDraft(s, draft) {
    let d = draft;
    // The broker registers a request only after its async deny-first check. One that finishes
    // the check after the session stopped would wait for a person who can no longer answer:
    // refusing its draft makes the broker deny it at once ("could not be recorded").
    if ((d.kind === "permission.request" || d.kind === "plan") && !accepting(s))
      throw new Error("the session is no longer taking requests");
    if (d.kind === "permission.request") {
      const callId = d.toolCallId ?? claimCall(s, d.tool, d.argsHash);
      if (callId) {
        s.links.set(d.requestId, callId);
        if (!d.toolCallId) d = { ...d, toolCallId: callId };
      } else s.waiting.set(d.requestId, { tool: d.tool, argsHash: d.argsHash });
    } else if (d.kind === "permission.resolved") {
      s.links.delete(d.requestId);
      s.waiting.delete(d.requestId);
    }
    return append(s.id, d);
  }

  // ── the run ─────────────────────────────────────────────────────────────────────────────

  function stopTimer(s) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
  }

  function cancelRun(s) {
    try {
      s.run?.cancel();
    } catch (err) {
      store(s, makeEvent("error", { message: `cancel failed: ${messageOf(err)}`, code: "cancel" }));
    }
  }

  function overBudget(s, which, limit) {
    if (s.budgetHit || s.ended || !s.run) return;
    s.budgetHit = `${which} ${limit}`;
    stopTimer(s);
    store(s, makeEvent("status", { status: "cancelled", reason: `budget: ${s.budgetHit}` }));
    cancelRun(s);
  }

  function countUsage(s, d) {
    s.turns += 1;
    if (typeof d.costUsd === "number" && Number.isFinite(d.costUsd)) s.costUsd += d.costUsd;
    const { turns, usd } = s.budget;
    if (turns !== undefined && s.turns >= turns) overBudget(s, "turns", turns);
    else if (usd !== undefined && s.costUsd >= usd) overBudget(s, "usd", usd);
  }

  function onDraft(s, draft) {
    let d = draft;
    if (d?.kind === "session.started" && s.worktree)
      d = { ...d, worktree: s.worktree.path, branch: s.worktree.branch };
    if (d?.kind === "session.ended") {
      s.ended = true;
      stopTimer(s);
      if (s.budgetHit) d = { ...d, reason: "budget" };
    }
    if (d?.kind === "tool.call") noteCall(s, d);
    store(s, d);
    if (d?.kind === "usage") countUsage(s, d);
  }

  /** Remove the session's hook settings folder. Never throws: it runs where a throw would
   *  reject the pump, which nothing may be awaiting. */
  function dropHookDir(s) {
    try {
      rmSync(s.hookDir, { recursive: true, force: true });
    } catch (err) {
      const message = `the hook settings folder was not removed: ${messageOf(err)}`;
      store(s, makeEvent("error", { message, code: "cleanup" }));
    }
  }

  /** The run is over: nothing can answer its requests, and its hook settings go. */
  function settle(s) {
    if (!s.ended) {
      s.ended = true;
      store(s, makeEvent("session.ended", { reason: s.budgetHit ? "budget" : "crashed" }));
    }
    stopTimer(s);
    s.broker?.close(s.id);
    dropHookDir(s);
  }

  async function pump(s) {
    try {
      for await (const draft of /** @type {Run} */ (s.run).events) onDraft(s, draft);
    } catch (err) {
      store(s, makeEvent("error", { message: `the event stream failed: ${messageOf(err)}` }));
    } finally {
      settle(s);
    }
  }

  // ── create ──────────────────────────────────────────────────────────────────────────────

  /** Undo a create that could not start: record why, end and close the session, clean up. */
  function abandon(s, err) {
    s.ended = true;
    store(s, makeEvent("error", { message: `the session could not start: ${messageOf(err)}` }));
    store(s, makeEvent("session.ended", { reason: "failed" }));
    s.broker?.close(s.id);
    dropHookDir(s);
    if (s.worktree) removeWorktree(root, s.id);
    closeSession(root, s.id, { now });
    live.delete(s.id);
  }

  function launch(id, agent, opts) {
    /** @type {Live} */
    const s = {
      id,
      token: randomBytes(32).toString("hex"),
      hookDir: join(hooksDir(), id),
      budget: opts.budget,
      worktree: null,
      broker: null,
      run: null,
      child: null,
      done: null,
      ended: false,
      stopping: false,
      closing: null,
      budgetHit: null,
      turns: 0,
      costUsd: 0,
      timer: null,
      calls: [],
      links: new Map(),
      waiting: new Map(),
      lost: 0,
    };
    live.set(id, s);
    try {
      if (opts.worktree) s.worktree = createWorktree(root, id, { base: opts.baseSha });
      s.broker = createBroker({
        timeoutMs: approvalSec * 1000,
        now,
        onEvent: (d) => brokerDraft(s, d),
      });
      privateDir(hooksDir());
      const settingsPath = writeHookSettings(s.hookDir, {
        timeoutSec: hookTimeoutSeconds(approvalSec),
      });
      append(id, makeEvent("message", { role: "user", text: opts.prompt }));
      s.run = start({
        cwd: s.worktree?.path ?? root,
        projectRoot: root,
        prompt: opts.prompt,
        mode: opts.mode,
        ...(opts.model ? { model: opts.model } : {}),
        settingsPath,
        loginMode: agent.loginMode,
        env: {
          ...env,
          FORGE_WS_BROKER_URL: brokerUrl,
          FORGE_WS_TOKEN: s.token,
          FORGE_WS_SESSION: id,
          FORGE_WS_APPROVAL_SECONDS: String(approvalSec),
        },
        graceMs: cancelGraceMs,
        // The driver's own spawn, kept so shutdown can SIGKILL a child that ignores SIGTERM.
        spawn: /** @type {any} */ (
          (file, args, options) => {
            s.child = nodeSpawn(file, args, options);
            return s.child;
          }
        ),
      });
    } catch (err) {
      abandon(s, err);
      throw new WorkspaceError(500, `the session could not start: ${messageOf(err)}`, { id });
    }
    const { minutes } = s.budget;
    if (minutes !== undefined) {
      s.timer = setTimeout(() => overBudget(s, "minutes", minutes), minutes * 60_000);
      s.timer.unref?.();
    }
    s.done = pump(s);
    return id;
  }

  /**
   * Start a session. Resolves with its id once the agent has been started.
   * @param {CreateInput} input
   * @returns {Promise<string>}
   */
  async function create(input) {
    if (stopped) throw new WorkspaceError(503, "the workspace is shutting down");
    const opts = checkCreate(input);
    if (runningCount() + starting >= MAX_RUNNING)
      throw new WorkspaceError(
        429,
        `at most ${MAX_RUNNING} sessions run at once; close or cancel one first`,
      );
    starting += 1;
    try {
      const agent = (await agents()).find((a) => a.id === opts.agent);
      if (!agent) throw bad(`unknown agent ${opts.agent}`);
      if (!agent.available)
        throw bad(`${agent.label} is not available: ${agent.reason ?? "not detected"}`);
      let baseSha = null;
      if (opts.worktree)
        try {
          baseSha = resolveBase(root, opts.base ?? "HEAD");
        } catch (err) {
          throw bad(messageOf(err));
        }
      if (stopped) throw new WorkspaceError(503, "the workspace is shutting down");
      const id = createSession(root, {
        agent: agent.id,
        model: opts.model,
        mode: opts.mode,
        title: opts.prompt.trim().split("\n")[0].slice(0, 120),
        worktree: opts.worktree,
        base: baseSha,
        budget: opts.budget,
      });
      return launch(id, agent, { ...opts, baseSha });
    } finally {
      starting -= 1;
    }
  }

  // ── the person's actions ────────────────────────────────────────────────────────────────

  function known(id) {
    if (typeof id !== "string" || !SESSION_ID_RE.test(id) || !getSession(root, id))
      throw new WorkspaceError(404, "no such session");
  }

  /** The live run of a session, or a 404 (unknown) / 409 (not running). */
  function running(id) {
    known(id);
    const s = live.get(id);
    if (!s?.run || s.ended || s.closing || s.stopping)
      throw new WorkspaceError(409, "the session is not running");
    return s;
  }

  /**
   * Send a follow-up prompt: recorded as the person's message, then written to the agent.
   * @param {string} id
   * @param {string} text
   * @param {{when?: "now"|"next"}} [opts]
   */
  function prompt(id, text, { when } = {}) {
    const s = running(id);
    checkText(text);
    if (when !== undefined && !WHEN.has(when)) throw bad("when must be now or next");
    append(id, makeEvent("message", { role: "user", text }));
    try {
      /** @type {Run} */ (s.run).send(text, when ? { when } : {});
    } catch (err) {
      store(s, makeEvent("error", { message: `the prompt was not delivered: ${messageOf(err)}` }));
      throw new WorkspaceError(409, `the prompt was not delivered: ${messageOf(err)}`);
    }
    return { ok: true };
  }

  /** Stop the run (SIGINT, then SIGTERM after the driver's grace). */
  function cancel(id) {
    const s = running(id);
    stopTimer(s);
    cancelRun(s);
    return { ok: true };
  }

  /** @type {Array<[RegExp, number]>} the broker's refusal → the HTTP status */
  const ANSWER_STATUS = [
    [/^unknown request|another session/, 404],
    [/^already answered/, 409],
    [/^argsHash/, 409],
    [/^decision/, 400],
  ];

  /**
   * The person's answer to a pending request, bound to the argument hash that was shown.
   * @param {string} id
   * @param {string} requestId
   * @param {{decision: string, argsHash: string, reason?: string}} reply
   */
  function answer(id, requestId, reply) {
    known(id);
    const s = live.get(id);
    if (!s?.broker) throw new WorkspaceError(404, "unknown request");
    if (!isPlain(reply)) throw bad("the answer must be an object");
    if (reply.reason !== undefined && typeof reply.reason !== "string")
      throw bad("reason must be text");
    const r = s.broker.answer(id, requestId, /** @type {any} */ (reply));
    if (r.ok) return r;
    const error = String(/** @type {any} */ (r).error);
    const status = ANSWER_STATUS.find(([re]) => re.test(error))?.[1] ?? 400;
    throw new WorkspaceError(status, error);
  }

  /** The session's events, or null when its log cannot be read (`why` gets the reason). */
  function eventsOrNull(id, why) {
    try {
      return readEvents(root, id).events;
    } catch (err) {
      why.push(`the event log could not be read (${messageOf(err)}); nothing was appended to it`);
      return null;
    }
  }

  async function closeNow(id, meta, s) {
    /** @type {string[]} */
    const why = [];
    const done = (worktree) => ({
      id,
      closed: true,
      worktree,
      ...(why.length ? { note: why[0] } : {}),
    });
    if (s) {
      // Nobody will answer now: deny what waits, so the agent is not held by it.
      s.broker?.close(id);
      stopTimer(s);
      if (s.run && !s.ended) {
        const finished = await within(Promise.resolve(s.run.end()), closeGraceMs);
        if (!finished) {
          cancelRun(s);
          await s.run.done;
        }
      }
      await s.done;
      settle(s);
      live.delete(id);
      closedHere.add(id);
    } else if (!closedHere.has(id)) {
      // Not running here (detached): the person's explicit "mark ended". Its hook folder and
      // worktree are left alone: another dashboard may be running it. A log that cannot be read
      // is left as it is: the session is only marked closed.
      const list = eventsOrNull(id, why);
      if (list && runOpen(list)) {
        append(id, makeEvent("status", { status: "cancelled", reason: MARKED_ENDED }));
        append(id, makeEvent("session.ended", { reason: "cancelled", exitCode: null }));
      }
    }
    closeSession(root, id, { now });
    if (meta.worktree !== true) return done(null);
    if (!s && !closedHere.has(id)) {
      const path = worktreePath(root, id);
      const reason = "it was not started by this dashboard, so it is left for you to remove";
      return done({ removed: false, path, branch: branchName(id), reason });
    }
    // Ours: removed when clean. On a repeat close it is already gone or still kept, and the
    // note was written the first time.
    const worktree = /** @type {any} */ (removeWorktree(root, id));
    if (s && !worktree.removed && existsSync(worktree.path)) {
      const list = eventsOrNull(id, why);
      const status = list ? statusOf(list, { now: now() }).status : "cancelled";
      const note = `worktree kept at ${worktree.path} (branch ${worktree.branch}): ${worktree.reason}`;
      store(s, makeEvent("status", { status, reason: note }));
    }
    return done(worktree);
  }

  /**
   * Close a session. One live here: end its run (cancel it when it is still running after
   * CLOSE_GRACE_MS), deny its pending requests, mark it closed, then remove its worktree when
   * clean (a dirty one is kept, and a `status` note says why). One not live here: mark it
   * closed, and when its run never ended (detached) record the person's "mark ended"; its hook
   * folder and worktree are never touched. A log that cannot be read is not appended to: the
   * session is still marked closed and `note` says so. Safe to call twice: a repeat close of a
   * session this workspace closed reports its worktree as already gone (or still kept) and
   * writes no second note.
   * @param {string} id
   * @returns {Promise<{id: string, closed: boolean, worktree: object|null, note?: string}>}
   */
  async function close(id) {
    known(id);
    const meta = /** @type {any} */ (getSession(root, id));
    const s = live.get(id);
    if (s?.closing) return s.closing;
    const closing = closeNow(id, meta, s);
    if (s) {
      s.closing = closing;
      // A close that failed is not cached: the next close() runs it again.
      closing.then(undefined, () => {
        if (s.closing === closing) s.closing = null;
      });
    }
    return closing;
  }

  // ── reads ───────────────────────────────────────────────────────────────────────────────

  /** A board card: the meta, the derived status and the summary. A session not live here
   *  whose run has not ended is `detached`; one whose log cannot be read is `unreadable`. */
  function view(meta) {
    const s = live.get(meta.id);
    const here = { live: Boolean(s?.run && !s.ended), ...(s?.lost ? { lost: s.lost } : {}) };
    let events;
    try {
      events = readEvents(root, meta.id).events;
    } catch (err) {
      const reason = `the event log could not be read: ${messageOf(err)}`;
      return {
        ...meta,
        status: { status: "unreadable", reason, pending: [] },
        summary: null,
        ...here,
      };
    }
    const status = !s && runOpen(events) ? DETACHED : statusOf(events, { now: now() });
    return { ...meta, status, summary: summarize(events), ...here };
  }

  /** Every session for the board, most recently updated first. */
  function list() {
    return listSessions(root).map(view);
  }

  /** One session, with the requests waiting for the person; null when there is none. */
  function get(id) {
    if (typeof id !== "string" || !SESSION_ID_RE.test(id)) return null;
    const meta = getSession(root, id);
    if (!meta) return null;
    const s = live.get(id);
    const pending = (s?.broker?.pending(id) ?? []).map((p) => {
      const toolCallId = p.toolCallId ?? s?.links.get(p.requestId);
      return toolCallId ? { ...p, toolCallId } : p;
    });
    return { ...view(meta), pending };
  }

  /** The session's hook token while its run is live, else null (the hook route's check). */
  function hookToken(id) {
    const s = typeof id === "string" ? live.get(id) : undefined;
    return s && accepting(s) ? s.token : null;
  }

  /** What the hook route calls: the request goes to that session's own broker. */
  /** What the hook route calls (brokerRoute): each call goes to that session's own broker, with
   *  the route's options (its `signal` resolves a request whose hook stopped waiting). */
  const broker = {
    /**
     * @param {string} session
     * @param {{tool: string, input: Record<string, unknown>, toolCallId?: string, cwd?: string}} call
     * @param {{signal?: AbortSignal}} [opts]
     */
    request(session, call, opts) {
      const s = live.get(session);
      if (!s?.broker || !hookToken(session))
        return Promise.resolve({
          decision: "deny",
          reason: "the session is not running",
          by: "policy",
        });
      return s.broker.request(session, call, opts);
    },
    /**
     * A deny the PreToolUse hook made on its own, recorded in the session's log.
     * @param {string} session
     * @param {{tool: string, reason: string}} note
     */
    notePolicyDeny(session, note) {
      const s = live.get(session);
      return Boolean(s?.broker && hookToken(session) && s.broker.notePolicyDeny(session, note));
    },
  };

  function kill(s, signal) {
    try {
      s.child?.kill(signal);
    } catch (err) {
      store(s, makeEvent("error", { message: `${signal} failed: ${messageOf(err)}` }));
    }
  }

  /**
   * The dash is stopping: deny every pending request and cancel every run now (the denials and
   * SIGINT are sent when this returns). The driver sends SIGTERM after `cancelGraceMs`; a child
   * still running SHUTDOWN_KILL_MARGIN_MS later gets SIGKILL. Resolves once every run has ended,
   * or one more margin after the SIGKILL at most. Safe to call again: the same promise.
   * @returns {Promise<void>}
   */
  function shutdown() {
    if (stopping) return stopping;
    stopped = true;
    const runs = [...live.values()];
    for (const s of runs) {
      s.stopping = true;
      s.broker?.close(s.id);
      stopTimer(s);
      if (s.run && !s.ended) cancelRun(s);
    }
    const ended = () => Promise.all(runs.map((s) => s.done).filter(Boolean));
    stopping = (async () => {
      if (await within(ended(), cancelGraceMs + SHUTDOWN_KILL_MARGIN_MS)) return;
      for (const s of runs) if (!s.ended) kill(s, "SIGKILL");
      await within(ended(), SHUTDOWN_KILL_MARGIN_MS);
    })();
    return stopping;
  }

  return { agents, create, prompt, cancel, answer, close, list, get, hookToken, broker, shutdown };
}
