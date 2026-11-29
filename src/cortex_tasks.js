// forge cortex tasks — the `io.modelcontextprotocol/tasks` extension for the forge-cortex tools
// that can run long. For a client that declares the extension on the request, such a call is
// answered at once with a task handle (`resultType: "task"`) while the tool runs in a worker
// thread of this process; the client polls `tasks/get`, may `tasks/cancel`, and the task is
// dropped once its ttl from creation has passed. Every other client gets the synchronous
// answer it always had.
//
// A task is durably created before its handle is sent: its record (id, tool, status, times —
// never the arguments or the result) is written to `.forge/mcp-tasks/<instance>.json` in the
// repository first, one file per server process so two servers never race on one file. When a
// client polls a task that an earlier, exited server process created, the record says so and
// the task is reported failed instead of unknown. Results stay in memory.
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const TASK_TTL_MS = 30 * 60 * 1000;
export const TASK_POLL_MS = 1000;
// Two tools at once: a third waits its turn (status working, "queued"). Each one may walk and
// parse the whole repository, so more in parallel buys contention rather than speed.
export const MAX_RUNNING = 2;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

/**
 * The tools that become tasks, each with why it can take long. predict_impact, substrate_check
 * and preflight_check build the atlas (walk and parse every source file) when none is cached or
 * it is stale; rank_code, scope_files and collide_check walk the import graph of the whole
 * repository; dep_check asks each package's registry and OSV over the network; forge_evidence
 * and forge_develop do live web research when given `web` terms, and are quick without them.
 * @type {Record<string, (args: any) => boolean>}
 */
export const TASK_TOOLS = {
  predict_impact: () => true,
  substrate_check: () => true,
  preflight_check: () => true,
  rank_code: () => true,
  scope_files: () => true,
  collide_check: () => true,
  dep_check: () => true,
  // A supervised run can take minutes; it runs in-process (cortex_mcp.js taskRunner) so that a
  // cancel stops it at its next checkpoint instead of orphaning the processes it started.
  forge_harness_run: () => true,
  forge_evidence: (args) => typeof args?.web === "string" && args.web.trim() !== "",
  forge_develop: (args) => typeof args?.web === "string" && args.web.trim() !== "",
};

/** Whether this call runs as a task when the client allows one. */
export const runsAsTask = (tool, args) => Object.hasOwn(TASK_TOOLS, tool) && TASK_TOOLS[tool](args);

/** Whether the request's client capabilities declare the tasks extension. */
export function tasksDeclared(caps) {
  const ext = caps && typeof caps === "object" ? caps.extensions : undefined;
  const v = ext && typeof ext === "object" ? ext[TASKS_EXTENSION] : undefined;
  return Boolean(v) && typeof v === "object";
}

/**
 * Run one tool call in a worker thread. The worker's stdout is its own stream, drained here, so
 * a stray print from a tool can never reach the protocol stream. Cancelling terminates it.
 * @param {{tool: string, args: any, host?: string}} call
 * @returns {{promise: Promise<string>, cancel: () => void}}
 */
export function runInWorker({ tool, args, host }) {
  const worker = new Worker(new URL("./cortex_task_worker.js", import.meta.url), {
    workerData: { tool, args, host },
    stdout: true,
  });
  worker.stdout.resume();
  // An idle client connection keeps this process alive; a running task alone does not.
  worker.unref();
  const promise = new Promise((resolve, reject) => {
    worker.once("message", (m) => {
      if (m?.ok) resolve(m.text);
      else reject(new Error(m?.message ?? "the task failed"));
      worker.terminate();
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`the task's worker stopped (exit ${code})`)));
  });
  return { promise, cancel: () => void worker.terminate() };
}

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
};

const iso = (ms) => new Date(ms).toISOString();

/**
 * @typedef {{taskId: string, tool: string, args: any, host?: string, status: string,
 *   statusMessage?: string, createdAt: number, lastUpdatedAt: number, ttlMs: number,
 *   pollIntervalMs: number, result?: any, error?: {code: number, message: string},
 *   cancel?: () => void, timer?: any}} TaskRecord
 */

