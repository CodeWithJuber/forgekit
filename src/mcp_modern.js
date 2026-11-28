// The parts of MCP 2026-07-28 the cortex server speaks beyond plain tools: a check-in before
// a tool that changes something (Multi Round-Trip Requests, `resultType: "input_required"`),
// the Tasks extension for a long supervised run, and the Skills extension (SEP-2640) that
// serves the plugin's SKILL.md files. Kept apart from cortex_mcp.js so the server stays a
// dispatcher. Everything here is in-memory: one stdio process serves exactly one client.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { BRAND } from "./brand.js";

export const META_CLIENT_CAPS = "io.modelcontextprotocol/clientCapabilities";
export const TASKS_EXT = "io.modelcontextprotocol/tasks";
export const SKILLS_EXT = "io.modelcontextprotocol/skills";

/** Does this request's client declare a capability (or extension) on this request? */
export function clientDeclares(meta, capability) {
  const caps = meta && typeof meta === "object" ? meta[META_CLIENT_CAPS] : undefined;
  if (!caps || typeof caps !== "object") return false;
  if (capability === TASKS_EXT || capability === SKILLS_EXT)
    return Boolean(
      caps.extensions && typeof caps.extensions === "object" && caps.extensions[capability],
    );
  return Boolean(caps[capability]);
}

// ---------------------------------------------------------------------------------------
// Check-in before a tool that changes something.
//
// The tools that install, propose a ledger change or start a run ask the person first when
// the client can show a form (it declared `elicitation`). The answer comes back on a retry
// of the same call with `inputResponses`, and `requestState` carries what was asked. That
// state is HMAC-signed with a key that never leaves this process and binds the tool, a hash
// of its arguments and an expiry, so a client can neither forge an approval nor reuse one
// for different arguments. A client without forms keeps the old behaviour: the host's own
// permission prompt is the check.

/** Tools that change something outside the model's reply, and what to tell the person. */
const CONFIRM = {
  forge_tool_install: (a) =>
    `Install the reviewed tool "${str(a.id)}"${a.version ? ` at version ${str(a.version)}` : ""} for this workspace.`,
  forge_ledger_ratify: (a) =>
    `Record an agent-proposed ratification of ledger claim ${str(a.id)} (not a human ratification).`,
  forge_ledger_retract: (a) =>
    `Propose retracting ledger claim ${str(a.id)}: ${str(a.reason)}. The claim stays live until a human confirms.`,
  forge_harness_run: (a) => `Run a supervised harness task in this worktree: ${str(a.task)}`,
};
const str = (v) => String(v ?? "").slice(0, 240);

export const CONFIRM_TOOLS = Object.keys(CONFIRM);
const STATE_TTL_MS = 5 * 60 * 1000;
const KEY = randomBytes(32);

/** Key-order-independent JSON, so the same arguments always hash the same. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
const argsHash = (args) =>
  createHash("sha256")
    .update(canonical(args ?? {}))
    .digest("hex");
const mac = (body) => createHmac("sha256", KEY).update(body).digest("base64url");

function signState(tool, args, now) {
  const body = Buffer.from(
    JSON.stringify({ t: tool, h: argsHash(args), e: now + STATE_TTL_MS }),
  ).toString("base64url");
  return `${body}.${mac(body)}`;
}

/** "ok", "expired" or "invalid" for a returned requestState and the call it came back on. */
export function checkState(state, tool, args, now = Date.now()) {
  if (typeof state !== "string" || !state.includes(".")) return "invalid";
  const [body, sig] = state.split(".");
  const want = Buffer.from(mac(body));
  const got = Buffer.from(String(sig));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "invalid";
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return "invalid";
  }
  if (payload.t !== tool || payload.h !== argsHash(args)) return "invalid";
  return payload.e < now ? "expired" : "ok";
}

/** The `input_required` result that asks the person to confirm one tool call. */
export function confirmRequest(tool, args, now = Date.now()) {
  return {
    resultType: "input_required",
    inputRequests: {
      confirm: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: CONFIRM[tool](args ?? {}),
          requestedSchema: {
            type: "object",
            properties: {
              confirm: {
                type: "boolean",
                title: "Go ahead",
                description: "Check to let forge-cortex do this now.",
              },
            },
            required: ["confirm"],
          },
        },
      },
    },
    requestState: signState(tool, args, now),
  };
}

