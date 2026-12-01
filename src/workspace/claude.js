// The Claude Code driver of the workspace (spec FR-005): one long-lived
// `claude -p --input-format stream-json --output-format stream-json …` per session, started
// through src/drivers/launch.js `buildSpec` (row `claude-code-stream`), so the compliance rules
// apply: key variables scrubbed in subscription mode, the binary from outside the project, no
// bypass flag, `CI=true` refuses subscription mode (FR-028).
//
// Contract (read 2026-11-30):
//   - code.claude.com/docs/en/headless.md: the stream-json events (`system/init`, `assistant`
//     and `user` messages, `stream_event` deltas with `--include-partial-messages`,
//     `system/api_retry`, `permission_denied` system messages under `--permission-prompts
//     none`, the final `result`); SIGINT ends the turn in progress, SIGTERM leaves it
//     unfinished and records no result.
//   - code.claude.com/docs/en/agent-sdk/typescript.md: the message types (SDKSystemMessage,
//     SDKAssistantMessage, SDKUserMessage, SDKPartialAssistantMessage, SDKToolProgressMessage,
//     SDKPermissionDeniedMessage, SDKResultMessage). The stdin line is an SDKUserMessage
//     `{"type":"user","message":{"role":"user","content":"…"},"parent_tool_use_id":null}`,
//     with the optional `priority`; it is the one shape still to confirm on a real run.
//   - code.claude.com/docs/en/agent-sdk/cost-tracking.md: in a streaming-input session every
//     turn emits a `result`; its `usage` covers that turn only, while `total_cost_usd` is the
//     running total of the process (plus any spend restored by `--resume`, reset by `/clear`).
//
// The mapping is this file's own, not src/workspace/events.js `fromDriverEvent`, which keeps
// neither tool inputs nor call ids. The spawned process's environment can hold a credential
// (api-key mode), so the launch spec is never logged, stored or returned.

import { spawn as nodeSpawn } from "node:child_process";
import { createInterface } from "node:readline";
import { buildSpec } from "../drivers/launch.js";
import { driver } from "../drivers/table.js";
import { LOGIN_MODES, MODES, makeEvent, rawEvent } from "./events.js";
import { keyVarIn } from "./providers.js";

/** @typedef {import("./events.js").EventDraft} EventDraft */
/**
 * @typedef {{exitCode: number|null, signal: string|null}} ClaudeExit
 * @typedef {{events: AsyncIterable<EventDraft>,
 *   send: (text: string, opts?: {when?: "now"|"next"}) => void,
 *   end: () => Promise<ClaudeExit>, cancel: () => Promise<ClaudeExit>,
 *   done: Promise<ClaudeExit>}} ClaudeRun
 */

// Hand-set: SIGINT ends the turn cleanly (the CLI saves the session so `--resume` works); five
// seconds is enough for that save, and short enough that a stuck CLI does not hold a cancel.
export const CANCEL_GRACE_MS = 5000;

const ROW = "claude-code-stream";
const SOURCE = "claude";

/** Workspace mode → `--permission-mode` value. bypassPermissions is never one of them. */
export const PERMISSION_MODES = Object.freeze({
  plan: "plan",
  ask: "default",
  "accept-edits": "acceptEdits",
});
const AUTH = Object.freeze({ subscription: "subscription-cli", "api-key": "api-key" });
// FR-004 `send(text, {when})` → the SDK user message's `priority`.
const WHEN = Object.freeze(["now", "next"]);

// Stream events whose content arrives whole in the assistant line that follows: no draft.
const QUIET_STREAM = new Set([
  "message_start",
  "message_delta",
  "message_stop",
  "content_block_start",
  "content_block_stop",
  "ping",
]);
const QUIET_DELTAS = new Set([
  "thinking_delta",
  "signature_delta",
  "input_json_delta",
  "citations_delta",
]);
const PLAN_STATUS = Object.freeze({
  pending: "pending",
  in_progress: "in_progress",
  completed: "done",
});

const str = (x) => (typeof x === "string" ? x : null);
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : null);
const count = (x) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);

/** A JSON object from one line, or null for anything else. */
function parseObject(line) {
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
}

