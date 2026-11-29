// forge standup — every local coding-agent session on one board: Claude Code, Codex and
// Mistral Vibe, with who is working, who waits for you, who is blocked, and each session's
// sub-agents. It reads the agents' own session files (only the head and tail of each), sends
// nothing anywhere and spends no tokens. The files are internal formats that change between
// releases, so every status is inferred and says why.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { cleanText } from "./loop.js";
import { claudeProjectsDir } from "./transcripts.js";

export const AGENTS = ["claude", "codex", "vibe"];
const MIN = 60000;
/** A tool call or a fresh prompt older than this is no longer "working". */
export const WORKING_MS = 2 * MIN;
/** A model turn may think this long after a tool result before we stop calling it working. */
export const THINKING_MS = 10 * MIN;
/** A session quiet for this long is idle rather than waiting on you. */
export const IDLE_MS = 6 * 60 * MIN;
const HEAD = 64 * 1024;
const TAIL = 256 * 1024;

/** Where each agent keeps its sessions. */
export function sources(env = process.env, home = homedir()) {
  return {
    claude: claudeProjectsDir(env, home),
    codex: join(env.CODEX_HOME || join(home, ".codex"), "sessions"),
    codexArchive: join(env.CODEX_HOME || join(home, ".codex"), "archived_sessions"),
    vibe: join(env.VIBE_HOME || join(home, ".vibe"), "logs", "session"),
  };
}

/** The first `n` bytes and last `m` bytes of a file, as text (whole lines only). */
function headTail(file) {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    const read = (start, len) => {
      const buf = Buffer.alloc(Math.max(0, len));
      const got = readSync(fd, buf, 0, buf.length, start);
      return buf.subarray(0, got).toString("utf8");
    };
    const head = read(0, Math.min(HEAD, size));
    if (size <= HEAD + TAIL) return { head, tail: read(0, size) };
    const tail = read(size - TAIL, TAIL);
    return {
      head: head.slice(0, head.lastIndexOf("\n")),
      tail: tail.slice(tail.indexOf("\n") + 1),
    };
  } finally {
    closeSync(fd);
  }
}

const parseLines = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

const line = (s, max = 100) =>
  cleanText(String(s ?? ""), max * 2)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const ms = (t) => (typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(String(t ?? "")));

/** The text of a Claude Code user message, if it is a prompt and not a tool result. */
function promptText(e) {
  const c = e?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c) && !c.some((x) => x?.type === "tool_result"))
    return c
      .filter((x) => x?.type === "text")
      .map((x) => x.text)
      .join(" ");
  return "";
}

/**
 * The state of a Claude Code transcript from its last conversation entries.
 * @param {any[]} entries
 * @param {number} now
 * @param {number} mtime
 * @param {boolean} [sub] a sub-agent: a finished turn means it is done
 */
export function claudeState(entries, now, mtime, sub = false) {
  const convo = entries.filter((e) => e?.type === "user" || e?.type === "assistant");
  const last = convo[convo.length - 1];
  const at = Math.max(ms(last?.timestamp) || 0, 0) || mtime;
  const age = now - at;
  if (!last) return { status: "idle", reason: "no conversation yet", at };
  const content = Array.isArray(last.message?.content) ? last.message.content : [];
  if (last.type === "assistant") {
    if (last.isApiErrorMessage || last.error)
      return {
        status: "blocked",
        reason: `API error: ${line(content.find((c) => c?.type === "text")?.text ?? last.error, 80)}`,
        at,
      };
    const tool = content.find((c) => c?.type === "tool_use");
    if (tool || last.message?.stop_reason === "tool_use") {
      if (age <= WORKING_MS)
        return { status: "working", reason: `running ${tool?.name ?? "a tool"}`, at };
      return {
        status: "waiting",
        reason: `${tool?.name ?? "a tool"} has waited ${Math.round(age / MIN)} min: likely a permission prompt or a question`,
        at,
      };
    }
    if (sub) return { status: "done", reason: "finished its turn", at };
    if (age > IDLE_MS) return { status: "idle", reason: "turn ended", at };
    return { status: "waiting", reason: "turn ended: your move", at };
  }
  const result = content.find((c) => c?.type === "tool_result");
  if (result?.is_error && age > WORKING_MS)
    return {
      status: "blocked",
      reason: `a tool failed and nothing followed: ${line(Array.isArray(result.content) ? result.content.map((x) => x?.text ?? "").join(" ") : result.content, 80)}`,
      at,
    };
  if (age <= THINKING_MS)
    return {
      status: "working",
      reason: result ? "thinking after a tool result" : "working on your prompt",
      at,
    };
  return {
    status: age > IDLE_MS ? "idle" : "stalled",
    reason: "no reply after the last input",
    at,
  };
}

