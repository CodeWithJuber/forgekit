// forge CLI — `forge squeeze`: run a command (or read stdin), print its output squeezed by
// src/squeeze.js (the evidence kept, the noise folded) and one stats line. The command's exit
// status is passed through, so `forge squeeze -- npm test` fails exactly when the tests do.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { parseArgs } from "node:util";
import { BRAND, paint } from "./shared.js";

const CAP = 20 * 1024 * 1024; // bytes of output captured
const HEAD = 4 * 1024 * 1024; // of which the first part is kept; the rest is the most recent

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * A byte sink that keeps at most `cap` bytes: the first `head`, then the most recent rest.
 * Output past the cap loses its middle, never its end, where summaries and exit lines are.
 * @param {number} [cap]
 * @param {number} [head]
 */
export function captureSink(cap = CAP, head = HEAD) {
  /** @type {Buffer[]} */
  const first = [];
  /** @type {Buffer[]} */
  const last = [];
  let firstBytes = 0;
  let lastBytes = 0;
  let dropped = 0;
  return {
    /** @param {Buffer} chunk */
    push(chunk) {
      if (firstBytes < head) {
        const take = chunk.subarray(0, head - firstBytes);
        first.push(take);
        firstBytes += take.length;
        chunk = chunk.subarray(take.length);
      }
      if (!chunk.length) return;
      last.push(chunk);
      lastBytes += chunk.length;
      while (lastBytes > cap - head) {
        const over = lastBytes - (cap - head);
        if (last[0].length <= over) {
          lastBytes -= last[0].length;
          dropped += last.shift()?.length ?? 0;
        } else {
          last[0] = last[0].subarray(over);
          lastBytes -= over;
          dropped += over;
        }
      }
    },
    text() {
      if (!dropped) return Buffer.concat([...first, ...last]).toString("utf8");
      return `${Buffer.concat(first).toString("utf8")}\n[… ${mb(dropped)} of output dropped: over the ${mb(cap)} capture cap]\n${Buffer.concat(last).toString("utf8")}`;
    },
  };
}

/**
 * Run a command without a shell, capturing stdout and stderr interleaved in arrival order.
 * Resolves with the exit status: the command's own, 128 + signal number when a signal ended
 * it (the shell convention), or 127 when it could not be started.
 * @param {string} cmd
 * @param {string[]} args
 * @returns {Promise<{text: string, code: number, error?: Error}>}
 */
export function runCaptured(cmd, args) {
  return new Promise((resolve) => {
    const sink = captureSink();
    let done = false;
    const relay = (/** @type {NodeJS.Signals} */ sig) => child.kill(sig);
    const finish = (/** @type {{code: number, error?: Error}} */ r) => {
      if (done) return;
      done = true;
      process.off("SIGINT", relay);
      process.off("SIGTERM", relay);
      resolve({ text: sink.text(), ...r });
    };
    const child = spawn(cmd, args, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["inherit", "pipe", "pipe"],
    });
    // Ctrl-C reaches the command; this process stays up to print what it printed.
    process.on("SIGINT", relay);
    process.on("SIGTERM", relay);
    child.stdout.on("data", (c) => sink.push(c));
    child.stderr.on("data", (c) => sink.push(c));
    child.on("error", (error) => finish({ code: 127, error }));
    child.on("close", (code, signal) =>
      finish({ code: code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1) }),
    );
  });
}

/** Read all of stdin through the same capped sink. */
function readStdin() {
  return new Promise((resolve, reject) => {
    const sink = captureSink();
    process.stdin.on("data", (c) => sink.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    process.stdin.on("end", () => resolve(sink.text()));
    process.stdin.on("error", reject);
  });
}

/** The one-line footer: exit status, tokens and lines before → after, evidence kept. */
function footer(stats, code) {
  const n = (x) => x.toLocaleString("en-US");
  const parts = [
    code === null ? "stdin" : `exit ${code}`,
    `${n(stats.inTokens)} → ${n(stats.outTokens)} tokens (${stats.savedPct > 0 ? "−" : ""}${Math.abs(stats.savedPct)}%)`,
    `${n(stats.lines.in)} → ${n(stats.lines.out)} lines`,
    `kept ${stats.kept.errors} error${stats.kept.errors === 1 ? "" : "s"}, ${stats.kept.warnings} warning${stats.kept.warnings === 1 ? "" : "s"}`,
  ];
  return `[${BRAND.cli} squeeze] ${parts.join(" · ")}`;
}

/** The flags `forge squeeze` reads, for when the COMMANDS entry is not strict (yet). */
const OWN_FLAGS = {
  budget: { type: "string" },
  json: { type: "boolean" },
  stdin: { type: "boolean" },
  verbose: { type: "boolean" },
};

export async function handleSqueeze(argv) {
  const { checkArgs } = await import("./args.js");
  const { squeeze } = await import("../squeeze.js");
  // Everything after `--` is the command, untouched: its flags are not ours to check.
  const dd = argv.indexOf("--");
  const own = dd < 0 ? argv : argv.slice(0, dd);
  const parsed =
    checkArgs("squeeze", own) ??
    parseArgs({
      args: own.slice(1),
      options: /** @type {any} */ (OWN_FLAGS),
      strict: true,
      allowPositionals: true,
    });
  const values = /** @type {{budget?: string, json?: boolean, stdin?: boolean}} */ (parsed.values);
  const command = dd < 0 ? parsed.positionals : argv.slice(dd + 1);
  const usage = `${BRAND.cli} squeeze [--budget <tokens>] [--json] -- <command> [args…]  |  ${BRAND.cli} squeeze --stdin`;
  let budget;
  if (values.budget !== undefined) {
    budget = Number(values.budget);
    if (!/^\d+$/.test(String(values.budget)) || budget < 1)
      throw new Error(`--budget must be a whole number of tokens from 1, got "${values.budget}"`);
  }
  if (values.stdin && command.length)
    throw new Error(`Give a command or --stdin, not both.\nusage: ${usage}`);
  if (!values.stdin && !command.length)
    throw new Error(`Name the command to run, or pipe output in with --stdin.\nusage: ${usage}`);

  let text;
  /** @type {number|null} */
  let code = null;
  if (values.stdin) text = await readStdin();
  else {
    const r = await runCaptured(command[0], command.slice(1));
    text = r.text;
    code = r.code;
    if (r.error) {
      const why = /** @type {Error & {code?: string}} */ (r.error).code ?? r.error.message;
      process.stderr.write(`${BRAND.cli} squeeze: could not run "${command[0]}": ${why}\n`);
    }
  }
  const r = squeeze(text, { budget });
  if (values.json) {
    console.log(
      JSON.stringify(
        { command: values.stdin ? null : command, exitCode: code, text: r.text, stats: r.stats },
        null,
        2,
      ),
    );
  } else {
    if (r.text) process.stdout.write(`${r.text}\n`);
    console.log(paint(footer(r.stats, code), "dim"));
  }
  if (code !== null) process.exitCode = code;
}