/**
 * The stream-json → event-draft mapping for ONE process. It keeps the state a line alone does
 * not carry: whether the session started, the vendor session id, the highest running cost total
 * seen, the denials already shown and how the last turn ended. Pure: no clock, no I/O.
 *
 * | Claude line                         | drafts |
 * | system/init (first)                 | session.started (later inits only update the id) |
 * | system/api_retry                    | error, code "api_retry" |
 * | system/permission_denied            | tool.update failed, "denied: <reason>" |
 * | stream_event text_delta             | message.delta (other stream events: none) |
 * | assistant text / thinking / tool_use| message / thought / tool.call (+ plan for TodoWrite) |
 * | user tool_result                    | tool.update done or failed |
 * | tool_progress                       | tool.update running |
 * | conversation_reset                  | none (a new vendor session: the total starts over) |
 * | result                              | tool.update failed for denials not yet shown, error |
 * |                                     | when it is an error, usage (cost as a delta) |
 * | anything else                       | raw (redacted and capped by rawEvent) |
 *
 * Permission events belong to the broker (src/workspace/broker.js), under its own request ids:
 * Claude's own denials only mark the tool call failed, once per tool_use_id, whether the system
 * message or the result's `permission_denials` reports it first.
 *
 * Cost: `total_cost_usd` is the process's running total, so a usage draft carries the rise
 * over the highest total seen. A lower total in the same session (a crash result with zeroed
 * fields) adds nothing and lowers nothing. The total starts over only when the vendor session
 * changes: a later `system/init`, a `conversation_reset` (`/clear`) or a result naming another
 * session id.
 *
 * @param {{mode: "plan"|"ask"|"accept-edits", cwd: string, loginMode: "subscription"|"api-key",
 *   keyVar?: string|null, priorCostUsd?: number}} opts `priorCostUsd`: the spend already counted
 *   for a resumed session, which the CLI restores into its running total
 */
