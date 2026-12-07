### Added

- **Standalone npm packages can now be generated from forgekit's own tree** (ADR 0012). Three
  pilots build and pass their own tests outside the repository in CI: `@codewithjuber/agent-drivers`,
  `@codewithjuber/certify` (library) and `@codewithjuber/mail-audit` (library and command line).
  None of them is published to npm yet. `docs/PACKAGES.md` has the catalogue and the release
  runbook.
- **A table of commands that moved to a package of their own** (`src/commands_moved.js`). It
  prints nothing until a package is published. The release named in `removeIn` hands the child
  over: forgekit deletes the command and `children/<name>/`, sets `removed`, and the child's own
  repository becomes its source. A test enforces that a `MOVED` entry and a `moved` manifest go
  together.
- `node scripts/children.mjs check --isolated` runs each child's own tests; the offline check in
  `npm test` does not.

### Changed

- No forgekit command changes for users. Internally, the private-address check moved to
  `src/private_address.js` and the `mail-audit` registry entry to `src/commands_mail_audit.js`.

### Fixed

- The `mail-audit` proxy test no longer fails on a machine that already has proxy variables set.
