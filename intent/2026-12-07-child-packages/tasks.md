# Tasks: Child packages

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the intent, spec, plan and tasks, ADR 0012, the amended-by line in ADR 0009 and the mention in REMEDIATION (FR-007) — `intent/2026-12-07-child-packages/*`, `docs/adr/0012-child-packages-generated-from-one-tree.md`, `docs/adr/0009-one-repo-many-plugins.md`, `docs/audit/REMEDIATION.md`
- [x] T002 Write the generator, the templates and the `agent-drivers` child, with the isolation check (FR-001, FR-002, FR-003, FR-004) — `scripts/children.mjs`, `children/**`, `test/children.test.js`
- [x] T003 [P] Add the `certify` library child and move its two forgekit-only assertions out of the copied tests (FR-004) — `children/certify/*`, `test/layering.test.js`, `test/certify_reach_imports.test.js`
- [x] T004 [P] Extract the private-address check and the `mail-audit` registry entry so the child stops pulling in unrelated code (FR-004) — `src/private_address.js`, `src/commands_mail_audit.js`, `src/discover_audit.js`, `src/commands.js`
- [x] T005 Add `commandLine(name)`, the shared test helper and the `mail-audit` child (FR-004) — `src/brand.js`, `src/cli/args.js`, `src/help.js`, `src/cli/help_render.js`, `src/command_help.js`, `src/cli/mail_audit.js`, `test/_cli.js`, `children/mail-audit/*`
- [x] T006 Add the moved-commands table, off by default, with the notice and the pointer (FR-005) — `src/commands_moved.js`, `src/cli.js`, `src/help.js`, `src/docs_check.js`
- [x] T007 Add the CI step, the catalogue and the runbook, the changelog, and render the generated blocks (FR-006, FR-007) — `.github/workflows/reusable-quality-gate.yml`, `docs/PACKAGES.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `changelog.d/child-packages.md`
- [x] T008 Test: A manifest builds a complete tree with a generated `package.json`, and `build` refuses an output directory inside the repository (FR-001) — `test/children.test.js`
- [x] T009 Test: Every relative import resolves inside the child, a bare import of a non-built-in fails, and the generated `package.json` has no dependencies (FR-002) — `test/children.test.js`
- [x] T010 Test: A new forgekit-naming hit in a copied file fails, and a stale allow-list entry fails (FR-003) — `test/children.test.js`
- [x] T011 Test: Each pilot passes its own tests from the built directory outside the repository and installs from its tarball (FR-004) — `node scripts/children.mjs check --isolated`
- [x] T012 Test: A null `published` prints no notice (through the real CLI); a set one yields one line and a removed command yields the pointer (both with an injected table, since the real table has nothing published) (FR-005) — `test/commands_moved.test.js`
- [x] T013 Test: The quality gate workflow contains the isolated children check (FR-006) — `test/children.test.js`
- [x] T014 Test: ADR 0012 has `- Status: accepted`, ADR 0009 still has `- Status: accepted` and an amended-by line, `docs/PACKAGES.md` exists, and `docs/audit/REMEDIATION.md` still links ADR 0009 (FR-007) — `test/children.test.js`, `test/boundary.test.js`