export function createClaudeMapper({ mode, cwd, loginMode, keyVar = null, priorCostUsd = 0 }) {
  let started = false;
  /** @type {string|null} */
  let vendorSession = null;
  let lastTotal = count(priorCostUsd) ?? 0;
  let sawResult = false;
  let lastResultFailed = false;
  let calls = 0;
  const denied = new Set();

  /** Record the session `id` names; a different one than before starts the cost total over. */
  const noteSession = (id) => {
    if (!str(id) || id === vendorSession) return;
    if (vendorSession !== null) lastTotal = 0;
    vendorSession = id;
  };

  const deny = (toolCallId, reason) => {
    if (denied.has(toolCallId)) return [];
    denied.add(toolCallId);
    return [
      makeEvent("tool.update", {
        toolCallId,
        status: "failed",
        content: [{ type: "text", text: `denied: ${reason}` }],
      }),
    ];
  };

  function system(m) {
    if (m.subtype === "init") {
      noteSession(m.session_id);
      if (started) return [];
      started = true;
      return [
        makeEvent("session.started", {
          agent: SOURCE,
          model: str(m.model),
          mode,
          cwd,
          loginMode,
          ...(loginMode === "api-key" && keyVar ? { keyVar } : {}),
          vendorSession: str(m.session_id),
          cliVersion: null,
        }),
      ];
    }
    if (m.subtype === "api_retry") {
      const status = count(m.error_status);
      const message = `API retry ${count(m.attempt) ?? "?"} of ${count(m.max_retries) ?? "?"}: ${
        str(m.error) ?? "unknown"
      }${status === null ? "" : ` (HTTP ${status})`}`;
      return [makeEvent("error", { message, code: "api_retry" })];
    }
    if (m.subtype === "permission_denied") {
      const id = str(m.tool_use_id);
      if (!id) return null;
      return deny(id, str(m.decision_reason) || str(m.message) || "no reason reported");
    }
    return null;
  }

  function streamEvent(m) {
    const e = obj(m.event);
    if (!e) return null;
    if (e.type === "content_block_delta") {
      const d = obj(e.delta);
      if (d?.type === "text_delta")
        return str(d.text) ? [makeEvent("message.delta", { role: "assistant", text: d.text })] : [];
      return d && QUIET_DELTAS.has(d.type) ? [] : null;
    }
    return QUIET_STREAM.has(e.type) ? [] : null;
  }

  function toolUse(b) {
    const toolCallId = str(b.id) || `claude-call-${++calls}`;
    const input = obj(b.input) ?? {};
    const out = [makeEvent("tool.call", { toolCallId, tool: str(b.name) || "unknown", input })];
    // TodoWrite is Claude Code's task list: the workspace shows it as the session's plan.
    if (b.name === "TodoWrite" && Array.isArray(input.todos)) {
      const entries = input.todos.flatMap((t) => {
        const todo = obj(t);
        const text = str(todo?.content) || str(todo?.activeForm);
        if (!text) return [];
        const status = Object.hasOwn(PLAN_STATUS, todo.status)
          ? PLAN_STATUS[todo.status]
          : "pending";
        return [{ text, status }];
      });
      out.push(makeEvent("plan", { entries }));
    }
    return out;
  }

  function assistant(m) {
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    const out = [];
    for (const item of content) {
      const b = obj(item);
      if (!b) continue;
      if (b.type === "text") {
        if (str(b.text)) out.push(makeEvent("message", { role: "assistant", text: b.text }));
      } else if (b.type === "thinking") {
        if (str(b.thinking)) out.push(makeEvent("thought", { text: b.thinking }));
      } else if (b.type === "tool_use") out.push(...toolUse(b));
      else if (b.type !== "redacted_thinking") out.push(rawEvent(SOURCE, JSON.stringify(b)));
    }
    // SDKAssistantMessage.error: authentication_failed, billing_error, rate_limit, …
    if (str(m.error))
      out.push(makeEvent("error", { message: `Claude error: ${m.error}`, code: m.error }));
    return out.length ? out : null;
  }

  function toolResultContent(c) {
    if (typeof c === "string") return [{ type: "text", text: c }];
    if (!Array.isArray(c)) return [];
    return c.flatMap((item) => {
      const b = obj(item);
      if (b?.type === "text" && typeof b.text === "string") return [{ type: "text", text: b.text }];
      return str(b?.type) ? [{ type: "text", text: `[${b.type}]` }] : [];
    });
  }

  function user(m) {
    const content = m.message?.content;
    if (!Array.isArray(content)) return null;
    const out = [];
    for (const item of content) {
      const b = obj(item);
      if (b?.type === "tool_result" && str(b.tool_use_id))
        out.push(
          makeEvent("tool.update", {
            toolCallId: b.tool_use_id,
            status: b.is_error === true ? "failed" : "done",
            content: toolResultContent(b.content),
          }),
        );
      // A subagent's or skill's prompt, or a block this mapping does not know.
      else if (item !== null && item !== undefined)
        out.push(rawEvent(SOURCE, JSON.stringify(item)));
    }
    return out.length ? out : null;
  }

  function usage(m) {
    const u = obj(m.usage) ?? {};
    const fields = {};
    for (const [to, from] of [
      ["inputTokens", "input_tokens"],
      ["outputTokens", "output_tokens"],
      ["cacheReadTokens", "cache_read_input_tokens"],
    ])
      if (count(u[from]) !== null) fields[to] = u[from];
    const total = count(m.total_cost_usd);
    let costUsd = null;
    if (total !== null) {
      // Only the rise over the highest total seen is new spend. A lower total in the same
      // session (a zeroed crash result, or an older CLI that restarts a resumed session's total
      // at zero) adds nothing and does not lower the mark, so nothing is ever counted twice.
      costUsd = Math.round(Math.max(0, total - lastTotal) * 1e9) / 1e9;
      lastTotal = Math.max(lastTotal, total);
    }
    return makeEvent("usage", { ...fields, costUsd });
  }

  function result(m) {
    noteSession(m.session_id);
    const out = [];
    // The result's permission_denials is the authoritative list; the system message is
    // best-effort. Each tool call is marked denied once, whichever arrived first.
    const denials = Array.isArray(m.permission_denials) ? m.permission_denials : [];
    for (const item of denials) {
      const d = obj(item);
      if (str(d?.tool_use_id)) out.push(...deny(d.tool_use_id, "no reason reported"));
    }
    const failed = m.is_error === true || (str(m.subtype)?.startsWith("error") ?? false);
    sawResult = true;
    lastResultFailed = failed;
    if (failed) {
      const errors = Array.isArray(m.errors) ? m.errors.filter((x) => str(x)) : [];
      const message = errors.join("; ") || str(m.result) || str(m.subtype) || "the turn failed";
      out.push(makeEvent("error", { message, ...(str(m.subtype) ? { code: m.subtype } : {}) }));
    }
    out.push(usage(m));
    return out;
  }

  function route(m) {
    switch (m.type) {
      case "system":
        return system(m);
      case "stream_event":
        return streamEvent(m);
      case "assistant":
        return assistant(m);
      case "user":
        return user(m);
      case "tool_progress":
        return str(m.tool_use_id)
          ? [makeEvent("tool.update", { toolCallId: m.tool_use_id, status: "running" })]
          : null;
      case "result":
        return result(m);
      case "conversation_reset":
        // SDKConversationResetMessage (`/clear`): the conversation continues under a new id.
        if (!str(m.new_conversation_id)) return null;
        noteSession(m.new_conversation_id);
        return [];
      default:
        return null;
    }
  }

  return {
    /**
     * Drafts for one stdout line. Never throws: a line this mapping does not understand
     * becomes one `raw` draft; a blank line, or one that adds nothing new, none.
     * @param {string} line
     * @returns {EventDraft[]}
     */
    map(line) {
      if (line === undefined || line === null) return [];
      const text = String(line);
      if (!text.trim()) return [];
      try {
        const m = parseObject(text);
        return (m && route(m)) ?? [rawEvent(SOURCE, text)];
      } catch {
        return [rawEvent(SOURCE, text)];
      }
    },
    /**
     * The `session.ended` draft for this process: cancelled after cancel(), failed when the
     * last turn's result was an error, completed on exit 0 after a result, crashed otherwise.
     * @param {{exitCode: number|null, signal?: string|null, cancelled: boolean}} how
     * @returns {EventDraft}
     */
    ended({ exitCode, cancelled }) {
      let reason = "crashed";
      if (cancelled) reason = "cancelled";
      else if (sawResult && lastResultFailed) reason = "failed";
      else if (sawResult && exitCode === 0) reason = "completed";
      return makeEvent("session.ended", {
        reason,
        exitCode: Number.isSafeInteger(exitCode) ? exitCode : null,
        vendorSession,
      });
    },
  };
}

