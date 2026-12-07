// forge cortex MCP — a minimal, zero-dependency MCP server (JSON-RPC 2.0 over stdio,
// newline-delimited) that exposes this repo's LEARNED LESSONS to any MCP-capable tool
// (Cursor, Codex, Gemini, Zed…). Claude gets lessons live via hooks; this is how the other
// tools query them on demand. Launched as `forge cortex-mcp`, so the path resolves anywhere.
import { readFileSync } from "node:fs";
import { argv } from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import { lessonsForContext, summary } from "./cortex.js";
import {
  answerOf,
  CHECKIN_TOOLS,
  formElicitation,
  inputRequired,
  issueState,
  notWritten,
  preview,
  verifyState,
} from "./cortex_checkin.js";
import {
  parseSkillUri,
  readSkillResource,
  SKILL_RESOURCE_TEMPLATES,
  SKILLS_EXTENSION,
  servedSkills,
  skillEntry,
  skillPrompt,
  skillPrompts,
  skillResources,
} from "./cortex_skills.js";
import {
  runInWorker,
  runsAsTask,
  TASKS_EXTENSION,
  TaskTable,
  tasksDeclared,
} from "./cortex_tasks.js";
import { report as costReport } from "./cost_report.js";
import { dashData, dashSummary } from "./dash.js";
import { diagnose } from "./diagnose.js";
import { doctor } from "./doctor.js";
import { EVIDENCE_TOOLS, evidenceTool } from "./evidence_tools.js";
import { mcpInstructions } from "./orient.js";
import { assessTask, clarifyBlock, preflightRepo } from "./preflight.js";
import { routeTask } from "./route.js";
import { decompose } from "./scope.js";
import { predictImpact, substrateCheck } from "./substrate.js";
import { epochDay } from "./util.js";

const PKG_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  } catch {
    return "0.0.0";
  }
})();

const root = process.env.FORGE_ROOT || process.cwd();
const today = epochDay;

// The tool registry lives in mcp_tools.js as pure data — docs_check.js reconciles
// docs against it without importing this server. Re-exported for compatibility.
import { isReadOnlyTool, TOOLS } from "./mcp_tools.js";

export { TOOLS };

/** The tools this server lists: all of them, or only the harness pair in a supervised project. */
async function listedTools() {
  const { nativeHarnessPolicy } = await import("./harness_config.js");
  return nativeHarnessPolicy(root)
    ? TOOLS.filter((t) => t.name === "forge_harness_run" || t.name === "forge_harness_status")
    : TOOLS;
}

/** Cap on one result inside a forge_batch reply, so ten big answers can't flood the host. */
const BATCH_RESULT_CAP = 20_000;

/** Run one tool and return its text, or null for a name no tool has. Exported for the task
 *  worker (cortex_task_worker.js), which runs a long call off the main thread. `options.signal`
 *  cancels a supervised run started as a task. */
