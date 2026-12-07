// Tool-capable Chat Completions transport. Each dispatch reserves its prompt, output and
// maximum configured price. An ambiguous failure consumes that reservation before fallback.
import { createHash } from "node:crypto";
import { commandLine } from "./brand.js";
import { reserveHarnessSpend } from "./harness_spend.js";

export { harnessSpend } from "./harness_spend.js";

const CMD = commandLine("harness");
const ROUTE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const STRONG_STEPS = new Set(["security", "approval", "decide", "review"]);
const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const MAX_CALLS = 32;

/** Effort levels, lowest first. A step's level is clamped onto the levels its route takes. */
export const HARNESS_EFFORT_LEVELS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
/** The request fields effort can travel in: OpenAI's, and the Anthropic effort setting. */
const EFFORT_FIELDS = ["reasoning_effort", "output_config"];
const [LOW, MEDIUM, HIGH, , MAX] = HARNESS_EFFORT_LEVELS;
const ALL_LEVELS = HARNESS_EFFORT_LEVELS;
const NO_XHIGH = [LOW, MEDIUM, HIGH, MAX];
const BASIC = [LOW, MEDIUM, HIGH];
// What a known route takes, by host and model id. Anything else is unknown and gets no effort
// unless the route declares `effort`, so a request never carries a field its endpoint rejects.
// Claude: the effort docs (platform.claude.com/docs/en/build-with-claude/effort), read
// 2026-11-30. Sonnet 4.5, Haiku 4.5 and older take none.
/** @type {Array<[RegExp, readonly string[]]>} */
const CLAUDE_EFFORT = [
  [/^claude-(?:fable|mythos)-5(?:-[12])?$/, ALL_LEVELS],
  [/^claude-mythos-preview$/, NO_XHIGH],
  [/^claude-opus-(?:5|5-5|4-8|4-7)$/, ALL_LEVELS],
  [/^claude-sonnet-(?:5|5-5)$/, ALL_LEVELS],
  [/^claude-haiku-5-5$/, ALL_LEVELS],
  [/^claude-(?:opus|sonnet)-4-6$/, NO_XHIGH],
  [/^claude-opus-4-5$/, BASIC],
];
// OpenAI reasoning models. Their ranges differ by model and move between releases (some take
// minimal, none or xhigh, some reject one of them), so only low, medium and high, which these
// families all take, are sent; a route can declare more.
/** @type {Array<[RegExp, readonly string[]]>} */
const OPENAI_EFFORT = [
  [/^(?:o3|o3-mini|o4-mini)$/, BASIC],
  [/^gpt-5(?:\.\d+)?(?:-(?:mini|nano|codex|codex-mini))?$/, BASIC],
];
const DATED = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/** The effort a route takes, `{field, levels}`, or null: declared on the route, else known. */
export function harnessRouteEffort(route) {
  if (route.effort === false) return null;
  if (route.effort) return route.effort;
  const host = new URL(route.baseUrl).hostname;
  /** @type {[Array<[RegExp, readonly string[]]>, string|null]} */
  const [table, field] =
    host === "api.anthropic.com"
      ? [CLAUDE_EFFORT, "output_config"]
      : host === "api.openai.com"
        ? [OPENAI_EFFORT, "reasoning_effort"]
        : [[], null];
  const id = route.model.replace(DATED, "");
  const known = table.find(([pattern]) => pattern.test(id));
  return known ? { field, levels: [...known[1]] } : null;
}

/** The highest level a route takes at or below the one asked for, else its lowest; null when
 * nothing was asked or the route takes none. Never above the level asked for unless the route
 * takes nothing lower. */
export function clampHarnessEffort(level, levels) {
  const at = HARNESS_EFFORT_LEVELS.indexOf(level);
  if (at < 0 || !levels?.length) return null;
  const below = levels.filter((l) => HARNESS_EFFORT_LEVELS.indexOf(l) <= at);
  return below.length ? below[below.length - 1] : levels[0];
}

