// The `atlas` entry of the command registry. src/commands.js imports it into COMMANDS and lists
// it in GROUPS; it lives in its own module so the code-graph command has a short import closure.
// The usage line and examples are built with commandLine(), so they name the command as it is
// typed in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("atlas");

export const ATLAS_COMMAND = {
  summary:
    "build / query the code-graph (where-is-Y, has-symbol, the blast radius of a file or symbol)",
  usage: `${CMD} [build] | query <term> | has <symbol> | impact <file|symbol> [--json]`,
  subcommands: ["build", "query", "has", "impact"],
  defaultSub: "build",
  flags: [
    {
      flag: "--json",
      for: ["impact"],
      desc: "the whole report: target, impacted files and nodes, direct files, hops per distance, and the graph's completeness counts",
    },
  ],
  exit: [
    "0  done; for has and impact, the name is in the graph",
    "1  no index yet (run build), an unknown subcommand, a usage error, or (has, impact) a name the graph does not hold",
  ],
  examples: [
    `${CMD} build`,
    `${CMD} query computeTax`,
    `${CMD} has computeTax`,
    `${CMD} impact src/atlas.js`,
    `${CMD} impact computeTax --json`,
  ],
};
