# Tasks: Chrome DevTools MCP integration

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the tests and see them fail on the current code (FR-001, FR-002, FR-003, FR-004, FR-005) — `test/integrations_devtools.test.js`
- [x] T002 Add the pinned entry with the privacy and isolation flags (FR-001, FR-002, FR-003, FR-004, FR-005) — `src/integrations.js`
- [x] T003 Test: The entry exists with an exact version and no `latest` or range (FR-001) — `test/integrations_devtools.test.js`
- [x] T004 Test: Both privacy flags and `--isolated` are in the arguments (FR-001) — `test/integrations_devtools.test.js`
- [x] T005 Test: `pkg` equals the package argument (FR-002) — `test/integrations_devtools.test.js`
- [x] T006 Test: The network line names the browser, the package download and the switched-off telemetry (FR-003) — `test/integrations_devtools.test.js`
- [x] T007 Test: `why` names the four capabilities (FR-004) — `test/integrations_devtools.test.js`
- [x] T008 Test: `listIntegrations()` includes it and still lists the old two (FR-005) — `test/integrations_devtools.test.js`
