// The `experiment` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; it lives in its own module so the command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("experiment");

export const EXPERIMENT_COMMAND = {
  summary:
    "plan and read an A/B test and a funnel with the maths shown: visitors needed per arm, a sample-ratio-mismatch check of the traffic split, two arms compared with a fixed-sample interval and one that stays valid however often you look, funnel conversion with exact intervals and the biggest drop, and a linter for UTM-tagged links against GA4's campaign parameters; it works on the counts you give and calls no network or model",
  usage: `${CMD} size --baseline <p> --mde <x> [--absolute] [--alpha <a>] [--power <p>] [--ratio <r>] [--json] | srm <count> <count>… [--weights <a,b,…>] [--json] | compare --a <conversions>/<visitors> --b <conversions>/<visitors> [--alpha <a>] [--json] | funnel <name>:<count>,…|<file.json|file.csv> [--alpha <a>] [--json] | utm <file> [--json]`,
  strict: true,
  subcommands: ["size", "srm", "compare", "funnel", "utm"],
  defaultSub: null,
  flags: [
    {
      flag: "--baseline <p>",
      for: ["size"],
      desc: "the control's conversion rate now, as 0.05 or 5%",
    },
    {
      flag: "--mde <x>",
      for: ["size"],
      desc: "the smallest change worth finding, relative to the baseline (0.1 or 10% is a tenth more); a drop is written --mde=-10%",
    },
    {
      flag: "--absolute",
      for: ["size"],
      desc: "read --mde as percentage points added to the baseline (1% takes 5% to 6%)",
    },
    {
      flag: "--alpha <a>",
      for: ["size", "compare", "funnel"],
      desc: "the false-positive rate, two-sided (default 0.05); intervals are at 1 - alpha",
    },
    {
      flag: "--power <p>",
      for: ["size"],
      desc: "the chance of finding a real change of that size (default 0.8)",
    },
    {
      flag: "--ratio <r>",
      for: ["size"],
      desc: "visitors in B for each visitor in A (default 1)",
    },
    {
      flag: "--weights <a,b,…>",
      for: ["srm"],
      desc: "the planned split, one weight per arm in any scale, such as 50,50 or 1,2 (default equal)",
    },
    {
      flag: "--a <conversions>/<visitors>",
      for: ["compare"],
      desc: "arm A, the control, such as 120/2400",
    },
    { flag: "--b <conversions>/<visitors>", for: ["compare"], desc: "arm B, the variant" },
    { flag: "--json", desc: "machine-readable result" },
  ],
  exit: [
    "0  a result was printed",
    "1  bad input, a sample ratio mismatch (srm), or a link with an error (utm)",
  ],
  examples: [
    `${CMD} size --baseline 5% --mde 10%`,
    `${CMD} srm 50421 49390`,
    `${CMD} compare --a 480/10000 --b 560/10000`,
    `${CMD} funnel visit:10000,cart:1200,checkout:400,paid:210`,
    `${CMD} utm links.txt --json`,
  ],
};
