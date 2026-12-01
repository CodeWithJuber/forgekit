// Workspace session store (FR-002): the I/O edge for FR-001 events.
//
// Layout, outside the worktree and keyed like privateWorkspaceFile keys the workspace:
//   <state>/workspace/<sha256(workspace root)>/sessions/<id>/
//     meta.json          {v, id, createdAt, updatedAt, lastSeq, closedAt, ...caller fields}
//     events.ndjson      one event per line, append-only
//     events.1.ndjson    the previous file after a rotation (only one is kept)
// Ids must match SESSION_ID_RE before any path is built, so a request can never name a folder
// outside `sessions/`.
//
// Privacy, POSIX only: folders are 0700 and files 0600, and a folder this store owns that is
// found wider (an older version, a loose umask) is chmod-ed back to 0700. Windows has no such
// mode bits; there the guarantee is only the user's profile ACL. On every platform a symlink is
// never followed: a linked session folder or log is refused with an error, a linked meta.json
// reads as corrupt, and the log is opened with O_NOFOLLOW where the platform has it.
//
// Writes: a draft is capped (makeEvent), every string in the capped copy (keys and values, deep
// inside tool input too) passes redactSecrets, and it is capped again, since redaction can
// lengthen text. The store then assigns `session`, the next `seq` (gap-free, continuing across
// rotations and restarts) and `at`. A `permission.request` input is therefore redacted AFTER the
// broker computed `argsHash`: the stored input may not re-hash to it. The broker keeps the
// unredacted input in memory and binds an answer by `requestId` + `argsHash`.
//
// Degrade, never lose: a draft of a known kind that still fails validation (a field of the wrong
// type, or a value past the redaction walk's depth or size limit) is stored as a `raw` event
// with `source: "store"` whose text names the kind, the limit hit and the failing field, and
// that event is returned. Only programming errors throw: an id that is not a session id, an
// unknown session, a draft that is not an object or names an unknown kind.
//
// Live tail: `subscribe` hands every stored event to in-process listeners right after it is
// written (the SSE route streams from it; `readEvents` is the replay path). meta.json is
// rewritten for the kinds in FLUSH_NOW and otherwise at most once per META_FLUSH_MS, so its
// `lastSeq` and `updatedAt` may lag the log. `seq` never comes from meta alone: it is the larger
// of meta's and the log's, re-read from the log after a restart, so it cannot go backwards.
//
// SINGLE WRITER: the dash server process is the only writer of a session's files. Appends are
// not locked across processes; the seq is tracked per session in this process and re-read from
// disk whenever the log's size is not what this process last wrote (a restart, a torn line).

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { redactSecrets } from "../secrets.js";
import { readJsonSafe } from "../util.js";
import { privateWorkspaceFile } from "../workspace_preference.js";
import {
  EVENT_KINDS,
  EVENT_VERSION,
  INPUT_MAX_DEPTH,
  makeEvent,
  rawEvent,
  SESSION_ID_RE,
  validateEvent,
} from "./events.js";

export { SESSION_ID_RE };

// Hand-set: 8 MiB is hours of streamed deltas and tool output. With one rotation kept a session
// holds at most about twice this on disk; older events are dropped, `seq` is not reset.
export const EVENTS_MAX_BYTES = 8 * 1024 * 1024;
// Hand-set: meta.json holds what a board card needs (agent, title, mode, budget), not content.
export const META_MAX_BYTES = 16384;
// Hand-set: one second. meta.json feeds the board's order and "last update", where a second of
// lag does not show, and it keeps a stream of deltas from rewriting the file for every token.
export const META_FLUSH_MS = 1000;
// Hand-set: a few browser tabs per session plus the server's own listeners. The SSE route keeps
// its own, lower per-session connection cap; this is the store's backstop.
export const SUBSCRIBERS_MAX = 16;