function validateEffort(effort) {
  if (effort === undefined || effort === false) return effort;
  const fail = () => {
    throw new Error(
      `Invalid route effort: expected false or {field: ${EFFORT_FIELDS.join("|")}, levels: [${HARNESS_EFFORT_LEVELS.join(", ")}]}`,
    );
  };
  if (!effort || typeof effort !== "object" || Array.isArray(effort)) fail();
  if (Object.keys(effort).some((k) => k !== "field" && k !== "levels")) fail();
  const { field, levels } = effort;
  if (
    !EFFORT_FIELDS.includes(field) ||
    !Array.isArray(levels) ||
    !levels.length ||
    new Set(levels).size !== levels.length ||
    levels.some((l) => !HARNESS_EFFORT_LEVELS.includes(l))
  )
    fail();
  return { field, levels: HARNESS_EFFORT_LEVELS.filter((l) => levels.includes(l)) };
}

export function defaultHarnessRouting() {
  return {
    routes: [
      {
        id: "local",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5-coder:7b",
        steps: ["*"],
        strength: 1,
        inputUsdPerMillion: 0,
        outputUsdPerMillion: 0,
        maxOutputTokens: 1024,
      },
    ],
  };
}

function positiveInt(value, max) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

function validateRoute(route) {
  if (
    !route ||
    typeof route.id !== "string" ||
    !ROUTE_ID.test(route.id) ||
    typeof route.model !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,199}$/.test(route.model)
  )
    throw new Error("Invalid route id or model");
  const url = new URL(route.baseUrl);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Use a clean HTTPS model URL or a loopback HTTP URL");
  const steps = route.steps ?? ["*"];
  if (
    !Array.isArray(steps) ||
    !steps.length ||
    steps.length > 50 ||
    steps.some((s) => typeof s !== "string" || (s !== "*" && !ROUTE_ID.test(s)))
  )
    throw new Error("Invalid route step list");
  const strength = route.strength ?? 1;
  const maxOutputTokens = route.maxOutputTokens ?? 1024;
  const timeoutMs = route.timeoutMs ?? 30000;
  const limitField = route.limitField ?? "max_tokens";
  if (
    !positiveInt(strength, 10) ||
    !positiveInt(maxOutputTokens, 1000000) ||
    !positiveInt(timeoutMs, 300000) ||
    !["max_tokens", "max_completion_tokens"].includes(limitField)
  )
    throw new Error("Invalid route limits");
  for (const key of ["inputUsdPerMillion", "outputUsdPerMillion"])
    if (!Number.isFinite(route[key]) || route[key] < 0 || route[key] > 1e6)
      throw new Error("Set both model price ceilings per million tokens");
  if (
    route.apiKeyEnv !== undefined &&
    (typeof route.apiKeyEnv !== "string" || !/^[A-Z][A-Z_0-9]{0,95}$/.test(route.apiKeyEnv))
  )
    throw new Error("Invalid API credential variable name");
  const effort = validateEffort(route.effort);
  // All transport settings belong to the content digest. Keep the public slot
  // name separate so reviewers can see which credential they are authorizing.
  // A declared effort joins the digest only when present, so existing pins stay valid.
  const settings = {
    id: route.id,
    model: route.model,
    baseUrl: url.href.replace(/\/+$/, ""),
    apiKeyEnv: null,
    steps: [...new Set(steps)].sort(),
    strength,
    maxOutputTokens,
    timeoutMs,
    limitField,
    inputUsdPerMillion: route.inputUsdPerMillion,
    outputUsdPerMillion: route.outputUsdPerMillion,
    ...(effort === undefined ? {} : { effort }),
  };
  const digest = createHash("sha256").update(JSON.stringify(settings)).digest("hex");
  const envName = route.apiKeyEnv ?? null;
  return {
    ...settings,
    apiKeyEnv: envName,
    fingerprint: envName === null ? digest : `${digest}@${envName}`,
  };
}

