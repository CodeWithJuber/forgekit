// The `appstore` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; it lives in its own module so the command has a short import closure. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("appstore");

export const APPSTORE_COMMAND = {
  summary:
    "pre-submission checks for the App Store and Google Play: purpose strings, the privacy manifest and required-reason APIs (ITMS-91053), tracking, account deletion, login options, a restore path for In-App Purchase, Play's target API level and restricted permissions, cleartext and debuggable builds; each finding cites Apple's or Google's own page; reads files only, and a clean scan is not an approval",
  usage: `${CMD} scan [<dir>] [--platform ios|android|all] [--with "<command>"] [--json]  |  ${CMD} rules [--platform ios|android] [--json]`,
  strict: false,
  flags: [
    { flag: "--platform <p>", desc: "ios, android or all (default all)" },
    {
      flag: '--with "<command>"',
      desc: "also run a checker you installed (such as your own compliance toolkit) in the project folder and report its exit code and output",
    },
    { flag: "--json", desc: "machine-readable result" },
  ],
  exit: [
    "0  no error-level finding (and the --with command exited 0)",
    "1  an error-level finding, a failed --with command, or bad input",
  ],
  examples: [
    `${CMD} scan`,
    `${CMD} scan ./mobile --platform ios --json`,
    `${CMD} rules --platform android`,
  ],
};
