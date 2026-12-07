// The `release-check` entry of the command registry. src/commands.js imports it into COMMANDS
// and lists it in GROUPS; it lives in its own module so the command has a short import closure.
// The usage line and examples are built with commandLine(), so they name the command as it is
// typed in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("release-check");

export const RELEASE_CHECK_COMMAND = {
  summary:
    "what a build or publish folder would hand to everyone who downloads it: source maps that carry the original source (sourcesContent, also inlined), sourceMappingURL lines, environment files, private keys and key stores, registry tokens, debug symbols, a .git folder, and credential-shaped strings; read-only and offline, it reports paths and counts and never prints a secret",
  usage: `${CMD} <dir> [--json]`,
  strict: false,
  flags: [{ flag: "--json", desc: "machine-readable result" }],
  exit: [
    "0  nothing at error level",
    "1  an error-level finding (original source in a map, a key, an environment file, a token) or bad input",
  ],
  examples: [`${CMD} dist`, `${CMD} build --json`],
};
