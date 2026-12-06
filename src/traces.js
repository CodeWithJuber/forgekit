// forge traces analyze — learn from failures across sessions. The Stop hook keeps one compact
// summary per stop (failed commands, failed test runs, edits per file, corrective prompts) in
// .forge/trace/sessions.jsonl after the session's raw event log is cleared, and the completion
// gate adds a line when it blocks. The analysis reads those summaries, the harness run traces
// and, when present, Claude Code's own transcripts of this project; it clusters the failure
// signals deterministically (same kind, same normalized key) and proposes a rule or lesson for
// each recurring cluster. Proposals are printed and saved to .forge/trace/proposals.json for a
// person to accept; the analysis never applies one.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BRAND } from "./brand.js";
import { correctionPhrase, EDIT_TOOLS, isTestRun } from "./cortex_hook.js";
import { redactSecrets } from "./secrets.js";
import { claudeProjectsDir, projectSlug } from "./transcripts.js";

const VERSION = 1;
/** Edits of one file in one session that make a loop (the S3 "thrash" signal in cortex_hook). */
export const REPEAT_EDITS = 3;
/** Occurrences of a cluster before it gets a proposal (`--min`). */
export const PROPOSAL_MIN = 2;
// Hand-set bounds: one summary line stays a few kilobytes however long the session was.
const MAX_FAILURES = 20;
const MAX_FILES = 50;
const MAX_CORRECTIONS = 10;
const EXAMPLE_CHARS = 160;
const EXAMPLES = 3;
// The kept log is trimmed to its newest lines when it passes this size.
const LOG_BYTES = 1024 * 1024;
const LOG_KEEP = 2000;

export const sessionTracePath = (root) => join(root, ".forge", "trace", "sessions.jsonl");
export const proposalsPath = (root) => join(root, ".forge", "trace", "proposals.json");