/** A single-consumer async queue of drafts. */
function draftQueue() {
  const items = [];
  let head = 0;
  const waiting = [];
  let closed = false;
  return {
    push(x) {
      if (closed) return;
      const w = waiting.shift();
      if (w) w({ value: x, done: false });
      else items.push(x);
    },
    close() {
      closed = true;
      for (const w of waiting.splice(0)) w({ value: undefined, done: true });
    },
    /** @type {AsyncIterable<EventDraft>} */
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (head < items.length) {
              const value = items[head];
              items[head++] = undefined;
              if (head === items.length) {
                items.length = 0;
                head = 0;
              }
              return Promise.resolve({ value, done: false });
            }
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve) => waiting.push(resolve));
          },
        };
      },
    },
  };
}

/**
 * Start a Claude Code session. Throws before spawning anything when an option or a compliance
 * rule refuses the launch.
 *
 * `events` yields event DRAFTS (src/workspace/events.js) in order, for one consumer, ending with
 * `session.ended`. The prompts the person sends are not echoed as drafts: the caller records
 * them. `send()` writes a follow-up as a stream-json user message; `end()` closes stdin so the
 * CLI exits after its current turn; `cancel()` closes stdin and sends SIGINT, then SIGTERM if
 * the CLI is still running `graceMs` later. Stderr is discarded, never logged.
 *
 * @param {{cwd: string, projectRoot: string, prompt: string,
 *   mode?: "plan"|"ask"|"accept-edits", model?: string, resume?: string, settingsPath?: string,
 *   loginMode?: "subscription"|"api-key", env?: NodeJS.ProcessEnv, spawn?: typeof nodeSpawn,
 *   graceMs?: number, priorCostUsd?: number}} opts `settingsPath`: the broker's private
 *   settings file (FR-008), absolute and outside the project; `priorCostUsd`: see
 *   createClaudeMapper
 * @returns {ClaudeRun}
 */
