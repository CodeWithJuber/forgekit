# Tasks: Replay keys, DNS-pinned fetch, harness program path

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 [P] Write the failing replay key tests (FR-001, FR-002) — `test/replay_tokens_safety.test.js`
- [x] T002 [P] Fix unflatten with own-property definition (FR-001, FR-002) — `src/replay/tokens.js`
- [x] T003 [P] Write the failing pinned fetch tests (FR-003, FR-004, FR-005, FR-006, FR-007) — `test/pinned_fetch.test.js`
- [x] T004 [P] Add the pinned fetch module (FR-003, FR-004, FR-005, FR-006, FR-007) — `src/pinned_fetch.js`
- [x] T005 [P] Write the failing crawl pinning tests (FR-004, FR-008) — `test/crawl.test.js`
- [x] T006 [P] Use the pinned fetch in crawl (FR-008) — `src/crawl.js`
- [x] T007 [P] Write the failing MTA-STS pinning test (FR-009) — `test/mail_audit.test.js`
- [x] T008 [P] Use the pinned fetch in the MTA-STS check (FR-009) — `src/mail_audit.js`
- [x] T009 [P] Write the failing program path test (FR-010) — `test/harness_program_path.test.js`
- [x] T010 [P] Return the PATH entry (FR-010) — `src/harness_python.js`
- [x] T011 Test: A fresh process round-trips `{"__proto__": …}` and `constructor.prototype` paths and sees no pollution (FR-001, FR-002)
- [x] T012 Test: A rebinding resolver (public, then 127.0.0.1) is called once and the connection goes to the first answer, by a recording transport and by real sockets (FR-003, FR-004)
- [x] T013 Test: Private, mixed, non-IP and empty answers are refused before any connection (FR-003)
- [x] T014 Test: Host header, SNI servername and the TLS ClientHello carry the original name (FR-005)
- [x] T015 Test: A redirect to a private address is refused; manual, error and follow modes; the hop limit; cross-origin header stripping (FR-006)
- [x] T016 Test: Status, headers, gzip body, HEAD and 204, abort and network errors behave like fetch (FR-007)
- [x] T017 Test: A crawl with a rebinding lookup never reaches the local server; a private-start crawl connects to the address its lookup gave (FR-004, FR-008)
- [x] T018 Test: The MTA-STS policy fetch connects only to the addresses the resolver gave (FR-009)
- [x] T019 Test: A dispatcher that needs the name `git` runs through `installedHarnessProgram`; workspace links are still refused (FR-010)
- [x] T020 Write the failing proxy tests (FR-011) — `test/pinned_fetch.test.js`
- [x] T021 Refuse proxied requests and read NO_PROXY; document the AbortSignal (FR-011, FR-012) — `src/pinned_fetch.js`
- [x] T022 Say why the policy was not fetched behind a proxy (FR-011) — `src/mail_audit.js`
- [x] T023 Test: A proxy variable refuses with the code and a message naming variables, never values; NO_PROXY host, parent domain, `*` and port proceed pinned; no proxy is unchanged; crawl and mail-audit say why (FR-011)
- [x] T024 Test: A stalled lookup or body ends when the caller's AbortSignal fires (FR-012)