function claudeSessions(dir, now) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const project of readdirSync(dir)) {
    const pdir = join(dir, project);
    let files;
    try {
      files = readdirSync(pdir);
    } catch {
      continue;
    }
    for (const f of files.filter((x) => x.endsWith(".jsonl"))) {
      const file = join(pdir, f);
      try {
        const mtime = statSync(file).mtimeMs;
        const { head, tail } = headTail(file);
        const first = parseLines(head);
        const lastEntries = parseLines(tail);
        const id = basename(f, ".jsonl");
        const cwd =
          first.find((e) => e?.cwd)?.cwd ?? lastEntries.find((e) => e?.cwd)?.cwd ?? project;
        const summary = [...lastEntries].reverse().find((e) => e?.type === "summary")?.summary;
        const prompt = first.find(
          (e) =>
            e?.type === "user" &&
            !e.isMeta &&
            promptText(e).trim() &&
            !/^<(command|local-command)/.test(promptText(e).trim()),
        );
        const started = ms(first.find((e) => e?.timestamp)?.timestamp) || mtime;
        const state = claudeState(lastEntries, now, mtime);
        out.push({
          agent: "claude",
          id,
          project: cwd,
          title: line(summary ?? promptText(prompt) ?? "", 90) || "(no prompt yet)",
          started,
          ...state,
          subagents: claudeSubagents(join(pdir, id, "subagents"), now),
        });
      } catch {
        // an unreadable or half-written file is skipped, not fatal
      }
    }
  }
  return out;
}

function claudeSubagents(dir, now) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".jsonl"))) {
    const file = join(dir, f);
    try {
      const mtime = statSync(file).mtimeMs;
      const { tail } = headTail(file);
      let meta = {};
      const metaFile = file.replace(/\.jsonl$/, ".meta.json");
      if (existsSync(metaFile)) meta = JSON.parse(readFileSync(metaFile, "utf8"));
      out.push({
        id: basename(f, ".jsonl").replace(/^agent-/, ""),
        type: line(meta.agentType ?? "agent", 40),
        title: line(meta.description ?? "", 70),
        // The sub-agent's own metadata says when it has finished; trust that over inference.
        ...(meta.finished
          ? { status: "done", reason: "finished", at: mtime }
          : claudeState(parseLines(tail), now, mtime, true)),
      });
    } catch {
      // skip
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * The state of a Codex rollout (`{timestamp, type, payload}` lines; community-observed format).
 * @param {any[]} entries
 */
export function codexState(entries, now, mtime) {
  const events = entries.filter((e) => e?.type === "event_msg" || e?.type === "response_item");
  const last = events[events.length - 1];
  const at = ms(last?.timestamp) || mtime;
  const age = now - at;
  const kind = String(last?.payload?.type ?? "");
  if (!last) return { status: "idle", reason: "no events yet", at };
  if (/error|stream_error/.test(kind))
    return { status: "blocked", reason: `error: ${line(last.payload?.message ?? kind, 80)}`, at };
  if (/approval_request/.test(kind))
    return { status: "waiting", reason: "asks for your approval", at };
  if (/task_complete|turn_complete/.test(kind) || (kind === "agent_message" && age > WORKING_MS))
    return age > IDLE_MS
      ? { status: "idle", reason: "turn ended", at }
      : { status: "waiting", reason: "turn ended: your move", at };
  if (age <= THINKING_MS)
    return { status: "working", reason: kind ? `last event: ${kind}` : "working", at };
  return { status: age > IDLE_MS ? "idle" : "stalled", reason: "no event for a while", at };
}

function walkJsonl(dir, depth = 0, out = []) {
  if (!existsSync(dir) || depth > 4) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkJsonl(p, depth + 1, out);
    else if (e.isFile() && /\.jsonl$/.test(e.name)) out.push(p);
  }
  return out;
}

function codexSessions(dirs, now) {
  const out = [];
  for (const file of dirs.flatMap((d) => walkJsonl(d))) {
    try {
      const mtime = statSync(file).mtimeMs;
      const { head, tail } = headTail(file);
      const first = parseLines(head);
      const meta = first.find((e) => e?.type === "session_meta")?.payload ?? {};
      const user = first.find((e) => e?.type === "event_msg" && e.payload?.type === "user_message");
      out.push({
        agent: "codex",
        id: line(meta.id ?? basename(file, ".jsonl"), 60),
        project: meta.cwd ?? "",
        title: line(user?.payload?.message ?? "", 90) || "(no prompt yet)",
        started: ms(first[0]?.timestamp) || mtime,
        ...codexState(parseLines(tail), now, mtime),
        subagents: [],
      });
    } catch {
      // skip
    }
  }
  return out;
}

/** Mistral Vibe: a session file or folder per session; only its age is read (basic support). */
function vibeSessions(dir, now) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    try {
      const st = statSync(p);
      let title = "";
      const metaFile = e.isDirectory() ? join(p, "meta.json") : "";
      if (metaFile && existsSync(metaFile)) {
        const m = JSON.parse(readFileSync(metaFile, "utf8"));
        title = line(m.title ?? "", 90);
      }
      // A folder's own time changes only when files are added; its newest file says more.
      const inner = e.isDirectory()
        ? readdirSync(p, { withFileTypes: true })
            .filter((f) => f.isFile())
            .map((f) => statSync(join(p, f.name)).mtimeMs)
        : [];
      const last = inner.length ? Math.max(...inner) : st.mtimeMs;
      const age = now - last;
      out.push({
        agent: "vibe",
        id: line(e.name, 60),
        project: "",
        title: title || "(untitled)",
        started: st.birthtimeMs || st.mtimeMs,
        at: last,
        // Age alone cannot tell "waiting for you" from "finished", so it never claims either.
        status: age <= WORKING_MS ? "working" : "idle",
        reason: "from the session file's age only (its format is not read)",
        subagents: [],
      });
    } catch {
      // skip
    }
  }
  return out;
}

