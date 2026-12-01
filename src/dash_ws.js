// The coding-agent workspace routes of `forge dash` (spec FR-009). src/dash.js hands every
// `/api/ws/` request here, after its Host guard, before its own GET/POST handling.
//
// Access, on top of the dash's Host guard (repeated here):
//   - Loopback bind only, for every route: the routes start agents and carry code and paths.
//   - Reads and the SSE stream need the dash session cookie (from a launch link, see src/dash.js
//     "Access control") AND the dash token in its header, both compared in constant time. The
//     token never goes in the query string: a URL ends up in logs and history. A browser reads
//     the stream with `fetch` and the header (EventSource cannot send headers).
//   - Writes need the dash write gate (session cookie + token + this origin, src/dash.js
//     writeAllowed), a JSON content type (415), a body under WS_BODY_MAX_BYTES (413) with only
//     known fields (400).
//   - The hook route takes the session's own hook token (checked in constant time by
//     brokerRoute), not the dash cookie or token, and no Origin: the caller is the agent's hook
//     process, which has no browser session.
// Every answer is JSON, errors included; the SSE stream is the one exception.

import { createHash, timingSafeEqual } from "node:crypto";
import { hostAllowed, TOKEN_HEADER, writeAllowed } from "./dash.js";
import { brokerRoute } from "./workspace/broker.js";
import { createWorkspace, WorkspaceError } from "./workspace/sessions.js";
import { getSession, readEvents, SESSION_ID_RE, subscribe } from "./workspace/store.js";

export const WS_PREFIX = "/api/ws/";
/** The SSE heartbeat (spec FR-009: 15 seconds), so proxies and the browser keep the stream. */
export const SSE_PING_MS = 15_000;
/** Open event streams per session. Hand-set, 2026-11-30: a few tabs on one session; the store
 *  allows more listeners (SUBSCRIBERS_MAX) for the server's own. */
export const SSE_MAX_PER_SESSION = 4;
/** Bytes an SSE client may leave unread before it is dropped (it reconnects from its last id).
 *  Hand-set, 2026-11-30: a burst of large tool outputs; a client that stops reading must not
 *  grow the server without bound. The replay follows the client's pace (it waits for "drain"),
 *  and live events that arrive meanwhile are held under the same cap. */
export const SSE_BUFFER_MAX_BYTES = 16 * 1024 * 1024;
/** The largest write body. Hand-set, 2026-11-30: a full-length prompt (PROMPT_MAX UTF-16
 *  units) is at most 128 KiB as UTF-8 (escapes aside), with room for the other fields. */
export const WS_BODY_MAX_BYTES = 256 * 1024;
/** Idempotency keys remembered for create. Hand-set: far more than one page retries. */
export const IDEMPOTENCY_KEEP = 256;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;
const AFTER_RE = /^\d{1,15}$/;
const FIELDS = {
  create: ["agent", "mode", "prompt", "model", "worktree", "base", "budget"],
  prompt: ["text", "when"],
  cancel: [],
  close: [],
  answer: ["decision", "argsHash", "reason"],
};

/**
 * @typedef {ReturnType<typeof createWorkspace>} Workspace
 * @typedef {import("node:http").IncomingMessage} Req
 * @typedef {import("node:http").ServerResponse} Res
 * @typedef {{name: string, method: string, id?: string, rid?: string}} Route
 */

function send(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

/** The error's status and JSON body: a WorkspaceError says its own; anything else is a 500. */
function failure(err) {
  if (err instanceof WorkspaceError)
    return { code: err.status, body: { error: err.message, ...err.extra } };
  return { code: 500, body: { error: "the workspace failed" } };
}

const digest = (s) => createHash("sha256").update(String(s)).digest();
/** The dash token from its header, compared in constant time. */
function tokenOk(req, token) {
  const got = req.headers[TOKEN_HEADER];
  return (
    typeof got === "string" &&
    typeof token === "string" &&
    token.length > 0 &&
    timingSafeEqual(digest(got), digest(token))
  );
}

/** Which route a path names, or null. */
function matchRoute(pathname) {
  const parts = pathname.slice(WS_PREFIX.length).split("/");
  const [a, id, b, rid] = parts;
  const n = parts.length;
  if (a === "agents" && n === 1) return { name: "agents", method: "GET" };
  if (a === "hook" && id === "permission" && n === 2) return { name: "hook", method: "POST" };
  if (a !== "sessions") return null;
  if (n === 1) return { name: "sessions", method: "GET POST" };
  if (n === 2) return { name: "session", method: "GET", id };
  if (n === 3 && b === "events") return { name: "events", method: "GET", id };
  if (n === 3 && (b === "prompt" || b === "cancel" || b === "close"))
    return { name: b, method: "POST", id };
  if (n === 4 && b === "permissions") return { name: "answer", method: "POST", id, rid };
  return null;
}

/** The whole request body, at most `max` bytes. Over the cap the rest is drained, unread,
 *  so the 413 reaches a client that is still sending. */
function readBody(req, max) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size <= max) chunks.push(c);
    });
    req.on("end", () =>
      resolve(size > max ? { status: 413 } : { text: Buffer.concat(chunks).toString("utf8") }),
    );
    req.on("error", () => resolve({ status: 400 }));
  });
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Resolves when `res` can take more ("drain") or is gone ("close"). */
function drained(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      resolve(undefined);
    };
    res.on("drain", done);
    res.on("close", done);
  });
}

