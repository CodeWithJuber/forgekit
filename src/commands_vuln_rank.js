// The `vuln-rank` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; it lives in its own module so the command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("vuln-rank");

export const VULN_RANK_COMMAND = {
  summary:
    "import local SARIF or normalized JSON reports and rank unique findings by EPSS and reachability",
  usage: `${CMD} <report> [<report>...] [--json]`,
  strict: true,
  flags: [
    {
      flag: "<report>...",
      desc: "local SARIF 2.1.0 or normalized schemaVersion 1 JSON files for the same target",
    },
    {
      flag: "--json",
      desc: "print counts, stable fingerprints, source evidence and nullable priorities",
    },
  ],
  exit: ["0  imported all reports, including any unscored findings", "1  invalid input or usage"],
  examples: [`${CMD} config.sarif`, `${CMD} code.sarif dependencies.json --json`],
};