export async function callTool(name, args = {}, host = undefined, options = {}) {
  if (name === "forge_harness_run" || name === "forge_harness_status") {
    const { harnessMcp } = await import("./harness_mcp.js");
    return harnessMcp(root, name, args, host, options);
  }
  const { nativeHarnessPolicy } = await import("./harness_config.js");
  if (nativeHarnessPolicy(root))
    throw new Error("Supervised project: use forge_harness_run or forge_harness_status");
  if (name === "forge_batch") {
    // Code Mode's "one step, many tool calls" for hosts that lack it — limited to tools
    // that change nothing, so a batch can never hide a write from the host's prompt.
    const calls = Array.isArray(args.calls) ? args.calls : [];
    if (calls.length === 0 || calls.length > 10) throw new Error("forge_batch takes 1 to 10 calls");
    const results = await Promise.all(
      calls.map(async (call) => {
        const tool = String(call?.name ?? "");
        if (!isReadOnlyTool(tool))
          return { name: tool, ok: false, error: "refused: not a read-only forge-cortex tool" };
        try {
          const out = await callTool(tool, call.arguments ?? {}, host);
          if (out === null) return { name: tool, ok: false, error: "unknown tool" };
          const text = String(out);
          return {
            name: tool,
            ok: true,
            output:
              text.length > BATCH_RESULT_CAP
                ? `${text.slice(0, BATCH_RESULT_CAP)}\n… [truncated ${text.length - BATCH_RESULT_CAP} chars — call ${tool} alone for all of it]`
                : text,
          };
        } catch (err) {
          return { name: tool, ok: false, error: String(err?.message ?? err).slice(0, 300) };
        }
      }),
    );
    return JSON.stringify({ results }, null, 2);
  }
  if (EVIDENCE_TOOLS.some((tool) => tool.name === name)) return evidenceTool(root, name, args);
  if (name === "forge_memory_decide") {
    const { jevMemoryTool } = await import("./jev_memory_tools.js");
    const { assembleWorking } = await import("./jev_memory_forge.js");
    return jevMemoryTool(root, name, args, { assembleWorking });
  }
  if (name === "cortex_lessons") {
    const files = args.files ?? [];
    const symbols = args.symbols ?? [];
    const { block } = lessonsForContext(
      root,
      { files, symbols, keywords: [...files, ...symbols] },
      { nowDay: today() },
    );
    return block || "No lessons recorded for these files/symbols yet.";
  }
  if (name === "cortex_status") return JSON.stringify(summary(root, today()), null, 2);
  if (name === "preflight_check") {
    const r = preflightRepo(root, String(args.task ?? ""));
    return clarifyBlock(r) || "All clear — everything this task names is grounded in the codebase.";
  }
  if (name === "route_task") {
    const rec = routeTask(root, String(args.task ?? ""));
    // routeTask names a tier; the concrete id is resolved here, as `forge route` does, so an
    // agent is told the model it would actually call rather than the shipped snapshot.
    // Best-effort: the resolver falls back to the snapshot when no catalog answers.
    let model = rec.model.name;
    try {
      const { describeResolution, resolveTierModel } = await import("./model_tiers.js");
      const { activeProvider } = await import("./providers.js");
      const resolved = resolveTierModel(rec.key, { root, provider: activeProvider(root) });
      if (resolved) model = `${resolved.id} (${describeResolution(resolved)})`;
    } catch {}
    return `Recommended: ${model} (${rec.tier}). complexity ${rec.score.toFixed(2)}${rec.reasons.length ? ` — ${rec.reasons.join(", ")}` : ""}.`;
  }

  if (name === "assumption_gate")
    return JSON.stringify(assessTask(String(args.task ?? "")), null, 2);
  if (name === "predict_impact")
    return JSON.stringify(
      predictImpact(root, String(args.target ?? ""), {
        threshold: Number(args.threshold ?? 0.1),
      }),
      null,
      2,
    );
  if (name === "substrate_check")
    return JSON.stringify(substrateCheck(root, String(args.task ?? "")), null, 2);
  if (name === "scope_files") {
    const d = decompose(root, args.files ?? []);
    return JSON.stringify(d, null, 2);
  }
  if (name === "forge_cost") return JSON.stringify(costReport(root), null, 2);
  if (name === "forge_cache") {
    if (args.form === "prefix") {
      const { prefixCheck } = await import("./cache_prefix.js");
      return JSON.stringify(prefixCheck({ root }), null, 2);
    }
    const { cacheReport } = await import("./cache_report.js");
    const days = Number.isInteger(args.days) && args.days >= 1 && args.days <= 365 ? args.days : 7;
    return JSON.stringify(cacheReport({ root, days }), null, 2);
  }
  if (name === "forge_dash_data") return JSON.stringify(dashData(root), null, 2);
  if (name === "forge_dash_summary") return JSON.stringify(dashSummary(root), null, 2);
  if (name === "forge_brain") {
    try {
      const { brainStore, list, buildIndex } = await import("./brain.js");
      const store = brainStore(root);
      const idx = buildIndex(store);
      const items = list(store);
      return JSON.stringify({ items, indexed: idx.indexed, overflow: idx.overflow }, null, 2);
    } catch {
      return "No brain store found — run `forge remember` to start.";
    }
  }
  if (name === "forge_ledger_query") {
    try {
      const { loadClaims, recordUse, repoLedger, retractionProposals } = await import(
        "./ledger_store.js"
      );
      const { retrieve, claimText } = await import("./ledger.js");
      const { claimSim, simLabel } = await import("./embed.js");
      const dir = repoLedger(root);
      const q = String(args.query ?? "");
      const claims = loadClaims(dir);
      // This server is long-lived, so it may build the embeddings tier's ANN index (in
      // bounded slices, embed.js ANN_BUILD_BUDGET_MS) and keeps it in memory between calls.
      // A one-shot `forge ledger query` only uses an index that is already complete.
      const sim = claimSim(root, q, claims, claimText, { buildIndex: true });
      const ranked = retrieve(q, claims, { nowDay: today(), budget: 8, sim });
      recordUse(
        dir,
        ranked.map((r) => r.claim.id),
        { via: "mcp.query", t: today() },
      );
      const pending = retractionProposals(claims);
      return JSON.stringify(
        {
          sim: simLabel(sim),
          results: ranked.map((r) => ({
            id: r.claim.id,
            kind: r.claim.kind,
            score: r.score,
            text: claimText(r.claim).slice(0, 200),
            // An agent proposed retracting this claim; it stays live until a human confirms.
            ...(pending.has(r.claim.id)
              ? { pendingRetraction: pending.get(r.claim.id).map((p) => p.reason) }
              : {}),
          })),
        },
        null,
        2,
      );
    } catch {
      return "No ledger claims found.";
    }
  }
  if (name === "forge_diagnose") {
    const r = diagnose(root, {
      errorText: String(args.errorText ?? ""),
      file: args.file,
      symbol: args.symbol,
      task: args.task,
    });
    return JSON.stringify(r, null, 2);
  }
  if (name === "forge_doctor") {
    const { results, failed } = doctor({ targetRoot: root });
    return JSON.stringify({ results, failed }, null, 2);
  }
  if (name === "forge_provider_status") {
    const { activeProvider, providerStatus, listDetectedProviders } = await import(
      "./providers.js"
    );
    const prov = activeProvider(root);
    const status = providerStatus(root);
    const detected = listDetectedProviders();
    return JSON.stringify(
      {
        active: {
          name: prov.name,
          type: prov.type,
          label: prov.label || prov.name,
          baseUrl: prov.baseUrl,
          autoDetected: Boolean(prov._autoDetected),
          source: prov._source || null,
        },
        checks: status.checks,
        availableProviders: detected,
        envScan: status.envScan,
      },
      null,
      2,
    );
  }
  if (name === "forge_remember") {
    const { brainStore } = await import("./brain.js");
    const { rememberVerified } = await import("./remember_verified.js");
    const store = brainStore(root);
    // Report what the store actually did: it REFUSES secret-shaped content, and saying
    // "Remembered" over a refusal taught the caller a fact that was never stored. Jev's
    // semantic layer (opt-in) may also refuse a one-off or skip a duplicate — say so too.
    const r = rememberVerified(root, String(args.name ?? ""), String(args.body ?? ""), {
      force: args.force === true,
    });
    if (!r.ok)
      return r.refused
        ? `Not remembered — ${r.reason}. Call again with force: true to store it anyway.`
        : `Not remembered — ${r.reason ?? "the store refused the write"}.`;
    if (r.duplicate) return `Not stored again — ${r.reason}.`;
    const other = r.superseded ?? r.contradicts;
    const note = r.superseded
      ? ` Archived the contradicted fact "${other.name ?? other.id.slice(0, 8)}".`
      : r.contradicts
        ? ` It contradicts "${other.name ?? other.id.slice(0, 8)}", which was kept because ${r.kept}.`
        : "";
    return `Remembered "${args.name}" in ${store}.${note}`;
  }
  if (name === "collide_check") {
    const { collideReport } = await import("./collide.js");
    const files = Array.isArray(args.files) ? args.files.map(String) : [];
    return JSON.stringify(collideReport(root, { files }), null, 2);
  }
  if (name === "rank_code") {
    const { rankReport } = await import("./rank.js");
    return JSON.stringify(
      rankReport(root, { top: Number(args.top ?? 15) || 15, task: args.task }),
      null,
      2,
    );
  }
  if (name === "dep_check") {
    const { depgateDecision, parseVetArg, vetPackages } = await import("./depgate.js");
    if (typeof args.command === "string" && args.command.trim()) {
      // An explicit question always gets an answer, even with the guard switched off.
      const env = { ...process.env, FORGE_DEPGATE: "1" };
      const d = await depgateDecision({ command: args.command, cwd: root, env, cache: null });
      return JSON.stringify(d, null, 2);
    }
    const asked = Array.isArray(args.packages) ? args.packages.map(String) : [];
    const specs = asked.map(parseVetArg);
    const results = await vetPackages(specs.filter((s) => s !== null));
    const notPackages = asked.filter((_, i) => !specs[i]);
    return JSON.stringify({ results, notPackages }, null, 2);
  }
  // The two agent-callable ledger WRITES act as the agent, never as the human: both are
  // stamped `agent:mcp` (not gitAuthor()), neither changes any claim's confidence, and
  // neither is final — a human ratifies or retracts with `forge ledger ratify|retract`.
  if (name === "forge_ledger_ratify") {
    const { ratify, repoLedger, MCP_AUTHOR } = await import("./ledger_store.js");
    const r = ratify(repoLedger(root), String(args.id ?? ""), {
      author: MCP_AUTHOR,
      agent: "mcp",
      note: "agent-proposed via MCP — not a human ratification",
      t: today(),
    });
    if (!r.ok) return `No claim matching "${args.id}" (unknown or ambiguous prefix).`;
    return `Recorded an agent-proposed ratification of ${r.ratifies} as decision ${r.decisionId} (author ${MCP_AUTHOR}). This is not a human ratification and does not change the claim's confidence — a human ratifies with \`forge ledger ratify <id>\`.`;
  }
  if (name === "forge_ledger_retract") {
    const { proposeRetraction, repoLedger, FULL_ID_RE } = await import("./ledger_store.js");
    const id = String(args.id ?? "").trim();
    if (!FULL_ID_RE.test(id))
      return `Refused: forge_ledger_retract needs one full 64-character claim id (got "${id}") — prefixes are never accepted, so a retraction can't land on a claim nobody named. forge_ledger_query returns full ids.`;
    const r = proposeRetraction(repoLedger(root), id, {
      reason: String(args.reason ?? ""),
      t: today(),
    });
    if (!r.ok) return `No claim matching "${id}".`;
    return `Proposed retraction of claim ${id} (proposal ${r.proposalId}, author agent:mcp): ${args.reason}. The claim stays live until a human confirms with \`forge ledger retract ${id} --reason "…"\`.`;
  }
  return null;
}

