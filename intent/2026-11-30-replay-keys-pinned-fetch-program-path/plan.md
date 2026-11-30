# Plan: Replay keys, DNS-pinned fetch, harness program path

## Files that change

- `src/replay/tokens.js`: `unflatten()` defines own properties and walks own properties only.
- `src/pinned_fetch.js` (new): `createPinnedFetch`, `MAX_REDIRECTS`, `ADDRESS_REFUSED`.
- `src/crawl.js`: default transport is the pinned fetch, built after the start host is judged.
- `src/mail_audit.js`: default policy fetch is the pinned fetch over the checked addresses;
  new `transport` option; the gap comment is replaced.
- `src/harness_python.js`: `installedHarnessProgram()` returns the PATH entry.
- `test/replay_tokens_safety.test.js` (new), `test/pinned_fetch.test.js` (new),
  `test/harness_program_path.test.js` (new), `test/crawl.test.js`, `test/mail_audit.test.js`.

## Order of the work

1. Write the failing replay key tests (FR-001, FR-002) — `test/replay_tokens_safety.test.js`
2. Fix unflatten with own-property definition (FR-001, FR-002) — `src/replay/tokens.js`
3. Write the failing pinned fetch tests (FR-003, FR-004, FR-005, FR-006, FR-007) — `test/pinned_fetch.test.js`
4. Add the pinned fetch module (FR-003, FR-004, FR-005, FR-006, FR-007) — `src/pinned_fetch.js`
5. Write the failing crawl pinning tests (FR-004, FR-008) — `test/crawl.test.js`
6. Use the pinned fetch in crawl (FR-008) — `src/crawl.js`
7. Write the failing MTA-STS pinning test (FR-009) — `test/mail_audit.test.js`
8. Use the pinned fetch in the MTA-STS check (FR-009) — `src/mail_audit.js`
9. Write the failing program path test (FR-010) — `test/harness_program_path.test.js`
10. Return the PATH entry (FR-010) — `src/harness_python.js`
11. Write the failing proxy tests (FR-011) — `test/pinned_fetch.test.js`
12. Refuse proxied requests and read NO_PROXY; document the AbortSignal (FR-011, FR-012) — `src/pinned_fetch.js`
13. Say why the policy was not fetched behind a proxy (FR-011) — `src/mail_audit.js`

## Tests that prove it

- A fresh process round-trips `{"__proto__": …}` and `constructor.prototype` paths and sees no pollution (FR-001, FR-002)
- A rebinding resolver (public, then 127.0.0.1) is called once and the connection goes to the first answer, by a recording transport and by real sockets (FR-003, FR-004)
- Private, mixed, non-IP and empty answers are refused before any connection (FR-003)
- Host header, SNI servername and the TLS ClientHello carry the original name (FR-005)
- A redirect to a private address is refused; manual, error and follow modes; the hop limit; cross-origin header stripping (FR-006)
- Status, headers, gzip body, HEAD and 204, abort and network errors behave like fetch (FR-007)
- A crawl with a rebinding lookup never reaches the local server; a private-start crawl connects to the address its lookup gave (FR-004, FR-008)
- The MTA-STS policy fetch connects only to the addresses the resolver gave (FR-009)
- A dispatcher that needs the name `git` runs through `installedHarnessProgram`; workspace links are still refused (FR-010)
- A proxy variable refuses with the code and a message naming variables, never values; NO_PROXY host, parent domain, `*` and port proceed pinned; no proxy is unchanged; crawl and mail-audit say why (FR-011)
- A stalled lookup or body ends when the caller's AbortSignal fires (FR-012)

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses only Node built-ins (`node:http`, `node:https`, `node:dns`, `node:net`, `node:stream`, `node:zlib`).
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because there is no native helper; the change is pure JavaScript.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each new test is run against the unchanged code first and fails there.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, env var or MCP tool changes; the changelog file is added by the batch owner outside this unit.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no user-facing brand string.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because no credential is read; cross-origin redirects drop credential headers.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the one new limit, `MAX_REDIRECTS` = 20, is taken from the Fetch Standard with its URL and date, and the dropped header list and the NODE_USE_ENV_PROXY off-values are labelled hand-set.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is involved.
- C10 (SHOULD keep each change small enough to review alone.): pass because the three findings are independent, small and each has its own tests; the new module is about 250 lines.
