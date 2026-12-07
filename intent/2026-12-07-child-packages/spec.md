# Spec: Child packages

## Requirements

- **FR-001**: Each child has a tracked manifest `children/<name>/manifest.json`. `scripts/children.mjs build` writes a complete package tree for it with a generated `package.json`, and refuses an output directory inside the repository.
- **FR-002**: Every relative import of a child's files resolves inside the child, bare imports are Node built-ins only, and the generated `package.json` has no dependencies.
- **FR-003**: forgekit naming left in copied files (`forge`, `FORGE_`, `.forge`, `forgekit`) is allow-listed per file with an exact count and a reason. A new hit fails the check and so does a stale entry.
- **FR-004**: The three pilots (`agent-drivers`, `certify`, `mail-audit`) each pass their own tests from the built directory outside the repository, and each installs from its own tarball.
- **FR-005**: `src/commands_moved.js` holds the table of moved commands. While a child's `published` field is null, nothing is printed. Once it is set, one line is printed on stderr before the handler runs, and stdout and the exit status are unchanged. After the code is removed, the unknown-command path prints the pointer. The `removeIn` release is the hand-over: the same change deletes the command's files and `children/<name>/` and sets `removed`, and the child's own repository becomes its source of truth.
- **FR-006**: The quality gate runs `node scripts/children.mjs check --isolated`.
- **FR-007**: ADR 0012 is accepted, ADR 0009 stays accepted with an amended-by line, and `docs/PACKAGES.md` holds the catalogue and the runbook.

## Design

**Mirror children.** `children/<name>/manifest.json` names the files, the tests, the npm metadata
and the version series (for example `0.1`). `scripts/children.mjs` (Node built-ins only) has the
commands `list`, `closure <file>`, `build <name>|--all --out <dir> [--version x.y.z]`,
`check [--isolated]` and `notes <name> --since <commit>`. `build` copies the listed files byte for
byte and generates `package.json`, `brand.json`, a LICENSE and the CI and release workflows; for a
child with a command line it also generates `bin.js` and a one-entry `src/commands.js`. `children/` is not
shipped in forgekit's npm package: the `files` allow-list in `package.json` does not name it.

**Shared files.** Files that several children need are copied through a named bundle in
`children/bundles.json`: `brand` (`src/brand.js`) and `cli-kit` (`src/fmt.js`, `src/math.js`,
`src/cli/args.js`, `src/command_help.js`, `src/cli/help_render.js`). A file listed in two
manifests outside a bundle fails the check.

**Moved children.** `mail-audit` is built the same way. `src/commands_moved.js` lists each moved
command with its pointer and its `published` field. `src/cli.js` prints the one-line notice on
stderr before the handler when `published` is set, and prints the pointer in the unknown-command
branch once the code is gone. `src/help.js` and `src/docs_check.js` accept the moved names.

**Versions.** A release takes the next patch number in the series and records the forgekit commit
and a hash of the tree in the child's `package.json`. An unchanged hash means no release. CI
commits nothing back. In this change the maintainer passes the version with `--version`; choosing
the next patch number and comparing hashes belong to the release job that follows.

**Source changes for the pilots.** `src/private_address.js` is extracted from `discover_audit.js`
and re-exported there. `src/commands_mail_audit.js` is split out of `commands.js`. `src/brand.js`
gains `commandLine(name)`, used by `src/cli/args.js`, `src/cli/help_render.js`,
`src/cli/mail_audit.js` and `src/commands_mail_audit.js`, so a child CLI prints `mail-audit …` and
forgekit still prints `forge mail-audit …`. The entry normaliser moves to `src/command_help.js`
and the help text to `src/cli/help_render.js`, so a one-command package uses the same code as the
full CLI; `clamp01` moves to `src/math.js` so the formatter no longer needs `src/util.js`.
`test/_cli.js` is a shared test helper. The two forgekit-only assertions in the `certify` tests move out of the
copied files.

**CI.** After `npm pack --dry-run` in `.github/workflows/reusable-quality-gate.yml`, the gate runs
`node scripts/children.mjs check --isolated`. It builds each child in a temporary directory, runs
the child's own tests there, compares `npm pack --dry-run --json` with the expected file list, and
installs the tarball in a scratch project to import it or run `--help`.

**Docs.** `docs/PACKAGES.md` holds the catalogue (waves 1 to 3 and what is not published) and the
runbook. `ARCHITECTURE.md` and `CONTRIBUTING.md` get a short paragraph each, and
`changelog.d/child-packages.md` records the change.

## Areas of concern

- **Contributor cost.** An import added to a mirrored file can fail the children check. Mitigation:
  the error names the child, the file, the import and the two ways to fix it, and
  `CONTRIBUTING.md` says so.
- **Notice ahead of publication.** forgekit must not say a package exists before it does.
  Mitigation: `published` is null by default, and a test checks that nothing is printed then.
- **Brand leaks.** Copied files may carry forgekit naming. Mitigation: FR-003 counts every hit per
  file and fails on a new or stale entry.
- **More packages than one person can release.** Mitigation: at most three per wave, one trusted
  publisher per package, and the retirement rule (no outside use after two forgekit minor releases
  stops publishing).
- **The one-`package.json` rule.** A built tree could land inside the repository. Mitigation:
  `build` refuses an output directory inside the repository (FR-001).
- **The `certify` CLI is deferred.** `src/cli/certify.js` pulls in 27 files. The child is a library
  only for now, and the CLI follows once `mail-audit` has proved the shared CLI kit.
- **Publishing is not tested here.** The repositories do not exist yet. Mitigation: the job that
  pushes and publishes is a later change; this change tests build, isolation and tarball install.

## Clarifications

- 2026-12-07: no questions were asked.
- 2026-12-07: Q mirror or move, and under which names → A the owner decided: mirror for pieces forgekit keeps using, move for side tools; `@codewithjuber/<name>` on npm and `CodeWithJuber/<name>` on GitHub.
- 2026-12-07: Q does this supersede ADR 0009 → A no. ADR 0012 amends its last two consequences. Inside forgekit ADR 0009's rules still hold: one tracked `package.json`, no workspaces, empty `dependencies`.
- 2026-12-07: Q why is the `certify` CLI not in the pilot → A `src/cli/certify.js` pulls in 27 files (ledger, scope, the command registry). It is deferred to wave 2.