// MCP revisions this server speaks. From 2026-07-28 the protocol is stateless: there is no
// `initialize` handshake and no session, and each request names its revision, client and
// capabilities in `_meta`. Earlier revisions open with the handshake. The specification's
// compatibility matrix gives "modern client, legacy server" as a failure, so a server that
// answered only the handshake would stop working for hosts that drop it. Both are served.
export const MODERN_VERSIONS = ["2026-07-28"];
// 2025-03-26 is absent on purpose: that revision obliges a server to accept JSON-RPC batches,
// which this line-per-message server does not. A client asking for it gets the fallback.
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2024-11-05"];
const LEGACY_FALLBACK = "2024-11-05";
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT = "io.modelcontextprotocol/clientInfo";
const META_SERVER = "io.modelcontextprotocol/serverInfo";
const META_CAPS = "io.modelcontextprotocol/clientCapabilities";
// -32020..-32099 is the range the specification reserves for itself.
const MISSING_CLIENT_CAPABILITY = -32021;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

// What this server offers. Prompts and resources are the package's and the repository's
// skills (cortex_skills.js); neither list changes while the server runs in a way it would
// announce, and there is nothing to subscribe to. A modern client is told about the skills and
// tasks extensions in `extensions`; a handshake-era client has no such field, so the skills
// extension goes under `experimental`, and tasks are never offered to it.
const serverCapabilities = () => ({
  tools: {},
  prompts: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  extensions: { [SKILLS_EXTENSION]: {}, [TASKS_EXTENSION]: {} },
});
// Claude Code already loads these skills from the plugin, so offering them again as prompts
// would list every skill twice there; other handshake-era hosts get them as prompts.
const legacyCapabilities = (host) => ({
  tools: {},
  ...(host === "claude" ? {} : { prompts: { listChanged: false } }),
  resources: { subscribe: false, listChanged: false },
  experimental: { [SKILLS_EXTENSION]: {} },
});