const EVENTS = "events.ndjson";
const ROTATED = "events.1.ndjson";
const META = "meta.json";
const RESERVED = new Set(["v", "id", "createdAt", "updatedAt", "lastSeq", "closedAt"]);
// Kinds that change a board card or the status rules: meta.json is flushed for them at once.
const FLUSH_NOW = new Set([
  "session.started",
  "session.ended",
  "status",
  "verify",
  "permission.request",
  "permission.resolved",
]);
// The redaction walk goes no deeper than this and visits at most this many values. A known field
// is already capped when it is walked, so only a value of the wrong type or an unknown field can
// reach either limit; they bound the walk for a cyclic or shared-subtree object.
const REDACT_DEPTH = INPUT_MAX_DEPTH * 2;
const REDACT_VALUES = 100000;
const POSIX = process.platform !== "win32";
const APPEND_FLAGS =
  constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);

/**
 * @typedef {import("./events.js").WorkspaceEvent} WorkspaceEvent
 * @typedef {import("./events.js").EventDraft} EventDraft
 * @typedef {{v: 1, id: string, createdAt: string, updatedAt: string, lastSeq: number,
 *   closedAt: string|null} & Record<string, unknown>} SessionMeta
 *   `lastSeq` and `updatedAt` may lag the log by up to META_FLUSH_MS
 * @typedef {{events: WorkspaceEvent[], skipped: number, missing: boolean}} ReadResult
 * @typedef {(ev: WorkspaceEvent) => unknown} Subscriber
 * @typedef {{lastSeq: number, lastAt: string, size: number, torn: boolean, flushedAt: number}} SeqState
 * @typedef {{subs: Set<{fn: Subscriber}>, queue: WorkspaceEvent[], delivering: boolean}} Channel
 * @typedef {{left: number, depth: boolean, size: boolean}} Walk
 */

/** @type {Map<string, SeqState>} session folder → what this process last wrote there */
const seqStates = new Map();
/** @type {Map<string, Channel>} session folder → its live subscribers */
const channels = new Map();

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const iso = (ms) => new Date(ms).toISOString();

/** A new session id: a random UUID. */
export function newSessionId() {
  return randomUUID();
}

/**
 * The folder holding every session of the workspace that contains `root`. Throws when the state
 * dir would fall inside the worktree.
 * @param {string} root
 */
export function sessionsDir(root) {
  return join(privateWorkspaceFile(root, "workspace").replace(/\.json$/, ""), "sessions");
}

function sessionDir(root, id) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) throw new TypeError("invalid session id");
  return join(sessionsDir(root), id);
}

/** Throw unless `dir` is reached without a symlink anywhere on the way. */
function assertReal(dir) {
  if (realpathSync.native(dir) !== dir)
    throw new Error("Refusing symlinked workspace session state");
}

/** POSIX: take the group and other bits off a folder this store owns. */
function tighten(dir) {
  if (POSIX && statSync(dir).mode & 0o077) chmodSync(dir, 0o700);
}

/** A session file's lstat, or null when absent. Throws when it is a symlink or not a file. */
function regularFile(path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && !st.isFile())
    throw new Error(`Refusing ${basename(path)}: not a regular file (a symlink?)`);
  return st ?? null;
}

/** Does the redaction grammar treat `key=…` as a credential assignment (`password`, `API_TOKEN`,
 *  `Authorization`)? A one-letter probe value, so only the key can make it match. */
const credentialKey = (key) => redactSecrets(`${key}=x`) !== `${key}=x`;

/** @returns {Walk} */
const newWalk = () => ({ left: REDACT_VALUES, depth: false, size: false });

/**
 * Every string in `value` (object keys too) through redactSecrets, as a fresh tree. A non-empty
 * string under a key that names a credential is masked whole: its value need not look like a
 * token for the grammar to know it is one, and a multi-word passphrase must not keep its tail.
 * A value past the walk's limits becomes null and the limit is recorded in `walk`.
 * @param {Walk} walk
 */
function redactDeep(value, walk, depth = 0, key = "") {
  if (--walk.left < 0) {
    walk.size = true;
    return null;
  }
  if (typeof value === "string")
    return value && key && credentialKey(key) ? "[REDACTED]" : redactSecrets(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= REDACT_DEPTH) {
    walk.depth = true;
    return null;
  }
  if (typeof value.toJSON === "function") return redactDeep(value.toJSON(), walk, depth + 1, key);
  if (Array.isArray(value)) return value.map((x) => redactDeep(x, walk, depth + 1, key));
  return Object.fromEntries(
    Object.entries(value).map(([k, x]) => [redactSecrets(k), redactDeep(x, walk, depth + 1, k)]),
  );
}

