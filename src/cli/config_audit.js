// forge CLI — `forge scan --config`: the risk in the agent configuration this repo and this user
// already run with. Presentation and exit status here; the audit itself is ../config_audit.js.
// Nothing here runs at import time.
import { homedir } from "node:os";
import { auditAgentConfig } from "../config_audit.js";
import { BRAND, heading, paint } from "./shared.js";

/** @type {Record<string, "err"|"warn"|"accent"|"dim">} */
const ROLE = { critical: "err", high: "warn", medium: "accent", low: "dim" };
const EXIT = { block: 2, warn: 1, pass: 0 };
/** @type {Record<string, "err"|"warn"|"ok">} */
const VERDICT_ROLE = { block: "err", warn: "warn", pass: "ok" };

/**
 * `forge scan --config [--json]`. Exit status 2 on block (a critical finding), 1 on warn (a
 * high one), 0 on pass.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export async function handleConfigAudit(argv) {
  const r = auditAgentConfig({ root: process.cwd(), home: homedir() });
  if (EXIT[r.verdict]) process.exitCode = EXIT[r.verdict];
  if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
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
    paint(`\n  verdict: ${r.verdict.toUpperCase()} (${tally})${tail}`, VERDICT_ROLE[r.verdict]),
  );
}
