# Spec: children wave 2

## Requirements

- **FR-001**: A package child may name its executable (`cli.bin`) and may hold several commands (`cli: {bin, commands: [...]}`), each typed `<bin> <command>`.
- **FR-002**: A manifest may list bundles under `devUse`; they are copied for the child's tests and are not published.
- **FR-003**: A manifest with a `plugin` key also builds a Claude Code plugin: `.claude-plugin/plugin.json` and the child's own `skills/`, `agents/` and `hooks/`. A skill runs the command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js"`. `plugin.bin` is off by default.
- **FR-004**: A manifest of kind `plugin` builds a plugin with no npm package; `requires: "forge"` skips the naming scan for skill and agent files only.
- **FR-005**: `node scripts/children.mjs marketplace --out <dir>` builds the `forge-plugins` marketplace repository from `children/marketplace.json` and the plugin children.
- **FR-006**: The generated `bin.js` prints an error's message and exits 1 instead of a stack trace.
- **FR-007**: The handlers and registry entries of humanize, scan, release-check, vuln-rank, atlas, appstore, choose and experiment live in their own small files, with no change to forge's output, except the new `forge atlas impact <file|symbol> [--json]`.
- **FR-008**: ADR 0012 records the owner's decisions and the amended pace rule, and `docs/PACKAGES.md` lists every child, plugin, manifest field and runbook step.

## Design

The generator is `scripts/children.mjs`; its header comments and validation are the reference. Package children keep their folder `children/<name>/` with `manifest.json` and `README.md`, plus `skills/`, `agents/` and `hooks/` when they are plugins. Plugin children also own `bin/` and `.mcp.json`. forgekit's side: `src/cli/<name>.js` for each handler, `src/commands_<name>.js` for each registry entry, `src/atlas_llm.js` for atlas's model pass, and `BRAND.dir` for the state folder name. Details of each field are in `docs/PACKAGES.md`.

## Areas of concern

- A plugin with `bin/` works in Claude Code but is refused by claude.ai and Cowork. Only `forge-core` has one; package plugins use `node "${CLAUDE_PLUGIN_ROOT}/bin.js"`.
- Users who install both the full `forgekit` plugin and `forge-core` plus themes get duplicates. The docs say to install one or the other.
- More children means more trusted publishers. Publishing stays capped at three packages per wave.

## Clarifications

- 2026-12-07: Q Is building paced? → A No. Only publishing to npm is capped at three packages per wave (owner, ADR 0012 amendment).