/**
 * The handler for every `/api/ws/` request. Resolves true when it answered the request.
 * @param {{root: string, workspace: Workspace, broker?: Workspace["broker"], token: string,
 *   sessionOk: (req: Req) => boolean, boundHost: string, port: number, pingMs?: number,
 *   sseMax?: number, bodyMax?: number, bufferMax?: number}} opts
 *   `sessionOk`: does the request carry a live dash session cookie (src/dash.js)?
 *   `broker`: what the hook route asks (default the workspace's); `pingMs`, `sseMax`,
 *   `bodyMax`, `bufferMax`: SSE_PING_MS, SSE_MAX_PER_SESSION, WS_BODY_MAX_BYTES and
 *   SSE_BUFFER_MAX_BYTES unless a test changes them
 * @returns {((req: Req, res: Res, url: URL) => Promise<boolean>) & {stopStreams: () => void}}
 *   `stopStreams` ends every open event stream and refuses new ones (the dash is stopping)
 */
export function wsHandler({
  root,
  workspace,
  broker = workspace.broker,
  token,
  sessionOk,
  boundHost,
  port,
  pingMs = SSE_PING_MS,
  sseMax = SSE_MAX_PER_SESSION,
  bodyMax = WS_BODY_MAX_BYTES,
  bufferMax = SSE_BUFFER_MAX_BYTES,
}) {
  const bound = { boundHost, port, token, sessionOk };
  const hook = brokerRoute(/** @type {any} */ (broker), {
    token: (session) => workspace.hookToken(session),
  });
  /** @type {Map<string, number>} session → open event streams */
  const streams = new Map();
  /** @type {Set<Res>} every open event stream, ended when the dash stops */
  const sse = new Set();
  let stopped = false;
  /** @type {Map<string, {digest: string, outcome: Promise<{code: number, body: object}>}>} */
  const keys = new Map();

  // ── reads ──────────────────────────────────────────────────────────────────────────────

  async function read(route, res) {
    if (route.name === "agents") return send(res, 200, { agents: await workspace.agents() });
    if (route.name === "sessions") return send(res, 200, { sessions: workspace.list() });
    const one = workspace.get(/** @type {string} */ (route.id));
    return one ? send(res, 200, one) : send(res, 404, { error: "no such session" });
  }

  function events(req, res, url, id) {
    if (stopped) return send(res, 503, { error: "the dashboard is stopping" });
    if (!SESSION_ID_RE.test(id) || !getSession(root, id))
      return send(res, 404, { error: "no such session" });
    const last = req.headers["last-event-id"];
    const raw = typeof last === "string" ? last.trim() : (url.searchParams.get("after") ?? "0");
    if (!AFTER_RE.test(raw))
      return send(res, 400, { error: "Last-Event-ID (or ?after) must be a whole number" });
    const after = Number(raw);
    const count = streams.get(id) ?? 0;
    if (count >= sseMax)
      return send(res, 429, { error: `at most ${sseMax} event streams per session` });

    let lastSent = after;
    /** Live events that arrive while the replay is written, sent after it; null once live. */
    /** @type {{seq: number, frame: string}[]|null} */
    let held = [];
    let heldBytes = 0;
    const frame = (ev) => `id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`;
    /** Write one frame; false when the client should be given time to read. A client that
     *  already has more than `bufferMax` unread is dropped (it reconnects from its last id). */
    const write = (seq, text) => {
      if (seq <= lastSent || res.destroyed || res.writableEnded) return true;
      if (res.writableLength > bufferMax) {
        res.destroy();
        return true;
      }
      lastSent = seq;
      return res.write(text);
    };
    const onLive = (ev) => {
      if (!held) return void write(ev.seq, frame(ev));
      const text = frame(ev);
      held.push({ seq: ev.seq, frame: text });
      heldBytes += Buffer.byteLength(text);
      if (heldBytes > bufferMax) res.destroy();
    };
    let unsubscribe;
    let backlog;
    try {
      // Subscribe, then read the log, with no await between: an event stored after the read
      // arrives live (held until the replay is out), and seq dedupes anything seen twice.
      unsubscribe = subscribe(root, id, onLive);
    } catch (err) {
      const busy = err instanceof RangeError;
      return send(res, busy ? 429 : 500, {
        error: busy ? "too many listeners on this session" : "the event log could not be read",
      });
    }
    try {
      backlog = readEvents(root, id, after).events;
    } catch {
      unsubscribe();
      return send(res, 500, { error: "the event log could not be read" });
    }
    streams.set(id, count + 1);
    sse.add(res);
    let ping = null;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      sse.delete(res);
      if (ping) clearInterval(ping);
      const left = (streams.get(id) ?? 1) - 1;
      if (left > 0) streams.set(id, left);
      else streams.delete(id);
    };
    // The response's "close" is the connection going away (the request's fires once its
    // body is read, which says nothing about the stream).
    res.on("close", cleanup);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
      connection: "keep-alive",
    });
    res.flushHeaders();
    // The replay follows the client's pace (a log is up to about twice the store's 8 MiB cap),
    // so it never fills the buffer; then the held live events, then live and the heartbeat.
    (async () => {
      for (const ev of backlog) {
        if (closed) return;
        if (!write(ev.seq, frame(ev))) await drained(res);
      }
      for (const h of /** @type {{seq: number, frame: string}[]} */ (held)) write(h.seq, h.frame);
      held = null;
      if (closed) return;
      ping = setInterval(() => {
        if (res.writableLength > bufferMax) res.destroy();
        else if (!res.destroyed && !res.writableEnded) res.write(": ping\n\n");
      }, pingMs);
      ping.unref?.();
    })().catch(() => res.destroy());
  }

  // ── writes ─────────────────────────────────────────────────────────────────────────────

  function created(body) {
    return workspace.create(/** @type {any} */ (body)).then(
      (id) => ({ code: 201, body: { id } }),
      (err) => failure(err),
    );
  }

  async function create(req, res, body, text) {
    const key = req.headers["idempotency-key"];
    if (key === undefined) {
      const r = await created(body);
      return send(res, r.code, r.body);
    }
    if (typeof key !== "string" || !KEY_RE.test(key))
      return send(res, 400, { error: "idempotency-key must be 8-128 letters, digits, - or _" });
    const sum = digest(text).toString("hex");
    let entry = keys.get(key);
    if (entry && entry.digest !== sum)
      return send(res, 409, { error: "this idempotency-key was used for a different session" });
    if (!entry) {
      entry = { digest: sum, outcome: created(body) };
      keys.set(key, entry);
      if (keys.size > IDEMPOTENCY_KEEP) keys.delete(keys.keys().next().value);
      const mine = entry;
      // Only a create that made a session is replayed; a refusal can be retried as it is.
      mine.outcome.then((r) => {
        if (!("id" in r.body) && keys.get(key) === mine) keys.delete(key);
      });
    }
    const r = await entry.outcome;
    return send(res, r.code, r.body);
  }

  async function write(route, req, res) {
    if (!writeAllowed(req, bound)) {
      req.resume();
      return send(res, 403, {
        error: "write refused: missing dashboard token or foreign origin — use the dashboard page",
      });
    }
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      req.resume();
      return send(res, 415, { error: "send application/json" });
    }
    const got = await readBody(req, bodyMax);
    if (got.status === 413) return send(res, 413, { error: `body over ${bodyMax} bytes` });
    if (got.status) return send(res, 400, { error: "the body could not be read" });
    let body = {};
    if (got.text.trim())
      try {
        body = JSON.parse(got.text);
      } catch {
        return send(res, 400, { error: "the body is not JSON" });
      }
    if (!isPlain(body)) return send(res, 400, { error: "the body must be a JSON object" });
    const allowed = FIELDS[route.name === "sessions" ? "create" : route.name];
    const extra = Object.keys(body).find((k) => !allowed.includes(k));
    if (extra) return send(res, 400, { error: `unknown field ${extra}` });

    if (route.name === "sessions") return create(req, res, body, got.text);
    const id = /** @type {string} */ (route.id);
    if (route.name === "prompt") {
      workspace.prompt(id, body.text, body.when === undefined ? {} : { when: body.when });
      return send(res, 202, { ok: true });
    }
    if (route.name === "cancel") return send(res, 202, workspace.cancel(id));
    if (route.name === "close") return send(res, 200, await workspace.close(id));
    if (!REQUEST_ID_RE.test(/** @type {string} */ (route.rid)))
      return send(res, 404, { error: "unknown request" });
    const rid = /** @type {string} */ (route.rid);
    return send(res, 200, workspace.answer(id, rid, /** @type {any} */ (body)));
  }

  // ── dispatch ───────────────────────────────────────────────────────────────────────────

  async function dispatch(req, res, url) {
    if (!hostAllowed(req, bound))
      return send(res, 403, { error: "refused: the Host header does not name this server" });
    if (!LOOPBACK_HOSTS.has(boundHost)) {
      req.resume();
      return send(res, 403, {
        error: "The workspace is served only when the dashboard listens on loopback.",
      });
    }
    const route = matchRoute(url.pathname);
    if (!route) {
      req.resume();
      return send(res, 404, { error: "not found" });
    }
    if (!route.method.split(" ").includes(String(req.method))) {
      req.resume();
      return send(
        res,
        405,
        { error: "method not allowed" },
        { allow: route.method.replace(" ", ", ") },
      );
    }
    if (route.name === "hook") return hook(req, res);
    if (req.method === "POST") return write(route, req, res);
    if (typeof sessionOk !== "function" || !sessionOk(req) || !tokenOk(req, token))
      return send(res, 403, {
        error: "refused: open the dashboard from its launch link (session cookie and token needed)",
      });
    if (route.name === "events") return events(req, res, url, /** @type {string} */ (route.id));
    return read(route, res);
  }

  /** @param {Req} req @param {Res} res @param {URL} url */
  const handle = async (req, res, url) => {
    if (!url.pathname.startsWith(WS_PREFIX)) return false;
    try {
      await dispatch(req, res, url);
    } catch (err) {
      if (res.headersSent) res.destroy();
      else {
        const r = failure(err);
        send(res, r.code, r.body);
      }
    }
    return true;
  };
  /** The dash is stopping: end every open event stream (they would hold its close open) and
   *  refuse new ones. */
  const stopStreams = () => {
    stopped = true;
    for (const res of [...sse]) res.destroy();
  };
  return Object.assign(handle, { stopStreams });
}

