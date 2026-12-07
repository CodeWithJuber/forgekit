// The `squeeze` entry of the command registry, in the form the standalone squeeze package ships:
// run, recall, gain, rewrite and discover. The full tool's entry in src/commands.js is this one
// with the environment variable that turns on its agent hook (src/squeeze_hook.js, wired
// through the host table), which the package does not carry. The shape is the rich entry documented at
// the top of commands.js, and src/cli/args.js checks every flag against it. The usage line and
// examples are built with commandLine(), so they name the command as it is typed in the package
// that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("squeeze");

export const SQUEEZE_COMMAND = {
  summary:
    "compress a command's output for an agent — a filter per command (git, gh, cargo, jest/vitest, pytest, go, tsc, eslint, ruff/mypy, docker, kubectl, terraform, package installs, ls/find/grep, curl, psql, aws …) before the generic rules (ANSI and progress stripped, repeats folded, errors and failing tests kept, JSON pruned); kept only when it cuts 20%, never longer than the raw output, the full output recallable (secrets redacted), savings logged; the exit status passes through",
  usage: `${CMD} [run] [--budget <tokens>] [--json] -- <command> [args...] | ${CMD} --stdin [--cmd "<command line>"] [--budget <tokens>] [--json] | recall <id> | gain [--daily] [--history] | rewrite "<command>" | discover   (every form: [--json])`,
  strict: true,
  subcommands: ["run", "recall", "gain", "rewrite", "discover"],
  defaultSub: "run",
  flags: [
    {
      flag: "--budget <tokens>",
      for: ["run"],
      int: { min: 1 },
      desc: "fit the output to this many tokens (ceil(bytes / 4)): errors, then summaries, warnings, head and tail, kept in their original order with [… N lines omitted] in each gap; the last line and the exit-status line are always kept",
    },
    { flag: "--stdin", for: ["run"], desc: "squeeze piped output instead of running a command" },
    {
      flag: '--cmd "<command line>"',
      for: ["run"],
      requires: "--stdin",
      desc: `with --stdin: the command that printed the output, so its filter applies (\`git diff | ${CMD} --stdin --cmd "git diff"\`)`,
    },
    { flag: "--daily", for: ["gain"], desc: "add the daily table" },
    { flag: "--history", for: ["gain"], desc: "add the 20 most recent runs" },
    {
      flag: "--json",
      desc: "machine-readable: run {command, exitCode, text, cut, via, recall, stats}; recall {id, text}; gain {totals, commands, daily, window, history}; rewrite {command, rewrite, reason, key}; discover {bashCommands, rewritable, alreadySqueezed, savedTokens, commands, …}",
    },
  ],
  env: [],
  exit: [
    "N  run: the wrapped command's own exit status (128 + the signal number when a signal ended it)",
    "0  --stdin output was squeezed; recall, gain, discover answered; rewrite printed a rewrite",
    "1  a usage error; recall: no saved output with that id; rewrite: the command is left alone",
    "127  the command could not be started",
  ],
  examples: [
    `${CMD} -- git diff`,
    `${CMD} --budget 800 -- cargo build`,
    `git log -50 | ${CMD} --stdin --cmd "git log"`,
    `${CMD} recall 3f2a1b0c9d8e`,
    `${CMD} gain --daily`,
    `${CMD} rewrite "kubectl get pods -n prod"`,
    `${CMD} discover`,
  ],
};
