# Plan: Email deliverability audit

## Files that change

- `src/mail_audit.js` — new: `mailAudit()` and the exported parsers.
- `test/mail_audit.test.js` — new: offline tests with a fake resolver and a fake `fetch`.

## Order of the work

1. Write the parser tests and see them fail without the module (FR-018, FR-003, FR-007, FR-008, FR-009, FR-011, FR-013, FR-014) — `test/mail_audit.test.js`
2. Write the audit tests with a fake resolver and fake `fetch` and see them fail without the module (FR-001, FR-002, FR-004, FR-005, FR-006, FR-010, FR-012, FR-015, FR-016, FR-017) — `test/mail_audit.test.js`
3. Write the input check, the DNS helper with its timer and the MX check (FR-001, FR-002, FR-016, FR-017) — `src/mail_audit.js`
4. Write the tag and term parsers (FR-018, FR-003, FR-007, FR-008, FR-009, FR-011, FR-013, FR-014) — `src/mail_audit.js`
5. Write the SPF walk with its depth, query and loop bounds (FR-003, FR-004, FR-005, FR-006, FR-007) — `src/mail_audit.js`
6. Write the DKIM, DMARC, Google and Yahoo, TLS-RPT and BIMI checks (FR-008, FR-009, FR-010, FR-014, FR-015) — `src/mail_audit.js`
7. Write the MTA-STS record check and the capped policy fetch (FR-011, FR-012, FR-013) — `src/mail_audit.js`

## Tests that prove it

- A URL, a path, a port, an IP address, a single label, a 64-character label, a bad selector and 11 selectors are refused before the fake resolver is called; a Unicode name and a trailing dot are normalised (FR-001) — `test/mail_audit.test.js`
- ENOTFOUND on MX ends the audit with 1 error and no other query; ENODATA gives a warn; a null MX gives an info; a null MX next to another MX gives an error (FR-002) — `test/mail_audit.test.js`
- No SPF record and two SPF records each give an error (FR-003) — `test/mail_audit.test.js`
- 10 lookups pass and 11 lookups (through includes) fail; terms after `all` and a `redirect` next to `all` are not counted (FR-004) — `test/mail_audit.test.js`
- 3 void lookups give an error and 2 do not; an include target with no SPF record, one answering SERVFAIL, an `mx` target with 11 MX records and an included `+all` are each reported (FR-005) — `test/mail_audit.test.js`
- An include loop (a includes b includes a) and a self-redirect end with a loop error; a chain of 60 includes stops at the query cap with a lower-bound warn; a macro target is counted and not followed (FR-006) — `test/mail_audit.test.js`
- `+all`, `?all`, no `all`, `all` with `redirect`, terms after `all`, `ptr`, an unknown term and two `redirect` modifiers are each reported (FR-007) — `test/mail_audit.test.js`
- No selector gives an info; a missing key, a revoked key, a 512-bit key, a 1024-bit key (SPKI and RSAPublicKey), a 2048-bit key, a bad base64 key, an ed25519 key of 32 and 31 bytes and `t=y` are each judged (FR-008) — `test/mail_audit.test.js`
- No DMARC record, two records, no `p` with and without `rua`, `p=none`, no `rua`, `pct=50`, `t=y` and `adkim=x` are each reported (FR-009) — `test/mail_audit.test.js`
- A domain with neither SPF nor DKIM gets the all-senders error; one with SPF, DKIM and DMARC gets no bulk-sender warn; one without DKIM selectors gets the not-confirmed info (FR-010) — `test/mail_audit.test.js`
- The MTA-STS record: none (no fetch), two records, a missing `id` (FR-011) — `test/mail_audit.test.js`
- The policy fetch: a 301, a 404, a body over 64 KB, a stalled `fetch` that times out, a network error, a private policy host and a `text/html` answer are each reported; the request is a GET with `redirect: "manual"` to the documented URL (FR-012) — `test/mail_audit.test.js`
- The policy: an MX host outside the `mx` patterns (error in enforce, warn in testing), a `*.` pattern matching one label only, `mode: testing`, a bad `max_age`, no `mx` line and a repeated field (FR-013) — `test/mail_audit.test.js`
- TLS-RPT: none, two records, no `rua`, an `http:` URI (FR-014) — `test/mail_audit.test.js`
- BIMI: a record with `p=none` gives info only, never warn or error (FR-015) — `test/mail_audit.test.js`
- Every finding has exactly four keys and an `https:` source; findings are sorted; the summary has its nine keys; a 5000-character TXT record and control characters never reach a message whole (FR-016) — `test/mail_audit.test.js`
- A resolver that never answers times out with ETIMEOUT within `dnsTimeoutMs` (FR-017) — `test/mail_audit.test.js`
- Each parser on an empty string, `__proto__=x`, 1 MB of text and random bytes returns a plain object without throwing (FR-018) — `test/mail_audit.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses Node built-ins and `src/discover_audit.js` only, and `package.json` does not change.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; the module is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/mail_audit.test.js` imports the new module and fails without it (checked by moving the module aside).
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes here; the coordinator wires the module to a CLI command, with its docs, in its own change.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no CLI name or brand text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module reads public DNS records and one public policy file, and handles no login or token.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because every limit the module invents is an exported constant marked hand-set in the code and listed in the spec; the 10-lookup, 2-void, 1024 and 2048-bit, 31557600 and 64 KB values are quoted from their RFCs with links.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula is learned; every rule is a fixed check.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one new module and its test, with no edit to existing code.
