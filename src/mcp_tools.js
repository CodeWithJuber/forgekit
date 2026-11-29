// forge mcp tools — the MCP tool REGISTRY as pure data (name/description/schema).
// Handlers stay in cortex_mcp.js (dispatch by name); keeping the registry data-only
// lets docs_check.js reconcile documented tools against it without importing the
// server (which imports doctor.js — that import cycle cost every doctor run the
// whole tool tree's startup and was one require-order bug away from breaking).

import { EVIDENCE_TOOLS } from "./evidence_tools.js";

import { HARNESS_MCP_TOOLS } from "./harness_mcp.js";
import { JEV_MEMORY_TOOLS } from "./jev_memory_tools.js";

export const TOOLS = [
  ...HARNESS_MCP_TOOLS,
  ...EVIDENCE_TOOLS,
  ...JEV_MEMORY_TOOLS,
  {
    name: "cortex_lessons",
    description:
      "Lessons Forge Cortex learned from past mistakes on THIS repo, for the given files/symbols. Background context — verify before acting, don't blindly obey.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "file paths in play",
        },
        symbols: {
          type: "array",
          items: { type: "string" },
          description: "symbol names in play",
        },
      },
    },
  },
  {
    name: "cortex_status",
    description: "Summary of learned lessons on this repo (counts by state, top by confidence).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "preflight_check",
    description:
      "BEFORE starting a task, check what it names that the repo doesn't define — the things you'd otherwise ASSUME. Returns a clarify list or an all-clear. Ask instead of assuming.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", description: "the task/prompt" } },
      required: ["task"],
    },
  },
  {
    name: "route_task",
    description:
      "Recommend the cheapest CAPABLE model for a task by code-task complexity (files, fan-out, churn, past mistakes, ambiguity). Advisory — don't burn a top model on a trivial task.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string" } },
      required: ["task"],
    },
  },

  {
    name: "assumption_gate",
    description:
      "Score specification completeness before work starts. Returns shouldAsk, risk, missing dimensions, and concrete questions.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", description: "the task/prompt" } },
      required: ["task"],
    },
  },
  {
    name: "predict_impact",
    description:
      "Predict blast radius for a symbol or file using Forge atlas reverse-dependency traversal.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "symbol name, qualified name, or file",
        },
        threshold: {
          type: "number",
          description: "confidence threshold, default 0.1",
        },
      },
      required: ["target"],
    },
  },
  {
    name: "substrate_check",
    description:
      "Full Forge cognitive-substrate pre-action check: assumption gate, route, impact, scope, memory, minimality, and verification checklist.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", description: "the task/prompt" } },
      required: ["task"],
    },
  },
  {
    name: "scope_files",
    description:
      "Decompose files into INDEPENDENT clusters (run as separate sessions) vs coupled, and surface coupled files you didn't name (the 'forgot the related module' guard).",
    inputSchema: {
      type: "object",
      properties: { files: { type: "array", items: { type: "string" } } },
      required: ["files"],
    },
  },
  {
    name: "forge_cost",
    description:
      "Cost report — measured stage factors (gate, cache, route, context) from .forge/metrics.jsonl with multiplicative composition.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_cache",
    description:
      'Prompt-cache efficiency of this project\'s Claude Code sessions from their logs: hit ratio, $ paid against $ uncached, prefill/decode shares, and each cache-busting turn with its likely cause (TTL expiry, model switch, compaction, or a changed prefix). form "prefix" instead checks the instruction files sync writes (AGENTS.md, CLAUDE.md) for volatile text and reports the stable-prefix bytes and hash.',
    inputSchema: {
      type: "object",
      properties: {
        form: {
          type: "string",
          enum: ["report", "prefix"],
          description: "report (default): the logs; prefix: the stable-prefix check",
        },
        days: {
          type: "integer",
          minimum: 1,
          maximum: 365,
          description: "report window in days (default 7)",
        },
      },
    },
  },
  {
    name: "forge_dash_data",
    description:
      "Dashboard JSON payload — ledger stats, metrics, atlas info. Same data forge dash serves at /api/data.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_dash_summary",
    description:
      "Lightweight dashboard health check — just counts (claims, tombstoned, contested, atlas built, metric events). Cheaper than forge_dash_data.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_brain",
    description: "Project memory index — list all remembered facts stored in .forge/brain/.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_ledger_query",
    description:
      "Query the proof-carrying memory ledger with a natural language query. Returns ranked matching claims.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "what you are about to do or looking for",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "forge_diagnose",
    description:
      "Doom-loop check — record a failure and check if the same signature has recurred (3x = escalation). Prevents thrashing.",
    inputSchema: {
      type: "object",
      properties: {
        errorText: { type: "string", description: "the error message" },
        file: { type: "string", description: "file where the error occurred" },
        symbol: { type: "string", description: "symbol involved" },
        task: {
          type: "string",
          description:
            "the task this failure came out of (same text given to forge_route) — lets the escalation directive name the tier routing already flagged instead of 'one tier'",
        },
      },
      required: ["errorText"],
    },
  },
  {
    name: "forge_doctor",
    description:
      "Health check — verify installed tools, guards, MCP auth, config drift, and system state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_provider_status",
    description:
      "Provider detection — which API provider is active (auto-detected or configured), env vars set, and health checks.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "forge_remember",
    description:
      "Store a durable fact in this repo's portable memory (.forge/brain/). Use for non-obvious, lasting knowledge (env quirks, decisions, gotchas).",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "short slug for the fact (used as filename)",
        },
        body: { type: "string", description: "the fact content (markdown)" },
        force: {
          type: "boolean",
          description:
            "store it even when Jev's semantic layer judges it a one-off (only when the user insists)",
        },
      },
      required: ["name", "body"],
    },
  },
  {
    name: "forge_ledger_ratify",
    description:
      "Propose a ratification of a ledger claim as agent:mcp (never as the human) — mints a decision claim and does NOT change the claim's confidence. Only a human ratifies, with `forge ledger ratify <id>`.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "claim ID or an unambiguous prefix (≥2 chars; an ambiguous prefix is refused)",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "collide_check",
    description:
      "Parallel-session conflict radar — which recent teammate/agent sessions touched the files (or their import neighbors) you are about to edit, from the team-merged Forge ledger. Advisory: coordinate before editing high-risk files.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "files in play (default: the working diff)",
        },
      },
    },
  },
  {
    name: "rank_code",
    description:
      "Which code is load-bearing and dangerous to touch — PageRank centrality over the Forge atlas graph joined with past-incident history from the evidence ledger, plus circular-dependency clusters and chokepoint files whose removal disconnects the import graph.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Optional task naming symbols or files to seed personalized PageRank",
        },
        top: {
          type: "number",
          description: "how many files/symbols to return (default 15)",
        },
      },
    },
  },
  {
    name: "dep_check",
    description:
      "Vet a package BEFORE installing it or adding it to a manifest (dep-gate): is the name on its own registry (a missing one is a hallucinated dependency — do not install), does OSV list it as malicious, how new and thin is it, and are there known advisories on a pinned version. Covers npm, PyPI, crates.io, Go modules, Maven, NuGet, RubyGems, Packagist and pub.dev. Pass `packages` (ecosystem:name, e.g. npm:left-pad, pypi:requests==2.31.0, go:github.com/spf13/cobra, maven:org.slf4j:slf4j-api) or the install `command` you are about to run. Returns the evidence and a verdict per package: deny / ask / note / ok / unknown.",
    inputSchema: {
      type: "object",
      properties: {
        packages: {
          type: "array",
          items: { type: "string" },
          description:
            "packages as ecosystem:name — npm, pypi, cargo, go, maven, nuget, rubygems, packagist, pub",
        },
        command: {
          type: "string",
          description:
            "an install command line to vet instead (npm/pnpm/yarn/bun, pip/uv/poetry, cargo, go, gem/bundle, composer, dotnet, dart/flutter, npx/uvx)",
        },
      },
    },
  },
  {
    name: "forge_ledger_retract",
    description:
      "Propose retracting one ledger claim, named by its full 64-char id, as agent:mcp — the claim stays live with unchanged confidence until a human runs `forge ledger retract <full id> --reason …`. Prefixes are refused; the pending proposal shows in ledger query/stats.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "the claim's full 64-character id (forge_ledger_query returns it)",
        },
        reason: {
          type: "string",
          description: "why the claim should be retracted",
        },
      },
      required: ["id", "reason"],
    },
  },
  {
    name: "forge_batch",
    description:
      "Run up to 10 read-only forge-cortex tools in one call, in parallel, and get every result back together. Write tools are refused. Use it instead of several separate read-only calls.",
    inputSchema: {
      type: "object",
      properties: {
        calls: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          description: "the tool calls to run",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "a read-only forge-cortex tool" },
              arguments: { type: "object", description: "that tool's arguments" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
      },
      required: ["calls"],
      additionalProperties: false,
    },
  },
];

