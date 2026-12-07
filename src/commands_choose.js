// The `choose` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; it lives in its own module so the command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("choose");

export const CHOOSE_COMMAND = {
  summary:
    "choose between options from a decision file, with the maths shown: musts remove options (an unknown fact on a must removes it too), a weighted score ranks the rest, the exact weight change that would flip the pick, and the share of weightings drawn around yours (seeded) that each option wins, ending in one sentence that justifies the pick; facts come from a sourced catalog (databases: PostgreSQL, MySQL, SQLite, MongoDB, Redis) or the decision file, and nothing calls a model",
  usage: `${CMD} <decision.json> [--catalog <name>] [--samples <n>] [--seed <n>] [--json] | questions <catalog> [--json] | catalogs [--json]`,
  strict: true,
  subcommands: ["decide", "questions", "catalogs"],
  defaultSub: "decide",
  flags: [
    {
      flag: "--catalog <name>",
      for: ["decide"],
      desc: `the facts catalog to use (overrides the file's catalog field); see \`${CMD} catalogs\``,
    },
    {
      flag: "--samples <n>",
      for: ["decide"],
      int: { min: 100, max: 100000 },
      desc: "weightings drawn around yours for the win shares (default 5000)",
    },
    {
      flag: "--seed <n>",
      for: ["decide"],
      int: { min: 0, max: 2147483647 },
      desc: "seed for the drawn weightings, so a run repeats exactly (default 1)",
    },
    { flag: "--json", desc: "machine-readable result, with the one-sentence justification" },
  ],
  exit: ["0  a result was printed (including no option meeting every must)", "1  bad input"],
  examples: [
    `${CMD} questions databases`,
    `${CMD} decision.json`,
    `${CMD} decision.json --samples 20000 --seed 7 --json`,
  ],
};
