# Spec: Email deliverability audit

## Requirements

- **FR-001**: Input. `mailAudit` throws before any DNS query or fetch when `domain` is not a host name: empty, over 253 characters, carrying a scheme, path, port or `@`, an IPv4 or IPv6 address, a single label, a label over 63 characters, or a label with a character other than a letter, digit or hyphen (or starting or ending with a hyphen). A Unicode name is converted to its ASCII form, a trailing dot is dropped and the name is lower-cased. It also throws when a selector is not one or more DNS labels, or when more than 10 selectors are given (hand-set `MAX_SELECTORS`).
- **FR-002**: MX. A name that does not exist (`ENOTFOUND` on the MX query) gives 1 error finding and the audit stops with no other query (RFC 5321 §5.1: a non-existent domain MUST be reported as an error). No MX record (`ENODATA`) gives 1 warn (RFC 5321 §5.1: senders then use an implicit MX). A single MX of preference 0 whose exchange is empty or `.` gives 1 info that the domain accepts no mail (RFC 7505 §3); a null MX next to other MX records gives 1 error (RFC 7505 §3: MUST NOT). An empty exchange at a preference other than 0 is not a null MX and gives 1 warn (integration review, 2026-11-30). `summary.mx.hosts` lists the exchanges, lower-cased, without a trailing dot, at most 50 (hand-set `MAX_MX_HOSTS`).
- **FR-003**: SPF record. Of the domain's TXT records, those that begin with `v=spf1` followed by a space or the end are SPF records (RFC 7208 §4.5). None gives 1 error; more than one gives 1 error (§3.2, §4.5: `permerror`).
- **FR-004**: SPF lookups. The terms `include`, `a`, `mx`, `ptr`, `exists` and `redirect` are counted through every `include` and `redirect` (RFC 7208 §4.6.4), as a worst case in which every term is evaluated; terms after `all` are not counted, and `redirect` is not counted when the record has `all` (§5.1). A count over 10 gives 1 error. `summary.spf.lookups` holds the count.
- **FR-005**: SPF void lookups and targets. A query that answers `ENOTFOUND` or `ENODATA` (or an empty list) is void: the TXT query of an `include` or `redirect` target, the MX query of `mx`, both the A and AAAA queries of `a`, and the A query of `exists`. More than 2 void lookups gives 1 error (§4.6.4). An `include` or `redirect` target with no SPF record gives 1 error (§5.2, §6.1: `permerror`); one that answers another DNS error gives 1 warn (§4.4: `temperror`). An `mx` target with more than 10 MX records gives 1 error (§4.6.4). An `include` target whose record ends in `+all` (or a bare `all`) gives 1 error, because a `pass` there is a match for the including domain (§5.2).
- **FR-006**: SPF bounds. Recursion stops at depth 10 (hand-set `MAX_SPF_DEPTH`) and after 50 DNS queries (hand-set `MAX_SPF_QUERIES`); hitting either gives 1 warn that the count is a lower bound. An `include` or `redirect` to a domain already on the current chain gives 1 error naming the loop and is not followed. A target holding a macro (`%`) is counted and not followed, with 1 info.
- **FR-007**: SPF terms. `+all` or a bare `all` gives 1 error; `?all` gives 1 warn; a record with neither `all` nor `redirect` gives 1 warn (§4.7: the result is `neutral`); `all` with `redirect` gives 1 warn (§5.1: `redirect` is ignored); terms after `all` give 1 warn (§5.1); `ptr` gives 1 warn (§5.5: SHOULD NOT be published); a term that is neither a mechanism nor a modifier gives 1 error (§4.6: a syntax error is `permerror`); `redirect` or `exp` more than once gives 1 error (§6). These checks run on the domain's own record, and on the `redirect` target's record when the domain's record has no `all`.
- **FR-008**: DKIM. With no selector, 1 info says DKIM was not checked and why. For each selector, the TXT record at `<selector>._domainkey.<domain>`: none gives 1 error; a `v=` that is not `DKIM1` or not the first tag gives 1 error; no `p=` gives 1 error; an empty `p=` gives 1 error (revoked, RFC 6376 §3.6.1). For `k=rsa` (the default) the key size is read from the base64 key as a SubjectPublicKeyInfo or an RSAPublicKey: unreadable gives 1 error, under 1024 bits 1 error (RFC 8301 §3.2: MUST), 1024 to 2047 bits 1 warn (RFC 8301 §3.2: SHOULD use 2048; Google recommends 2048). For `k=ed25519` a key that is not 32 bytes gives 1 error (RFC 8463 §4.2). Another key type gives 1 warn; `t=y` gives 1 warn; more than one key record at the name gives 1 warn.
- **FR-009**: DMARC. Records at `_dmarc.<domain>` whose first tag is `v=DMARC1`. None gives 1 error (1 warn when the domain has 3 or more labels, because a receiver may use a parent's record, which this audit does not walk); more than one gives 1 error (RFC 9989 §4.10; RFC 7489 §6.6.3). A missing or invalid `p` gives 1 warn when `rua` holds at least one syntactically valid reporting URI, a `mailto:` with an address or an `https:` URI (the receiver acts as `p=none`), and 1 error when it does not (RFC 9989 §4.10.1, RFC 7489 §6.6.3). A tag the parser reports, such as a repeated tag, gives 1 warn. Tag names are matched without case (RFC 9989 ABNF), the `DMARC1` value with case. `p=none` gives 1 warn (monitoring only). An invalid `sp` or `np` gives 1 warn. No `rua` gives 1 warn. A `pct` other than 100 gives 1 warn (`pct` is historic in RFC 9989 Appendix A.6; RFC 7489 §6.3 applies the policy to that share). `t=y` gives 1 warn (RFC 9989 §4.7). An `adkim` or `aspf` other than `r` or `s` gives 1 warn; the summary holds both modes, default `r`.
- **FR-010**: Google and Yahoo. No valid SPF record and no valid DKIM key (of the selectors checked) gives 1 error naming the requirement both pages set for every sender. For bulk senders (Google: 5,000 or more messages a day), a missing SPF record, a missing DKIM key, or a missing or unusable DMARC record each give 1 warn naming the requirement; with no selector, 1 info says DKIM could not be confirmed. 1 info lists what DNS cannot show (From alignment per message, reverse DNS of the sending IPs, TLS, spam rate, one-click unsubscribe). A message says "requires" only for a requirement and "recommends" for a recommendation, as each page labels it.
- **FR-011**: MTA-STS record. No `_mta-sts.<domain>` record that begins with `v=STSv1` gives 1 info (optional) and no fetch. A number of records beginning with `v=STSv1;` other than 1 gives 1 error (RFC 8461 §3.1: senders assume no policy). An `id` that is missing or not 1 to 32 letters and digits gives 1 error.
- **FR-012**: MTA-STS fetch. When a record begins with `v=STSv1`, the policy host `mta-sts.<domain>` is resolved first: a resolver without both A and AAAA lookups gives 1 warn and no fetch (fail closed), no address gives 1 error and no fetch, a private address gives 1 warn and no fetch. Then 1 GET to `https://mta-sts.<domain>/.well-known/mta-sts.txt` with `redirect: "manual"`: a 3xx answer gives 1 error (RFC 8461 §3.3: MUST NOT follow); a status other than 200 gives 1 error; a body over 65536 bytes (RFC 8461 §3.3 suggests 64 KB) gives 1 error and reading stops; no answer within `timeoutMs` (default 10000 ms, hand-set; a ref'd timer cleared in `finally`) gives 1 error naming the timeout; a network failure gives 1 error naming the error's name or code only. A media type other than `text/plain` gives 1 warn (§3.2: SHOULD).
- **FR-013**: MTA-STS policy. `version` other than `STSv1`, `mode` other than `enforce`, `testing` or `none`, or `max_age` that is not 1 to 10 digits up to 31557600 each give 1 error (§3.2). `mode` `testing` or `none` gives 1 warn (§5). No `mx` line when the mode is not `none` gives 1 error. Each MX host that matches no `mx` pattern (an exact name, or `*.` matching exactly one left-most label, §4.1) gives 1 error in `enforce` mode and 1 warn in `testing` mode. A repeated field other than `mx` gives 1 warn (§3.2: the first is used).
- **FR-014**: TLS-RPT. No `_smtp._tls.<domain>` record beginning with `v=TLSRPTv1` gives 1 info (optional). A number of records beginning with `v=TLSRPTv1;` other than 1 gives 1 error (RFC 8460 §3). No `rua` gives 1 error; a `rua` URI that is not `mailto:` or `https:` gives 1 error.
- **FR-015**: BIMI. A `default._bimi.<domain>` record beginning with `v=BIMI1` gives 1 info; when the DMARC policy is not `quarantine` or `reject`, or `pct` is under 100, 1 more info says the BIMI Group does not accept it. No record gives 1 info (optional). BIMI never gives a warn or an error.
- **FR-016**: Output. `mailAudit` returns `{ domain, findings, summary }`. Each finding has exactly the keys `level` (`error`, `warn` or `info`), `check` (`mx`, `spf`, `dkim`, `dmarc`, `senders`, `mta-sts`, `tls-rpt` or `bimi`), `message` and `source` (an `https:` URL). Findings are sorted error, warn, info, and by check within a level. `summary` has exactly the keys `checkedAt`, `mx`, `spf`, `dkim`, `dmarc`, `mtaSts`, `tlsRpt`, `bimi` and `counts`. DNS text in a message is cut to 100 characters (hand-set `MAX_ECHO_CHARS`) with control and invisible characters replaced; a TXT record over 4096 characters (hand-set `MAX_RECORD_CHARS`) is not parsed. No message carries a resolver's or fetch's error text, only its name or upper-case code.
- **FR-017**: DNS time. Every resolver call is raced against `dnsTimeoutMs` (default 5000 ms, hand-set) with a ref'd timer cleared in `finally`; a call that does not settle in time counts as a DNS error with code `ETIMEOUT`.
- **FR-018**: Parsers. `parseSpf`, `parseDmarc`, `parseDkimKey`, `parseMtaSts`, `parseMtaStsPolicy` and `parseTlsRpt` take a string, never throw for any string (including `__proto__=x`, an empty string and 1 MB of text), return plain objects whose prototype is `Object.prototype`, and report input over their cap as an error without parsing it.

## Design

**File.** `src/mail_audit.js`, feature layer. It imports `node:crypto` (`createPublicKey`),
`node:net` (`isIP`), `node:url` (`domainToASCII`) and `isPrivateAddress` from
`src/discover_audit.js`; the default resolver is `node:dns/promises`, loaded with `await
import()` only when no resolver is passed.

**Flow.** Validate the input (FR-001). Query MX first: a name that does not exist ends the
audit (FR-002). Then run SPF, DKIM, DMARC, MTA-STS and TLS-RPT side by side; then BIMI (it reads
the DMARC result) and the Google and Yahoo summary (it reads SPF, DKIM and DMARC). Each DNS call
goes through one helper that races it against a timer and turns its outcome into
`{ ok: true, data }` or `{ ok: false, code }`, where `code` is the error's upper-case code only.

**SPF walk.** A depth-first walk with a context object: the lookup count, the void count, the
number of DNS queries made, the chain of domains from the root to the current record, and a
`truncated` flag. A target already on the chain is a loop. The query budget is checked before
every query. The tag and term parsers are linear scans over input capped at `MAX_RECORD_CHARS`;
no input is ever compiled into a RegExp.

**Tag lists** (DMARC, DKIM, MTA-STS, TLS-RPT) are read into a `Map`, so a tag named
`__proto__` is a plain entry, and the parsers return explicit fields, never the raw map.

**Policy fetch.** An `AbortController` and a plain `setTimeout` (ref'd, so a stalled request
cannot let the process exit before the timer fires; see the comment in `src/discover_crux.js`),
cleared in `finally`. The fetch and each body read are raced against the timer, so a `fetch`
that ignores the signal still settles. The body is read in chunks and dropped past
`MAX_POLICY_BYTES`.

**Sources, read on 2026-11-30.**

| Check | Source | What it says |
| --- | --- | --- |
| No MX, no domain | https://www.rfc-editor.org/rfc/rfc5321.html §5.1 | "If an empty list of MXs is returned, the address is treated as if it was associated with an implicit MX RR, with a preference of 0, pointing to that host"; "If a non-existent domain error is returned, this situation MUST be reported as an error" |
| Null MX | https://www.rfc-editor.org/rfc/rfc7505.html §3 | preference 0 and exchange "." means the domain does not accept email; "A domain that advertises a null MX MUST NOT advertise any other MX RR" |
| SPF records | https://www.rfc-editor.org/rfc/rfc7208.html §3.2, §4.5 | records begin with exactly `v=spf1`, ended by SP or the end; no record is `none`, more than one is `permerror` |
| SPF limits | RFC 7208 §4.6.4 | `include`, `a`, `mx`, `ptr`, `exists`, `redirect` count, at most 10 (MUST, else `permerror`); void lookups (RCODE 0 with no answer, or RCODE 3) SHOULD be limited to 2, exceeding gives `permerror`; each `mx` MUST NOT query more than 10 address records |
| SPF terms | RFC 7208 §4.4, §4.6, §4.7, §5.1, §5.2, §5.5, §5.7, §6, §6.1 | DNS errors other than RCODE 0 or 3 give `temperror`; a syntax error gives `permerror`; no match and no redirect is `neutral`; terms after `all` and a `redirect` next to `all` are ignored; include of a `none` result is `permerror`; `ptr` SHOULD NOT be published; `exists` is "a DNS A RR lookup (even when the connection type is IPv6)"; `redirect` and `exp` at most once; redirect to no record is `permerror`; unrecognised modifiers MUST be ignored |
| DKIM record | https://www.rfc-editor.org/rfc/rfc6376.html §3.6.1, §3.6.2.1 | `v=DKIM1` first if present, `k` default `rsa`, `p` required and empty means revoked, `t=y` testing; keys live under `_domainkey` |
| RSA key size | https://www.rfc-editor.org/rfc/rfc8301.html §3.2 | signers MUST use at least 1024 bits and SHOULD use at least 2048 |
| Ed25519 key | https://www.rfc-editor.org/rfc/rfc8463.html §4.2 | `k=ed25519`; the key is 256 bits, 44 base64 characters |
| DMARC status | https://www.rfc-editor.org/info/rfc7489 and https://www.rfc-editor.org/info/rfc9989 | RFC 9989 (Proposed Standard, May 2026) obsoletes RFC 7489 |
| DMARC tags | https://www.rfc-editor.org/rfc/rfc9989.html §4.7, §4.10, §4.10.1, Appendix A.6 | `v` first; `p` none, quarantine or reject (absent: treated as `p=none`); `sp`, `np`, `adkim`/`aspf` (default `r`), `rua` (without it no aggregate reports), `t` (default `n`; `y` asks for one level lower); `pct` removed; multiple records are discarded; no valid `p` with a valid `rua` acts as `p=none`, else no DMARC processing |
| DMARC (old) | https://www.rfc-editor.org/rfc/rfc7489.html §6.3, §6.6.3 | `p` REQUIRED for policy records, `pct` 0 to 100 default 100; multiple records end policy discovery |
| Google | https://support.google.com/a/answer/81126 | all senders: "Set up SPF or DKIM email authentication for your sending domains"; 5,000 or more a day: SPF and DKIM, DMARC ("Your DMARC enforcement policy can be set to none"), From aligned with SPF or DKIM, one-click unsubscribe; recommends DMARC reports and "a 2048-bit key" for DKIM; both lists hold "Use a TLS connection for transmitting email." |
| Yahoo | https://senders.yahooinc.com/best-practices/ | all senders: "Implement SPF or DKIM at a minimum"; bulk senders: "Implement both SPF & DKIM", "Publish a valid DMARC policy with at least p=none", From aligned with SPF or DKIM; a `rua` tag "is strongly recommended"; additional recommendation: DKIM "with a minimum 1024-bit key length" |
| MTA-STS | https://www.rfc-editor.org/rfc/rfc8461.html §3.1, §3.2, §3.3, §4.1, §5 | `v=STSv1` and `id` of 1 to 32 letters and digits; not exactly one record means no policy; policy at `https://mta-sts.<domain>/.well-known/mta-sts.txt` with `version`, `mode`, `max_age` (at most 31557600), `mx` (required unless mode `none`); only HTTP 200, 3xx MUST NOT be followed, suggested 1 minute and 64 KB; `*.example.com` matches one left-most label; testing and none do not block delivery |
| TLS-RPT | https://www.rfc-editor.org/rfc/rfc8460.html §3 | `_smtp._tls` record `v=TLSRPTv1` with a required `rua` of `mailto:` or `https:` URIs; not exactly one record means no TLS-RPT |
| BIMI | https://bimigroup.org/implementation-guide/ | record at `default._bimi.<domain>`, `v=BIMI1; l=…; a=…`; DMARC at quarantine or reject; "None" policies or `pct` under 100 are not accepted |

**Summary.** `{ checkedAt, mx: { hosts, nullMx }, spf: { record, lookups, voidLookups,
complete }, dkim: [{ selector, status, keyType, bits }], dmarc: { record, p, rua, pct, testing,
adkim, aspf }, mtaSts: { record, mode, policy }, tlsRpt: { record }, bimi: { record }, counts: {
error, warn, info } }`. `checkedAt` is `now()` as an ISO string.

## Areas of concern

- **Static count, not an evaluation.** SPF evaluation stops at the first match, so a real
  receiver may make fewer lookups than the worst case counted here. The worst case is what can
  fail, so it is what is reported.
- **Void lookups for `a`.** A receiver checking an IPv4 client asks only for A records. The audit
  counts `a` as void only when both A and AAAA are empty, so it can under-count for a name that
  has only AAAA records.
- **DMARC fallback.** RFC 9989 replaces the public-suffix lookup with a tree walk. The audit reads
  only `_dmarc.<domain>`; for a subdomain it says that a parent's record may apply.
- **Two DMARC RFCs.** Receivers built on RFC 7489 still read `pct`; RFC 9989 receivers ignore it
  as an unknown tag. The finding names both.
- **Alignment.** Google and Yahoo require the From domain to align with SPF or DKIM. That is a
  property of each message, not of DNS, so the audit reports only the alignment modes the DMARC
  record asks for.
- **Selectors.** DKIM selectors are chosen by the signer and appear only in signatures, so the
  audit does not guess them; with no selector it says DKIM was not checked.
- **Policy fetch target.** The policy host comes from the audited domain. It is resolved first
  and a private address is refused, but the fetch resolves the name again, so this does not stop
  a DNS rebinding attack; the request is a fixed GET with no credentials.
- **Unread source.** The BIMI Internet-Draft at datatracker.ietf.org and ietf.org answered 403;
  the BIMI rules come from the BIMI Group's implementation guide only, and BIMI findings are info.
- **Hand-set limits.** `MAX_SELECTORS` 10, `MAX_MX_HOSTS` 50, `MAX_SPF_DEPTH` 10,
  `MAX_SPF_QUERIES` 50, `MAX_ECHO_CHARS` 100, `MAX_RECORD_CHARS` 4096, `MAX_TXT_RECORDS` 20,
  `DNS_TIMEOUT_MS` 5000, `FETCH_TIMEOUT_MS` 10000. `MAX_POLICY_BYTES` 65536 is RFC 8461's
  suggested size.

## Clarifications

- 2026-11-30: Q which DMARC RFC → A RFC 9989; the RFC Editor lists RFC 7489 as obsoleted by RFC
  9989, 9990 and 9991. RFC 7489 is cited where old receivers still differ (`pct`).
- 2026-11-30: Q is a bulk-sender gap an error → A a warn: the audit cannot tell whether the domain
  sends 5,000 messages a day. Only the all-senders rule (SPF or DKIM) is an error.
- 2026-11-30: Q does the fetch follow a redirect → A no; RFC 8461 §3.3 says 3xx MUST NOT be
  followed, so the audit uses `redirect: "manual"` and reports a 3xx as an error.
- 2026-11-30: Q DKIM key format → A RFC 6376 §3.6.1 says RSAPublicKey, while keys in the wild are
  SubjectPublicKeyInfo; both are read.
