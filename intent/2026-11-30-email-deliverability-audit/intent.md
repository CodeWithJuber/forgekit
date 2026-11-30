---
title: Email deliverability audit
source: idea
status: draft
date: 2026-11-30
---

# Email deliverability audit

## Problem
A site owner who sends mail from a domain has no way, inside this toolkit, to see whether the
domain's DNS is set up so that mail is accepted. The usual failures are all visible in DNS:

- No SPF record, two SPF records, or an SPF record that needs more than 10 DNS lookups. RFC 7208
  makes each of those a `permerror` (https://www.rfc-editor.org/rfc/rfc7208.html, §3.2, §4.5,
  §4.6.4).
- A DKIM key that is missing, revoked or shorter than 1024 bits (RFC 8301 §3.2,
  https://www.rfc-editor.org/rfc/rfc8301.html).
- No DMARC record, or one left at `p=none` with no reporting address. DMARC is now RFC 9989
  (May 2026), which obsoletes RFC 7489 (https://www.rfc-editor.org/info/rfc7489).
- Google and Yahoo both require SPF and DKIM and a DMARC record (at least `p=none`) from bulk
  senders, and SPF or DKIM from every sender
  (https://support.google.com/a/answer/81126, https://senders.yahooinc.com/best-practices/).
- An MTA-STS policy whose `mx:` lines do not match the real MX hosts, so senders that enforce it
  refuse to deliver (RFC 8461 §4.1, §5).

## Proposed outcome
`src/mail_audit.js` exports `mailAudit({ domain, selectors, resolver, fetch, now })`, which reads
the domain's MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT and BIMI records (and the MTA-STS policy
file when an `_mta-sts` record exists) and returns `{ domain, findings, summary }`. Each finding
is `{ level, check, message, source }`, where `source` is the primary page the rule comes from.
The parsers (`parseSpf`, `parseDmarc`, `parseDkimKey`, `parseMtaSts`, `parseMtaStsPolicy`,
`parseTlsRpt`) are exported and pure.

Measured by `test/mail_audit.test.js`, which runs offline against a fake resolver and a fake
`fetch`: every check fires on a record that breaks it and stays quiet on one that does not, a
hostile include loop ends, and a stalled policy fetch times out.

## Affected users and systems
Site owners and agents who send mail from a domain. Code: one new module and its test. No
existing file changes; the coordinator wires the module to a CLI command in a later change.

## Constraints
- Zero runtime dependencies; Node built-ins only (`node:dns/promises`, `node:crypto`,
  `node:net`, `node:url`), plus `isPrivateAddress` from `src/discover_audit.js`.
- Each rule cites a primary source read on 2026-11-30, and a finding says only what its source
  says; requirements and recommendations are named as the Google and Yahoo pages name them.
- Tests are offline: an injected resolver and `fetch`, never the network.
- Hostile DNS data must not hang or flood the audit: SPF recursion depth, DNS query count, the
  policy body size and the fetch time are capped, and DNS text echoed into a message is cut.
- No new empty `catch {}`, no new `readJson`, no directory walker (`test/ratchet.test.js`).

## Open questions
none