/**
 * The workspace and its routes for one dash server (src/dash.js builds this on the first
 * `/api/ws/` request, once the port is known).
 * @param {string} root
 * @param {{token: string, sessionOk: (req: Req) => boolean, boundHost: string, port: number,
 *   address?: string, pingMs?: number, sseMax?: number, sseBufferMax?: number}
 *   & Omit<Parameters<typeof createWorkspace>[0], "root"|"port"|"host">} opts
 *   `address`: the address the server listens on (an IPv6 loopback gets an IPv6 hook URL);
 *   `sseBufferMax`: SSE_BUFFER_MAX_BYTES unless a test changes it; the rest goes to
 *   createWorkspace (tests inject `start`, `detect`, `env`, `cancelGraceMs`)
 */
export function mountWorkspace(
  root,
  { token, sessionOk, boundHost, port, address, pingMs, sseMax, sseBufferMax, ...rest },
) {
  const host = address === "::1" || boundHost === "::1" ? "::1" : "127.0.0.1";
  const workspace = createWorkspace({ root, port, host, ...rest });
  const handle = wsHandler({
    root,
    workspace,
    token,
    sessionOk,
    boundHost,
    port,
    pingMs,
    sseMax,
    bufferMax: sseBufferMax,
  });
  /** Deny, SIGINT and end the event streams at once; resolves once the agents have exited
   *  (bounded: see createWorkspace's shutdown). */
  const shutdown = () => {
    const stopping = workspace.shutdown();
    handle.stopStreams();
    return stopping;
  };
  return { handle, workspace, shutdown };
}
