// The `mail-audit` entry of the command registry. src/commands.js imports it into COMMANDS
// and lists it in GROUPS; it lives in its own module so the registry file stays small and the
// mail audit has a short import closure. The shape is the rich entry documented at the top of
// commands.js, and src/cli/args.js checks every flag against it, as for any strict entry. The
// usage line and examples are built with commandLine(), so they name the command as it is typed
// in the package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("mail-audit");

export const MAIL_AUDIT_COMMAND = {
  summary:
    "can a domain's mail be delivered and trusted, from its DNS: MX and null MX, SPF (one record, the 10-lookup and 2-void-lookup limits counted through every include and redirect, risky terms), DKIM keys at the selectors you name (revoked, RSA size, Ed25519), DMARC (policy, reports, pct, testing, alignment), Google's and Yahoo's sender rules, MTA-STS (the record and the policy file, its mx lines against the real MX hosts), TLS-RPT and BIMI; each finding cites its RFC or the vendor's page. It makes live DNS queries and at most one HTTPS GET, of the MTA-STS policy",
  usage: `${CMD} <domain> [--selector <s>]… [--json]`,
  strict: true,
  flags: [
    {
      flag: "--selector <s>",
      multiple: true,
      desc: "a DKIM selector to check, such as google or s1 (repeat for more, at most 10); without one DKIM is not checked",
    },
    { flag: "--json", desc: "machine-readable result: findings and a summary" },
  ],
  exit: ["0  no error-level finding", "1  an error-level finding, or bad input"],
  examples: [
    `${CMD} example.com`,
    `${CMD} example.com --selector google --selector s1`,
    `${CMD} example.com --json`,
  ],
};
