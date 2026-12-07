# forge-core

The `forge` command line and forgekit's `forge-cortex` MCP server, for Claude Code. The theme
plugins (`forge-security`, `forge-method`, `forge-research`, `forge-design`, `forge-agent-ops`,
`forge-business`, `forge-crew`) depend on it: their skills run `forge`, and this plugin provides
it. `forge-guards` does not: its hooks do not see this plugin's `bin/` (see below).

## What it holds

- **`bin/forge`**, two lines of shell:

  ```sh
  #!/bin/sh
  exec npx --yes @codewithjuber/forgekit@2 "$@"
  ```

  While the plugin is enabled, Claude Code puts `bin/` on the `PATH` of the shell it runs
  commands in (the Bash tool), so Claude and the skills can run `forge` by name. Hook processes
  do not get it on their `PATH`, so a hook that runs `forge` needs a `forge` installed on the
  machine (`npm install -g @codewithjuber/forgekit`). `npx` runs the newest
  `@codewithjuber/forgekit` 2.x release from npm, so this plugin needs no update for each
  forgekit release.
- **`.mcp.json`**, which declares the `forge-cortex` MCP server as forgekit's own plugin does,
  started as `${CLAUDE_PLUGIN_ROOT}/bin/forge cortex-mcp`.

No skills, agents or hooks.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-core@forge-plugins
```

Installing a theme plugin installs this one with it, as its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds every skill, agent and guard and declares the same
`forge-cortex` MCP server: with both installed the skills load twice and the MCP server is
declared twice.

## What it needs

- **Node.js 22 or later and `npx`** on the machine.
- **Network on first run.** The first `forge` call, and the first start of the MCP server,
  download `@codewithjuber/forgekit` from the npm registry. Later runs use npx's cache, though
  npx may still ask the registry which 2.x release is newest. The first MCP start can be slow
  while the download runs.
- **Claude Code.** claude.ai and Cowork do not install a plugin that has a top-level `bin/`
  folder, so this plugin, and every plugin that depends on it, does not install there.
- **A POSIX shell.** `bin/forge` is a `/bin/sh` script. On Windows, Claude Code cannot start it
  as the MCP server's command (it needs a real executable there), so the MCP server does not
  start; install forgekit with npm and use the full plugin instead.

## What it runs

Everything `forge` does is forgekit's command line, fetched from npm: see forgekit's README for
its commands, the files it writes (the project's `.forge/` folder and
`~/.local/state/forgekit/`) and the network calls particular commands make. This plugin adds
nothing of its own.

## Where this comes from

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit):
`bin/forge` and `.mcp.json` are copied from its `children/forge-core/` folder, and
`.claude-plugin/plugin.json` and `scripts/validate-plugin.mjs` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-core/blob/main/LICENSE).