export class TaskTable {
  /**
   * @param {{root: string, ttlMs?: number, pollIntervalMs?: number, maxRunning?: number,
   *   now?: () => number, run?: typeof runInWorker, dir?: string}} opts
   */
  constructor({
    root,
    ttlMs = TASK_TTL_MS,
    pollIntervalMs = TASK_POLL_MS,
    maxRunning = MAX_RUNNING,
    now = Date.now,
    run = runInWorker,
    dir,
  }) {
    this.dir = dir ?? join(root, ".forge", "mcp-tasks");
    this.ttlMs = ttlMs;
    this.pollIntervalMs = pollIntervalMs;
    this.maxRunning = maxRunning;
    this.now = now;
    this.run = run;
    this.instance = randomUUID();
    this.file = join(this.dir, `${this.instance}.json`);
    /** @type {Map<string, TaskRecord>} */
    this.tasks = new Map();
    /** @type {TaskRecord[]} */
    this.queue = [];
    this.running = 0;
    this.collected = false;
    this.closed = false;
  }

  /** The Task object a handle or a poll carries. */
  view(t) {
    return {
      taskId: t.taskId,
      status: t.status,
      ...(t.statusMessage ? { statusMessage: t.statusMessage } : {}),
      createdAt: iso(t.createdAt),
      lastUpdatedAt: iso(t.lastUpdatedAt),
      ttlMs: t.ttlMs,
      pollIntervalMs: t.pollIntervalMs,
    };
  }

  /** The tasks/get body: the Task plus its result (completed) or error (failed). */
  detailed(t) {
    return {
      ...this.view(t),
      ...(t.status === "completed" ? { result: t.result } : {}),
      ...(t.status === "failed" ? { error: t.error } : {}),
    };
  }

