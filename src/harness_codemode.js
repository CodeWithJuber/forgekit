// Code Mode: one script instead of many tool round trips. The model sends `run_script` with an ES
// module whose default export is `async (tools) => result`; `tools` holds one async function per
// tool this run may call. Every call the script makes travels back to the harness over stdio and
// passes the same gate, budget and step log as a direct call (src/harness_loop.js). Only the
// returned value, the log lines and a one-line ledger reach the model; each call's full output
// stays in its step file, one `read_step` away. That is the token saving.
//
// Containment, from the inside out:
//   1. The script runs in a fresh V8 context (node:vm) that holds only ECMAScript built-ins: no
//      process, require, fetch, timers or Buffer. Static and dynamic imports are refused, and
//      code generation from strings is off. Nothing but strings crosses into that context: the
//      one host function (`send`) stays in the driver's closure and its errors are swallowed
//      there, so the script cannot reach a host-realm object to climb out through.
//   2. That context lives in a separate Node.js process under the permission model, with no
//      file read or write access at all, no child processes, workers, addons or WASI, an empty
//      environment and a heap cap (spawnSandboxedNode, shared with skills).
//   3. The parent enforces the wall clock, the call cap, the concurrency cap and the output cap,
//      and kills the process (SIGKILL) at the first breach.
// Node 20–24's permission model does not confine sockets (Node 25 adds --allow-net), so the
// network is refused twice: layer 1 is a realm of its own (never a contextified host object,
// whose prototype chain once led to the host Function and a socket), and the process drops
// fetch, WebSocket and its module loaders before any script runs.
import { performance } from "node:perf_hooks";
import {
  SANDBOX_ENV_PRELUDE,
  sandboxPermissionFlag,
  spawnSandboxedNode,
} from "./harness_sandbox.js";

/** Budget keys for scripts: their defaults and accepted ranges. */
export const SCRIPT_BUDGET = Object.freeze({
  scriptTimeoutMs: Object.freeze({ default: 30000, min: 1000, max: 600000 }),
  scriptMaxCalls: Object.freeze({ default: 50, min: 1, max: 1000 }),
  // The whole result the model reads, at most the 20,000-byte cap of any tool output.
  scriptMaxOutputBytes: Object.freeze({ default: 20000, min: 1024, max: 20000 }),
});
/** Inner calls the harness runs at once for one script; the rest wait their turn. */
export const SCRIPT_CONCURRENCY = 4;
const MEMORY_MB = 128;
const LINE_CHARS = 1024 * 1024; // one protocol message
const STDOUT_BYTES = 16 * 1024 * 1024; // everything one script may print
const LOG_LINES = 50;
const LOG_LINE_CHARS = 500;
/** Time a finished or timed-out script gets for its in-flight calls (each capped at 60 s). */
export const SCRIPT_SETTLE_MS = 65000;

/** Why a script budget value is refused, or null. */
export function scriptBudgetProblem(key, value) {
  const range = SCRIPT_BUDGET[key];
  if (!range) return `unknown script budget ${key}`;
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max)
    return `${key} must be an integer from ${range.min} to ${range.max}`;
  return null;
}

/* The driver runs INSIDE the script's context and may use ECMAScript built-ins only. It is the
 * only code that holds `send`, the host function that writes one protocol line; every value it
 * passes is a string, and it never lets a host error reach the script. Built-ins it relies on
 * are captured before the script can replace them. It is evaluated as strict code (see RUNNER),
 * so the script cannot walk `.caller` from one of its callbacks up into the driver. */
