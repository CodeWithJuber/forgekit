// forge CLI — `forge ship [run]` takes the working tree to a green pull request through the
// stages in src/ship.js, resuming where the last run stopped; `forge ship status` prints the
// saved stages. Both print text, or the state as JSON with --json.
import { parseArgs } from "node:util";
import { checkArgs, UsageError } from "./args.js";
import { BRAND } from "./shared.js";

const FORMS = ["run", "status"];

/** Value flags and their whole-number ranges; the strict entry in src/commands.js carries the
 *  same bounds when it is registered. */
const INTS = {
  "max-fixes": { min: 0, max: 10 },
  interval: { min: 1, max: 3600 },
  timeout: { min: 1, max: 1440 },
};
const RUN_ONLY = [
  "branch",
  "base",
  "commit",
  "commit-auto",
  "ready",
  "fix",
  "max-fixes",
  "interval",
  "timeout",
  "dry-run",
];

/**
 * The parsed arguments. The strict entry in src/commands.js checks them first when it is
 * registered (checkArgs); this keeps the same rules when it is not.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
function parse(argv) {
  const strict = checkArgs("ship", argv);
  if (strict) return strict;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.slice(1),
      options: {
        branch: { type: "string" },
        base: { type: "string" },
        commit: { type: "string" },
        "commit-auto": { type: "boolean" },
        ready: { type: "boolean" },
        fix: { type: "boolean" },
        "max-fixes": { type: "string" },
        interval: { type: "string" },
        timeout: { type: "string" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        verbose: { type: "boolean" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw new UsageError(/** @type {Error} */ (e).message);
  }
  const form = parsed.positionals[0] ?? "run";
  if (form === "status")
    for (const key of RUN_ONLY)
      if (parsed.values[key] !== undefined)
        throw new UsageError(`--${key} applies to run, not status`);
  if (parsed.values["max-fixes"] !== undefined && parsed.values.fix === undefined)
    throw new UsageError("--max-fixes only applies together with --fix");
  return parsed;
}

/** @param {unknown} raw @param {string} key */
function whole(raw, key) {
  if (raw === undefined) return undefined;
  const v = String(raw);
  const { min, max } = INTS[key];
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < min || n > max)
    throw new UsageError(`--${key} must be a whole number from ${min} to ${max}, got "${v}"`);
  return n;
}

/** @param {string[]} argv as the dispatcher passes it (argv[0] is the command) */
export async function handleShip(argv) {
  const { values, positionals } = parse(argv);
  const v = /** @type {Record<string, any>} */ (values);
  const [form = "run", ...extra] = positionals;
  if (!FORMS.includes(form))
    throw new UsageError(`${BRAND.cli} ship: unknown form "${form}" — use run or status`);
  if (extra.length)
    throw new UsageError(`${BRAND.cli} ship ${form} takes no arguments (got "${extra[0]}")`);
  const ship = await import("../ship.js");
  const json = v.json === true;
  if (form === "status") {
    const state = ship.readShipState(ship.repoRoot(process.cwd()));
    if (!state) {
      const error = `no ship in progress here (${ship.SHIP_DIR}/state.json) — run \`${BRAND.cli} ship\``;
      if (json) console.log(JSON.stringify({ error }, null, 2));
      else console.error(error);
      process.exitCode = 1;
      return;
    }
    console.log(json ? JSON.stringify(state, null, 2) : ship.renderShip(state));
    process.exitCode = ship.shipExitCode(state);
    return;
  }
  if (v.commit !== undefined && v["commit-auto"])
    throw new UsageError("--commit and --commit-auto are exclusive: give a message or ask for one");
  if (v.commit !== undefined && !String(v.commit).trim())
    throw new UsageError('--commit needs a message: --commit "<message>"');
  const opts = {
    branch: v.branch,
    base: v.base,
    commit: v.commit,
    commitAuto: v["commit-auto"] === true,
    ready: v.ready === true,
    fix: v.fix === true,
    maxFixes: whole(v["max-fixes"], "max-fixes"),
    interval: whole(v.interval, "interval"),
    timeout: whole(v.timeout, "timeout"),
    dryRun: v["dry-run"] === true,
  };
  let state;
  try {
    state = await ship.runShip(process.cwd(), opts);
  } catch (e) {
    if (!(e instanceof ship.ShipError)) throw e;
    if (json) console.log(JSON.stringify({ error: e.message }, null, 2));
    else console.error(e.message);
    process.exitCode = 1;
    return;
  }
  console.log(json ? JSON.stringify(state, null, 2) : ship.renderShip(state));
  process.exitCode = ship.shipExitCode(state);
}