const SKILL_METHODS = new Set([
  "prompts/list",
  "prompts/get",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "skills/list",
  "skills/get",
]);
const TASK_METHODS = new Set(["tasks/get", "tasks/update", "tasks/cancel"]);

/** How a task runs. A supervised run stays in this process and stops at its next checkpoint
 *  when cancelled: terminating a worker would orphan the subprocesses the run started. Every
 *  other long tool runs in a worker thread. */
const taskRunner = (call) => {
  if (call.tool !== "forge_harness_run") return runInWorker(call);
  const stop = new AbortController();
  const promise = callTool(call.tool, call.args, call.host, { signal: stop.signal }).then((text) =>
    String(text ?? ""),
  );
  return { promise, cancel: () => stop.abort() };
};

let defaultTasks;
/** The task table of this server process: the session's, or one shared by in-process callers. */
const taskTable = (session) =>
  session.tasks ?? (defaultTasks ??= new TaskTable({ root, run: taskRunner }));

/** A supervised project answers only the harness pair, so nothing else becomes a task there. */
async function supervised() {
  try {
    const { nativeHarnessPolicy } = await import("./harness_config.js");
    return Boolean(nativeHarnessPolicy(root));
  } catch {
    return true;
  }
}

// Cache hints every modern list and discovery result must carry. The listed tools follow
// this checkout's harness activation, which can change between two calls, and this server
// pushes no change notice: 0 ("stale at once") is the only freshness it can promise.
// "private" because the answer depends on the local user's checkout.
const NO_CACHE = { ttlMs: 0, cacheScope: "private" };