// What each tool does to the world, as MCP tool annotations. Hosts act on these: Claude Code
// runs read-only calls in parallel and repeats a pending read-only or idempotent call on a new
// connection. "Read-only" means the tool changes nothing the user owns; forge's own caches and
// usage journals under .forge/ do not count. openWorld marks tools that may reach the network.
// Columns: title, readOnly, destructive, idempotent, openWorld. Every tool must have a row.
/** @type {Record<string, [string, boolean, boolean, boolean, boolean]>} */
const ANNOTATIONS = {
  forge_harness_run: ["Run a supervised harness task", false, true, false, false],
  forge_harness_status: ["Supervised run status", true, false, true, false],
  forge_hikmah_recall: ["Recall Hikmah lessons", true, false, true, false],
  forge_mirror_get: ["Read a source mirror", true, false, true, false],
  forge_mirror_sql: ["Query a source mirror", true, false, true, false],
  forge_develop: ["Plan a change from evidence", true, false, true, true],
  forge_tool_install: ["Install a reviewed tool", false, false, false, true],
  forge_team_plan: ["Plan specialist assignments", true, false, true, false],
  forge_tool_find: ["Find a reviewed tool", true, false, true, true],
  forge_evidence: ["Gather task evidence", true, false, true, true],
  forge_source_search: ["Search source snapshots", true, false, true, false],
  forge_source_read: ["Read a live source record", true, false, true, true],
  forge_source_route: ["Choose a source route", true, false, true, false],
  forge_table_aggregate: ["Aggregate a local table", true, false, true, false],
  forge_memory_decide: ["Dry-run a memory decision", true, false, true, false],
  cortex_lessons: ["Lessons for files", true, false, true, false],
  cortex_status: ["Lesson summary", true, false, true, false],
  preflight_check: ["Preflight a task", true, false, true, false],
  route_task: ["Recommend a model", true, false, true, true],
  assumption_gate: ["Score a task spec", true, false, true, false],
  predict_impact: ["Predict blast radius", true, false, true, false],
  substrate_check: ["Pre-action substrate check", true, false, true, false],
  scope_files: ["Cluster files by coupling", true, false, true, false],
  forge_cost: ["Cost report", true, false, true, false],
  forge_cache: ["Prompt-cache report", true, false, true, false],
  forge_dash_data: ["Dashboard data", true, false, true, false],
  forge_dash_summary: ["Dashboard summary", true, false, true, false],
  forge_brain: ["Project memory index", true, false, true, false],
  forge_ledger_query: ["Query the ledger", true, false, true, false],
  forge_diagnose: ["Record a failure", false, false, false, false],
  forge_doctor: ["Health check", true, false, true, false],
  forge_provider_status: ["Provider status", true, false, true, false],
  forge_remember: ["Remember a fact", false, false, true, false],
  forge_ledger_ratify: ["Propose a ratification", false, false, false, false],
  collide_check: ["Parallel-session conflicts", true, false, true, false],
  rank_code: ["Rank load-bearing code", true, false, true, false],
  dep_check: ["Vet a package", true, false, true, true],
  forge_ledger_retract: ["Propose a retraction", false, false, false, false],
  forge_batch: ["Run read-only tools together", true, false, true, true],
};

for (const tool of TOOLS) {
  const row = ANNOTATIONS[tool.name];
  if (!row) throw new Error(`mcp_tools: no annotations for ${tool.name}`);
  const [title, readOnlyHint, destructiveHint, idempotentHint, openWorldHint] = row;
  tool.title = title;
  tool.annotations = { title, readOnlyHint, destructiveHint, idempotentHint, openWorldHint };
}

/** True when a registered tool changes nothing the user owns (safe to batch). */
export function isReadOnlyTool(name) {
  return ANNOTATIONS[name]?.[1] === true && name !== "forge_batch";
}