function scriptDriver(send, setupJson) {
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  const freeze = Object.freeze;
  const create = Object.create;
  const floor = Math.floor;
  const PromiseCtor = Promise;
  const ErrorCtor = Error;
  const StringCtor = String;
  const setup = parse(setupJson);
  const pending = create(null);
  let next = 0;
  let settled = false;
  function post(message) {
    let line;
    try {
      line = stringify(message);
    } catch {
      return false;
    }
    if (typeof line !== "string") return false;
    try {
      send(line);
    } catch {
      return false;
    }
    return true;
  }
  function describe(e) {
    try {
      if (e !== null && typeof e === "object" && typeof e.message === "string") {
        const name = typeof e.name === "string" ? e.name : "Error";
        const code = typeof e.code === "string" ? ` [${e.code}]` : "";
        return `${name}${code}: ${e.message}`.slice(0, 1000);
      }
      return StringCtor(e).slice(0, 1000);
    } catch {
      return "The script threw a value that cannot be printed";
    }
  }
  function show(value) {
    if (typeof value === "string") return value;
    try {
      const text = stringify(value);
      if (typeof text === "string") return text;
    } catch {}
    return describe(value);
  }
  function toolError(e) {
    /** @type {any} */
    const err = new ErrorCtor(`${e.tool} ${e.code}: ${e.reason}`);
    err.name = "ToolError";
    err.code = e.code;
    err.tool = e.tool;
    err.reason = e.reason;
    if (e.step) err.step = e.step;
    return err;
  }
  const tools = create(null);
  for (const name of setup.names) {
    tools[name] = (args) =>
      new PromiseCtor((resolve, reject) => {
        if (settled) {
          reject(toolError({ tool: name, code: "closed", reason: "the script already finished" }));
          return;
        }
        const id = ++next;
        pending[id] = { resolve, reject };
        if (!post({ type: "call", id, tool: name, args: args === undefined ? {} : args })) {
          delete pending[id];
          reject(toolError({ tool: name, code: "invalid", reason: "arguments must be JSON" }));
        }
      });
  }
  const log = (...values) => {
    let text = "";
    for (const value of values) text += (text ? " " : "") + show(value);
    post({ type: "log", text: text.slice(0, setup.maxLogChars) });
  };
  tools.log = log;
  freeze(tools);
  /** @type {any} */ (globalThis).console = freeze({
    log,
    info: log,
    warn: log,
    error: log,
    debug: log,
  });
  function receive(line) {
    let m;
    try {
      m = parse(line);
    } catch {
      return;
    }
    if (m === null || typeof m !== "object") return;
    const waiting = pending[m.id];
    if (!waiting) return;
    delete pending[m.id];
    if (m.ok === true) waiting.resolve(m.value);
    else waiting.reject(toolError(m.error ?? { tool: "?", code: "failed", reason: "no reason" }));
  }
  async function run(namespace) {
    let main;
    try {
      main = namespace.default;
    } catch {}
    if (typeof main !== "function") {
      settled = true;
      post({
        type: "error",
        message: "The script must `export default` an async (tools) => result",
      });
      return;
    }
    let value;
    try {
      value = await main(tools);
    } catch (e) {
      settled = true;
      post({ type: "error", message: describe(e) });
      return;
    }
    settled = true;
    let text;
    try {
      text = stringify(value === undefined ? null : value);
    } catch (e) {
      post({ type: "error", message: `The returned value is not JSON: ${describe(e)}` });
      return;
    }
    if (typeof text !== "string") text = "null";
    const length = text.length;
    if (length > setup.maxResultChars) {
      const keep = floor(setup.maxResultChars / 2);
      text = text.slice(0, keep) + text.slice(length - keep);
    }
    post({ type: "result", json: text, length });
  }
  function refuse(specifier) {
    /** @type {any} */
    const err = new ErrorCtor(
      `Scripts cannot import modules (${specifier}): use the tools object you are given`,
    );
    err.code = "ERR_IMPORT_REFUSED";
    return err;
  }
  return freeze({ receive, run, describe, refuse });
}

/* The child's own entry point (host realm of the confined process). It builds the context, hands
 * the driver its `send`, compiles the script as a module with every import refused, and relays
 * replies to the driver as strings. */
