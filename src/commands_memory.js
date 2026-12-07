// The `memory` entry of the command registry, in the form a standalone memory package ships:
// status and dry runs of the episodic, semantic and forgetting layers. forge's own entry in
// src/commands.js reuses its common flags and environment and adds the two layers that need the
// rest of forge: `admit` (the working layer, over the context assembler) with `--budget`, and
// `skills` (the procedural layer, which installs learned skills). The shape is the rich entry documented at the top of
// commands.js, and src/cli/args.js checks every flag against it. The usage line and examples
// are built with commandLine(), so they name the command as it is typed in the package that
// ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("memory");

/** The flags every form takes, in the order help lists them. */
export const MEMORY_COMMON_FLAGS = [
  {
    flag: "--llm",
    desc: "ask Jev for this run even when the saved decisions preference is off (still needs TYPESAFE_API_KEY)",
  },
  {
    flag: "--timeout <ms>",
    int: { min: 500, max: 120000 },
    desc: "how long each Jev request may take (default 15000; hooks keep their own 800). A request that runs out leaves the rubric's answer, and the result says it timed out",
  },
  { flag: "--json", desc: "machine-readable result" },
];

export const MEMORY_COMMAND = {
  summary:
    "Jev agent memory — the decision in each memory layer asked of Jev with a probability and reconciled with the rubric: status, and dry runs of what would be replayed, stored and archived",
  usage: `${CMD} [status] | replay "<task>" | verify "<fact>" [--name <name>] | forget [--apply]   (every form: [--llm] [--timeout <ms>] [--json])`,
  strict: true,
  subcommands: ["status", "replay", "verify", "forget"],
  defaultSub: "status",
  flags: [
    {
      flag: "--name <name>",
      for: ["verify"],
      desc: "the name the fact would be stored under (stored facts with the same name are not compared: storing replaces them by name)",
    },
    {
      flag: "--apply",
      for: ["forget"],
      desc: "archive the judged plan to the attic (reversible: new evidence restores a claim)",
    },
    ...MEMORY_COMMON_FLAGS,
  ],
  env: [
    "TYPESAFE_API_KEY   the Jev (TypeSafe System One) key; unset, every layer uses its deterministic rubric",
    "FORGE_JEV_MEMORY   which layers Jev decides: unset = working,episodic,semantic; all = all five (adds the autonomous procedural and forgetting); 0 = none; or a list",
  ],
  exit: [
    "0  the report printed, or the archive change was made",
    '1  a usage error, or a missing "<task>"/"<fact>"',
  ],
  examples: [
    CMD,
    `${CMD} replay "fix the flaky login test" --llm`,
    `${CMD} verify "we deploy on Tuesdays" --name deploy-day`,
    `${CMD} forget`,
  ],
};