/** Host identity is a compatibility hint only. It grants no permissions. */
function hostOf(clientName) {
  const client = String(clientName ?? "").toLowerCase();
  return /^(kimi|codex|claude|gemini|cursor|copilot)(?:$|[- _])/i.exec(client)?.[1];
}

/** When to reach for which tool. Hosts that defer tool schemas show the model only the tool
 *  names and this text. Discovery never fails over it: unreadable harness state means no
 *  instructions here, and tools/list reports the problem. */
async function serverInstructions() {
  try {
    return mcpInstructions((await listedTools()).map((t) => t.name));
  } catch {
    return "";
  }
}

/**
 * tools/call. A modern request may first get a check-in (cortex_checkin.js) when the tool
 * writes durable state and the client can show a form, and may be answered with a task handle
 * (cortex_tasks.js) when the tool can run long and the client declared the tasks extension.
 * Without those declarations the call runs at once, exactly as before.
 */
async function toolsCall(ctx) {
  const { params, modern, meta, caps, host, session, reply, fail, done } = ctx;
  const name = params?.name;
  const args = params?.arguments;
  // A supervised project refuses these tools anyway: nobody is asked about a call that fails.
  // The harness run is the exception, the one tool such a project serves. Claude Code is left
  // out: its own permission prompt and `--allowedTools` already decide every MCP tool call, and
  // in `claude -p` it declares forms but refuses each one, which would override a tool the
  // person explicitly allowed. Like not declaring forms, skipping it grants nothing new.
  const harnessRun = name === "forge_harness_run";
  if (
    modern &&
    host !== "claude" &&
    CHECKIN_TOOLS.includes(name) &&
    (harnessRun || !(await supervised()))
  ) {
    const elicit = formElicitation(caps);
    const hasState = params?.requestState !== undefined;
    // Answers count even from a client that stopped declaring elicitation: a retry carrying a
    // decline must never be read as "no check-in, run it".
    if (elicit || hasState || params?.inputResponses !== undefined) {
      const call = { tool: name, args, principal: String(meta?.[META_CLIENT]?.name ?? "") };
      let accepted = false;
      if (hasState) {
        const v = verifyState(params.requestState, call);
        if (!v.ok)
          return fail(
            -32602,
            `Refused: ${v.reason}. Nothing was written; call ${name} again without requestState to be asked again.`,
          );
        const answer = answerOf(params.inputResponses);
        if (answer === "invalid")
          return fail(
            -32602,
            "inputResponses.confirm must be an elicitation result with action accept, decline or cancel",
          );
        if (answer === "decline")
          return reply(
            notWritten(`Not written — the person declined ${name}. Nothing was changed.`),
          );
        if (answer === "cancel")
          return reply(
            notWritten(
              `Not written — the confirmation for ${name} was cancelled. Nothing was changed.`,
            ),
          );
        accepted = answer === "accept";
      }
      if (!accepted) {
        if (!elicit)
          return reply(
            notWritten(
              `Refused: ${name} arrived with a confirmation answer but no confirmation this client can be asked for (it did not declare elicitation) — nothing was written.`,
            ),
          );
        const asked = await preview(root, name, args);
        if (asked?.refuse) return reply(notWritten(asked.refuse));
        if (asked) return reply(inputRequired(asked.message, issueState(call)));
        // null: whatever the answer, this call writes nothing; it runs and says so itself.
      }
    }
  }
  if (
    modern &&
    tasksDeclared(caps) &&
    runsAsTask(name, args) &&
    (harnessRun || !(await supervised()))
  ) {
    const table = taskTable(session);
    const task = table.create(name, args ?? {}, host);
    if (task) return reply({ resultType: "task", ...table.view(task) });
  }
  let text;
  try {
    text = await callTool(name, args, host);
  } catch (err) {
    // A throwing handler (unwritable .forge, corrupt store, …) must still ANSWER — a
    // request with no reply leaves the MCP client waiting until its own timeout.
    return fail(-32603, `tool ${name} failed: ${String(err?.message ?? err).slice(0, 300)}`);
  }
  if (text === null) return fail(-32602, `unknown tool: ${name}`);
  return reply({ ...done, content: [{ type: "text", text }] });
}