async function scriptRunner(driverSource) {
  const vm = await import("node:vm");
  // Second layer, should the context ever be climbed out of: this process keeps only stdio and
  // vm. Node 20–24's permission model does not confine sockets, so the network handles go.
  for (const name of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"])
    try {
      delete globalThis[name];
    } catch {}
  for (const name of ["getBuiltinModule", "binding", "_linkedBinding", "dlopen"])
    try {
      Object.defineProperty(process, name, {
        value: () => {
          throw new Error(`${name} is not available to scripts`);
        },
        configurable: false,
        writable: false,
      });
    } catch {}
  process.on("unhandledRejection", () => {}); // an unawaited, refused call is the script's affair
  process.stdout.on("error", () => process.exit(70));
  const write = (line) => process.stdout.write(`${line}\n`);
  const fail = (message) => write(JSON.stringify({ type: "error", message }));
  let session = null;
  let limit = 0;
  const send = (line) => {
    if (typeof line === "string" && line.length <= limit) write(line);
  };
  async function start(line) {
    const init = JSON.parse(line);
    limit = init.maxLineChars;
    // Never contextify a host object: with `{}` the context's globalThis inherits the HOST
    // Object.prototype, so `globalThis.constructor.constructor` is the host Function, where
    // code generation is allowed and `process` is one call away (found by an escape test).
    // DONT_CONTEXTIFY (Node ≥ 22.8) gives an ordinary global of the new realm; a null-prototype
    // sandbox does the same on older Node 20 releases.
    const context = vm.createContext(vm.constants?.DONT_CONTEXTIFY ?? Object.create(null), {
      name: "run_script",
      codeGeneration: { strings: false, wasm: false },
    });
    const setup = vm.runInContext(driverSource, context, { filename: "run_script-driver.js" });
    session = setup(
      send,
      JSON.stringify({
        names: init.tools,
        maxResultChars: init.maxResultChars,
        maxLogChars: init.maxLogChars,
      }),
    );
    let mod;
    try {
      mod = new vm.SourceTextModule(init.code, {
        context,
        identifier: "run_script.mjs",
        importModuleDynamically: (specifier) => {
          throw session.refuse(String(specifier));
        },
      });
    } catch (e) {
      return fail(`The script does not compile: ${String(e?.message ?? e).slice(0, 500)}`);
    }
    const imports = mod.dependencySpecifiers;
    if (imports.length)
      return fail(
        `Scripts cannot import modules (${imports.join(", ").slice(0, 300)}): use the tools object you are given`,
      );
    try {
      await mod.link(() => {
        throw new Error("Scripts cannot import modules");
      });
      await mod.evaluate();
    } catch (e) {
      // A host error is read here; a value the script threw is described inside its context.
      return fail(e instanceof Error ? String(e.message).slice(0, 1000) : session.describe(e));
    }
    session.run(mod.namespace);
  }
  let buffered = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffered += chunk;
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      if (!session) {
        start(line).catch((e) => fail(`The script could not start: ${String(e?.message ?? e)}`));
        continue;
      }
      try {
        session.receive(line);
      } catch {}
    }
  });
}

// The runner is an ES module (strict); the driver is evaluated in the context as a strict script.
const DRIVER = `"use strict";(${scriptDriver.toString()})`;
const RUNNER = `${SANDBOX_ENV_PRELUDE}(${scriptRunner.toString()})(${JSON.stringify(DRIVER)});`;

function exitReason(code, signal, stderr) {
  if (/heap limit|heap out of memory/i.test(stderr))
    return `Script ran out of memory (${MEMORY_MB} MB heap)`;
  const lines = stderr
    .trim()
    .split("\n")
    .map((l) => l.trim());
  const cause =
    lines.find((l) => /\b(?:ERR_[A-Z_]+|[A-Za-z]*Error)\b/.test(l)) ?? lines.at(-1) ?? "";
  return `Script process exited (${code ?? signal})${cause ? `: ${cause.slice(0, 300)}` : ""}`;
}

/**
 * Run one script in a confined process. `call(tool, args, index)` executes one inner call through
 * the harness and resolves to {status: "ok"|"error"|"denied", value?, reason?, step?, bytes?}; a
 * call that throws an error with a `status` (the run was cancelled, ran out of time or a hook
 * vetoed) ends the script and rejects with that error once the calls in flight have settled.
 * At most SCRIPT_CONCURRENCY calls run at once, started in the order the script made them.
 * @param {{code: string, tools: string[], call: (tool: string, args: any, index: number) => Promise<any>,
 *   limits?: {timeoutMs?: number, maxCalls?: number, maxOutputBytes?: number}, signal?: AbortSignal}} input
 * @returns {Promise<{status: "ok"|"failed", error?: string, json?: string, length?: number,
 *   timedOut?: boolean, ms: number, logs: string[], droppedLogs: number, calls: any[]}>}
 */
