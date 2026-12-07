---
name: agent-security
description: Vet a skill (SKILL.md) or MCP server config before installing it, audit the coding-agent configuration this repository and the user already run with, check a build or publish folder for leaked source maps, keys and tokens before a release, or rank findings from SARIF or JSON scanner reports. Use before installing a skill, plugin or MCP server, before publishing a package or deploying a build, or when asked how safe the agent setup is.
---

# agent-security

Runs this plugin's `agent-security` command line. It needs Node.js 22 or later. Every command
reads files only; none of them changes the project.

## Before installing a skill or an MCP server

Scan the file as text first. Exit status 1 means a critical signature: do not install it, and
tell the user what was found.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan path/to/SKILL.md
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan path/to/.mcp.json
```

A path scan may also run `uvx snyk-agent-scan==0.5.12`, which downloads from PyPI and may use
the network. When the user wants it offline, or has not agreed to that, set the variable:

```sh
FORGE_SKILLGATE_NOEXTERNAL=1 node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan path/to/SKILL.md
```

A clean result is not a certification: say so, and suggest reading the source and the
permissions the skill or server asks for.

## Auditing the agent setup already in use

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan --config
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan --config --json
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan --config --format md
```

It reads the Claude Code, Cursor, Gemini CLI, Codex and VS Code settings and MCP configs in the
repository and the home folder, and the instruction files (CLAUDE.md, AGENTS.md, agents,
commands, skills). Exit status: 0 pass, 1 warn, 2 block. Report the findings with their fixes;
change a setting only when the user asks.

## Before a release

Run it on the folder that will be published or deployed (`dist`, `build`, the package folder):

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" release-check dist
node "${CLAUDE_PLUGIN_ROOT}/bin.js" release-check dist --json
```

Exit status 1 means an error-level finding: original source in a source map, a key, an
environment file or a token. Fix the build, then run it again. It prints paths and counts,
never a secret value.

## Ranking scanner findings

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" vuln-rank code.sarif dependencies.json
node "${CLAUDE_PLUGIN_ROOT}/bin.js" vuln-rank code.sarif --json
```

The reports must be local SARIF 2.1.0 or normalized JSON files for the same target. The rank
uses the EPSS scores and reachability the reports carry; nothing is looked up.
