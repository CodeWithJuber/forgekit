// The `mail-audit <domain>` command: the email deliverability audit in src/mail_audit.js.
// It makes real network calls: DNS queries through Node's resolver (node:dns/promises, the
// system's configured DNS servers) and, only when the domain publishes an MTA-STS record and the
// policy host resolves to public addresses, one HTTPS GET of the MTA-STS policy file. Nothing
// else is contacted, and no credential is read.
// Imported directly, not through ./shared.js: this module is also published on its own as the
// whole command line of a standalone package, and shared.js reads a variable only the full CLI has.
import { commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const USAGE = `${commandLine("mail-audit")} <domain> [--selector <s>]… [--json]`;
/** DNS and policy text is already cut and cleaned by the module; this guards the rest. */
const safe = (s) => String(s).replace(/[\p{Cc}\p{Cf}]/gu, "?");

function render(r) {
  const s = r.summary;
  const c = s.counts;
  const tone = c.error ? "err" : c.warn ? "warn" : "ok";
  console.log(
    `  ${r.domain}: ${paint(`${c.error} error${c.error === 1 ? "" : "s"}, ${c.warn} warning${c.warn === 1 ? "" : "s"}`, tone)}, ${c.info} note${c.info === 1 ? "" : "s"}`,
  );
  const dkim = s.dkim.length
    ? s.dkim
        .map(
          (d) =>
            `${d.selector} ${d.status}${d.keyType ? ` (${d.keyType}${d.bits ? ` ${d.bits}` : ""})` : ""}`,
        )
        .join(", ")
    : "not checked (no --selector)";
  const rows = [
    ["MX", s.mx.nullMx ? "null MX: accepts no mail" : s.mx.hosts.join(", ") || "none"],
    [
      "SPF",
      s.spf.record
        ? `${s.spf.lookups} of 10 DNS lookups${s.spf.complete ? "" : " (at least)"}, ${s.spf.voidLookups} void`
        : "none",
    ],
    ["DKIM", dkim],
    [
      "DMARC",
      s.dmarc.record
        ? `p=${s.dmarc.p ?? "?"}, reports ${s.dmarc.rua ? "on" : "off"}, alignment dkim ${s.dmarc.adkim} spf ${s.dmarc.aspf}`
        : "none",
    ],
    [
      "MTA-STS",
      s.mtaSts.record ? `mode ${s.mtaSts.mode ?? "?"}, policy ${s.mtaSts.policy}` : "none",
    ],
    ["TLS-RPT", s.tlsRpt.record ? "yes" : "none"],
    ["BIMI", s.bimi.record ? "yes" : "none"],
  ];
  for (const [k, v] of rows) console.log(`    ${k.padEnd(8)} ${safe(v)}`);
  const mark = { error: paint("✗", "err"), warn: paint("!", "warn"), info: paint("·", "dim") };
  for (const level of ["error", "warn", "info"]) {
    const list = r.findings.filter((f) => f.level === level);
    if (!list.length) continue;
    console.log(`\n  ${{ error: "errors", warn: "warnings", info: "notes" }[level]}:`);
    for (const f of list) {
      console.log(`    ${mark[level]} ${f.check}: ${safe(f.message)}`);
      console.log(paint(`        ${f.source}`, "dim"));
    }
  }
  console.log(
    paint(
      `\n  Read from DNS${s.mtaSts.policy === "not fetched" ? "" : " and the MTA-STS policy file"} at ${s.checkedAt}. DNS cannot show per-message alignment, reverse DNS of the sending IPs, TLS or the spam rate.`,
      "dim",
    ),
  );
}

/**
 * `mail-audit <domain> [--selector <s>]… [--json]`. `deps` lets a test pass a resolver,
 * fetch and clock to the audit; the CLI passes none, so the real DNS and fetch are used.
 * @param {string[]} argv
 * @param {{resolver?: object, fetch?: Function, now?: () => Date}} [deps]
 */
export async function handleMailAudit(argv, deps = {}) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("mail-audit", argv);
  const v = parsed?.values ?? {};
  const pos = parsed?.positionals ?? [];
  if (pos.length !== 1) {
    process.stderr.write(
      `${commandLine("mail-audit")}: ${pos.length ? "takes one domain" : "needs a domain, such as example.com"}\nusage: ${USAGE}\n`,
    );
    process.exitCode = 1;
    return;
  }
  // --selector is a repeatable string flag, so parseArgs gives an array of strings.
  const selectors = (Array.isArray(v.selector) ? v.selector : []).map(String);
  const { mailAudit } = await import("../mail_audit.js");
  let r;
  try {
    r = await mailAudit({ domain: pos[0], selectors, ...deps });
  } catch (err) {
    // mailAudit throws only for input it refuses, before any DNS query or fetch.
    process.stderr.write(
      `${commandLine("mail-audit")}: ${/** @type {Error} */ (err).message}\nusage: ${USAGE}\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (r.summary.counts.error) process.exitCode = 1;
  if (v.json === true) return console.log(JSON.stringify(r, null, 2));
  render(r);
}