export function harnessRouteFingerprint(route) {
  return validateRoute(route).fingerprint;
}

function routeList(routing) {
  if (!Array.isArray(routing?.routes) || !routing.routes.length || routing.routes.length > 32)
    throw new Error("Configure between one and 32 model routes");
  const list = routing.routes.map(validateRoute);
  if (new Set(list.map((r) => r.id)).size !== list.length)
    throw new Error("Duplicate model route id");
  return list;
}

const DEFAULT = validateRoute(defaultHarnessRouting().routes[0]);

function requiresPin(route) {
  const isLocal = new URL(route.baseUrl).hostname;
  // Project-controlled URLs can deliver private context to a remote endpoint (including
  // local forwarding services), or attach arbitrary environment credentials.
  if (
    isLocal === "127.0.0.1" &&
    route.baseUrl === DEFAULT.baseUrl &&
    route.model === DEFAULT.model &&
    route.apiKeyEnv === null &&
    route.inputUsdPerMillion === 0 &&
    route.outputUsdPerMillion === 0
  )
    return false;
  return true;
}

export function describeHarnessRoutes(routing = defaultHarnessRouting()) {
  return routeList(routing).map((route) => ({
    ...route,
    requiresPin: requiresPin(route),
    effort: harnessRouteEffort(route),
  }));
}

function wireTools(tools) {
  return tools.map((t) => {
    const name = t.name;
    if (!TOOL_NAME.test(name)) throw new Error("Invalid model tool name");
    return {
      type: "function",
      function: {
        name,
        description: t.description ?? "",
        parameters: t.inputSchema ?? { type: "object", properties: {} },
      },
    };
  });
}

function wireMessages(messages) {
  return messages.map((m) => {
    if (!["system", "user", "assistant", "tool"].includes(m.role))
      throw new Error("Invalid message role");
    if (m.role === "tool") {
      const id = m.toolCallId ?? m.tool_call_id;
      if (typeof id !== "string" || !id.length) throw new Error("Tool message needs a call id");
      return { role: "tool", tool_call_id: id, content: String(m.content) };
    }
    if (m.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      };
    }
    if (typeof m.content !== "string") throw new Error("Model messages require text content");
    return { role: m.role, content: m.content };
  });
}

function price(route, input, output) {
  return (input * route.inputUsdPerMillion + output * route.outputUsdPerMillion) / 1e6;
}

function limits(route, input, tokens, usd) {
  const inputCost = price(route, input, 0);
  if (tokens <= input || inputCost > usd) return null;
  let output = Math.min(tokens - input, route.maxOutputTokens);
  if (route.outputUsdPerMillion > 0)
    output = Math.min(output, Math.floor(((usd - inputCost) * 1e6) / route.outputUsdPerMillion));
  return output > 0
    ? { input, output, tokens: input + output, costUsd: price(route, input, output) }
    : null;
}

