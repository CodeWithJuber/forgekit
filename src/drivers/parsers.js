// One parser per vendor CLI: ONE line of the CLI's stdout in, ONE event of the shared shape
// out. Each parser reads only fields the vendor documents (sources in
// test/fixtures/drivers/README.md) and turns anything else into a `raw` event. A parser never
// throws: its input is another program's output.

/** @typedef {"init"|"text"|"tool"|"usage"|"error"|"result"|"raw"} EventKind */
/**
 * @typedef {{inputTokens: number|null, outputTokens: number|null, cachedTokens: number|null,
 *   costUsd: number|null, turns: number|null}} Usage
 */
/**
 * @typedef {{v: 1, run: string|null, seq: number|null, at: string, driver: string|null,
 *   kind: EventKind, phase: "start"|"end"|null, tool: string|null, summary: string,
 *   usage: Usage|null}} DriverEvent
 */
/** @typedef {{run?: string, seq?: number, driver?: string}} ParseContext */

export const SUMMARY_MAX = 200;
export const EVENT_KINDS = Object.freeze([
  "init",
  "text",
  "tool",
  "usage",
  "error",
  "result",
  "raw",
]);

const str = (x) => (typeof x === "string" ? x : null);
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : null);

function cap(text) {
  const s = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s;
}

/**
 * @param {ParseContext} ctx
 * @param {Partial<DriverEvent>} fields
 * @returns {DriverEvent}
 */
function event(ctx, fields) {
  const c = obj(ctx) ?? {};
  return {
    v: 1,
    run: str(c.run),
    seq: num(c.seq),
    at: new Date().toISOString(),
    driver: str(c.driver),
    kind: fields.kind ?? "raw",
    phase: fields.phase ?? null,
    tool: fields.tool ?? null,
    summary: cap(fields.summary),
    usage: fields.usage ?? null,
  };
}

/** @returns {Usage|null} null when no figure is present */
function usage({ input = null, output = null, cached = null, cost = null, turns = null }) {
  const u = {
    inputTokens: num(input),
    outputTokens: num(output),
    cachedTokens: num(cached),
    costUsd: num(cost),
    turns: num(turns),
  };
  return Object.values(u).some((x) => x !== null) ? u : null;
}

/** A line as a JSON object, or null for anything else (non-JSON, array, scalar, non-string). */
function json(line) {
  if (typeof line !== "string") return null;
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
}

/**
 * The event of last resort: built from literals only, without the context or the mapper that
 * just failed, so producing it cannot throw again.
 * @returns {DriverEvent}
 */
function fallback(line) {
  return {
    v: 1,
    run: null,
    seq: null,
    at: new Date().toISOString(),
    driver: null,
    kind: "raw",
    phase: null,
    tool: null,
    summary: typeof line === "string" ? cap(line) : "",
    usage: null,
  };
}

/** Wrap a mapper so any surprise becomes a `raw` event instead of an exception. */
function safe(map) {
  return (line, ctx) => {
    try {
      const msg = json(line);
      return (
        (msg && map(msg, ctx)) ||
        event(ctx, { kind: "raw", summary: typeof line === "string" ? line : "" })
      );
    } catch {
      return fallback(line);
    }
  };
}

/** Claude Code `-p --output-format stream-json --verbose` (Agent SDK message types). */
export const parseClaudeCode = safe((m, ctx) => {
  if (m.type === "system" && m.subtype === "init")
    return event(ctx, { kind: "init", summary: `session ${str(m.session_id) ?? ""}` });
  if (m.type === "system" && m.subtype === "api_retry")
    return event(ctx, {
      kind: "error",
      summary: `api retry ${num(m.attempt) ?? "?"}: ${str(m.error) ?? "unknown"}`,
    });
  if (m.type === "assistant") {
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    const call = content.find((b) => b?.type === "tool_use");
    const text = content.filter((b) => b?.type === "text" && str(b.text)).map((b) => b.text);
    // Text that comes with a tool call is kept as the summary, not dropped.
    if (call)
      return event(ctx, {
        kind: "tool",
        phase: "start",
        tool: str(call.name),
        summary: text.length ? text.join(" ") : str(call.name),
      });
    if (str(m.error)) return event(ctx, { kind: "error", summary: m.error });
    if (text.length) return event(ctx, { kind: "text", summary: text.join(" ") });
    return null;
  }
  if (m.type === "user") {
    const content = Array.isArray(m.message?.content) ? m.message.content : [];
    const done = content.find((b) => b?.type === "tool_result");
    if (done) return event(ctx, { kind: "tool", phase: "end", summary: str(done.tool_use_id) });
    return null;
  }
  if (m.type === "stream_event") {
    const e = obj(m.event);
    if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && str(e.delta.text))
      return event(ctx, { kind: "text", summary: e.delta.text });
    if (e?.type === "content_block_start" && e.content_block?.type === "tool_use")
      return event(ctx, {
        kind: "tool",
        phase: "start",
        tool: str(e.content_block.name),
        summary: str(e.content_block.name),
      });
    return null;
  }
  if (m.type === "result") {
    const u = obj(m.usage) ?? {};
    const ok = m.subtype === "success" && m.is_error !== true;
    return event(ctx, {
      kind: ok ? "result" : "error",
      summary: ok ? (str(m.result) ?? "") : (str(m.subtype) ?? "error"),
      usage: usage({
        input: u.input_tokens,
        output: u.output_tokens,
        cached: u.cache_read_input_tokens,
        cost: m.total_cost_usd,
        turns: m.num_turns,
      }),
    });
  }
  return null;
});

