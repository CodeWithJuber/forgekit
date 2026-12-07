// forge harness map — the coding-agent harness as a coverage report. It takes the common
// picture of a harness (an interactive front, a headless core with a context window, an agent
// loop and modules, a remote runtime with triggers, and evals and observability) and says, for
// this repository and host, which parts are set up, which the host provides, and which are
// missing, with the evidence for each and the first thing to add. It only reads files and
// environment variable names; it changes nothing.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { privateWorkspaceFile } from "./workspace_preference.js";

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
const count = (dir, test = () => true) => {
  try {
    return readdirSync(dir).filter(test).length;
  } catch {
    return 0;
  }
};
const text = (file) => {
  try {
    return statSync(file).size < 1024 * 1024 ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
};

/**
 * @param {string} root
 * @param {{env?: Record<string, string|undefined>}} [o]
 */
export function harnessMap(root, o = {}) {
  const env = o.env ?? process.env;
  const settings = {
    ...(readJson(join(root, ".claude", "settings.json")) ?? {}),
    ...(readJson(join(root, ".claude", "settings.local.json")) ?? {}),
  };
  const perms = settings.permissions ?? {};
  const workflows = join(root, ".github", "workflows");
  const wf = count(workflows, (f) => /\.ya?ml$/.test(f))
    ? readdirSync(workflows)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => text(join(workflows, f)))
        .join("\n")
    : "";
  const pkg = readJson(join(root, "package.json")) ?? {};
  const scripts = pkg.scripts ?? {};
  let runs = 0;
  try {
    runs = count(privateWorkspaceFile(root, "harness-runs").replace(/\.json$/, ""));
  } catch {
    runs = 0;
  }
  const harness = existsSync(join(root, "harness"));
  /** @type {[string, string, "set"|"host"|"missing", string, string][]} area, part, state, evidence, add */
  const rows = [];
  const add = (area, part, state, evidence, next = "") =>
    rows.push([area, part, state, evidence, next]);

  // 1. Interactive
  add(
    "interactive",
    "steering queue",
    "host",
    "Claude Code queues what you type during a turn and reads it at the next step",
  );
  add(
    "interactive",
    "priority gate",
    harness ? "set" : "missing",
    harness ? "harness/ policy: forge harness run --priority" : "no harness/ folder",
    "forge harness init --supervised",
  );
  add(
    "interactive",
    "streamed events",
    "host",
    "the host streams tool calls and text (stream-json for scripts)",
  );

  // 2. Headless core
  const compact =
    Object.keys(settings).some((k) => /compact/i.test(k)) ||
    Object.keys(settings.env ?? {}).some((k) => /COMPACT/.test(k));
  add(
    "headless",
    "context window and compaction",
    compact ? "set" : "host",
    compact ? ".claude/settings.json sets compaction" : "the host's automatic compaction (default)",
  );
  add(
    "headless",
    "agent loop",
    "host",
    "the host's loop; forge loop and forge harness run add a supervised one",
  );
  const providers = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_CLOUD_PROJECT",
  ].filter((k) => env[k]);
  add(
    "headless",
    "LLM providers",
    providers.length ? "set" : "host",
    providers.length
      ? `${providers.length} provider variable(s) set (names only checked)`
      : "the host's own sign-in",
  );
  const memory = [
    existsSync(join(root, "CLAUDE.md")) && "CLAUDE.md",
    existsSync(join(root, "AGENTS.md")) && "AGENTS.md",
    existsSync(join(root, ".forge")) && ".forge/",
    existsSync(join(root, ".hikmah", "memory.jsonl")) && ".hikmah/memory.jsonl",
  ].filter(Boolean);
  add(
    "headless",
    "memory",
    memory.length ? "set" : "missing",
    memory.join(", ") || "no project memory file",
    "forge init (writes CLAUDE.md and the ledger)",
  );
  const skills = count(join(root, ".claude", "skills"));
  add(
    "headless",
    "skills",
    skills ? "set" : "missing",
    skills ? `${skills} in .claude/skills/` : "no project skills",
    "forge sync, or add .claude/skills/<name>/SKILL.md",
  );
  const sandbox = settings.sandbox?.enabled === true;
  add(
    "headless",
    "sandbox",
    sandbox ? "set" : "missing",
    sandbox ? ".claude/settings.json sandbox.enabled" : "sandbox not enabled in project settings",
    "forge harden (sandbox settings)",
  );
  const rules = (perms.allow?.length ?? 0) + (perms.deny?.length ?? 0) + (perms.ask?.length ?? 0);
  add(
    "headless",
    "permissions",
    rules ? "set" : "missing",
    rules ? `${rules} permission rule(s)` : "no permission rules in project settings",
    "add permissions.deny for secrets and destructive commands",
  );
  const lsp = existsSync(join(root, ".lsp.json")) || Boolean(settings.lspServers);
  add(
    "headless",
    "LSP servers",
    lsp ? "set" : "missing",
    lsp ? ".lsp.json" : "no language server configured",
    "a code-intelligence plugin or .lsp.json",
  );
  const mcp = existsSync(join(root, ".mcp.json"));
  add(
    "headless",
    "tools (MCP)",
    mcp ? "set" : "host",
    mcp ? ".mcp.json" : "the host's built-in tools",
    "forge sync adds the forge-cortex server",
  );

  // 3. Remote
  add(
    "remote",
    "runtime",
    wf ? "set" : "missing",
    wf ? ".github/workflows" : "no CI workflows",
    "a CI job that runs the agent non-interactively",
  );
  add(
    "remote",
    "trigger: CLI or CI",
    /\bon:\s*[\s\S]*?\b(push|pull_request)\b/.test(wf) ? "set" : "missing",
    "push or pull_request workflows",
    "a workflow on pull_request",
  );
  add(
    "remote",
    "trigger: cron",
    /\bschedule:/.test(wf) ? "set" : "missing",
    "a scheduled workflow",
    "a workflow with on.schedule, or forge sdlc band in a cron job",
  );
  add(
    "remote",
    "trigger: webhook",
    /\b(repository_dispatch|workflow_dispatch)\b/.test(wf) ? "set" : "missing",
    "repository_dispatch or workflow_dispatch",
    "a workflow on repository_dispatch",
  );
  add("remote", "parallel runs", "host", "forge batch (worktrees) and forge harness jobs");

  // 4. Evals and observability
  const bench = Boolean(scripts.bench || scripts.benchmark) || existsSync(join(root, "bench"));
  add(
    "evals",
    "benchmarks",
    bench ? "set" : "missing",
    bench ? "a bench script or bench/" : "no benchmark",
    "a bench script with held-out tasks",
  );
  add(
    "evals",
    "regressions",
    scripts.test ? "set" : "missing",
    scripts.test ? `npm test: ${String(scripts.test).slice(0, 60)}` : "no test script",
    "a test script, then forge verify",
  );
  add(
    "evals",
    "replays",
    runs ? "set" : "missing",
    runs ? `${runs} recorded harness run(s)` : "no recorded harness runs",
    "forge harness run; after a harness change, forge harness replay --rerun <id>",
  );
  const otel = Boolean(
    env.CLAUDE_CODE_ENABLE_TELEMETRY ||
      env.OTEL_EXPORTER_OTLP_ENDPOINT ||
      settings.env?.CLAUDE_CODE_ENABLE_TELEMETRY,
  );
  add(
    "evals",
    "telemetry",
    otel ? "set" : "missing",
    otel ? "OpenTelemetry export on" : "no telemetry export",
    "CLAUDE_CODE_ENABLE_TELEMETRY=1 with an OTLP endpoint",
  );

  const parts = rows.map(([area, part, state, evidence, next]) => ({
    area,
    part,
    state,
    evidence,
    ...(state === "missing" ? { add: next } : {}),
  }));
  const tally = (s) => parts.filter((p) => p.state === s).length;
  return {
    root,
    parts,
    summary: { set: tally("set"), host: tally("host"), missing: tally("missing") },
  };
}