async function readJson(response) {
  if (Number(response.headers.get("content-length")) > MAX_REPLY_BYTES) {
    await response.body?.cancel();
    throw new Error("oversize_reply");
  }
  if (!response.body) throw new Error("empty_reply");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_REPLY_BYTES) throw new Error("oversize_reply");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function message(reply, step) {
  const choice = reply?.choices?.[0];
  if (!choice || ["length", "content_filter"].includes(choice.finish_reason))
    throw new Error("incomplete_reply");
  const m = choice.message;
  if (typeof m !== "object" || m === null) throw new Error("invalid_reply");
  const calls = m.tool_calls;
  if (calls !== undefined && (!Array.isArray(calls) || calls.length > MAX_CALLS))
    throw new Error("invalid_tool_calls");
  if (calls?.length) {
    const ids = new Set();
    return {
      toolCalls: calls.map((c) => {
        if (
          c?.type !== "function" ||
          !TOOL_NAME.test(c.function?.name ?? "") ||
          typeof c.id !== "string" ||
          !ROUTE_ID.test(c.id) ||
          ids.has(c.id) ||
          typeof c.function.arguments !== "string"
        )
          throw new Error("invalid_tool_call");
        ids.add(c.id);
        const args = JSON.parse(c.function.arguments);
        if (!args || Array.isArray(args) || typeof args !== "object")
          throw new Error("invalid_tool_arguments");
        return { id: c.id, name: c.function.name, args };
      }),
    };
  }
  const content = Array.isArray(m.content)
    ? m.content
        .filter((p) => p?.type === "text")
        .map((p) => p.text)
        .join("")
    : m.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("empty_reply");
  const candidate = step === "code" ? unwrapFencedObject(content) : content;
  if (step === "code" && candidate.trimStart().startsWith("{")) {
    let envelope;
    try {
      envelope = JSON.parse(candidate);
    } catch {
      /* An ordinary answer may contain code. */
    }
    if (
      envelope &&
      Object.hasOwn(envelope, "answer") &&
      (Object.hasOwn(envelope, "memoryProposals") || Object.hasOwn(envelope, "skillProposals"))
    ) {
      const proposals = envelope.memoryProposals ?? [];
      const skills = envelope.skillProposals ?? [];
      // Skill proposals are checked in full when stored (harness_skills.js), and only after the
      // run's verification passes; here only their envelope shape is bounded.
      if (
        !Array.isArray(skills) ||
        skills.length > 4 ||
        Buffer.byteLength(JSON.stringify(skills)) > 80000
      )
        throw new Error("invalid_skill_proposals");
      if (
        typeof envelope.answer !== "string" ||
        !envelope.answer.trim() ||
        !Array.isArray(proposals) ||
        proposals.length > 12 ||
        proposals.some(
          (p) =>
            !p ||
            typeof p.text !== "string" ||
            !p.text.trim() ||
            p.text.length > 2000 ||
            !["L1", "L2", "L3"].includes(p.level) ||
            !["episodic", "semantic", "procedural"].includes(p.layer),
        )
      )
        throw new Error("invalid_memory_proposals");
      return {
        finalText: envelope.answer,
        proposals: proposals.map(({ text, level, layer }) => ({ text, level, layer })),
        ...(skills.length ? { skillProposals: skills } : {}),
      };
    }
  }
  return { finalText: content };
}

const FENCE = "```";

/**
 * Claude often wraps its JSON reply in one Markdown fence. When the whole reply, trimmed, is a
 * single fence (optional `json` tag, any case) around text that starts with "{", return the inside;
 * anything else (text outside the fence, a second fence, another tag, no closing fence) comes back
 * unchanged and stays raw text. Linear: one trim, one indexOf, no regular expression.
 * @param {string} content
 * @returns {string}
 */
function unwrapFencedObject(content) {
  const text = content.trim();
  if (!text.startsWith(FENCE) || !text.endsWith(FENCE) || text.length < 2 * FENCE.length)
    return content;
  const inner = text.slice(FENCE.length, text.length - FENCE.length);
  if (inner.includes(FENCE)) return content;
  const nl = inner.indexOf("\n");
  if (nl < 0) return content;
  const tag = inner.slice(0, nl).trim().toLowerCase();
  if (tag !== "" && tag !== "json") return content;
  const body = inner.slice(nl + 1);
  return body.trimStart().startsWith("{") ? body : content;
}

function usageFor(report, route, reserved) {
  const input = report?.prompt_tokens,
    output = report?.completion_tokens;
  if (
    !Number.isSafeInteger(input) ||
    input <= 0 ||
    !Number.isSafeInteger(output) ||
    output <= 0 ||
    !Number.isSafeInteger(input + output) ||
    (report.total_tokens !== undefined && report.total_tokens !== input + output)
  ) {
    return { tokens: reserved.tokens, costUsd: reserved.costUsd, estimated: true };
  }
  return {
    tokens: input + output,
    costUsd: price(route, input, output),
    estimated: false,
    exceeded: input > reserved.input || output > reserved.output,
  };
}