const CODEX_TEXT_ITEMS = new Set(["agent_message", "reasoning"]);
const CODEX_PHASE = { "item.started": "start", "item.completed": "end" };

/** Codex `exec --json` (thread, turn and item events). */
export const parseCodex = safe((m, ctx) => {
  if (m.type === "thread.started")
    return event(ctx, { kind: "init", summary: `thread ${str(m.thread_id) ?? ""}` });
  if (m.type === "turn.started")
    return event(ctx, { kind: "raw", phase: "start", summary: "turn started" });
  if (m.type === "turn.completed") {
    const u = obj(m.usage) ?? {};
    return event(ctx, {
      kind: "usage",
      phase: "end",
      summary: "turn completed",
      usage: usage({
        input: u.input_tokens,
        output: u.output_tokens,
        cached: u.cached_input_tokens,
      }),
    });
  }
  if (m.type === "turn.failed" || m.type === "error")
    return event(ctx, {
      kind: "error",
      summary: str(m.message) ?? str(m.error?.message) ?? m.type,
    });
  if (typeof m.type === "string" && m.type.startsWith("item.")) {
    const item = obj(m.item);
    const type = str(item?.type);
    if (!type) return null;
    const phase = CODEX_PHASE[m.type] ?? null;
    if (CODEX_TEXT_ITEMS.has(type))
      return event(ctx, { kind: "text", phase, summary: str(item.text) ?? type });
    if (type === "error")
      return event(ctx, { kind: "error", phase, summary: str(item.message) ?? type });
    return event(ctx, { kind: "tool", phase, tool: type, summary: str(item.command) ?? type });
  }
  return null;
});

/** Gemini CLI `-p --output-format stream-json` (init, message, tool_use, tool_result, error, result). */
export const parseGemini = safe((m, ctx) => {
  if (m.type === "init")
    return event(ctx, { kind: "init", summary: `session ${str(m.session_id) ?? ""}` });
  if (m.type === "message")
    return event(ctx, { kind: "text", summary: `${str(m.role) ?? "?"}: ${str(m.content) ?? ""}` });
  if (m.type === "tool_use")
    return event(ctx, {
      kind: "tool",
      phase: "start",
      tool: str(m.tool_name),
      summary: str(m.tool_name),
    });
  if (m.type === "tool_result")
    return event(ctx, {
      kind: "tool",
      phase: "end",
      summary: `${str(m.tool_id) ?? ""} ${str(m.status) ?? ""}`,
    });
  if (m.type === "error") return event(ctx, { kind: "error", summary: str(m.message) ?? "error" });
  if (m.type === "result") {
    const s = obj(m.stats) ?? {};
    return event(ctx, {
      kind: m.status === "success" ? "result" : "error",
      summary: str(m.status) ?? "result",
      usage: usage({ input: s.input_tokens, output: s.output_tokens }),
    });
  }
  return null;
});

/** Kimi `--output-format text`: no documented JSON stream, so a non-blank line is text. */
export function parseKimi(line, ctx) {
  try {
    const text = typeof line === "string" && line.trim();
    return event(ctx, {
      kind: text ? "text" : "raw",
      summary: typeof line === "string" ? line : "",
    });
  } catch {
    return fallback(line);
  }
}

/** Parser name (a driver row's `parser`) → function. */
export const PARSERS = Object.freeze({
  "claude-code": parseClaudeCode,
  codex: parseCodex,
  gemini: parseGemini,
  kimi: parseKimi,
});