export function runCodeModeScript({ code, tools, call, limits = {}, signal }) {
  const timeoutMs = limits.timeoutMs ?? SCRIPT_BUDGET.scriptTimeoutMs.default;
  const maxCalls = limits.maxCalls ?? SCRIPT_BUDGET.scriptMaxCalls.default;
  const maxOutputBytes = limits.maxOutputBytes ?? SCRIPT_BUDGET.scriptMaxOutputBytes.default;
  const started = performance.now();
  const rows = [];
  const logs = [];
  let droppedLogs = 0;
  if (!sandboxPermissionFlag())
    return Promise.resolve({
      status: "failed",
      error: "This Node.js has no permission model: scripts cannot run sandboxed",
      ms: 0,
      logs,
      droppedLogs,
      calls: rows,
    });
  return new Promise((resolve, reject) => {
    const child = spawnSandboxedNode(RUNNER, {
      memoryMb: MEMORY_MB,
      flags: ["--experimental-vm-modules", "--no-warnings"],
    });
    const queue = [];
    let running = 0,
      ended = null,
      delivered = false,
      fatal = null,
      stdoutBytes = 0,
      buffered = "",
      stderr = "";
    const settle = () => {
      if (!ended || running || delivered) return;
      delivered = true;
      if (fatal) reject(fatal);
      else
        resolve({
          ...ended,
          ms: Math.ceil(performance.now() - started),
          logs,
          droppedLogs,
          calls: rows,
        });
    };
    const end = (outcome) => {
      if (ended) return;
      ended = outcome;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const job of queue.splice(0)) {
        job.row.status = "cancelled";
        job.row.reason = "not started before the script ended";
      }
      settle();
    };
    const reply = (id, payload) => {
      if (ended || !child.stdin.writable) return;
      child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    };
    const pump = () => {
      while (!ended && running < SCRIPT_CONCURRENCY && queue.length) {
        const job = queue.shift();
        running++;
        job.row.status = "running";
        (async () => {
          let r;
          try {
            r = await call(job.row.tool, job.args, job.row.index);
          } catch (e) {
            if (e?.status) {
              fatal ??= e;
              job.row.status = "error";
              job.row.reason = String(e.message);
              end({ status: "failed", error: `Run stopped: ${e.message}` });
              return;
            }
            r = { status: "error", reason: String(e?.message ?? e) };
          }
          job.row.status = r.status;
          job.row.bytes = r.bytes ?? 0;
          if (r.step) job.row.step = r.step;
          if (r.reason) job.row.reason = String(r.reason).slice(0, 300);
          if (r.status === "ok") reply(job.id, { ok: true, value: r.value });
          else
            reply(job.id, {
              ok: false,
              error: {
                tool: job.row.tool,
                code: r.status === "denied" ? "denied" : "failed",
                reason: job.row.reason ?? "failed",
                ...(r.step ? { step: r.step } : {}),
              },
            });
        })().finally(() => {
          running--;
          pump();
          settle();
        });
      }
    };
    const handle = (m) => {
      if (m?.type === "call") {
        if (!Number.isSafeInteger(m.id) || m.id < 1 || typeof m.tool !== "string")
          return end({ status: "failed", error: "Malformed call from the script" });
        const row = { index: rows.length + 1, tool: m.tool.slice(0, 64), status: "queued" };
        rows.push(row);
        if (rows.length > maxCalls) {
          row.status = "denied";
          row.reason = `scriptMaxCalls (${maxCalls}) reached`;
          return reply(m.id, {
            ok: false,
            error: { tool: row.tool, code: "denied", reason: row.reason },
          });
        }
        queue.push({ id: m.id, args: m.args, row });
        return pump();
      }
      if (m?.type === "log" && typeof m.text === "string") {
        if (logs.length < LOG_LINES) logs.push(m.text.slice(0, LOG_LINE_CHARS));
        else droppedLogs++;
        return;
      }
      if (m?.type === "result" && typeof m.json === "string")
        return end({
          status: "ok",
          json: m.json,
          length: Number.isSafeInteger(m.length) ? m.length : m.json.length,
        });
      if (m?.type === "error")
        return end({
          status: "failed",
          error: String(m.message ?? "Script failed").slice(0, 1000),
        });
      end({ status: "failed", error: "Unknown message from the script" });
    };
    const timer = setTimeout(
      () =>
        end({
          status: "failed",
          error: `Script exceeded its ${timeoutMs} ms time limit`,
          timedOut: true,
        }),
      timeoutMs,
    );
    const onAbort = () => {
      fatal ??= signal.reason ?? new Error("Script cancelled");
      end({ status: "failed", error: "Script cancelled" });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (ended) return;
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > STDOUT_BYTES)
        return end({ status: "failed", error: `Script output exceeded ${STDOUT_BYTES} bytes` });
      buffered += chunk;
      for (let at = buffered.indexOf("\n"); at >= 0 && !ended; at = buffered.indexOf("\n")) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          return end({ status: "failed", error: "Malformed message from the script" });
        }
        handle(m);
      }
      if (!ended && buffered.length > LINE_CHARS)
        end({ status: "failed", error: `A script message exceeded ${LINE_CHARS} characters` });
    });
    child.stderr.on("data", (b) => {
      if (stderr.length < 4000) stderr += b.toString().slice(0, 4000 - stderr.length);
    });
    child.on("error", (e) =>
      end({ status: "failed", error: `Script process failed: ${e.message}` }),
    );
    child.on("close", (code, sig) =>
      end({ status: "failed", error: exitReason(code, sig, stderr) }),
    );
    child.stdin.on("error", () => {});
    child.stdin.write(
      `${JSON.stringify({
        code,
        tools,
        maxLineChars: LINE_CHARS,
        maxLogChars: LOG_LINE_CHARS,
        // Twice the cap: enough to show the head and tail of a value that will be cut.
        maxResultChars: maxOutputBytes * 2,
      })}\n`,
    );
  });
}