function failure(code, used, attempts, hint = undefined) {
  return Object.assign(new Error(code), {
    code,
    usage: { ...used },
    routeAttempts: attempts,
    ...(hint ? { hint } : {}),
  });
}

/**
 * Operator-facing advice for a route that failed, built from the route's own configuration
 * and the status code only. The provider's response body is never read or kept (it can echo
 * request content), so the advice cannot carry anything the provider sent.
 * @param {{id:string, model:string, baseUrl:string, apiKeyEnv?:string}} route
 * @param {string} status
 */
export function routeFailureHint(route, status) {
  let where = route.baseUrl;
  try {
    const u = new URL(route.baseUrl);
    where = `${u.origin}${u.pathname.replace(/\/$/, "")}`;
  } catch {}
  const at = `route "${route.id}" (model ${route.model} at ${where})`;
  const why = {
    http_404: `${at} answered 404: the endpoint does not serve this model, or the base URL path is wrong (an OpenAI-compatible base URL usually ends in /v1). With Ollama, pull the model first: ollama pull ${route.model}`,
    http_401: `${at} refused the credentials: check the API key variable the route names and that the route is trusted`,
    http_403: `${at} refused the request: check the API key, its permissions and that the route is trusted`,
    http_429: `${at} is rate limiting: wait, raise the limit, or add a second route`,
    timeout_or_cancelled: `${at} did not answer in time`,
    route_credential_missing: `${at} needs its API key in ${route.apiKeyEnv ?? "its key variable"}, which is not set where the harness runs`,
    route_not_trusted: `${at} is a remote route that has not been trusted on this machine`,
    invalid_reply_or_transport: `${at} could not be reached, or did not answer like a Chat Completions endpoint: is the server running at ${where}?`,
  }[status];
  const generic = /^http_5\d\d$/.test(status)
    ? `${at} had a server error (${status}): retry later or add a second route`
    : `${at} failed with ${status}`;
  return (
    `${why ?? generic}. An operator can review routes with \`${CMD} routes\`, fix harness/routing.yaml and run ` +
    `\`${CMD} trust\`; to work without the harness meanwhile, run \`${CMD} supervise off\`.`
  );
}

/** Construct the only model-calling adapter. Remote credentials are resolved only after a
 * route fingerprint matches the operator's private trust list. Chains keep operator order.
 * @param {any} [routing]
 * @param {{env?:NodeJS.ProcessEnv,fetchImpl?:typeof fetch,onRoute?:Function,trustedFingerprints?:string[],root?:string,ceilings?:{dailyUsd:number,projectUsd:number}}} [options]
 */
