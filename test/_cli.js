// How a test starts one command: the full CLI plus the command's name, or, in a
// package whose whole command line is that command, the package's own executable.
import { join } from "node:path";
import { BRAND } from "../src/brand.js";
/** argv to put after process.execPath. @param {string} cmd */
export function cliArgv(cmd) {
  return BRAND.solo === cmd
    ? [join(BRAND.root, "bin.js")]
    : [join(BRAND.root, "src", "cli.js"), cmd];
}
