// forge compact snapshot — the PreCompact hook. Compaction replaces the conversation with a
// summary, and a summary keeps the gist, not the facts the session was working from: which
// files it changed, what last failed, what was decided, what is still open. Before compaction
// runs, this writes those facts as one marked section of .forge/state.md (handoff.js owns the
// format and keeps every hand-written section), and SessionStart(compact) re-injects the file.
//
// It never speaks: Claude Code reads a PreCompact hook's stdout as instructions for the summary,
// and exit 2 would block the compaction. FORGE_COMPACT_SNAPSHOT=0 turns it off.
//
// The completion gate counts a state.md written this session as the agent's own record. An
// automatic snapshot is not one, so each write leaves a sidecar with the file's hash: while
// state.md still holds exactly what the hook wrote, the gate does not count it.
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { readSession, sessionPath } from "./cortex_hook.js";
import { listDecisions } from "./decide.js";
import { getGoal } from "./goal.js";
import { mergeAutoSnapshot, statePath, withoutAutoSnapshot } from "./handoff.js";
import { redactSecrets } from "./secrets.js";
import { readBaseline, trailEdits } from "./session.js";

const TRANSCRIPT_TAIL = 512 * 1024;
const MAX_FILES = 15;
const MAX_TODOS = 8;
const clip = (s, n) => {
  const t = redactSecrets(String(s ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The open items of the latest todo list in a Claude Code transcript (a TodoWrite tool call),
 * read from the last 512 KiB only, secret-redacted. [] when unknown — any other host, no
 * transcript, or no todo list yet.
 * @param {string|undefined} transcriptPath @returns {string[]}
 */
export function openTodos(transcriptPath) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return [];
  let text = "";
  try {
    const size = statSync(transcriptPath).size;
    const fd = openSync(transcriptPath, "r");
    try {
      const len = Math.min(size, TRANSCRIPT_TAIL);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes("TodoWrite")) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // the first line of the tail may be cut
    }
    const content = entry?.message?.content;
    const call = Array.isArray(content)
      ? [...content].reverse().find((c) => c?.type === "tool_use" && c.name === "TodoWrite")
      : null;
    const todos = call?.input?.todos;
    if (!Array.isArray(todos)) continue;
    return todos
      .filter((t) => t && typeof t.content === "string" && t.status !== "completed")
      .slice(0, MAX_TODOS)
      .map((t) => `${clip(t.content, 160)}${t.status ? ` (${t.status})` : ""}`);
  }
  return [];
}

/** A path as the repo sees it, when it is inside the repo. */
function shown(root, p) {
  const rel = relative(root, resolve(root, p));
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
    ? rel.split(sep).join("/")
    : String(p);
}

/**
 * What the snapshot records, from this session's own evidence: the goal, the files its edit
 * tools touched (the trail, else the event log), the last failing shell command, the latest
 * decisions and the open todos. Pure aside from reads.
 * @param {string} root @param {string} sid @param {{transcriptPath?: string}} o
 */
export function snapshotFacts(root, sid, { transcriptPath } = {}) {
  const events = readSession(root, sid);
  const fromLog = events.filter((e) => e?.type === "edit" && e.file).map((e) => e.file);
  const edited = [...new Set([...trailEdits(root, sid), ...fromLog].map((p) => shown(root, p)))];
  const fail = [...events]
    .reverse()
    .find((e) => e?.type === "bash" && typeof e.exitCode === "number" && e.exitCode !== 0);
  return {
    goal: getGoal(root),
    edited,
    failing: fail ? `\`${clip(fail.command, 200)}\` (exit ${fail.exitCode})` : "",
    decisions: listDecisions(root, { limit: 3 }).map((d) => clip(`${d.id}: ${d.text}`, 200)),
    todos: openTodos(transcriptPath),
  };
}

/** The section's rows, most useful first (the merge keeps rows in order until its budget). */
export function snapshotRows(f) {
  const more = f.edited.length > MAX_FILES ? ` (+${f.edited.length - MAX_FILES} more)` : "";
  return [
    `- Goal: ${f.goal ? clip(f.goal, 300) : "(none set)"}`,
    ...(f.failing ? [`- Last failing command: ${f.failing}`] : []),
    `- Files edited this session: ${f.edited.length ? `${f.edited.slice(0, MAX_FILES).join(", ")}${more}` : "(none)"}`,
    ...(f.todos.length ? ["- Open todos:", ...f.todos.map((t) => `  - ${t}`)] : []),
    ...(f.decisions.length ? ["- Latest decisions:", ...f.decisions.map((d) => `  - ${d}`)] : []),
  ];
}

const sha = (text) => createHash("sha256").update(text).digest("hex");
/** The hand-written part of state.md — everything outside the auto section — as a hash. */
const handHash = (text) => sha(withoutAutoSnapshot(text ?? "").replace(/\s+$/, ""));

/** The sidecar the last automatic write left for this session, or null. */
function readSidecar(root, sid) {
  try {
    const snap = JSON.parse(readFileSync(sessionPath(root, sid, "snap"), "utf8"));
    return snap && typeof snap.hand === "string" ? snap : null;
  } catch {
    return null;
  }
}

/**
 * Write the snapshot into state.md and leave the gate its sidecar. Returns whether it wrote.
 *
 * `touched` says the session wrote a state record of its own. It is decided by CONTENT, never
 * by mtime alone: after one automatic write the file is newer than the session start, so an
 * mtime test would take the hook's own earlier write for the agent's. Before this session's
 * first automatic write, only the agent can have made the file newer than the session start;
 * after it, the agent wrote something exactly when the hand-written part (everything outside
 * the auto section) differs from what the last automatic write left. Once true it stays true.
 * @param {string} root @param {string} sid
 * @param {{transcriptPath?: string, t?: number}} o
 */
export function writeCompactSnapshot(root, sid, { transcriptPath, t = Date.now() } = {}) {
  const path = statePath(root);
  let before = null;
  try {
    before = readFileSync(path, "utf8");
  } catch {}
  const prev = readSidecar(root, sid);
  let touched = false;
  if (prev) touched = prev.touched === true || prev.hand !== handHash(before);
  else if (before != null)
    try {
      const start = readBaseline(root, sid)?.t;
      touched = start != null && statSync(path).mtimeMs > start;
    } catch {}
  const next = mergeAutoSnapshot(
    before,
    snapshotRows(snapshotFacts(root, sid, { transcriptPath })),
    {
      t,
    },
  );
  try {
    mkdirSync(join(root, ".forge", "sessions"), { recursive: true });
    writeFileSync(path, next);
    writeFileSync(
      sessionPath(root, sid, "snap"),
      JSON.stringify({ hand: handHash(next), touched }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * True when every change to state.md this session came from its PreCompact hook: the session
 * wrote no record of its own before an automatic write, and the hand-written part is still
 * what the last automatic write left. The gate then does not count the file as a record.
 * @param {string} root @param {string} sid
 */
export function autoSnapshotOnly(root, sid) {
  const snap = readSidecar(root, sid);
  if (!snap || snap.touched === true) return false;
  try {
    return snap.hand === handHash(readFileSync(statePath(root), "utf8"));
  } catch {
    return false;
  }
}
