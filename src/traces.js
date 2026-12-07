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
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
  writeSync,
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
// Transcripts read per analysis, newest first, and the bytes read from the end of each.
export const TRANSCRIPT_FILES = 50;
export const TRANSCRIPT_BYTES = 5 * 1024 * 1024;

export const sessionTracePath = (root) => join(root, ".forge", "trace", "sessions.jsonl");
export const proposalsPath = (root) => join(root, ".forge", "trace", "proposals.json");

// Nothing credential-shaped is kept, printed or proposed. Every key and example passes the
// repository's secret redactor where it is made and again where it is clustered, so text from an
// older kept line is checked too. A redacted span reads as one neutral label: the key keeps its
// shape (`npm run [redacted]`), so failures stay apart by what failed, never by the value.
const REDACTED = "[redacted]";
const neutral = (s) => s.replace(/\[REDACTED\]/gi, REDACTED);
/** A key with every credential-shaped span replaced by the neutral label. */
const safeKey = (text) => neutral(redactSecrets(String(text ?? "")));
/** A path, checked by the credential formats only: a random-looking folder name is not one
 *  (the hooks log edited paths the same way, src/cortex_hook.js). */
const safePath = (path) => neutral(redactSecrets(String(path ?? ""), { entropy: false }));
const clip = (text, n = EXAMPLE_CHARS) => {
  const one = safeKey(text).replace(/\s+/g, " ").trim();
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
  // Redacted first, before the command is cut into words: a value split later is not found.
  const parts = safeKey(command)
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
  return safeKey(head.join(" ").toLowerCase()).slice(0, 60);
}

/** An error's first line with its varying parts (quoted values, paths, numbers) folded, so
 *  the same failure reads the same in every session. Pure. */
export function errorKey(text) {
  // Redacted before folding: lowercasing and folding digits would hide a value from the redactor.
  const line =
    safeKey(text)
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
      const f = safePath(repoPath(root, e.file));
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

// A checkout can commit `.forge` or `.forge/trace` as a symlink, or force-add the ignored
// sessions.jsonl as one. The Stop hook writes command lines and file names from the session
// there, so following a link would append text the repository chose to any file the user can
// write (a shell startup file, a Git hook). Every part of the path must be a plain directory
// or file; nothing here follows a link, and what is made here is private to the user.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/**
 * Each part of `.forge/trace` under root, checked without following a link: the path when all
 * are plain directories, null when one is missing (and `make` is false), and an error when one
 * is a link or not a directory.
 * @param {string} root
 * @param {boolean} make create the missing parts, private to the user
 */
function traceDir(root, make) {
  let dir = root;
  for (const part of [".forge", "trace"]) {
    dir = join(dir, part);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st) {
      if (!make) return null;
      mkdirSync(dir, { mode: 0o700 });
    } else if (st.isSymbolicLink() || !st.isDirectory())
      throw new Error(`Refusing ${relative(root, dir)}: it is a link or not a directory`);
  }
  return dir;
}

/** Open a trace file that is a plain, single-linked regular file (made 0600 when missing). */
function openPlain(file, flags) {
  const before = lstatSync(file, { throwIfNoEntry: false });
  // O_NOFOLLOW is 0 on Windows, so the lstat is what refuses a link there.
  if (before && (before.isSymbolicLink() || !before.isFile()))
    throw new Error(`Refusing ${basename(file)}: it is a link or not a regular file`);
  const fd = openSync(file, flags | NOFOLLOW, 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1)
      throw new Error(`Refusing ${basename(file)}: not a single-linked regular file`);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Write a new private file next to `file` (never through an existing path), then move it in. */
function replacePlain(file, text) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
}

/** Append one line to the kept log, trimming it to its newest lines once it grows large. */
function appendKept(root, row) {
  const file = join(traceDir(root, true), "sessions.jsonl");
  const fd = openPlain(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT);
  let text = null;
  try {
    writeSync(fd, `${JSON.stringify(row)}\n`);
    const { size } = fstatSync(fd);
    if (size > LOG_BYTES) {
      const bytes = Buffer.alloc(size);
      let pos = 0;
      while (pos < size) {
        const n = readSync(fd, bytes, pos, size - pos, pos);
        if (!n) break;
        pos += n;
      }
      text = bytes.subarray(0, pos).toString("utf8");
    }
  } finally {
    closeSync(fd);
  }
  if (text === null) return;
  const lines = text.split("\n").filter(Boolean).slice(-LOG_KEEP);
  replacePlain(file, `${lines.join("\n")}\n`);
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
    .map((f) => safePath(repoPath(root, f)));
  const row = {
    v: VERSION,
    sid: String(sid).slice(0, 128),
    at: new Date(now).toISOString(),
    source: "gate",
    gate: { row: safeKey(decision?.row ?? "blocked").slice(0, 80), files },
  };
  appendKept(root, row);
  return row;
}

/** What `fn` returns, or `fallback` when it throws: a torn line, a file that vanished or a
 *  record that cannot be read is one missing signal, never a failed analysis. */