/** Did the person accept the check-in? */
export function confirmed(inputResponses) {
  const r = inputResponses && typeof inputResponses === "object" ? inputResponses.confirm : null;
  return Boolean(r && r.action === "accept" && r.content && r.content.confirm === true);
}

// ---------------------------------------------------------------------------------------
// Tasks extension: a supervised run can take minutes, longer than a host waits on one
// call. When the client opts in on the request, the call returns a task at once and the
// client polls `tasks/get`. Finished tasks are kept for TASK_TTL_MS, then forgotten.

const TASK_TTL_MS = 60 * 60 * 1000;
const POLL_MS = 2000;
/** @type {Map<string, any>} */
const tasks = new Map();

function prune(now) {
  for (const [id, t] of tasks) if (now - t.createdMs > TASK_TTL_MS) tasks.delete(id);
}

const taskFields = (t) => ({
  taskId: t.taskId,
  status: t.status,
  ...(t.statusMessage ? { statusMessage: t.statusMessage } : {}),
  createdAt: t.createdAt,
  lastUpdatedAt: t.lastUpdatedAt,
  ttlMs: TASK_TTL_MS,
  pollIntervalMs: POLL_MS,
});

/**
 * Start `run(signal)` as a task and return the CreateTaskResult. `run` resolves to the
 * tool's text; a rejection marks the task failed, an abort marks it cancelled.
 * @param {(signal: AbortSignal) => Promise<string>} run
 */
export function startTask(run, now = Date.now()) {
  prune(now);
  const controller = new AbortController();
  const stamp = new Date(now).toISOString();
  const t = {
    taskId: randomUUID(),
    status: "working",
    createdAt: stamp,
    lastUpdatedAt: stamp,
    createdMs: now,
    controller,
  };
  tasks.set(t.taskId, t);
  const settle = (fields) => {
    if (t.status !== "working") return;
    Object.assign(t, fields, { lastUpdatedAt: new Date().toISOString() });
  };
  Promise.resolve()
    .then(() => run(controller.signal))
    .then(
      (text) =>
        settle(
          controller.signal.aborted
            ? { status: "cancelled", statusMessage: "Cancelled by the client." }
            : {
                status: "completed",
                result: { resultType: "complete", content: [{ type: "text", text: String(text) }] },
              },
        ),
      (err) =>
        settle(
          controller.signal.aborted
            ? { status: "cancelled", statusMessage: "Cancelled by the client." }
            : {
                status: "failed",
                statusMessage: String(err?.message ?? err).slice(0, 300),
                error: { code: -32603, message: String(err?.message ?? err).slice(0, 300) },
              },
        ),
    );
  return { resultType: "task", ...taskFields(t) };
}

const NOT_FOUND = { code: -32602, message: "Failed to retrieve task: Task not found" };

/** Answer tasks/get, tasks/update or tasks/cancel. Returns `{ result }` or `{ error }`. */
export function taskMethod(method, params, now = Date.now()) {
  prune(now);
  const t = tasks.get(String(params?.taskId ?? ""));
  if (!t) return { error: NOT_FOUND };
  if (method === "tasks/get")
    return {
      result: {
        resultType: "complete",
        ...taskFields(t),
        ...(t.status === "completed" ? { result: t.result } : {}),
        ...(t.status === "failed" ? { error: t.error } : {}),
      },
    };
  if (method === "tasks/cancel") {
    // The harness stops at its next checkpoint; the task reads cancelled from now on, and a
    // late result is dropped. Marking it here also covers a cancel that lands before the run
    // has even started, when nothing is listening on the signal yet.
    if (t.status === "working") {
      t.controller.abort();
      Object.assign(t, {
        status: "cancelled",
        statusMessage: "Cancelled by the client.",
        lastUpdatedAt: new Date(now).toISOString(),
      });
    }
    return { result: { resultType: "complete" } };
  }
  // tasks/update: no task of this server ever waits for input, so there is nothing to apply.
  return { result: { resultType: "complete" } };
}

// ---------------------------------------------------------------------------------------
// Skills extension (SEP-2640) and prompts: the plugin's own skills, served read-only from
// global/tools/<name>/. A host that loads plugin skills already has them; these routes are
// for hosts that only speak MCP. URIs are skill://<name>/<file>.

