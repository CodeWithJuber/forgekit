// forge CLI — `forge cache`: prompt-cache efficiency from this project's Claude Code logs
// (`report`, src/cache_report.js) and the stable-prefix check of the instruction files forge
// emits (`prefix`, src/cache_prefix.js). Both print text, or --json.
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { checkArgs, UsageError } from "./args.js";
import { BRAND } from "./shared.js";

const FORMS = ["report", "prefix"];
const DAYS = { min: 1, max: 365, fallback: 7 };

/**
 * The parsed arguments. The strict entry in src/commands.js checks them first when it is
 * registered (checkArgs); this keeps the same rules when it is not.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
function parse(argv) {
  const strict = checkArgs("cache", argv);
  if (strict) return strict;
  try {
    return parseArgs({
      args: argv.slice(1),
      options: {
        days: { type: "string" },
        json: { type: "boolean" },
        verbose: { type: "boolean" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw new UsageError(/** @type {Error} */ (e).message);
  }
}

/** @param {unknown} raw the --days value */
function windowDays(raw) {
  if (raw === undefined) return DAYS.fallback;
  const v = String(raw);
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < DAYS.min || n > DAYS.max)
    throw new UsageError(
      `--days must be a whole number from ${DAYS.min} to ${DAYS.max}, got "${v}"`,
    );
  return n;
}

/** @param {string[]} argv as the dispatcher passes it (argv[0] is the command) */
export async function handleCache(argv) {
  const { values: v, positionals } = parse(argv);
  const [form = "report", ...extra] = positionals;
  if (!FORMS.includes(form))
    throw new UsageError(`${BRAND.cli} cache: unknown form "${form}" — use report or prefix`);
  if (extra.length)
    throw new UsageError(`${BRAND.cli} cache ${form} takes no arguments (got "${extra[0]}")`);
  if (form === "prefix") {
    if (v.days !== undefined) throw new UsageError("--days applies to report, not prefix");
    const { prefixCheck, renderPrefixCheck } = await import("../cache_prefix.js");
    const r = prefixCheck({ root: process.cwd() });
    console.log(v.json === true ? JSON.stringify(r, null, 2) : renderPrefixCheck(r));
    return;
  }
  const days = windowDays(v.days);
  const { cacheReport, renderCacheReport } = await import("../cache_report.js");
  const r = cacheReport({ root: process.cwd(), home: homedir(), days });
  console.log(v.json === true ? JSON.stringify(r, null, 2) : renderCacheReport(r));
}