function orElse(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
/** One JSON line, or null when it is torn. */
const parseLine = (line) => orElse(() => JSON.parse(line), null);

/** The kept summaries and gate lines, oldest first; a torn or foreign line is skipped. */
export function readSessionTraces(root) {
  const dir = traceDir(root, false);
  if (!dir) return [];
  const file = join(dir, "sessions.jsonl");
  if (!lstatSync(file, { throwIfNoEntry: false })) return [];
  const fd = openPlain(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let text;
  try {
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const rows = [];
  for (const line of text.split("\n")) {
    const row = line.trim() ? parseLine(line) : null;
    if (row?.v === VERSION && typeof row.sid === "string") rows.push(row);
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
      s.gateBlocks.push({
        key: safeKey(r.gate.row),
        example: clip((r.gate.files ?? []).join(", ")),
      });
      continue;
    }
    for (const f of r.failures ?? [])
      (f.kind === "verify" ? s.verifyFailures : s.toolErrors).push({
        key: safeKey(f.key),
        example: clip(f.example),
      });
    for (const [file, n] of Object.entries(r.edits ?? {}))
      if (Number.isSafeInteger(n)) s.edits[safePath(file)] = (s.edits[safePath(file)] ?? 0) + n;
    for (const c of r.corrections ?? [])
      s.corrections.push({ key: safeKey(c.key), example: clip(c.example) });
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
          const f = safePath(repoPath(root, file));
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
              key: `${safeKey(use.name).toLowerCase()}: ${errorKey(text)}`,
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

/** The last `limit` bytes of a regular file, from the first whole line in them; "" for a link or
 *  anything else. The file is opened without following a link and checked again once open. */
function readTail(path, limit) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile()) return "";
    const n = Math.min(st.size, limit);
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) {
      const read = readSync(fd, buf, got, n - got, st.size - n + got);
      if (!read) break;
      got += read;
    }
    const text = buf.subarray(0, got).toString("utf8");
    return n < st.size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Claude Code's transcripts of this project, one session each: the TRANSCRIPT_FILES most
 *  recently written regular files (never a link), the last TRANSCRIPT_BYTES of each, read in
 *  file-name order. */
function transcriptSessions(root, dir) {
  const folder = join(dir, projectSlug(root));
  const files = [];
  for (const name of orElse(() => readdirSync(folder), [])) {
    if (!name.endsWith(".jsonl")) continue;
    const st = orElse(() => lstatSync(join(folder, name)), null);
    if (st?.isFile()) files.push({ name, mtime: st.mtimeMs });
  }
  const chosen = files
    .sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? -1 : 1))
    .slice(0, TRANSCRIPT_FILES)
    .map((f) => f.name)
    .sort();
  const out = [];
  for (const f of chosen) {
    const text = readTail(join(folder, f), TRANSCRIPT_BYTES);
    const entries = text
      .split("\n")
      .map((line) => (line ? parseLine(line) : null))
      .filter(Boolean);
    out.push(summarizeTranscript(entries, { sid: f.slice(0, -".jsonl".length), root }));
  }
  return out;
}

/** The harness runs of this workspace, one session each: failed tool steps, write_file edits,
 *  failed verifications, and a person's corrections (a denied approval, a recorded revert). */
async function harnessSessions(root) {
  const T = await import("./harness_trace.js");
  const ux = await import("./harness_ux.js");
  const records = orElse(() => T.harnessRunRecords(root), []);
  const reverts = orElse(() => ux.harnessReverts(root), []);
  const out = [];
  for (const r of [...records].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const s = emptySession(`run:${r.id}`, "harness");
    const steps = r.prunedAt ? [] : orElse(() => T.listHarnessSteps(root, r.id), []);
    for (const st of steps) {
      if (st.failed) {
        // The full step says whether it was the advisor's or a call a script was refused.
        const full = orElse(() => T.readHarnessStep(root, r.id, st.n), null);
        if (full?.via !== "advisor" && !full?.denied)
          s.toolErrors.push({
            key: `${safeKey(st.tool)}: ${errorKey(full?.output ?? st.note)}`,
            example: clip(st.note),
          });
      }
      if (st.tool === "write_file" && !st.failed) {
        const args = orElse(() => T.readHarnessStep(root, r.id, st.n)?.args, null);
        const path = typeof args === "string" ? parseLine(args)?.path : "";
        if (typeof path === "string" && path)
          s.edits[safePath(path)] = (s.edits[safePath(path)] ?? 0) + 1;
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
        s.toolErrors.push({ key: safeKey(d.tool ?? "tool"), example: "" });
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
  const add = (kind, raw, s, said) => {
    const key = kind === "repeated-edit" ? safePath(raw) : safeKey(raw);
    const example = clip(said);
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
    .map((raw) => {
      // A cluster from elsewhere is checked like one clusterSignals made.
      const key = raw.kind === "repeated-edit" ? safePath(raw.key) : safeKey(raw.key);
      const c = {
        ...raw,
        key,
        examples: (raw.examples ?? []).map((e) => ({ ...e, example: clip(e.example) })),
      };
      const cluster = `${c.kind}:${key}`;
      const id = `trc-${createHash("sha256").update(cluster).digest("hex").slice(0, 10)}`;
      const { type, text: said } = proposalFor(c);
      const text = safeKey(said);
      const name = `trace-${c.kind}-${key}`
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
    replacePlain(
      join(traceDir(root, true), "proposals.json"),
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
  }
  return report;
}