const SKILLS_DIR = join(BRAND.root, "global", "tools");
const MAX_FILE = 256 * 1024;
const MIME = {
  ".md": "text/markdown",
  ".json": "application/json",
  ".txt": "text/plain",
  ".py": "text/x-python",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".sh": "text/x-shellscript",
};

/** The `name:`/`description:` style scalars of a SKILL.md frontmatter block.
 *  @returns {Record<string, string>} */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text));
  /** @type {Record<string, string>} */
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    out[kv[1]] = v;
  }
  return out;
}

function skillNames(dir = SKILLS_DIR) {
  if (!existsSync(dir)) return [];
  // A skill is a real folder holding a regular SKILL.md: a symlinked SKILL.md could point
  // anywhere, so it is not served (lstat does not follow it).
  const isSkillFile = (p) => {
    try {
      return lstatSync(p).isFile();
    } catch {
      return false;
    }
  };
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isSkillFile(join(dir, d.name, "SKILL.md")))
    .map((d) => d.name)
    .sort();
}

function walk(dir, base = dir, out = []) {
  for (const d of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p, base, out);
    else if (d.isFile() && MIME[extname(d.name)]) out.push(relative(base, p).split(sep).join("/"));
  }
  return out;
}

function skillEntry(name, dir = SKILLS_DIR) {
  const home = join(dir, name);
  const text = readFileSync(join(home, "SKILL.md"), "utf8");
  /** @type {Record<string, string>} */
  const fm = { ...frontmatter(text), name };
  return {
    uri: `skill://${name}/SKILL.md`,
    frontmatter: fm,
    resources: walk(home).map((rel) => {
      const buf = readFileSync(join(home, rel));
      return {
        uri: `skill://${name}/${rel}`,
        digest: `sha256:${createHash("sha256").update(buf).digest("hex")}`,
        size: buf.length,
      };
    }),
  };
}

export function listSkills(dir = SKILLS_DIR) {
  return skillNames(dir).map((n) => skillEntry(n, dir));
}

/** Resolve a skill:// URI to a file inside that skill's folder, or null. Never escapes it. */
export function resolveSkillUri(uri, dir = SKILLS_DIR) {
  const m = /^skill:\/\/([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(String(uri ?? ""));
  if (!m || !skillNames(dir).includes(m[1])) return null;
  const rel = m[2];
  if (rel.split("/").some((seg) => seg === ".." || seg === "." || seg === "") || /^[\\/]/.test(rel))
    return null;
  const home = realpathSync(join(dir, m[1]));
  const file = join(home, ...rel.split("/"));
  if (!existsSync(file) || !MIME[extname(file)]) return null;
  const real = realpathSync(file);
  if (!real.startsWith(home + sep) || !statSync(real).isFile()) return null;
  return { name: m[1], file: real };
}

export function getSkill(uri, dir = SKILLS_DIR) {
  const hit = resolveSkillUri(uri, dir);
  if (!hit || !String(uri).endsWith("/SKILL.md")) return null;
  return skillEntry(hit.name, dir);
}

export function readSkillResource(uri, dir = SKILLS_DIR) {
  const hit = resolveSkillUri(uri, dir);
  if (!hit) return null;
  const size = statSync(hit.file).size;
  if (size > MAX_FILE) return null;
  return [
    { uri: String(uri), mimeType: MIME[extname(hit.file)], text: readFileSync(hit.file, "utf8") },
  ];
}

/** Skills as MCP prompts: one prompt per skill whose message is the SKILL.md text. */
export function listSkillPrompts(dir = SKILLS_DIR) {
  return listSkills(dir).map((s) => ({
    name: s.frontmatter.name,
    title: s.frontmatter.name,
    description: String(s.frontmatter.description ?? "").slice(0, 400),
  }));
}

export function getSkillPrompt(name, dir = SKILLS_DIR) {
  const entry = getSkill(`skill://${String(name ?? "")}/SKILL.md`, dir);
  if (!entry) return null;
  const text = readFileSync(join(dir, entry.frontmatter.name, "SKILL.md"), "utf8");
  return {
    description: String(entry.frontmatter.description ?? "").slice(0, 400),
    messages: [{ role: "user", content: { type: "text", text } }],
  };
}
