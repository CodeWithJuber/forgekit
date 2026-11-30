---
title: Slash command for every CLI command
source: idea
status: draft
date: 2026-11-29
---

# Slash command for every CLI command

## Problem
The CLI has 98 commands (`COMMANDS` in `src/commands.js`) and nothing inside the coding agent
lists them. The owner reported on 2026-11-29 that the tools are too many to remember. The plugin
ships 55 skills, but no command files: a search of the repository found none.

## Proposed outcome
Typing `/forge:` in Claude Code lists every CLI command with its summary, and
`/forge:impact src/x.js` runs `forge impact src/x.js`. Measured by: 99 generated skills (98
commands plus `help`), each marked user-invoked only, and `forge docs check` failing when one
is stale.

## Affected users and systems
People who use the Claude Code plugin. Touches the marketplace manifest, the doc renderer, the
version bump script and the installer hint. The CLI's behaviour does not change.

## Constraints
- The generated skills must add nothing to the model's context
  (`disable-model-invocation: true`). The runner's skill listing was already over its budget.
- No `allowed-tools` and no shell injection in a skill body: hooks do not fire for injected
  commands, and a pre-approval would also cover mutating forms such as `doctor --fix`.
- A copied sub-plugin cannot read files outside its own folder, so the commands need the CLI on
  PATH.
- Generated files must not land in `global/tools`, `skills/` or any `.claude/skills` folder.

## Open questions
- Whether Claude Code accepts a plugin that shares its marketplace's name (`forge@forge`). The
  fallback name is `forge-cli`.