function writeMeta(dir, meta) {
  regularFile(join(dir, META)); // a link where meta.json should be is refused, not replaced
  const tmp = join(dir, `.meta.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600, flag: "wx" });
  renameSync(tmp, join(dir, META));
}

/** @returns {SessionMeta|null} null when missing, linked, corrupt or not a meta of this folder */
function readMeta(dir, id) {
  const path = join(dir, META);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const m = readJsonSafe(path);
  return isPlain(m) &&
    m.id === id &&
    typeof m.updatedAt === "string" &&
    Number.isSafeInteger(m.lastSeq) &&
    m.lastSeq >= 0
    ? m
    : null;
}

/** A line as a valid event of session `id`, or null. */
function parseLine(line, id) {
  try {
    const ev = JSON.parse(line);
    return validateEvent(ev).ok && ev.session === id ? ev : null;
  } catch {
    return null;
  }
}

/** Both log files in order; a corrupt, foreign or out-of-order line is skipped and counted. */
function readLog(dir, id) {
  /** @type {WorkspaceEvent[]} */
  const events = [];
  let skipped = 0;
  let last = 0;
  let torn = false;
  for (const name of [ROTATED, EVENTS]) {
    const path = join(dir, name);
    if (!regularFile(path)) continue;
    const text = readFileSync(path, "utf8");
    if (name === EVENTS) torn = text.length > 0 && !text.endsWith("\n");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const ev = parseLine(line, id);
      if (!ev || ev.seq <= last) {
        skipped++;
        continue;
      }
      last = ev.seq;
      events.push(ev);
    }
  }
  return { events, skipped, last, torn };
}

/**
 * What this process knows about a session's log. Cold (first use, or the log's size is not what
 * this process last wrote): check the folder, then take the seq from the log and meta.json.
 * @returns {SeqState}
 */
function seqState(dir, id) {
  const size = regularFile(join(dir, EVENTS))?.size ?? 0;
  const known = seqStates.get(dir);
  if (known && known.size === size) return known;
  if (!existsSync(dir)) throw new Error("unknown workspace session");
  assertReal(dir);
  const meta = readMeta(dir, id);
  if (!meta) throw new Error("unknown workspace session");
  tighten(dir);
  const disk = readLog(dir, id);
  /** @type {SeqState} */
  const fresh = {
    lastSeq: Math.max(meta.lastSeq, disk.last),
    lastAt: disk.events.at(-1)?.at ?? meta.updatedAt,
    size,
    torn: disk.torn,
    flushedAt: known?.flushedAt ?? 0,
  };
  seqStates.set(dir, fresh);
  return fresh;
}

/** Append one line, rotating first when it would take the log past `maxBytes`. */
function writeLine(dir, state, ev, maxBytes) {
  const file = join(dir, EVENTS);
  let line = `${JSON.stringify(ev)}\n`;
  if (state.size > 0 && state.size + Buffer.byteLength(line) > maxBytes) {
    renameSync(file, join(dir, ROTATED));
    state.size = 0;
  }
  // A torn last line (a crash mid-write) is closed off so it cannot swallow this event.
  if (state.torn && state.size > 0) line = `\n${line}`;
  const bytes = Buffer.from(line);
  const fd = openSync(file, APPEND_FLAGS, 0o600);
  try {
    for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done);
  } finally {
    closeSync(fd);
  }
  state.size += bytes.length;
  state.torn = false;
}

/** meta.json follows the log; a corrupt or linked meta is left alone (listSessions skips it). */
function flushMeta(dir, id, state, ms) {
  const meta = readMeta(dir, id);
  if (!meta) return;
  writeMeta(dir, { ...meta, updatedAt: state.lastAt, lastSeq: state.lastSeq });
  state.flushedAt = ms;
}

/** Hand `ev` to every live subscriber. A subscriber that appends is served after this event, so
 *  every subscriber sees events in seq order; one that throws or rejects is removed. */
function deliver(dir, ev) {
  const ch = channels.get(dir);
  if (!ch) return;
  ch.queue.push(ev);
  if (ch.delivering) return;
  ch.delivering = true;
  try {
    while (ch.queue.length) {
      const next = ch.queue.shift();
      for (const sub of [...ch.subs]) {
        if (!ch.subs.has(sub)) continue;
        try {
          const result = /** @type {any} */ (sub.fn(next));
          if (result && typeof result.then === "function")
            result.then(undefined, () => ch.subs.delete(sub));
        } catch {
          ch.subs.delete(sub);
        }
      }
    }
  } finally {
    ch.delivering = false;
    if (!ch.subs.size && channels.get(dir) === ch) channels.delete(dir);
  }
}

function degradedNote(kind, walk, error) {
  const hit = [walk.depth && "the redaction depth limit", walk.size && "the redaction size limit"];
  const limits = hit.filter(Boolean).join(" and ");
  return `${kind} event not stored as sent${limits ? ` (it hit ${limits})` : ""}: ${error}`;
}

/**
 * Create a session folder and its meta.json. Caller fields are redacted and stored beside the
 * reserved ones (`v`, `id`, `createdAt`, `updatedAt`, `lastSeq`, `closedAt`), which they cannot
 * override.
 * @param {string} root
 * @param {Record<string, unknown>} [meta] what a board card needs, at most META_MAX_BYTES
 * @param {{now?: () => number}} [opts]
 * @returns {string} the new session id
 */
export function createSession(root, meta = {}, { now = Date.now } = {}) {
  if (!isPlain(meta)) throw new TypeError("session meta must be an object");
  const walk = newWalk();
  const clean = JSON.parse(JSON.stringify(redactDeep(meta, walk)));
  if (walk.depth || walk.size || Buffer.byteLength(JSON.stringify(clean)) > META_MAX_BYTES)
    throw new RangeError(`session meta must be plain data under ${META_MAX_BYTES} bytes`);
  const id = newSessionId();
  const dir = sessionDir(root, id);
  const parent = dirname(dir);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  assertReal(parent);
  tighten(dirname(parent));
  tighten(parent);
  mkdirSync(dir, { mode: 0o700 });
  const at = iso(now());
  const extra = Object.fromEntries(Object.entries(clean).filter(([k]) => !RESERVED.has(k)));
  writeMeta(dir, { v: 1, id, createdAt: at, updatedAt: at, lastSeq: 0, closedAt: null, ...extra });
  return id;
}

/**
 * The session's meta.json, or null when the session does not exist (or its meta is corrupt).
 * @param {string} root
 * @param {string} id
 * @returns {SessionMeta|null}
 */
export function getSession(root, id) {
  const dir = sessionDir(root, id);
  if (existsSync(dir)) assertReal(dir);
  return readMeta(dir, id);
}

/**
 * Append one event and return it as stored: capped, redacted, with `session`, the next `seq` and
 * `at` assigned. A draft of a known kind that fails validation is stored as a `raw` note instead
 * (see the file header), so the returned event's kind is not always the draft's. Live subscribers
 * get the returned object before this returns. Throws for an invalid id, an unknown session, a
 * draft that is not an object or an unknown kind; then no seq is used up.
 * @param {string} root
 * @param {string} id
 * @param {EventDraft|Record<string, unknown>} draft `session`, `seq`, `at` in it are ignored
 * @param {{now?: () => number, maxBytes?: number}} [opts]
 * @returns {WorkspaceEvent}
 */
export function appendEvent(root, id, draft, { now = Date.now, maxBytes = EVENTS_MAX_BYTES } = {}) {
  const dir = sessionDir(root, id);
  if (!isPlain(draft)) throw new TypeError("an event draft must be an object");
  const { kind, ...fields } = /** @type {Record<string, unknown>} */ (draft);
  if (typeof kind !== "string" || !EVENT_KINDS.includes(/** @type {any} */ (kind)))
    throw new TypeError("unknown event kind");
  for (const k of ["v", "session", "seq", "at"]) delete fields[k];
  const state = seqState(dir, id);

  // Cap first (bounded work), redact the capped copy, cap again: redaction can lengthen text.
  const walk = newWalk();
  const body = makeEvent(kind, redactDeep(makeEvent(kind, fields), walk));
  const ms = now();
  const head = { v: EVENT_VERSION, session: id, seq: state.lastSeq + 1, at: iso(ms) };
  let ev = /** @type {WorkspaceEvent} */ ({ ...head, ...body });
  const check = validateEvent(ev);
  if (!check.ok)
    ev = /** @type {WorkspaceEvent} */ ({
      ...head,
      ...rawEvent("store", degradedNote(kind, walk, check.error)),
    });

  writeLine(dir, state, ev, maxBytes);
  state.lastSeq = ev.seq;
  state.lastAt = ev.at;
  deliver(dir, ev);
  if (FLUSH_NOW.has(kind) || ms - state.flushedAt >= META_FLUSH_MS) flushMeta(dir, id, state, ms);
  return ev;
}

/**
 * Receive every event of a session right after appendEvent stores it (the same object it
 * returns), in seq order. In-process only: the dash server is the single writer. Returns the
 * function that ends the subscription. A subscriber that throws, or returns a promise that
 * rejects, is removed and never breaks the append.
 * @param {string} root
 * @param {string} id
 * @param {Subscriber} fn
 * @returns {() => void}
 */
export function subscribe(root, id, fn) {
  if (typeof fn !== "function") throw new TypeError("a subscriber must be a function");
  const dir = sessionDir(root, id);
  if (!getSession(root, id)) throw new Error("unknown workspace session");
  let ch = channels.get(dir);
  if (!ch) {
    ch = { subs: new Set(), queue: [], delivering: false };
    channels.set(dir, ch);
  }
  if (ch.subs.size >= SUBSCRIBERS_MAX)
    throw new RangeError(`a session takes at most ${SUBSCRIBERS_MAX} subscribers`);
  const sub = { fn };
  ch.subs.add(sub);
  const channel = ch;
  return () => {
    channel.subs.delete(sub);
    if (!channel.subs.size && !channel.delivering && channels.get(dir) === channel)
      channels.delete(dir);
  };
}

/**
 * The session's events with `seq > afterSeq`: the rotated file, then the current one. A corrupt
 * line is skipped and counted. A session that does not exist reads as empty with
 * `missing: true`; an id that is not a session id throws, and so does a linked folder or log.
 * @param {string} root
 * @param {string} id
 * @param {number} [afterSeq]
 * @returns {ReadResult}
 */
export function readEvents(root, id, afterSeq = 0) {
  const dir = sessionDir(root, id);
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
    throw new TypeError("afterSeq must be a non-negative integer");
  if (!existsSync(dir)) return { events: [], skipped: 0, missing: true };
  assertReal(dir);
  const { events, skipped } = readLog(dir, id);
  return { events: events.filter((e) => e.seq > afterSeq), skipped, missing: false };
}

/**
 * Every session's meta, most recently updated first. A folder whose meta.json is missing,
 * linked or corrupt is skipped, and so is an entry that is not a real folder.
 * @param {string} root
 * @returns {SessionMeta[]}
 */
export function listSessions(root) {
  const dir = sessionsDir(root);
  if (!existsSync(dir)) return [];
  assertReal(dir);
  const metas = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SESSION_ID_RE.test(entry.name)) continue;
    const meta = readMeta(join(dir, entry.name), entry.name);
    if (meta) metas.push(meta);
  }
  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  return metas.sort(
    (a, b) =>
      desc(a.updatedAt, b.updatedAt) ||
      desc(String(a.createdAt), String(b.createdAt)) ||
      desc(b.id, a.id),
  );
}

/**
 * Mark the session closed (`closedAt`, once). Returns the meta, or null when the session does
 * not exist. Nothing is deleted.
 * @param {string} root
 * @param {string} id
 * @param {{now?: () => number}} [opts]
 * @returns {SessionMeta|null}
 */
export function closeSession(root, id, { now = Date.now } = {}) {
  const dir = sessionDir(root, id);
  if (existsSync(dir)) assertReal(dir);
  const meta = readMeta(dir, id);
  if (!meta) return null;
  if (meta.closedAt) return meta;
  const at = iso(now());
  const closed = { ...meta, closedAt: at, updatedAt: at };
  writeMeta(dir, closed);
  return closed;
}
