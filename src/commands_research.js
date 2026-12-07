// The `research` entry of the command registry. src/commands.js imports it into COMMANDS and lists
// it in GROUPS; it lives in its own module so the research command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed in
// the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("research");

export const RESEARCH_COMMAND = {
  summary:
    "what happened on a topic recently, weighed by evidence: dated reports only, copies collapsed into independent provenance chains, support by noisy-OR corroboration, reliability earned from recorded outcomes, popularity never counted as evidence, contested and superseded stories shown as such",
  usage: `${CMD} recent "<topic>" [--days <n>] [--items <file.json>] [--no-hn] [--json] | outcome <domain> confirmed|contradicted`,
  strict: true,
  subcommands: ["recent", "outcome"],
  defaultSub: "recent",
  flags: [
    {
      flag: "--days <n>",
      for: ["recent"],
      int: { min: 1, max: 365 },
      desc: "the window in days (default 30)",
    },
    {
      flag: "--items <file.json>",
      for: ["recent"],
      desc: "reports the host gathered: a JSON array of {url, title, text, publishedAt, kind, author, engagement}",
    },
    { flag: "--no-hn", for: ["recent"], desc: "skip the keyless Hacker News source" },
    { flag: "--json", desc: "machine-readable brief" },
  ],
  examples: [
    `${CMD} recent "local-first sync engines" --days 30`,
    `${CMD} outcome example.com confirmed`,
  ],
};