const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));

/** The head and tail of `text`, as a JSON string of at most `room` bytes. */
function fitText(text, room, total) {
  const marker = `\n[truncated from ${total} characters]\n`;
  let keep = room;
  for (let i = 0; i < 60 && keep > 0; i++) {
    const half = Math.floor((keep - jsonBytes(marker)) / 2);
    const cut = half > 0 ? text.slice(0, half) + marker + text.slice(-half) : marker.trim();
    if (jsonBytes(cut) <= room) return cut;
    keep = Math.floor(keep * 0.85);
  }
  return "";
}

/** One line for the inner calls: step, tool, outcome and output bytes, cut to `room` bytes. */
export function scriptLedger(rows, room) {
  const parts = rows.map(
    (r) =>
      `${r.step ? `#${r.step} ` : ""}${r.tool} ${r.status}${["ok", "error"].includes(r.status) ? ` ${r.bytes ?? 0}B` : ""}`,
  );
  let line = "";
  for (const [i, part] of parts.entries()) {
    const more = i + 1 < parts.length ? `; +${parts.length - i - 1} more` : "";
    const next = line ? `${line}; ${part}` : part;
    if (Buffer.byteLength(next + more) > room)
      return line ? `${line}; +${parts.length - i} more` : "";
    line = next;
  }
  return line;
}

function fitLogs(lines, room, dropped) {
  const out = [];
  for (const [i, line] of lines.entries()) {
    const rest = lines.length - i + dropped;
    if (jsonBytes([...out, line, `[+${rest} more lines]`]) > room) {
      out.push(`[+${rest} more lines]`);
      return jsonBytes(out) <= room ? out : out.slice(0, -1);
    }
    out.push(line);
  }
  if (dropped) out.push(`[+${dropped} more lines]`);
  return out;
}

/**
 * What the model reads for one script: its outcome, a count and one-line ledger of the inner
 * calls, the log lines and the returned value, all within `maxBytes` of JSON. The ledger and logs
 * take at most an eighth each; the returned value gets the rest and is cut (head and tail) when
 * it does not fit. Inner outputs are never included: they stay in the step files.
 * @param {any} session a runCodeModeScript result
 * @param {number} maxBytes
 */
export function scriptReport(session, maxBytes) {
  const rows = session.calls;
  const count = (status) => rows.filter((r) => r.status === status).length;
  const cancelled = count("cancelled");
  const report = {
    status: session.status,
    ...(session.error
      ? { error: session.error.slice(0, Math.min(1000, Math.floor(maxBytes / 4))) }
      : {}),
    ms: session.ms,
    calls: {
      total: rows.length,
      ok: count("ok"),
      denied: count("denied"),
      errors: count("error"),
      ...(cancelled ? { cancelled } : {}),
    },
    innerOutputBytes: rows.reduce((n, r) => n + (r.bytes ?? 0), 0),
    ledger: scriptLedger(rows, Math.min(1500, Math.floor(maxBytes / 8))),
    logs: fitLogs(session.logs, Math.min(2000, Math.floor(maxBytes / 8)), session.droppedLogs),
  };
  if (session.status !== "ok") return report;
  const json = session.json;
  const room = maxBytes - jsonBytes({ ...report, returned: null, truncated: true }) + 4;
  if (session.length === json.length && Buffer.byteLength(json) <= room) {
    const returned = { ...report, returned: JSON.parse(json) };
    if (jsonBytes(returned) <= maxBytes) return returned;
  }
  return { ...report, returned: fitText(json, room, session.length), truncated: true };
}

