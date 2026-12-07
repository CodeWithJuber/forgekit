// How a test starts one command. In the full tool: its CLI plus the command's name. In a
// package built from it: the package's own executable, alone when the command is its whole
// command line (brand.json "solo"), or followed by the command's name when it has several.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../src/brand.js";
/** argv to put after process.execPath. @param {string} cmd */
export function cliArgv(cmd) {
  if (BRAND.solo === cmd) return [join(BRAND.root, "bin.js")];
  const full = join(BRAND.root, "src", "cli.js");
  return existsSync(full) ? [full, cmd] : [join(BRAND.root, "bin.js"), cmd];
}
