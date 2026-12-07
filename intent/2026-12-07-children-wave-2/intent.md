---
title: children wave 2
source: idea
status: draft
date: 2026-12-07
---

# children wave 2

## Problem
Only three pieces of forgekit ship as standalone packages (`agent-drivers`, `certify`, `mail-audit`). The repository owner decided on 2026-12-07 (ADR 0012, amendment) to ship more tools as packages, to make each tool package a Claude Code plugin too, and to republish forgekit's other skills, agents and hooks as theme plugins. The generator `scripts/children.mjs` could do none of this: one command per package, no plugin output, no marketplace.

## Proposed outcome
- The generator builds a renamed single command, several commands in one package, test-only bundles, package children that are also plugins, plugin-only children, and a marketplace repository.
- `humanize`, `agent-security`, `code-atlas`, `appstore-check`, `decide` and `vector-search` exist as children; `forge-core`, the theme plugins and `forge-guards` exist as plugin children.
- forgekit's output does not change except for the new `forge atlas impact` subcommand. Measured by the existing tests and `node scripts/children.mjs check --isolated`.
- `docs/PACKAGES.md` and ADR 0012 say what is built, what is published (nothing yet) and how a user installs a plugin.

## Affected users and systems
Maintainers and contributors of forgekit (`scripts/children.mjs`, `children/`, `src/commands_*.js`, `src/cli/*.js`); later, people who install a child from npm or a plugin from the `forge-plugins` marketplace.

## Constraints
Zero runtime dependencies; one tracked `package.json`; forgekit never depends on a child. Publishing to npm stays at most three packages per wave. claude.ai and Cowork refuse a plugin with a top-level `bin/` (Claude Code docs, read 2026-12-07). No repository is public yet, so no plugin or package can be installed by outsiders.

## Open questions
none