/** Estimated tokens a script kept out of the window (4 bytes a token): inner outputs minus the result. */
export function scriptTokensSaved({ innerOutputBytes = 0, returnedBytes = 0 } = {}) {
  return Math.ceil(innerOutputBytes / 4) - Math.ceil(returnedBytes / 4);
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function typeOf(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 4) return "any";
  if (Array.isArray(schema.enum) && schema.enum.length)
    return schema.enum.map((v) => JSON.stringify(v)).join("|");
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return types
    .map((t) => {
      if (t === "string" || t === "boolean" || t === "null") return t;
      if (t === "integer" || t === "number") return "number";
      if (t === "array") {
        const item = typeOf(schema.items, depth + 1);
        return /[|{ ]/.test(item) ? `(${item})[]` : `${item}[]`;
      }
      if (t === "object") {
        const props = Object.entries(schema.properties ?? {});
        if (!props.length) return "object";
        const required = new Set(Array.isArray(schema.required) ? schema.required : []);
        return `{${props
          .map(([k, v]) => {
            const key = IDENTIFIER.test(k) ? k : JSON.stringify(k);
            return `${key}${required.has(k) ? "" : "?"}: ${typeOf(v, depth + 1)}`;
          })
          .join(", ")}}`;
      }
      return "any";
    })
    .join("|");
}

/** A JSDoc signature for one tool as a script calls it, generated from its inputSchema. */
export function jsdocSignature(tool) {
  const target = IDENTIFIER.test(tool.name)
    ? `tools.${tool.name}`
    : `tools[${JSON.stringify(tool.name)}]`;
  return `/** @param {${typeOf(tool.inputSchema ?? { type: "object" })}} args */ ${target}(args)`;
}

/** The system-prompt paragraph for Code Mode, with a signature for each tool a script can call. */
export function codeModePrompt(tools, budget) {
  return [
    `Code Mode: to chain tool calls, call run_script once with {code, description} instead of one tool call per turn. code is an ES module, \`export default async (tools) => result\`. Each function below takes the same argument object as the tool of that name and resolves to its output; a refused or failed call rejects with an Error whose code is "denied" or "failed" (with tool, reason and step), so catch it to carry on. tools.log(...values) and console.log record a line. A script has no imports, timers, files, processes or network, only these functions, and a call that needs human approval is refused there: make that one directly. Up to ${budget.scriptMaxCalls} calls run ${SCRIPT_CONCURRENCY} at a time (Promise.all works) within ${Math.round(budget.scriptTimeoutMs / 1000)} s. Only the returned JSON, the log lines and a one-line ledger come back, within ${budget.scriptMaxOutputBytes} bytes; each call's full output is kept as a step that read_step pages back.`,
    ...tools.map(jsdocSignature),
  ].join("\n");
}

/**
 * The `run_script` tool descriptor. Its risk is "read" because the script itself can do nothing:
 * each call it makes is gated on its own. A profile can still deny `run_script` by name.
 * @param {(args: any, ctx: any) => Promise<any>} execute
 * @param {{scriptTimeoutMs: number, scriptMaxOutputBytes: number}} budget
 */
export function runScriptTool(execute, budget) {
  return {
    name: "run_script",
    description:
      "Run one sandboxed ES module (export default async (tools) => result) that calls this run's tools as async functions; only its returned JSON, logs and a call ledger come back, full outputs are stored as steps.",
    risk: "read",
    idempotency: "unknown",
    timeoutMs: budget.scriptTimeoutMs + SCRIPT_SETTLE_MS,
    outputCapBytes: budget.scriptMaxOutputBytes,
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          minLength: 1,
          maxLength: 32768,
          description: "ES module source whose default export is async (tools) => result",
        },
        description: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "What the script does, in a few words",
        },
      },
      required: ["code", "description"],
      additionalProperties: false,
    },
    validate(args) {
      if (!/\bexport\s+default\b/.test(args.code))
        throw new Error("code must `export default` an async (tools) => result");
    },
    execute,
  };
}
