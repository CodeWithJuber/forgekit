// forge CLI — `forge recap`: a month of agent work, counted from the records on disk
// (src/recap.js). Prints the page or --json; --out also writes the Markdown page.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { buildRecap, recapWindow, renderRecap } from "../recap.js";
import { checkArgs } from "./args.js";
import { BRAND } from "./shared.js";

/** @param {string[]} argv as the dispatcher passes it (argv[0] is the command) */
export async function handleRecap(argv) {
  const parsed = checkArgs("recap", argv);
  const v = parsed?.values ?? {};
  if (parsed?.positionals.length)
    throw new Error(
      `${BRAND.cli} recap takes no arguments (got "${parsed.positionals[0]}"); name a month with --month YYYY-MM`,
    );
  const str = (x) => (typeof x === "string" ? x : undefined);
  const window = recapWindow({ month: str(v.month), since: str(v.since), until: str(v.until) });
  const recap = buildRecap({ root: process.cwd(), home: homedir(), window });
  const page = renderRecap(recap);
  if (typeof v.out === "string") {
    const path = resolve(v.out);
    // Only a recap is overwritten: --out never clobbers another file.
    if (existsSync(path) && !readFileSync(path, "utf8").startsWith(`# ${BRAND.brand} recap`))
      throw new Error(`${v.out} exists and is not a recap; choose another --out`);
    writeFileSync(path, page);
    process.stderr.write(`wrote ${v.out}\n`);
  }
  console.log(v.json === true ? JSON.stringify(recap, null, 2) : page.trimEnd());
}