  /** Write this process's task records; throws when the state directory is not writable. */
  persist() {
    mkdirSync(this.dir, { recursive: true });
    try {
      // Derived, per-machine state: the folder ignores itself, like the HTTP cache.
      writeFileSync(join(this.dir, ".gitignore"), "# forge-cortex task records\n*\n", {
        flag: "wx",
      });
    } catch {}
    const records = [...this.tasks.values()].map((t) => ({
      taskId: t.taskId,
      tool: t.tool,
      status: t.status,
      createdAt: t.createdAt,
      lastUpdatedAt: t.lastUpdatedAt,
      ttlMs: t.ttlMs,
    }));
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      `${JSON.stringify({ version: 1, pid: process.pid, instance: this.instance, tasks: records })}\n`,
    );
    renameSync(tmp, this.file);
    if (!this.collected) {
      this.collected = true;
      this.collect();
    }
  }

  /** Best-effort persist after a status change: the in-memory table stays the truth. */
  save() {
    try {
      this.persist();
    } catch {}
  }

  /** Remove the record files of exited servers whose tasks have all expired. */
  collect() {
    let names = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith(".json"));
    } catch {
      return;
    }
    const now = this.now();
    for (const name of names) {
      const path = join(this.dir, name);
      if (path === this.file) continue;
      try {
        const doc = JSON.parse(readFileSync(path, "utf8"));
        const live = (doc.tasks ?? []).some((r) => r.createdAt + r.ttlMs > now);
        if (!alive(doc.pid) && !live) unlinkSync(path);
      } catch {}
    }
  }

  /** Drop every task whose ttl from creation has passed; a running one is stopped first. */
  sweep() {
    const now = this.now();
    let changed = false;
    for (const t of [...this.tasks.values()]) {
      if (t.createdAt + t.ttlMs > now) continue;
      this.queue = this.queue.filter((q) => q !== t);
      if (t.cancel) {
        t.cancel();
        t.cancel = undefined;
        this.running--;
      }
      clearTimeout(t.timer);
      this.tasks.delete(t.taskId);
      changed = true;
    }
    if (changed) {
      this.save();
      this.pump();
    }
  }

  /**
   * Create a task for one call, durably, and start it. Null when the record cannot be written:
   * the caller then answers synchronously, since a handle must never point at nothing.
   * @param {string} tool
   * @param {any} args
   * @param {string} [host]
   */
  create(tool, args, host) {
    if (this.closed) return null;
    this.sweep();
    const at = this.now();
    /** @type {TaskRecord} */
    const t = {
      taskId: randomUUID(),
      tool,
      args,
      host,
      status: "working",
      statusMessage: "queued",
      createdAt: at,
      lastUpdatedAt: at,
      ttlMs: this.ttlMs,
      pollIntervalMs: this.pollIntervalMs,
    };
    this.tasks.set(t.taskId, t);
    try {
      this.persist();
    } catch {
      this.tasks.delete(t.taskId);
      return null;
    }
    t.timer = setTimeout(() => this.sweep(), this.ttlMs + 5);
    t.timer.unref?.();
    this.queue.push(t);
    this.pump();
    return t;
  }

  /** Start queued tasks while there is room. */
  pump() {
    while (!this.closed && this.running < this.maxRunning && this.queue.length) {
      const t = this.queue.shift();
      this.running++;
      t.statusMessage = "running";
      t.lastUpdatedAt = this.now();
      const { promise, cancel } = this.run({ tool: t.tool, args: t.args, host: t.host });
      t.cancel = cancel;
      promise.then(
        (text) =>
          this.finish(t, "completed", {
            result: { resultType: "complete", content: [{ type: "text", text }] },
          }),
        (err) =>
          this.finish(t, "failed", {
            error: {
              code: -32603,
              message: `tool ${t.tool} failed: ${String(err?.message ?? err).slice(0, 300)}`,
            },
          }),
      );
    }
  }

  /** Move a task to a terminal status once; later outcomes of the same run are ignored. */
  finish(t, status, extra = {}, statusMessage = undefined) {
    if (TERMINAL.has(t.status) || !this.tasks.has(t.taskId)) return;
    if (t.cancel) {
      t.cancel = undefined;
      this.running--;
    }
    this.queue = this.queue.filter((q) => q !== t);
    t.status = status;
    t.statusMessage = statusMessage;
    t.lastUpdatedAt = this.now();
    t.args = undefined;
    Object.assign(t, extra);
    this.save();
    this.pump();
  }

  /**
   * The tasks/get body for an id, or null for one this server does not know (or that expired).
   * @param {string} taskId
   */
  get(taskId) {
    this.sweep();
    const t = this.tasks.get(taskId);
    return t ? this.detailed(t) : this.fromRecord(taskId);
  }

  /**
   * A task an exited server process created: its durable record survives it, its result does
   * not. Null when no record names the id, it expired, or its server is still running (then
   * the task is that server's, not this one's).
   * @param {string} taskId
   */
  fromRecord(taskId) {
    if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/.test(taskId)) return null;
    let names = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith(".json"));
    } catch {
      return null;
    }
    const now = this.now();
    for (const name of names) {
      const path = join(this.dir, name);
      if (path === this.file) continue;
      let doc;
      try {
        doc = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        continue;
      }
      const r = (doc.tasks ?? []).find((x) => x.taskId === taskId);
      if (!r || !(r.createdAt + r.ttlMs > now) || alive(doc.pid)) continue;
      const base = {
        taskId,
        createdAt: iso(r.createdAt),
        lastUpdatedAt: iso(r.lastUpdatedAt),
        ttlMs: r.ttlMs,
        pollIntervalMs: this.pollIntervalMs,
      };
      if (r.status === "cancelled") return { ...base, status: "cancelled" };
      return {
        ...base,
        status: "failed",
        statusMessage: "server restarted",
        error: {
          code: -32603,
          message: `forge-cortex stopped ${r.status === "completed" ? "after" : "before"} ${r.tool} finished and kept no result across the restart; call the tool again`,
        },
      };
    }
    return null;
  }

  /**
   * Cancel a task: a queued one never starts, a running one's worker is stopped. A task that
   * already ended keeps its status (cancellation is cooperative). False for an unknown id.
   * @param {string} taskId
   */
  cancel(taskId) {
    this.sweep();
    const t = this.tasks.get(taskId);
    if (!t) return this.fromRecord(taskId) !== null;
    if (TERMINAL.has(t.status)) return true;
    t.cancel?.();
    this.finish(t, "cancelled", {}, "cancelled by the client");
    return true;
  }

  /**
   * tasks/update: these tasks never wait for input, so there is no outstanding request a
   * response could answer; responses are ignored. False for an unknown id.
   * @param {string} taskId
   */
  update(taskId) {
    this.sweep();
    return this.tasks.has(taskId) || this.fromRecord(taskId) !== null;
  }

  /** The client went away: no one can poll these tasks any more, so stop them and say so. */
  shutdown() {
    this.closed = true;
    for (const t of [...this.tasks.values()]) {
      clearTimeout(t.timer);
      if (TERMINAL.has(t.status)) continue;
      t.cancel?.();
      this.finish(t, "failed", {
        error: { code: -32603, message: "the client disconnected before the task finished" },
      });
    }
  }
}
