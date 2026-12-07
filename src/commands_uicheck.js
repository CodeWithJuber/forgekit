// The `uicheck` entry of the command registry. src/commands.js imports it into COMMANDS and lists
// it in GROUPS; it lives in its own module so the UI checks have a short import closure. The usage
// line and examples are built with commandLine(), so they name the command as it is typed in the
// package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("uicheck");

export const UICHECK_COMMAND = {
  summary:
    "deterministic UI checks — contrast <fg> <bg> · fingerprint <file...> · design <file...> · visual <file-or-url> · interact <file-or-url> · scroll <file-or-url> · journey <file-or-url>",
  usage: `${CMD} contrast <fg> <bg> [--large] [--json] | fingerprint <file...> [--theme <file>]... [--mint] [--json] | design <file...> [--theme <file>]... [--taste <name>] [--json] | visual <file-or-url> [--taste <name>] [--remote] [--json] | interact <file-or-url> [--record] [--enforce] [--remote] [--json] | scroll <file-or-url> [--at 0,25,50,75,100] [--widths 1280,390] [--remote] [--json] | journey <file-or-url> --spec <file> [--remote | --webmcp-preview] [--json]`,
  strict: true,
  subcommands: ["contrast", "fingerprint", "design", "visual", "interact", "scroll", "journey"],
  defaultSub: "contrast",
  flags: [
    {
      flag: "--large",
      for: ["contrast"],
      desc: "grade against the large-text / UI-component bar (AA 3:1) instead of normal text (AA 4.5:1)",
    },
    {
      flag: "--theme <file>",
      for: ["fingerprint", "design"],
      multiple: true,
      desc: "the Tailwind theme source — a v4 @theme stylesheet or a tailwind.config — that resolves token utilities (rounded-card, shadow-lift, bg-brand); repeatable; replaces auto-discovery; a named file that does not exist is an error",
    },
    {
      flag: "--taste <name>",
      for: ["design", "visual"],
      desc: "gate thresholds and checks from a taste profile (default: the style pinned by a forge-taste DESIGN.md)",
    },
    {
      flag: "--mint",
      for: ["fingerprint"],
      desc: "store the vector as the project's design claim, the gate's reference point (refused when the vector is empty)",
    },
    {
      flag: "--remote",
      for: ["visual", "interact", "scroll", "journey"],
      desc: "allow a non-loopback URL. Without it only files and localhost are opened, because fetching an arbitrary URL can leak data",
    },
    { flag: "--spec <file>", for: ["journey"], desc: "keyboard and role checkpoints (JSON)" },
    { flag: "--webmcp-preview", for: ["journey"], desc: "Chrome WebMCP experiment, local only" },
    {
      flag: "--at <list>",
      for: ["scroll"],
      desc: "scroll checkpoints as percentages of the page's scroll range (default 0,25,50,75,100)",
    },
    {
      flag: "--widths <list>",
      for: ["scroll"],
      desc: "viewport widths in pixels (default 1280,390: desktop and phone)",
    },
    {
      flag: "--record",
      for: ["interact"],
      desc: "record the verdict as behavioural evidence for the completion gate",
    },
    {
      flag: "--enforce",
      for: ["interact"],
      desc: "make a failing interaction check exit 1 (also FORGE_ENFORCE=1); without it interact is advisory",
    },
    {
      flag: "--json",
      desc: "machine-readable result (contrast: ratio, level and the composited hexes compared; fingerprint: the feature vector; design and visual: verdict pass | fail | insufficient-signal; interact: the checks)",
    },
  ],
  env: [
    "FORGE_ENFORCE=1      interact: a failing check exits 1, as with --enforce",
    "FORGE_PLAYWRIGHT     visual/interact/scroll/journey: path to an existing playwright-core install",
  ],
  exit: [
    "0  the check passed; visual, interact or scroll found no browser runtime (skipped, reported as such); interact failed without --enforce; scroll found only warnings",
    "1  contrast below AA; design or visual verdict fail or insufficient-signal; --mint refused; interact failed with --enforce; scroll found sideways overflow on a phone; journey failed or incomplete; a named --theme file missing; or a usage error",
  ],
  examples: [
    `${CMD} contrast "#777" "#fff"`,
    `${CMD} contrast "oklch(0.55 0.1 250)" "#fff" --large --json`,
    `${CMD} design src/components/Card.tsx`,
    `${CMD} design src/components/*.tsx --theme src/app/globals.css`,
    `${CMD} interact http://localhost:3000 --enforce`,
  ],
};