export function startClaude({
  cwd,
  projectRoot,
  prompt,
  mode = "ask",
  model,
  resume,
  settingsPath,
  loginMode = "subscription",
  env = process.env,
  spawn = nodeSpawn,
  graceMs = CANCEL_GRACE_MS,
  priorCostUsd = 0,
}) {
  if (!MODES.includes(mode)) throw new Error(`mode must be one of: ${MODES.join(", ")}`);
  if (!LOGIN_MODES.includes(loginMode))
    throw new Error(`loginMode must be one of: ${LOGIN_MODES.join(", ")}`);
  if (typeof graceMs !== "number" || !Number.isFinite(graceMs) || graceMs < 0)
    throw new Error("graceMs must be a non-negative number");
  if (count(priorCostUsd) === null) throw new Error("priorCostUsd must be a non-negative number");
  const row = driver(ROW);
  const keyVar = loginMode === "api-key" ? keyVarIn(row, env) : null;
  if (loginMode === "api-key" && !keyVar)
    throw new Error(`An api-key login needs one of ${row.scrub.join(", ")} set`);

  const extraArgs = [];
  for (const [flag, value, name] of [
    ["--model", model, "model"],
    ["--resume", resume, "resume"],
    ["--settings", settingsPath, "settingsPath"],
  ]) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !value) throw new Error(`${name} must be a non-empty string`);
    extraArgs.push(flag, value);
  }
  extraArgs.push("--permission-mode", PERMISSION_MODES[mode]);

  const spec = buildSpec(row, { prompt, cwd, mode: AUTH[loginMode], env, projectRoot, extraArgs });
  const child = spawn(spec.file, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });

  const mapper = createClaudeMapper({ mode, cwd, loginMode, keyVar, priorCostUsd });
  const queue = draftQueue();
  let running = true;
  let inputOpen = true;
  let cancelled = false;
  let finished = false;
  let drained = false;
  /** @type {ClaudeExit|null} */
  let exit = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  /** @type {(r: ClaudeExit) => void} */
  let resolveDone = () => {};
  /** @type {Promise<ClaudeExit>} */
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const finish = (/** @type {ClaudeExit} */ how) => {
    if (finished) return;
    finished = true;
    running = false;
    inputOpen = false;
    if (timer) clearTimeout(timer);
    queue.push(mapper.ended({ ...how, cancelled }));
    queue.close();
    resolveDone(how);
  };

  const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
  lines.on("line", (line) => {
    for (const draft of mapper.map(line)) queue.push(draft);
  });
  lines.on("close", () => {
    drained = true;
    if (exit) finish(exit);
  });
  child.on("exit", () => {
    running = false;
  });
  child.on("close", (code, signal) => {
    running = false;
    exit = { exitCode: typeof code === "number" ? code : null, signal: signal ?? null };
    if (drained) finish(exit);
  });
  child.on("error", (err) => {
    const code = /** @type {any} */ (err)?.code;
    queue.push(
      makeEvent("error", {
        message: `claude could not be started or signalled${code ? `: ${code}` : ""}`,
        code: "spawn",
      }),
    );
    // A process that never started emits no further events.
    if (child.pid === undefined) finish({ exitCode: null, signal: null });
  });
  // Writing after the CLI exits fails with EPIPE; the exit itself is what gets reported.
  child.stdin.on("error", (err) => {
    inputOpen = false;
    const code = /** @type {any} */ (err)?.code;
    if (!finished && !cancelled)
      queue.push(
        makeEvent("error", {
          message: `claude's input closed${code ? `: ${code}` : ""}`,
          code: "stdin",
        }),
      );
  });

  const write = (text, when) =>
    child.stdin.write(
      `${JSON.stringify({
        type: "user",
        message: { role: "user", content: text },
        parent_tool_use_id: null,
        ...(when ? { priority: when } : {}),
      })}\n`,
    );
  write(prompt);

  const closeInput = () => {
    if (!inputOpen) return;
    inputOpen = false;
    child.stdin.end();
  };

  return {
    events: queue.iterable,
    send(text, { when } = {}) {
      if (finished || !running) throw new Error("The session has ended");
      if (!inputOpen)
        throw new Error("The session's input is closed: end() or cancel() was called");
      if (typeof text !== "string" || !text.trim()) throw new Error("send() needs text");
      if (when !== undefined && !WHEN.includes(when))
        throw new Error(`when must be one of: ${WHEN.join(", ")}`);
      write(text, when);
    },
    end() {
      closeInput();
      return done;
    },
    cancel() {
      if (finished || !running || cancelled) return done;
      cancelled = true;
      // The Agent SDK ends the CLI's input before it signals; SIGINT then ends the turn.
      closeInput();
      child.kill("SIGINT");
      timer = setTimeout(() => {
        if (running) child.kill("SIGTERM");
      }, graceMs);
      return done;
    },
    done,
  };
}
