// Per-command title lines ("<Brand> <cmd> — …") are branding chrome, not results. They
// print only when asked (`--verbose` or FORGE_VERBOSE=1); by default a command emits
// just its output. The `--help`/`--version` banner is unaffected. A leaf, so a command module
// that is also published on its own can print one without the rest of ./shared.js.
import { heading as fmtHeading } from "../fmt.js";

export const VERBOSE = process.argv.includes("--verbose") || process.env.FORGE_VERBOSE === "1";
export const heading = (text) => {
  if (VERBOSE) console.log(fmtHeading(text));
};
