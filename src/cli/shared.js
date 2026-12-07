// forge CLI — presentation helpers shared by every command module (src/cli.js and
// src/cli/*.js), defined once so the handler modules cannot drift apart.
import { BRAND } from "../brand.js";
// Color is capability-gated (FORCE_COLOR > NO_COLOR > TERM=dumb > TTY) — piped
// output stays byte-plain, so nothing downstream ever parses an escape code.
import { bar, paint, table } from "../fmt.js";

// Per-command title lines print only with `--verbose` or FORGE_VERBOSE=1 (./heading.js).
export { heading, VERBOSE } from "./heading.js";
export { BRAND, bar, paint, table };
