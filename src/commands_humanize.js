// The `humanize` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; it lives in its own module so the humanize command has a short import
// closure. The usage line and examples are built with commandLine(), so they name the command
// as it is typed in the package that ships this file, and the default voice profile is named
// after the brand's state folder (BRAND.dir).
import { BRAND, commandLine } from "./brand.js";

const CMD = commandLine("humanize");

export const HUMANIZE_COMMAND = {
  summary:
    "measure a draft against the humanizer method — decoration, idle sentences, claim backing, reader fit and distance from the author's own voice — audit its claims against a facts file, store an author's voice profile, run a rewrite loop where a language model only proposes edits and code accepts the ones that keep every backed claim and add none, and gate a rewrite on four checks (facts kept, no taboo phrase, readable rhythm, limited drift) with presets and a project taboo list that grows",
  usage: `${CMD} score <file> [--facts <file>] [--reader <file>] [--json] [--author <files…>] | ${CMD} audit <file> --facts <file> [--llm] [--json] | ${CMD} calibrate --author <files…> | ${CMD} rewrite <file> --facts <file> [--preset <p>] [--reader <file>] [--out <file>] [--json] [--author <files…>] | ${CMD} check <draft> <rewrite> [--preset <p>] [--facts <file>] [--reader <file>] [--json] | ${CMD} taboo list|add "<phrase>" [--category <c>]`,
  strict: false,
  flags: [
    {
      flag: "--facts <file>",
      desc: "the facts the author stands behind, one per line; claims are checked against it",
    },
    {
      flag: "--reader <file>",
      desc: "text the reader wrote; its words are the reader's vocabulary",
    },
    {
      flag: "--author <files…>",
      desc: `the author's own writing samples (list them last); default: ${BRAND.dir}/voice-profile.json`,
    },
    { flag: "--llm", desc: "check claims with a language model instead of the lexical test" },
    { flag: "--out <file>", desc: "rewrite: write the new text here" },
    {
      flag: "--preset <p>",
      desc: "check and rewrite: general, blog, email, docs or social (sentence range, rhythm minimum, drift limit)",
    },
    { flag: "--category <c>", desc: "taboo add: the phrase's category (default custom)" },
    { flag: "--json", desc: "machine-readable result" },
  ],
  exit: [
    "0  done; for check, every gate check passed",
    "1  a usage error, a missing file, or (check) a gate check failed",
  ],
  examples: [
    `${CMD} score draft.md --facts facts.md --reader replies.md`,
    `${CMD} audit draft.md --facts facts.md`,
    `${CMD} calibrate --author post1.md post2.md post3.md`,
    `${CMD} rewrite draft.md --facts facts.md --preset blog --out draft.new.md`,
    `${CMD} check draft.md draft.new.md --preset blog --facts facts.md`,
    `${CMD} taboo add "game-changing synergy" --category hype`,
  ],
};
