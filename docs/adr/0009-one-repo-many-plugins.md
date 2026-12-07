# ADR 0009: One repository, one npm package; pieces ship as plugin entries, not sub-packages

- Status: accepted
- Date: 2026-11-29
- Amended by: [ADR 0012](0012-child-packages-generated-from-one-tree.md) (its last two consequences; the decision itself stands)

## Context

Some users want a piece of forgekit (for example the guards) without the whole CLI. The
obvious answer is a monorepo of separately versioned npm packages. This repo is built the
other way:

- `install.sh` never runs `npm install`, so a package that depends on a sibling package
  would not resolve on the installer channel.
- CI asserts that `dependencies` is empty (ADR 0005 kept that check when it replaced ADR
  0001's blanket rule). A package that depends on another forgekit package would break it.
- Each published npm package needs its own trusted publisher (`.github/workflows/release.yml`
  publishes through OIDC trusted publishing), so every split adds a publisher to configure.
- The three install channels (plugin, installer, npm) point at one tree by design
  (`ARCHITECTURE.md`, "Repo layout — one tree, three front doors").

Today `global/` and `src/` import each other by relative path (frozen in
`test/ratchets/guards-into-src.json` and `test/ratchets/src-into-global.json`).

## Decision

forgekit stays one repository and one npm package. An independently installable piece is
delivered as a plugin entry in the existing marketplace (`.claude-plugin/marketplace.json`)
whose `source` is `"."` or a folder under `global/`. There are no npm workspaces and no
sub-packages.

## Consequences

- Guards and core must stop importing each other by relative path. `test/boundary.test.js`
  tracks this with two frozen lists that can only shrink, and checks that `package.json`
  has no `workspaces` key and that the repository tracks exactly one `package.json`.
- A piece is split out only when someone needs it without the CLI.
- Users who want one piece install its plugin entry; they do not get a separately
  versioned npm package.
- This supersedes the "monorepo package split — deferred" note in
  `docs/audit/REMEDIATION.md`.
