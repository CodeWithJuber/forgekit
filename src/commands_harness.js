// The `forge harness` and `forge traces` entries of the command registry. src/commands.js
// imports them into COMMANDS and lists them in GROUPS; they live in their own module so the
// registry file stays under the largest-file ratchet (test/ratchets/largest-file-lines.json),
// as src/commands_certify.js does. The shape is the entry documented at the top of commands.js.

export const HARNESS_COMMAND = {
  summary:
    "run host-neutral supervised tasks with policy, budgets, verification and replayable evidence",
  usage:
    "forge harness init|connect|trust|supervise on|off|routes|run|resume|show|steps|replay|expect|stats|audit|drift|approvals|memory|extensions|skills|jobs|council|map|controls|pause|sample|ux|revert|plan",
  examples: [
    "forge harness init --hosts claude,codex,kimi,generic --supervised",
    "forge harness supervise off",
    'forge harness run "Fix the retry bug" --accept "Retry tests pass"',
    "forge harness jobs tick",
    "forge harness council generation status default",
    "forge harness steps RUN_ID 12",
    "forge harness replay --rerun RUN_ID",
    "forge harness expect RUN_ID expected-tools.json",
    "forge harness plan check plan.md",
  ],
};

/** Labs: not strict yet, so src/cli/traces.js checks its flags against this entry itself. */
export const TRACES_COMMAND = {
  summary:
    "cluster failure signals (tool errors, repeated edits, stop-gate blocks, failed verification, human corrections) from kept session summaries, harness runs and Claude Code transcripts, and propose rules and lessons; proposals are saved, never applied",
  usage: "forge traces analyze [--min <n>] [--no-transcripts] [--json]",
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
  examples: ["forge traces analyze", "forge traces analyze --min 3 --json"],
};