/** prompts/*, resources/* and skills/*: the skills catalog in its three shapes. */
function skillsRequest(ctx) {
  const { method, params, modern, reply, fail, done } = ctx;
  const listed = (result) => reply(modern ? { ...done, ...result, ...NO_CACHE } : result);
  // Every list fits one page; a cursor can only be one this server never issued.
  if (method.endsWith("/list") && params?.cursor !== undefined)
    return fail(-32602, "invalid cursor: this server returns every entry on one page");
  if (method === "skills/list")
    return listed({ skills: servedSkills(root).map((s) => skillEntry(s)) });
  if (method === "skills/get") {
    const parsed = parseSkillUri(params?.uri);
    const [skill] =
      parsed?.rel === "SKILL.md" ? servedSkills(root, { only: parsed.name }) : [undefined];
    if (!skill) return fail(-32602, `unknown skill: ${String(params?.uri).slice(0, 200)}`);
    return listed({ skill: skillEntry(skill) });
  }
  if (method === "resources/list") return listed({ resources: skillResources(servedSkills(root)) });
  if (method === "resources/templates/list")
    return listed({ resourceTemplates: SKILL_RESOURCE_TEMPLATES.map((t) => ({ ...t })) });
  if (method === "resources/read") {
    const contents = readSkillResource(root, params?.uri);
    if (!contents) return fail(-32602, `unknown resource: ${String(params?.uri).slice(0, 200)}`);
    return listed({ contents: [contents] });
  }
  if (method === "prompts/list") return listed({ prompts: skillPrompts(servedSkills(root)) });
  // prompts/get
  const name = params?.name;
  const given = params?.arguments;
  if (given !== undefined && (given === null || typeof given !== "object" || Array.isArray(given)))
    return fail(-32602, "prompt arguments must be an object of strings");
  const task = given?.task;
  if (task !== undefined && typeof task !== "string")
    return fail(-32602, "the task argument must be a string");
  const prompt =
    typeof name === "string"
      ? skillPrompt(servedSkills(root, { only: name }), name, task ?? "")
      : null;
  if (!prompt) return fail(-32602, `unknown prompt: ${String(name).slice(0, 200)}`);
  return reply({ ...done, ...prompt });
}

/** tasks/get, tasks/update, tasks/cancel — only for a client that declared the extension. */
function tasksRequest(ctx) {
  const { method, params, modern, caps, session, reply, fail, done } = ctx;
  // Handshake-era clients are never given a task; these methods do not exist for them.
  if (!modern) return fail(-32601, `unknown method: ${method}`);
  if (!tasksDeclared(caps))
    return fail(
      MISSING_CLIENT_CAPABILITY,
      `Missing required client capability: declare the ${TASKS_EXTENSION} extension in ${META_CAPS}`,
    );
  const taskId = params?.taskId;
  if (typeof taskId !== "string" || !taskId)
    return fail(-32602, "taskId must be a non-empty string");
  const table = taskTable(session);
  const unknown = () => fail(-32602, `unknown or expired task: ${taskId.slice(0, 64)}`);
  if (method === "tasks/get") {
    const task = table.get(taskId);
    return task ? reply({ ...done, ...task }) : unknown();
  }
  if (method === "tasks/update") {
    const responses = params?.inputResponses;
    if (!responses || typeof responses !== "object" || Array.isArray(responses))
      return fail(-32602, "inputResponses must be an object");
    return table.update(taskId) ? reply({ ...done }) : unknown();
  }
  return table.cancel(taskId) ? reply({ ...done }) : unknown();
}

