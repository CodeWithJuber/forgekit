// `scan --config`: the risk in the agent configuration this repo and this user already run with.
// Presentation and exit status here; the audit itself is ../config_audit.js. Nothing here runs at
// import time. Imported directly, not through ./shared.js: this module is also published on its
// own in a standalone package, and shared.js reads a variable only the full CLI has.
import { homedir } from "node:os";
import { BRAND, commandLine } from "../brand.js";
import { auditAgentConfig, toMarkdown, toSarif } from "../config_audit.js";
import { paint } from "../fmt.js";

/** @type {Record<string, "err"|"warn"|"accent"|"dim">} */
const ROLE = { critical: "err", high: "warn", medium: "accent", low: "dim" };
const EXIT = { block: 2, warn: 1, pass: 0 };
/** @type {Record<string, "err"|"warn"|"ok">} */
const VERDICT_ROLE = { block: "err", warn: "warn", pass: "ok" };

/**
 * `scan --config [--json | --format sarif|md]`. Exit status 2 on block (a critical finding), 1 on
 * warn (a high one), 0 on pass, whatever the format.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{heading?: (text: string) => void}} [deps] prints the title line (see ./scan.js)
 */
export async function handleConfigAudit(argv, { heading = () => {} } = {}) {
  const at = argv.findIndex((a) => a === "--format" || a.startsWith("--format="));
  const format = at < 0 ? null : argv[at].includes("=") ? argv[at].split("=")[1] : argv[at + 1];
  if (at >= 0 && format !== "sarif" && format !== "md") {
    console.error(`${commandLine("scan")}: --format is sarif or md`);
    process.exitCode = 1;
    return;
  }
  const r = auditAgentConfig({ root: process.cwd(), home: homedir() });
  if (EXIT[r.verdict]) process.exitCode = EXIT[r.verdict];
  if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
  if (format === "sarif")
    return console.log(JSON.stringify(toSarif(r, `${commandLine("scan")} --config`), null, 2));
  if (format === "md") return console.log(toMarkdown(r));
  heading(`${BRAND.brand} scan --config — the agent configuration's own risk\n`);
  const read = r.files.map((f) => (f.parsed ? f.path : `${f.path} (not parsed)`));
  console.log(
    `  read ${r.files.length} config file(s)${read.length ? `: ${read.join(", ")}` : ""}`,
  );
  for (const sev of Object.keys(ROLE)) {
    const group = r.findings.filter((f) => f.severity === sev);
    if (!group.length) continue;
    console.log(paint(`\n  ${sev.toUpperCase()} (${group.length})`, ROLE[sev]));
    for (const f of group) {
      console.log(`  ${f.id}  ${f.file}${f.pointer ? `#${f.pointer}` : ""}`);
      console.log(paint(`    ${f.evidence}`, "dim"));
      console.log(`    ${f.why}`);
      console.log(`    fix: ${f.fix}`);
    }
  }
  const c = r.counts;
  const tally = `${c.critical} critical, ${c.high} high, ${c.medium} medium, ${c.low} low`;
  const tail =
    r.verdict === "pass" ? " — no known risky pattern; this is not a safety certification" : "";
  console.log(
    paint(
      `\n  grade ${r.grade}, verdict: ${r.verdict.toUpperCase()} (${tally})${tail}`,
      VERDICT_ROLE[r.verdict],
    ),
  );
}