export function createHarnessModel(
  routing = defaultHarnessRouting(),
  { env = process.env, fetchImpl = fetch, onRoute, trustedFingerprints = [], root, ceilings } = {},
) {
  const routes = routeList(routing);
  const pins = new Set([
    ...trustedFingerprints,
    ...(env.FORGE_HARNESS_TRUSTED_ROUTES ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
  ]);
  const stats = new Map();
  for (const r of routes)
    stats.set(r.id, { calls: 0, failures: 0, latencyMs: 0, costUsd: 0, runs: 0, verified: 0 });
  const chain = routing.chains ?? {};
  for (const names of Object.values(chain)) {
    if (
      !Array.isArray(names) ||
      !names.length ||
      new Set(names).size !== names.length ||
      names.some((n) => !routes.some((r) => r.id === n))
    )
      throw new Error("Routing chain references an unknown or duplicate route");
  }
  /** A step's routes in the order they are tried: its declared chain, else cheapest first. */
  function eligibleFor(step, input) {
    const declared = Object.hasOwn(chain, step) ? chain[step] : undefined;
    let eligible = declared
      ? declared.map((id) => routes.find((r) => r.id === id))
      : routes
          .filter((r) => r.steps.includes("*") || r.steps.includes(step))
          .sort((a, b) => price(a, input, 128) - price(b, input, 128));
    if (STRONG_STEPS.has(step) && eligible.length) {
      const highest = Math.max(...eligible.map((r) => r.strength));
      eligible = eligible.filter((r) => r.strength === highest);
    }
    return eligible;
  }
  const model = async ({
    messages,
    tools = [],
    maxTokens,
    maxCostUsd,
    signal,
    step = "code",
    authorRoute,
    pin,
    pinReason,
    effort,
  }) => {
    if (
      !positiveInt(maxTokens, Number.MAX_SAFE_INTEGER) ||
      !Number.isFinite(maxCostUsd) ||
      maxCostUsd < 0
    )
      throw new Error("A token and spend limit is required for each model call");
    const used = { tokens: 0, costUsd: 0 };
    const attempts = [];
    const schemas = wireTools(tools);
    const history = wireMessages(messages);
    // UTF-8 bytes upper-bound byte-level tokenisation; reserve additional per-message
    // chat template tokens. Custom providers must honour the configured pricing ceiling.
    const input =
      Buffer.byteLength(JSON.stringify({ messages: history, tools: schemas })) +
      128 +
      32 * (history.length + schemas.length);
    let eligible = eligibleFor(step, input);
    if (step === "review" && authorRoute) {
      const author = routes.find((r) => r.id === authorRoute);
      if (!author) throw failure("unknown_author_route", used, attempts);
      eligible = eligible.filter((r) => r.model !== author.model);
    }
    if (pin) {
      if (!pinReason?.trim()) throw failure("model_pin_needs_reason", used, attempts);
      eligible = eligible.filter((r) => r.id === pin);
    }
    let reason = "no_eligible_route";
    /** @type {any} the last route that was tried or skipped, for the operator's hint */
    let lastFailed = null;
    let estimated = false;
    for (const route of eligible) {
      if (signal?.aborted) throw failure("model_cancelled", used, attempts);
      const budget = limits(route, input, maxTokens - used.tokens, maxCostUsd - used.costUsd);
      const authorized = !requiresPin(route) || pins.has(route.fingerprint);
      const key = authorized && route.apiKeyEnv && env[route.apiKeyEnv];
      if (!authorized || (route.apiKeyEnv && !key) || !budget) {
        reason = !authorized
          ? "route_not_trusted"
          : route.apiKeyEnv && !key
            ? "route_credential_missing"
            : "model_budget_exhausted";
        attempts.push({ route: route.id, status: reason, tokens: 0, costUsd: 0, latencyMs: 0 });
        lastFailed = route;
        continue;
      }
      let reservation;
      if (budget.costUsd > 0) {
        if (!root || !ceilings) {
          reason = "project_spend_ceiling";
          attempts.push({ route: route.id, status: reason, tokens: 0, costUsd: 0, latencyMs: 0 });
          continue;
        }
        try {
          reservation = reserveHarnessSpend(root, ceilings, budget.costUsd);
        } catch {
          throw failure("spend_ledger_unavailable", used, attempts);
        }
        if (reservation.reason) {
          reason = reservation.reason;
          attempts.push({ route: route.id, status: reason, tokens: 0, costUsd: 0, latencyMs: 0 });
          continue;
        }
      }
      const started = Date.now();
      const row = stats.get(route.id);
      row.calls++;
      const headers = {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      };
      const timer = AbortSignal.timeout(route.timeoutMs);
      const control = signal ? AbortSignal.any([signal, timer]) : timer;
      let charge = {
        tokens: budget.tokens,
        costUsd: budget.costUsd,
        estimated: true,
        exceeded: false,
      };
      let result;
      let status = "ok";
      // The step's effort on this route: clamped to what it takes, or left out entirely.
      const taken = harnessRouteEffort(route);
      const sent = taken ? clampHarnessEffort(effort, taken.levels) : null;
      const effortField = !sent
        ? {}
        : taken.field === "output_config"
          ? { output_config: { effort: sent } }
          : { reasoning_effort: sent };
      try {
        const res = await fetchImpl(`${route.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          redirect: "error",
          signal: control,
          body: JSON.stringify({
            model: route.model,
            messages: history,
            ...(schemas.length ? { tools: schemas } : {}),
            [route.limitField]: budget.output,
            ...effortField,
          }),
        });
        if (!res.ok) {
          await res.body?.cancel();
          // Invalid input/auth and rate limiting are rejected before generation.
          if ([400, 401, 403, 404, 422, 429].includes(res.status))
            charge = { tokens: 0, costUsd: 0, estimated: false, exceeded: false };
          throw new Error(`http_${res.status}`);
        }
        const data = await readJson(res);
        charge = { ...charge, ...usageFor(data.usage, route, budget) };
        if (charge.exceeded) throw new Error("provider_usage_exceeded_reservation");
        result = message(data, step);
      } catch (err) {
        const safe =
          /^(http_\d{3}|invalid_\w+|empty_reply|oversize_reply|incomplete_reply|provider_usage_exceeded_reservation)$/;
        status = control.aborted
          ? "timeout_or_cancelled"
          : safe.test(err.message)
            ? err.message
            : "invalid_reply_or_transport";
        row.failures++;
      }
      used.tokens += charge.tokens;
      used.costUsd += charge.costUsd;
      estimated ||= charge.estimated;
      const latencyMs = Date.now() - started;
      row.latencyMs += latencyMs;
      row.costUsd += charge.costUsd;
      const attempt = {
        route: route.id,
        status,
        tokens: charge.tokens,
        costUsd: charge.costUsd,
        estimated: charge.estimated,
        latencyMs,
        ...(sent ? { effort: sent } : {}),
      };
      attempts.push(attempt);
      if (reservation) {
        try {
          reservation.settle(charge.costUsd, charge.estimated);
        } catch {
          throw failure("spend_settlement_unavailable", used, attempts);
        }
      }
      onRoute?.(attempt);
      if (charge.exceeded) throw failure(status, used, attempts);
      if (result)
        return {
          ...result,
          ...used,
          usageEstimated: estimated,
          route: route.id,
          routeAttempts: attempts,
          ...(sent ? { effort: sent } : {}),
          ...(pin ? { pin, pinReason } : {}),
        };
      reason = status;
      lastFailed = route;
    }
    throw failure(
      reason,
      used,
      attempts,
      lastFailed ? routeFailureHint(lastFailed, reason) : undefined,
    );
  };
  /** The route a step would try first (its chain's head, else the cheapest that serves it),
   * or null. No call, no trust check: the loop uses it to choose the run's model profile. */
  model.routeFor = (step = "code") => {
    const first = eligibleFor(step, 4096)[0];
    return first ? { id: first.id, model: first.model } : null;
  };
  model.statistics = () => Object.fromEntries([...stats].map(([id, v]) => [id, { ...v }]));
  model.recordVerification = (ok, ids) => {
    for (const id of new Set(ids)) {
      const s = stats.get(id);
      if (s) {
        s.runs++;
        if (ok) s.verified++;
      }
    }
  };
  // Only a single content-addressed model provides a stable identity for earned trust.
  if (
    routes.length === 1 &&
    /@sha256:[a-f0-9]{64}$/.test(routes[0].model) &&
    (!requiresPin(routes[0]) || pins.has(routes[0].fingerprint))
  )
    model.trustIdentity = routes[0].fingerprint;
  return model;
}
