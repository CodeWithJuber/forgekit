# Spec: Slash command for every CLI command

## Requirements

- **FR-001**: The folders under `global/commands/skills` equal the keys of `COMMANDS` plus `help`; a test compares the two sets.
- **FR-002**: Every generated `SKILL.md` has `disable-model-invocation: true`, no `allowed-tools`, no shell injection marker, and a `name` equal to its folder; a test reads every file.
- **FR-003**: Changing a registry summary makes `renderDocs(root).ok` false, and `forge docs render` repairs it; a root without `global/commands` reports nothing.
- **FR-004**: Marketplace entry 1 is named `BRAND.cli` with source `./global/commands`, and that folder holds no hooks and no MCP config.
- **FR-005**: `scripts/bump.mjs` includes `global/commands/.claude-plugin/plugin.json` among the versioned files.
- **FR-006**: Commands without `usage` are a frozen list that can only shrink, and every `START_HERE` command has usage.
- **FR-007**: The generated `help` skill names every `START_HERE` and `GROUPS` command.
- **FR-008**: `COMMAND_HOSTS` keys are a subset of `SKILL_HOSTS`, and each row carries a source link and a date.

## Design

A second plugin named after `BRAND.cli` lives in the existing marketplace with source
`./global/commands`. `src/command_skills.js` renders one skill per command from `COMMANDS`
(`commandSummary`, `commandHelp`), plus `help` from `START_HERE` and `GROUPS`. `renderDocs` in
`src/docs_render.js` calls it, so `forge docs check` reports a stale file and
`forge docs render` rewrites it.

Each skill body tells the model to run `<cli> <cmd> $ARGUMENTS` once through the Bash tool, to
run `--help` and ask when the arguments are empty or unclear, to report the output without
follow-up action, and to print the install line when the CLI is not on PATH. Subcommands are
arguments. `argument-hint` comes from declared subcommands, else the usage line, else `[args]`.

`COMMAND_HOSTS` holds one row, `claude`. A row for another host needs a vendor doc link, a date
and a user-only mode.

## Areas of concern

- Name clash: five skills share a name with a command and four start with `forge-`. A separate plugin namespace avoids both.
- `forge@forge` may be rejected by Claude Code. The fallback plugin name is `forge-cli`.
- Another binary named like the CLI may be on PATH. The skills carry no pre-approval, so the user sees the command before it runs.
- Generated files in `global/tools`, `skills/` or `.claude/skills` would replace built-in commands of the same name. The generator writes only under `global/commands`.

## Clarifications

- 2026-11-29: Q should the 39 MCP tools get slash commands too → A no; they are model-facing and carry no CLI mapping.
- 2026-11-29: Q inline commands in `plugin.json` instead of files → A no; the inline form has no user-only field, so every description would load into the model's context.
- 2026-11-29: Q does Claude Code accept a plugin named like its marketplace → A `claude plugin validate` passes for the repository root and for `global/commands` (one warning each: no icon). An install of `forge@forge` from the marketplace has not been tried yet.
- 2026-11-29: Q what did the independent review change → A registry text placed in a skill body is escaped where the skill loader would substitute it (`$ARGUMENTS`, `$1`) and refused where it could break out of its block (a line break, a code-fence marker, a `${CLAUDE_…}` variable); a command name must be a plain slug before it becomes a folder.
