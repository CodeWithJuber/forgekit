// The `scan` command: vet a skill or MCP config as text before it is installed (../skillgate.js),
// or, with --config, audit the agent configuration this repo and this user already run with
// (./config_audit.js). Imported directly, not through ./shared.js: this module is also published
// on its own in a standalone package, and shared.js reads a variable only the full CLI has.
import { BRAND, commandLine } from "../brand.js";

/**
 * `scan <SKILL.md | .mcp.json | path>` or `scan --config [--json | --format sarif|md]`.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{heading?: (text: string) => void}} [deps] `heading` prints the title line; the full
 *   CLI passes its own, which prints only when asked for (--verbose). Without one, no title.
 */
export async function handleScan(argv, { heading = () => {} } = {}) {
  if (argv.includes("--config"))
    return (await import("./config_audit.js")).handleConfigAudit(argv, { heading });
  const { scan } = await import("../skillgate.js");
  const target = argv[1];
  if (!target) {
    console.error(`usage: ${commandLine("scan")} <SKILL.md | .mcp.json | path>`);
    process.exitCode = 1;
    return;
  }
  const r = scan(target);
  heading(`${BRAND.brand} scan — skill-gate (${r.scanner})\n`);
  if (r.findings?.length) {
    for (const f of r.findings) console.log(`  [${f.sev}] ${f.msg}`);
  } else if (r.raw) {
    console.log(`  ${r.raw.trim().split("\n").slice(-6).join("\n  ")}`);
  } else {
    console.log("  no obvious red flags");
  }
  console.log(
    `\n  ${r.verdict || (r.critical ? "BLOCKED — critical finding" : "no critical signature detected — not a safety certification")}`,
  );
  if (r.critical) process.exitCode = 1;
}
