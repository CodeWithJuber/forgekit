# @codewithjuber/mail-audit

Checks whether a domain's mail can be delivered and trusted, from what the domain publishes in
DNS. A command line, `mail-audit`, and a library. Node.js 22 or later, ES modules only, no
dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command still exists in forgekit as `forge mail-audit` for now.

## What it does

It reads the domain's DNS records and reports each problem as a finding with a level (`error`,
`warn` or `info`), the check it belongs to, a message, and a link to the RFC or the vendor page
the rule comes from.

- **MX.** The mail hosts, a null MX (`0 .`, the domain accepts no mail), a null MX next to other
  MX records, and a domain that does not exist. A name that does not exist ends the audit.
- **SPF.** Exactly one `v=spf1` record. The 10 DNS-lookup limit and the 2 void-lookup limit,
  counted through every `include` and `redirect`. Loops, include targets with no SPF record,
  macros, and risky terms such as `+all` and `ptr`.
- **DKIM.** The key at each selector you name: missing, revoked (empty `p=`), RSA size (under
  1024 bits is an error, under 2048 a warning), and Ed25519. Without a selector DKIM is not
  checked: a selector appears only in each message's `DKIM-Signature` header, so DNS cannot
  list them.
- **DMARC.** One record at `_dmarc.<domain>`, its policy, report addresses (`rua`), `pct`,
  testing mode and alignment. For a subdomain with no record of its own this is a warning, not
  an error: receivers may use a parent domain's record, which the audit does not check.
- **Google's and Yahoo's sender rules.** SPF or DKIM for every sender; SPF, DKIM and DMARC for
  bulk senders.
- **MTA-STS.** The `_mta-sts` record and the policy file: its mode, `max_age`, and its `mx` lines
  against the domain's real MX hosts.
- **TLS-RPT** and **BIMI.** Whether the records exist and are well formed. BIMI is information
  only.

## Network use

- DNS queries through Node's resolver (`node:dns/promises`), which asks the DNS servers the
  system is configured with. Each query times out after 5 seconds.
- At most one HTTPS GET: `https://mta-sts.<domain>/.well-known/mta-sts.txt`, and only when the
  domain publishes an `_mta-sts` record and every A and AAAA address of `mta-sts.<domain>` is a
  public address. The request connects only to those addresses (a DNS server that answers
  differently the second time cannot redirect it). It follows no redirect, reads at most
  65536 bytes and gives up after 10 seconds.
- Nothing is fetched through a proxy. When `HTTPS_PROXY` (or `https_proxy`, or
  `NODE_USE_ENV_PROXY`) is set and `NO_PROXY` does not exclude the policy host, the policy is
  not fetched and a warning says why. The proxy's value is never printed.
- Nothing else is contacted, no file is written and no credential is read.

## Install

```sh
npm install @codewithjuber/mail-audit
```

## Usage

### Command line

```sh
mail-audit example.com
mail-audit example.com --selector google --selector s1
mail-audit example.com --json
```

`--selector <s>` names a DKIM selector to check; repeat it for more, at most 10. `--json` prints
the findings and a summary as JSON. `mail-audit --help` lists the flags, and
`mail-audit --version` prints the version.

The text output starts with one line of counts, then one row per record (MX, SPF, DKIM, DMARC,
MTA-STS, TLS-RPT, BIMI), then the errors, warnings and notes, each with its source link.

Exit status:

- `0`: no error-level finding.
- `1`: an error-level finding, or bad input.

Bad input is refused before any DNS query:

```console
$ mail-audit
mail-audit: needs a domain, such as example.com
usage: mail-audit <domain> [--selector <s>]… [--json]
$ mail-audit https://example.com
mail-audit: domain must be a host name such as example.com (no scheme, path, port or IP address)
usage: mail-audit <domain> [--selector <s>]… [--json]
```

### Library

`mailAudit({domain, selectors?, resolver?, fetch?, now?, timeoutMs?, dnsTimeoutMs?})` returns
`{domain, findings, summary}`. Each finding is `{level, check, message, source}`. Pass your own
`resolver` (an object with `resolveMx`, `resolveTxt`, `resolve4` and `resolve6`, shaped like
`node:dns/promises`) to run it without the network:

```js
import { mailAudit } from "@codewithjuber/mail-audit";

// Answers for one domain; any other name does not exist.
const zone = {
  "MX example.com": [{ exchange: "mx1.example.com", priority: 10 }],
  "TXT example.com": [["v=spf1 ip4:192.0.2.0/24 -all"]],
  "TXT _dmarc.example.com": [["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"]],
};
const answer = (type) => async (name) => {
  const v = zone[`${type} ${name}`];
  if (v) return v;
  const known = Object.keys(zone).some((k) => k.endsWith(` ${name}`));
  throw Object.assign(new Error("no answer"), { code: known ? "ENODATA" : "ENOTFOUND" });
};
const resolver = {
  resolveMx: answer("MX"),
  resolveTxt: answer("TXT"),
  resolve4: answer("A"),
  resolve6: answer("AAAA"),
};

const r = await mailAudit({ domain: "example.com", resolver });
r.summary.counts; // { error: 0, warn: 0, info: 6 }
r.findings[0]; // { level: "info", check: "dkim", message: "DKIM was not checked: no selector was given. ...", source: "https://www.rfc-editor.org/rfc/rfc6376.html#section-3.6.2.1" }

await mailAudit({ domain: "https://example.com" });
// throws: domain must be a host name such as example.com (no scheme, path, port or IP address)
```

Without `resolver` the real DNS is used; without `fetch` the policy file is read with the
address-pinned fetch described above.

## Limits

DNS shows what a domain publishes, not how its mail is sent. It cannot show:

- whether each message's From: domain aligns with its SPF or DKIM domain;
- the reverse DNS of the sending IP addresses;
- whether the mail hosts offer TLS;
- the spam rate, or one-click unsubscribe in bulk mail.

Other limits:

- DKIM is checked only at the selectors you name.
- A parent domain's DMARC record is not read.
- The SPF count stops at 50 DNS queries and 10 levels of nesting; past that the count is a lower
  bound and the audit says so.
- The rules were read from their sources on the date in `CHECKED` (exported by the library).
  Google's and Yahoo's pages can change after that.

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js` and `src/commands.js` are generated. Please open issues and pull requests at
<https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/mail-audit/blob/main/LICENSE).
