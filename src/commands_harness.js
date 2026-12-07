// The `harness` and `traces` entries of the command registry. src/commands.js imports
// HARNESS_COMMAND and TRACES_COMMAND into COMMANDS and lists them in GROUPS; HARNESS_CORE_COMMAND
// describes the subcommands src/cli/harness_core.js serves on its own (no host wiring, jobs,
// council, extensions, skills or controls), for a command line that ships only the core. They
// live here so the registry file stays under the largest-file ratchet
// (test/ratchets/largest-file-lines.json) and the harness command has a short import closure.
// The shape is the entry documented at the top of commands.js. The usage lines and examples are
// built with commandLine(), so they name the command as it is typed in the package that ships
// this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("harness");
const TRACES = commandLine("traces");

export const HARNESS_COMMAND = {
  summary:
    "run host-neutral supervised tasks with policy, budgets, verification and replayable evidence",
  usage: `${CMD} init|connect|trust|supervise on|off|routes|run|resume|show|steps|replay|expect|stats|audit|drift|approvals|memory|extensions|skills|jobs|council|map|controls|pause|sample|ux|revert|plan`,
  examples: [
    `${CMD} init --hosts claude,codex,kimi,generic --supervised`,
    `${CMD} supervise off`,
    `${CMD} run "Fix the retry bug" --accept "Retry tests pass"`,
    `${CMD} jobs tick`,
    `${CMD} council generation status default`,
    `${CMD} steps RUN_ID 12`,
    `${CMD} replay --rerun RUN_ID`,
    `${CMD} expect RUN_ID expected-tools.json`,
    `${CMD} plan check plan.md`,
  ],
};

export const HARNESS_CORE_COMMAND = {
  summary:
    "run supervised tasks with policy, budgets, verification and replayable evidence: a trusted policy decides every tool call, one spend ledger caps cost, and each step is recorded",
  usage: `${CMD} init|trust|status|routes|verifier|run|resume|show|steps|replay|audit|recover|expect|stats|prune|approvals`,
  examples: [
    `${CMD} init`,
    `${CMD} trust`,
    `${CMD} verifier set container.json`,
    `${CMD} run "Fix the retry bug" --accept "Retry tests pass"`,
    `${CMD} steps RUN_ID 12`,
    `${CMD} replay --rerun RUN_ID`,
    `${CMD} expect RUN_ID expected-tools.json`,
    `${CMD} approvals grant APPROVAL_ID --by alice`,
  ],
};

/** Labs: not strict yet, so src/cli/traces.js checks its flags against this entry itself. */
export const TRACES_COMMAND = {
  summary:
    "cluster failure signals (tool errors, repeated edits, stop-gate blocks, failed verification, human corrections) from kept session summaries, harness runs and Claude Code transcripts, and propose rules and lessons; proposals are saved, never applied",
  usage: `${TRACES} analyze [--min <n>] [--no-transcripts] [--json]`,
  flags: [
    {
      flag: "--min <n>",
      int: { min: 1 },
      desc: "occurrences a cluster needs before it gets a proposal (default 2)",
    },
    {
      flag: "--no-transcripts",
      desc: "skip Claude Code's transcripts of this project; read only the kept summaries and harness runs",
    },
    { flag: "--json", desc: "machine-readable {sources, clusters, proposals}" },
  ],
  exit: ["0  the traces were analyzed (no signals is not an error)", "1  a usage error"],
  examples: [`${TRACES} analyze`, `${TRACES} analyze --min 3 --json`],
};