const ORDER = { blocked: 0, waiting: 1, stalled: 2, working: 3, idle: 4, done: 5 };

/**
 * Every session active within `sinceMs`, most urgent first.
 * @param {{now?: number, sinceMs?: number, env?: Record<string, string|undefined>, home?: string, agents?: string[]}} [o]
 */
export function board(o = {}) {
  const now = o.now ?? Date.now();
  const src = sources(o.env ?? process.env, o.home ?? homedir());
  const want = new Set(o.agents ?? AGENTS);
  const all = [
    ...(want.has("claude") ? claudeSessions(src.claude, now) : []),
    ...(want.has("codex") ? codexSessions([src.codex, src.codexArchive], now) : []),
    ...(want.has("vibe") ? vibeSessions(src.vibe, now) : []),
  ];
  const since = o.sinceMs ?? 24 * 60 * MIN;
  const sessions = all
    .filter((s) => now - s.at <= since)
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.at - a.at);
  const count = (st) => sessions.filter((s) => s.status === st).length;
  return {
    now,
    sources: {
      claude: existsSync(src.claude),
      codex: existsSync(src.codex) || existsSync(src.codexArchive),
      vibe: existsSync(src.vibe),
    },
    sessions,
    summary: {
      needsYou: count("waiting") + count("blocked"),
      working: count("working"),
      stalled: count("stalled"),
      idle: count("idle"),
    },
    inferred: true,
  };
}

/** Sessions of the last `days` days with start, last activity and duration, newest first. */
export function history(o = {}) {
  const b = board({ ...o, sinceMs: (o.days ?? 7) * 24 * 60 * MIN });
  return b.sessions
    .map((s) => ({ ...s, durationMin: Math.max(0, Math.round((s.at - s.started) / MIN)) }))
    .sort((a, b) => b.at - a.at);
}

/** Parse "24h", "90m", "7d" into milliseconds. */
export function parseSince(s) {
  const m = String(s).match(/^(\d+)(m|h|d)$/);
  if (!m) throw new Error("--since is a number with m, h or d, for example 24h");
  return Number(m[1]) * { m: MIN, h: 60 * MIN, d: 24 * 60 * MIN }[m[2]];
}
