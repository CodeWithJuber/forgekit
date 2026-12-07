// The `vault` entry of the command registry. src/commands.js imports it into COMMANDS and lists
// it in GROUPS; it lives in its own module so the vault command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file, and the folder layout is named after that package's own
// command line (BRAND.cli), as ../vault.js names it.
import { BRAND, commandLine } from "./brand.js";

const CMD = commandLine("vault");

export const VAULT_COMMAND = {
  summary: `the mechanical side of a self-organising second brain in a folder of markdown notes (inbox, notes, people, projects, sources, daily, index.md): set it up, run the monthly clean-up as checks (broken links, missing parts, notes with fewer than 2 links, orphans, duplicates, an index over 200 lines), find the notes that answer a question with quotes and paths, resurface an old note that fits current work, gather the daily or weekly digest, and show word by word what an agent changed in the notes (since a snapshot, or a git revision); an Obsidian vault (.obsidian/) is read as one: YAML tags and aliases, links through aliases, template folder skipped, and the ${BRAND.cli} layout rules only where the vault uses ${BRAND.cli}'s folders; local and offline`,
  usage: `${CMD} init [<dir>]  |  ${CMD} check [<dir>]  |  ${CMD} ask "<question>" [<dir>]  |  ${CMD} resurface [<dir>] [--topic "<words>"]  |  ${CMD} digest daily|weekly [<dir>] [--date YYYY-MM-DD] [--write]  |  ${CMD} diff [<dir>] [--snapshot | --since <rev>]  [--json]`,
  strict: false,
  flags: [
    {
      flag: '--topic "<words>"',
      desc: "resurface: what you are working on (default: the last week's notes)",
    },
    { flag: "--date <d>", desc: "digest: the day to digest (default today)" },
    {
      flag: "--write",
      desc: "digest: save daily/<date>.md or daily/<date>-weekly.md (never overwrites)",
    },
    {
      flag: "--snapshot",
      desc: "diff: save the notes as they are now, to compare against later",
    },
    { flag: "--since <rev>", desc: "diff: compare with a git revision instead of the snapshot" },
    { flag: "--json", desc: "machine-readable result" },
  ],
  exit: [
    "0  done; check found no broken link or note missing its parts",
    "1  bad input, or check found an error",
  ],
  examples: [
    `${CMD} init ~/brain`,
    `${CMD} check ~/brain`,
    `${CMD} ask "what did we decide about pricing" ~/brain`,
    `${CMD} digest daily ~/brain --write`,
    `${CMD} diff --snapshot ~/brain`,
    `${CMD} diff ~/brain`,
  ],
};