/** Handle one JSON-RPC message; returns a response object, or null for notifications. */
export async function handle(msg, session = { host: undefined }) {
  const { id, method, params } = msg;
  if (id === undefined || String(method).startsWith("notifications/")) return null;
  const meta =
    params && typeof params === "object" && !Array.isArray(params) && params._meta
      ? params._meta
      : undefined;
  const declared = meta && typeof meta === "object" ? meta[META_VERSION] : undefined;
  // A request is modern when it names its revision, or is the one method only a modern
  // client sends. Everything else keeps the handshake-era behaviour byte for byte.
  const modern = declared !== undefined || method === "server/discover";
  if (declared !== undefined && !MODERN_VERSIONS.includes(declared)) {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION,
        message: "Unsupported protocol version",
        data: { supported: SUPPORTED_VERSIONS, requested: String(declared).slice(0, 64) },
      },
    };
  }
  // No session exists in the modern protocol, so the host hint is read off each request.
  const host = modern ? hostOf(meta?.[META_CLIENT]?.name) : session.host;
  const done = modern ? { resultType: "complete" } : {};
  // Client capabilities, too, arrive on every modern request and hold for that request only.
  const caps = modern && meta && typeof meta === "object" ? meta[META_CAPS] : undefined;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  const ctx = { method, params, modern, meta, caps, host, session, reply, fail, done };

  if (method === "server/discover") {
    const instructions = await serverInstructions();
    return reply({
      ...done,
      supportedVersions: SUPPORTED_VERSIONS,
      capabilities: serverCapabilities(),
      _meta: { [META_SERVER]: { name: "forge-cortex", version: PKG_VERSION } },
      ...(instructions ? { instructions } : {}),
      ...NO_CACHE,
    });
  }
  if (method === "initialize") {
    session.host = hostOf(params?.clientInfo?.name);
    const instructions = await serverInstructions();
    // The handshake rule: answer with the revision asked for when it is one this server
    // speaks, otherwise with one it does. The fallback is the oldest, which every client
    // that still performs a handshake accepts.
    const asked = params?.protocolVersion;
    return reply({
      protocolVersion: LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_FALLBACK,
      capabilities: legacyCapabilities(session.host),
      serverInfo: { name: "forge-cortex", version: PKG_VERSION },
      ...(instructions ? { instructions } : {}),
    });
  }
  // The handshake-era liveness check. 2026-07-28 removed it, so a modern request for it
  // falls through to "unknown method" like any other.
  if (method === "ping" && !modern) return reply({});
  if (method === "tools/list") {
    // TOOLS is a fixed table, so the order is the same on every call. The specification
    // asks for that so a host's prompt cache survives a re-list.
    const tools = await listedTools();
    return reply(modern ? { ...done, tools, ...NO_CACHE } : { tools });
  }
  if (method === "tools/call") return toolsCall(ctx);
  if (SKILL_METHODS.has(method)) {
    try {
      return skillsRequest(ctx);
    } catch (err) {
      return fail(-32603, `${method} failed: ${String(err?.message ?? err).slice(0, 300)}`);
    }
  }
  if (TASK_METHODS.has(method)) return tasksRequest(ctx);
  return fail(-32601, `unknown method: ${method}`);
}

export function serve(input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input });
  const session = { host: undefined, tasks: new TaskTable({ root, run: taskRunner }) };
  // With the client gone nobody can poll a task, so running ones stop and are recorded failed.
  rl.on("close", () => session.tasks.shutdown());
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return; // ignore malformed frames
    }
    handle(msg, session)
      .then((res) => {
        if (res) output.write(`${JSON.stringify(res)}\n`);
      })
      .catch((err) => {
        // Last line of defence: anything handle() itself throws still gets a reply for a
        // request (id present); notifications stay silent per JSON-RPC.
        if (msg?.id === undefined) return;
        output.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32603, message: String(err?.message ?? err).slice(0, 300) },
          })}\n`,
        );
      });
  });
}

// Only start the server when run directly (`forge cortex-mcp` / `node src/cortex_mcp.js`),
// not when imported by tests — nor inside a task worker, which sees the parent's argv.
if (isMainThread && argv[1] && fileURLToPath(import.meta.url) === argv[1]) serve();
