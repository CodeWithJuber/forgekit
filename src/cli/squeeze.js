// The `squeeze` command: run a command (or read stdin) and print its output squeezed —
// by the command's own filter (src/squeeze_filters.js) or the generic rules (src/squeeze.js) —
// with a pointer to the full output and one stats line. Output that squeezing would not cut by
// at least 20% is printed exactly as the command printed it, with nothing added. The command's
// exit status is passed through, so a squeezed `npm test` fails exactly when the tests do. Subcommands: recall <id> (the full output, redacted), gain (what squeezing saved here),
// rewrite "<command>" (what the agent hook would run), discover (what it would have saved).
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const SQUEEZE = commandLine("squeeze");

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
  return `[${SQUEEZE}] ${parts.join(" · ")}`;
}

/** Words of a command line, for detecting its filter (`--cmd "git diff --stat"`). */
export const commandWords = (line) =>
  String(line ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));

const SUBCOMMANDS = ["run", "recall", "gain", "rewrite", "discover"];

export async function handleSqueeze(argv) {
  const { checkArgs } = await import("./args.js");
  // Everything after `--` is the command, untouched: its flags are not ours to check.
  const dd = argv.indexOf("--");
  const own = dd < 0 ? argv : argv.slice(0, dd);
  const parsed = checkArgs("squeeze", own);
  const values =
    /** @type {{budget?: string, json?: boolean, stdin?: boolean, cmd?: string, daily?: boolean, history?: boolean}} */ (
      parsed.values
    );
  const pos = parsed.positionals;
  const sub = SUBCOMMANDS.includes(pos[0]) ? pos[0] : "run";
  const args = SUBCOMMANDS.includes(pos[0]) ? pos.slice(1) : pos;
  const root = process.cwd();
  if (sub === "recall") return recall(root, args, values);
  if (sub === "gain") return gain(root, values);
  if (sub === "rewrite") return rewrite(args, values);
  if (sub === "discover") return discover(root, values);
  return run(root, dd < 0 ? args : argv.slice(dd + 1), values);
}

async function recall(root, args, values) {
  const { RECALL_ID, recallRaw } = await import("../squeeze_store.js");
  const id = args[0] ?? "";
  if (!RECALL_ID.test(id))
    throw new Error(
      `Give the 12-character id from a [full output: …] line.\nusage: ${SQUEEZE} recall <id>`,
    );
  const text = recallRaw(root, id);
  if (text === null) {
    process.stderr.write(
      `${SQUEEZE}: no saved output ${id} in this project (the newest 200 runs, up to 50 MB, are kept)\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (values.json) console.log(JSON.stringify({ id, text }, null, 2));
  else process.stdout.write(text.endsWith("\n") || !text ? text : `${text}\n`);
}

async function gain(root, values) {
  const { aggregateGain, readGain, renderGain } = await import("../squeeze_store.js");
  const agg = aggregateGain(readGain(root));
  if (values.json) console.log(JSON.stringify(agg, null, 2));
  else console.log(renderGain(agg, { daily: values.daily, history: values.history }));
}

async function rewrite(args, values) {
  const { rewriteDecision } = await import("../squeeze_rewrite.js");
  const command = args.join(" ");
  if (!command.trim())
    throw new Error(`Give the shell command to check.\nusage: ${SQUEEZE} rewrite "<command>"`);
  const d = rewriteDecision(command);
  if (values.json)
    console.log(
      JSON.stringify(
        { command, rewrite: d.rewrite, reason: d.reason, key: d.key || null },
        null,
        2,
      ),
    );
  else if (d.rewrite) console.log(d.rewrite);
  else process.stderr.write(`left alone: ${d.reason}\n`);
  if (!d.rewrite) process.exitCode = 1;
}

async function discover(root, values) {
  const { discoverMissed, renderDiscover } = await import("../squeeze_rewrite.js");
  // Claude Code names a project's log folder after the directory it was started in;
  // discoverMissed also tries that directory's real path.
  const r = discoverMissed({ roots: [root] });
  // The registry entry lists the hook's variable only where the hook is wired (the full tool).
  const { COMMANDS } = await import("../commands.js");
  const hook = Boolean(COMMANDS.squeeze?.env?.length);
  if (values.json) console.log(JSON.stringify(r, null, 2));
  else console.log(renderDiscover(r, { hook }));
}

async function run(root, command, values) {
  const { estimateTokens } = await import("../squeeze.js");
  const { FILTER_RULES, squeezeCommand } = await import("../squeeze_filters.js");
  const usage = `${SQUEEZE} [--budget <tokens>] [--json] -- <command> [args…]  |  ${SQUEEZE} --stdin [--cmd "<command line>"]`;
  const budget = values.budget === undefined ? undefined : Number(values.budget); // checkArgs: ≥ 1
  if (values.stdin && command.length)
    throw new Error(`Give a command or --stdin, not both.\nusage: ${usage}`);
  if (!values.stdin && !command.length)
    throw new Error(
      `${SQUEEZE}: name the command to run, or pipe output in with --stdin.\nusage: ${usage}`,
    );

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
      process.stderr.write(`${SQUEEZE}: could not run "${command[0]}": ${why}\n`);
    }
  }
  const argvForFilter = values.stdin ? (values.cmd ? commandWords(values.cmd) : null) : command;
  const r = squeezeCommand(text, {
    argv: argvForFilter,
    exit: code,
    budget,
    cwd: root,
    reserve: values.json ? 0 : FILTER_RULES.printReserve,
  });
  /** @type {string|null} */
  let recallId = null;
  if (r.cut) {
    try {
      const { saveRaw } = await import("../squeeze_store.js");
      recallId = saveRaw(root, text).id;
    } catch {} // a read-only project still gets its squeezed output, without the pointer
  }
  let printed;
  if (values.json) {
    printed = `${JSON.stringify(
      {
        command: values.stdin ? null : command,
        exitCode: code,
        text: r.text,
        cut: r.cut,
        via: r.via,
        recall: recallId,
        stats: r.stats,
      },
      null,
      2,
    )}\n`;
  } else if (r.cut) {
    const pointer = recallId ? `[full output: ${SQUEEZE} recall ${recallId}]\n` : "";
    printed = `${r.text}\n${pointer}${paint(footer(r.stats, code), "dim")}\n`;
    // The guarantee, checked on what is actually printed: never more than the command printed.
    if (Buffer.byteLength(printed) > Buffer.byteLength(text)) printed = text;
  } else printed = text; // not worth cutting: exactly what the command printed
  if (printed) process.stdout.write(printed);
  try {
    const { appendGain } = await import("../squeeze_store.js");
    appendGain(root, {
      at: new Date().toISOString(),
      cmd: r.key,
      inTokens: estimateTokens(text),
      outTokens: values.json ? estimateTokens(r.text) : estimateTokens(printed),
      exit: code,
    });
  } catch {} // the ledger is a convenience; it never fails a run
  if (code !== null) process.exitCode = code;
}