const clip = (text, n = EXAMPLE_CHARS) => {
  const one = redactSecrets(String(text ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

// Tools whose first word alone does not say what ran: `npm test` and `npm run build` differ.
const RUNNERS = new Set([
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "bunx",
  "node",
  "deno",
  "python",
  "python3",
  "pip",
  "uv",
  "git",
  "go",
  "cargo",
  "make",
  "docker",
  "kubectl",
  "helm",
  "terraform",
  "biome",
  "ruff",
  "gh",
  BRAND.cli,
]);

/** The part of a shell command that names what ran: `cd web && FOO=1 npm run build -- -p` is
 *  `npm run build`. Directory changes and leading variable assignments are skipped. Pure. */
export function commandHead(command) {
  const parts = String(command ?? "")
    .split(/&&|\|\||[;|\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const part = parts.find((s) => !/^(cd|pushd|export|set|source)\b/.test(s)) ?? parts[0] ?? "";
  const words = part
    .split(/\s+/)
    .map((w) => w.replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
  if (!words.length) return "";
  const head = [basename(words[0])];
  if (RUNNERS.has(head[0]) && words[1] && !words[1].startsWith("-")) {
    head.push(words[1]);
    if (["run", "exec", "x"].includes(words[1]) && words[2] && !words[2].startsWith("-"))
      head.push(words[2]);
  }
  return head.join(" ").toLowerCase().slice(0, 60);
}

/** An error's first line with its varying parts (quoted values, paths, numbers) folded, so
 *  the same failure reads the same in every session. Pure. */
export function errorKey(text) {
  const line =
    String(text ?? "")
      .replace(/<\/?[A-Za-z_][\w-]*>/g, " ")
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? "";
  return line
    .replace(/(["'`])[^"'`\n]*\1/g, "…")
    .replace(/(?:[A-Za-z]:)?(?:[\w.@-]*[\\/])+[\w.@-]*/g, "<path>")
    .replace(/\b0x[0-9a-f]+\b/gi, "N")
    .replace(/\d+/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 80);
}

/** A path as the repository names it (relative, forward slashes) when it lies inside root. */
function repoPath(root, file) {
  const f = String(file ?? "");
  if (!root || !f) return f;
  const rel = relative(root, resolve(root, f));
  return rel && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel)
    ? rel.split(sep).join("/")
    : f;
}

/** The most-edited files first, at most MAX_FILES of them. */
function topEdits(counts) {
  return Object.fromEntries(
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, MAX_FILES),
  );
}

/**
 * One Stop's compact summary from the session's normalized hook events (cortex_hook.js): the
 * failed commands (a failed test run is a verification failure, every other failed command a
 * tool error), the edits per file and the corrective prompts. Null when there were no events.
 * Pure.
 * @param {{type?: string, command?: string, exitCode?: number, outputSig?: string,
 *   file?: string, text?: string}[]} events
 * @param {{sid?: string, root?: string, at?: string}} [opts]
 */
export function summarizeSession(events, { sid = "default", root = "", at } = {}) {
  if (!Array.isArray(events) || !events.length) return null;
  const failures = [],
    edits = {},
    corrections = [];
  for (const e of events) {
    if (e?.type === "bash" && typeof e.exitCode === "number" && e.exitCode !== 0) {
      if (failures.length < MAX_FAILURES)
        failures.push({
          kind: isTestRun(e.command) ? "verify" : "tool",
          key: commandHead(e.command),
          ...(e.outputSig ? { sig: String(e.outputSig).slice(0, 16) } : {}),
          example: clip(e.command),
        });
    } else if (e?.type === "edit" && e.file) {
      const f = repoPath(root, e.file);
      edits[f] = (edits[f] ?? 0) + 1;
    } else if (e?.type === "prompt") {
      const phrase = correctionPhrase(e.text);
      if (phrase && corrections.length < MAX_CORRECTIONS)
        corrections.push({ key: phrase, example: clip(e.text) });
    }
  }
  return {
    v: VERSION,
    sid: String(sid).slice(0, 128),
    at: at ?? new Date().toISOString(),
    source: "hooks",
    events: events.length,
    failures,
    edits: topEdits(edits),
    corrections,
  };
}

/** Append one line to the kept log, trimming it to its newest lines once it grows large. */
function appendKept(root, row) {
  const file = sessionTracePath(root);
  mkdirSync(join(root, ".forge", "trace"), { recursive: true });
  appendFileSync(file, `${JSON.stringify(row)}\n`);
  if (statSync(file).size <= LOG_BYTES) return;
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-LOG_KEEP);
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${lines.join("\n")}\n`);
  renameSync(temp, file);
}

/** Keep one Stop's summary (the Stop hook calls this before it clears the session log). */
export function recordSessionTrace(root, sid, events, { now = Date.now() } = {}) {
  const row = summarizeSession(events, { sid, root, at: new Date(now).toISOString() });
  if (row) appendKept(root, row);
  return row;
}

/** Keep a completion-gate block: its decision row and the first files it named. */
export function recordGateBlock(root, sid, decision, { now = Date.now() } = {}) {
  const files = Object.values(decision?.classes ?? {})
    .flat()
    .filter((f) => typeof f === "string")
    .slice(0, 5)
    .map((f) => repoPath(root, f));
  const row = {
    v: VERSION,
    sid: String(sid).slice(0, 128),
    at: new Date(now).toISOString(),
    source: "gate",
    gate: { row: String(decision?.row ?? "blocked").slice(0, 80), files },
  };
  appendKept(root, row);
  return row;
}

/** The kept summaries and gate lines, oldest first; a torn or foreign line is skipped. */
export function readSessionTraces(root) {
  const file = sessionTracePath(root);
  if (!existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.v === VERSION && typeof row.sid === "string") rows.push(row);
    } catch {}
  }
  return rows;
}

// ── Signals: every source normalized to one per-session shape ───────────────────────────────

/** @typedef {{key: string, example: string}} Signal */
/** @typedef {{sid: string, source: string, toolErrors: Signal[], verifyFailures: Signal[],
 *   edits: Record<string, number>, corrections: Signal[], gateBlocks: Signal[]}} Session */

const emptySession = (sid, source) => ({
  sid,
  source,
  toolErrors: [],
  verifyFailures: [],
  edits: {},
  corrections: [],
  gateBlocks: [],
});

/** The kept hook summaries, merged per session (one session stops many times). */
function hookSessions(rows) {
  const by = new Map();
  for (const r of rows) {
    const s = by.get(r.sid) ?? emptySession(r.sid, "hooks");
    by.set(r.sid, s);
    if (r.gate) {
      s.gateBlocks.push({ key: r.gate.row, example: (r.gate.files ?? []).join(", ") });
      continue;
    }
    for (const f of r.failures ?? [])
      (f.kind === "verify" ? s.verifyFailures : s.toolErrors).push({
        key: String(f.key ?? ""),
        example: String(f.example ?? ""),
      });
    for (const [file, n] of Object.entries(r.edits ?? {}))
      if (Number.isSafeInteger(n)) s.edits[file] = (s.edits[file] ?? 0) + n;
    for (const c of r.corrections ?? [])
      s.corrections.push({ key: String(c.key ?? ""), example: String(c.example ?? "") });
  }
  return by;
}

/** The text of a transcript tool result (a string, or a list of text blocks). */
function resultText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((b) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
      .join("\n");
  return "";
}

/** The words a person typed in a transcript user entry, or "" for tool results and the
 *  wrappers Claude Code adds around commands and reminders. */
function typedText(entry) {
  if (entry?.isMeta) return "";
  const c = entry?.message?.content;
  const text =
    typeof c === "string"
      ? c
      : Array.isArray(c) && !c.some((b) => b?.type === "tool_result")
        ? c
            .filter((b) => b?.type === "text")
            .map((b) => b.text)
            .join("\n")
        : "";
  return text.trimStart().startsWith("<") ? "" : text;
}

/**
 * One Claude Code transcript (the parsed lines of one session file) in the session shape: the
 * tool results marked as errors, the edits it made, the corrective messages a person typed.
 * Pure.
 * @param {any[]} entries
 * @param {{sid: string, root?: string}} opts
 */
export function summarizeTranscript(entries, { sid, root = "" }) {
  const s = emptySession(sid, "transcript");
  const uses = new Map();
  for (const entry of entries) {
    const content = entry?.message?.content;
    if (entry?.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== "tool_use" || typeof b.name !== "string") continue;
        uses.set(b.id, { name: b.name, input: b.input ?? {} });
        const file = b.input?.file_path ?? b.input?.notebook_path;
        if (EDIT_TOOLS.has(b.name) && typeof file === "string" && file) {
          const f = repoPath(root, file);
          s.edits[f] = (s.edits[f] ?? 0) + 1;
        }
      }
    } else if (entry?.type === "user") {
      if (Array.isArray(content))
        for (const b of content) {
          if (b?.type !== "tool_result" || b.is_error !== true) continue;
          const use = uses.get(b.tool_use_id) ?? { name: "tool", input: {} };
          const text = resultText(b.content);
          if (use.name === "Bash") {
            const command = String(use.input.command ?? "");
            (isTestRun(command) ? s.verifyFailures : s.toolErrors).push({
              key: commandHead(command),
              example: clip(command),
            });
          } else
            s.toolErrors.push({
              key: `${use.name.toLowerCase()}: ${errorKey(text)}`,
              example: clip(text.replace(/<\/?[A-Za-z_][\w-]*>/g, " ")),
            });
        }
      const typed = typedText(entry);
      const phrase = correctionPhrase(typed);
      if (phrase) s.corrections.push({ key: phrase, example: clip(typed) });
    }
  }
  return s;
}

/** Every Claude Code transcript of this project, one session each, in file-name order. */
function transcriptSessions(root, dir) {
  const folder = join(dir, projectSlug(root));
  if (!existsSync(folder)) return [];
  const out = [];
  for (const f of readdirSync(folder)
    .filter((n) => n.endsWith(".jsonl"))
    .sort()) {
    let text;
    try {
      text = readFileSync(join(folder, f), "utf8");
    } catch {
      continue;
    }
    const entries = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {}
    }
    out.push(summarizeTranscript(entries, { sid: f.slice(0, -".jsonl".length), root }));
  }
  return out;
}

/** The harness runs of this workspace, one session each: failed tool steps, write_file edits,
 *  failed verifications, and a person's corrections (a denied approval, a recorded revert). */
async function harnessSessions(root) {
  const T = await import("./harness_trace.js");
  let records;
  try {
    records = T.harnessRunRecords(root);
  } catch {
    return [];
  }
  let reverts = [];
  try {
    reverts = (await import("./harness_ux.js")).harnessReverts(root);
  } catch {}
  const out = [];
  for (const r of [...records].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const s = emptySession(`run:${r.id}`, "harness");
    let steps = [];
    try {
      steps = r.prunedAt ? [] : T.listHarnessSteps(root, r.id);
    } catch {}
    for (const st of steps) {
      if (st.failed) {
        // The full step says whether it was the advisor's or a call a script was refused.
        let full = null;
        try {
          full = T.readHarnessStep(root, r.id, st.n);
        } catch {}
        if (full?.via !== "advisor" && !full?.denied)
          s.toolErrors.push({
            key: `${st.tool}: ${errorKey(full?.output ?? st.note)}`,
            example: clip(st.note),
          });
      }
      if (st.tool === "write_file" && !st.failed) {
        let path = "";
        try {
          path = JSON.parse(T.readHarnessStep(root, r.id, st.n)?.args ?? "{}").path ?? "";
        } catch {}
        if (path) s.edits[path] = (s.edits[path] ?? 0) + 1;
      }
    }
    for (const e of r.events ?? []) {
      const d = e.data ?? {};
      if (e.type === "verify.failed")
        s.verifyFailures.push({
          key: commandHead(d.command) || "verification",
          example: clip(String(d.output ?? "").split("\n")[0]),
        });
      else if (steps.length === 0 && e.type === "tool.failed")
        s.toolErrors.push({ key: String(d.tool ?? "tool"), example: "" });
      else if (e.type === "gate.approval_requested" && d.status === "denied")
        s.corrections.push({ key: "approval denied", example: clip(d.tool) });
    }
    for (const v of reverts)
      if (v.runId === r.id) s.corrections.push({ key: "run reverted", example: clip(v.reason) });
    out.push(s);
  }
  return out;
}

// ── Clusters and proposals ──────────────────────────────────────────────────────────────────

const KINDS = [
  ["tool-error", "toolErrors"],
  ["verification-failure", "verifyFailures"],
  ["human-correction", "corrections"],
  ["stop-gate-block", "gateBlocks"],
];

/**
 * Cluster per-session signals: one cluster per (kind, key), with how often it happened, in how
 * many sessions, from which sources, and its first examples. A file edited REPEAT_EDITS or more
 * times in one session counts once for that session. Sorted by count, then sessions, then kind
 * and key, so the same input always gives the same output. Pure.
 * @param {Session[]} sessions
 */
export function clusterSignals(sessions, { repeatEdits = REPEAT_EDITS } = {}) {
  const by = new Map();
  const add = (kind, key, s, example) => {
    if (!key) return;
    const id = `${kind}:${key}`;
    const c = by.get(id) ?? { kind, key, count: 0, sids: new Set(), sources: {}, examples: [] };
    by.set(id, c);
    c.count++;
    c.sids.add(s.sid);
    c.sources[s.source] = (c.sources[s.source] ?? 0) + 1;
    if (c.examples.length < EXAMPLES) c.examples.push({ sid: s.sid, source: s.source, example });
  };
  for (const s of sessions) {
    for (const [kind, field] of KINDS) for (const x of s[field]) add(kind, x.key, s, x.example);
    for (const [file, n] of Object.entries(s.edits))
      if (n >= repeatEdits) add("repeated-edit", file, s, `edited ${n} times`);
  }
  return [...by.values()]
    .map(({ sids, ...c }) => ({ ...c, sessions: sids.size }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.sessions - a.sessions ||
        (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
}

// What to do about each completion-gate row (src/gate.js gateDecision).
const GATE_ADVICE = {
  "code-without-test-evidence": `run the tests (${BRAND.cli} verify) after a code change, before stopping`,
  "code-without-docs": `update the docs and the handoff (${BRAND.cli} docs sync, ${BRAND.cli} handoff) in the same change as the code`,
  "suspect-test-coverage": "add a real test for the changed code before stopping",
  "ui-without-evidence": `check UI changes (${BRAND.cli} uicheck) before stopping`,
  "config-without-docs": "document a configuration change in the same change",
};

const times = (n) => `${n} time${n === 1 ? "" : "s"}`;
const across = (c) => `across ${c.sessions} session${c.sessions === 1 ? "" : "s"}`;

/** The rule or lesson a cluster suggests, in words a person can accept as they are. Pure. */
export function proposalFor(c) {
  const e = c.examples[0]?.example;
  const eg = e ? ` (e.g. ${e})` : "";
  switch (c.kind) {
    case "tool-error":
      return {
        type: "lesson",
        text: `"${c.key}" failed ${times(c.count)} ${across(c)}${eg}. Check the condition it fails on before running it again; do not retry it unchanged.`,
      };
    case "verification-failure":
      return {
        type: "rule",
        text: `Verification "${c.key}" failed ${times(c.count)} ${across(c)}${eg}. Run it after each change and read its first failure before the next edit.`,
      };
    case "repeated-edit":
      return {
        type: "lesson",
        text: `${c.key} was edited ${REPEAT_EDITS} or more times in one session, in ${c.count} session${c.count === 1 ? "" : "s"}. Read it and its callers in full and plan the whole change before the first edit.`,
      };
    case "stop-gate-block":
      return {
        type: "rule",
        text: `The completion gate blocked ${times(c.count)} for ${c.key}: ${GATE_ADVICE[c.key] ?? "satisfy its checklist before stopping"}.`,
      };
    default:
      return {
        type: "lesson",
        text: `A person corrected the work ${times(c.count)} ("${c.key}")${eg}. Restate the requested outcome and confirm the approach before editing.`,
      };
  }
}

const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/** Proposals for the clusters seen at least `min` times; each with the command that accepts it. */
export function proposeFromClusters(clusters, { min = PROPOSAL_MIN } = {}) {
  return clusters
    .filter((c) => c.count >= min)
    .map((c) => {
      const cluster = `${c.kind}:${c.key}`;
      const id = `trc-${createHash("sha256").update(cluster).digest("hex").slice(0, 10)}`;
      const { type, text } = proposalFor(c);
      const name = `trace-${c.kind}-${c.key}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 60);
      return {
        id,
        type,
        cluster,
        count: c.count,
        text,
        // Single-quoted for a POSIX shell: an example command may hold $ or backticks.
        accept: `${BRAND.cli} remember ${shellQuote(name)} ${shellQuote(text)}`,
      };
    });
}

/**
 * Analyze this workspace's traces: the kept Stop summaries, the harness runs and (unless
 * `transcripts` is false) Claude Code's transcripts of this project. A transcript holds the
 * whole session, so for a session it covers it stands in for that session's hook summary, whose
 * gate blocks are still counted. Saves the proposals to .forge/trace/proposals.json, replacing
 * the last ones, and applies nothing.
 * @param {string} root
 * @param {{transcriptsDir?: string, transcripts?: boolean, min?: number, now?: number,
 *   save?: boolean}} [opts]
 */
export async function analyzeTraces(root, opts = {}) {
  const { transcripts = true, min = PROPOSAL_MIN, now = Date.now(), save = true } = opts;
  if (!Number.isSafeInteger(min) || min < 1) throw new Error("--min must be a whole number ≥ 1");
  const hooks = hookSessions(readSessionTraces(root));
  let dir = opts.transcriptsDir;
  if (!dir && transcripts) dir = claudeProjectsDir();
  const read = transcripts && dir ? transcriptSessions(root, dir) : [];
  const covered = new Set(read.map((s) => s.sid));
  const sessions = [];
  for (const [sid, s] of hooks) {
    if (!covered.has(sid)) sessions.push(s);
    else if (s.gateBlocks.length)
      sessions.push({ ...emptySession(sid, "hooks"), gateBlocks: s.gateBlocks });
  }
  const runs = await harnessSessions(root);
  sessions.push(...read, ...runs);
  const clusters = clusterSignals(sessions);
  const proposals = proposeFromClusters(clusters, { min });
  const report = {
    v: VERSION,
    generatedAt: new Date(now).toISOString(),
    sources: { sessions: hooks.size, transcripts: read.length, harnessRuns: runs.length },
    clusters,
    proposals,
    proposalsPath: proposalsPath(root),
  };
  if (save) {
    const file = proposalsPath(root);
    mkdirSync(join(root, ".forge", "trace"), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(
      temp,
      `${JSON.stringify(
        {
          v: VERSION,
          generatedAt: report.generatedAt,
          note: `Proposals only, not applied. A person accepts one by running its accept command (${BRAND.cli} remember), then ${BRAND.cli} sync.`,
          proposals,
        },
        null,
        2,
      )}\n`,
    );
    renameSync(temp, file);
  }
  return report;
}
