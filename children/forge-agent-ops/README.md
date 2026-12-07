# forge-agent-ops

Run coding agents well: cross-session recall and ledger, handoffs, cost and quota control,
self-correction, two-model loops, peer agents and harness audits.

A Claude Code plugin with 12 skills from [forgekit](https://github.com/CodeWithJuber/forgekit). It
has no command line of its own: the skills are Markdown that Claude reads (a skill may carry
reference files or a helper script), and the ones that run `forge` get it from the `forge-core`
plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `agent-harness`: audit and complete the harness around a coding agent.
- `cost-guard`: reduce token and cost burn.
- `usage-windows`: stay inside plan limits without half-done work.
- `two-model-loop`: a strong model plans and checks, a fast one does each step.
- `peer-agents`: ask or answer a teammate's coding agent.
- `recall`: cross-session memory.
- `self-improve`: self-correction and cross-session learning.
- `handoff`: end-of-session checkpoint.
- `catchup`: start-of-session context rebuild.
- `cognitive-substrate`: forgekit's cognitive substrate through its MCP tools.
- `meeting-ledger`: a meeting's decisions into the ledger.
- `forge-ledger`: evidence-referenced team memory.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-agent-ops@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `usage-windows`, `two-model-loop`, `peer-agents`, `recall`, `cognitive-substrate`,
  `meeting-ledger`, `forge-ledger` are built around a `forge` command or forgekit's MCP tools and do
  little without them.
- `agent-harness`, `cost-guard`, `self-improve`, `handoff`, `catchup` describe a method and use
  `forge` for some steps.
- `forge` comes from `forge-core`, which runs it with `npx` from npm (`@codewithjuber/forgekit`, any
  2.x release). That needs Node.js 22 or later, and the network the first time npx fetches it.
- Some skills read or write forgekit's state in the project (`.forge/`) or in
  `~/.local/state/forgekit/`; the skill says so where it does.

## Where this comes from

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the skill
folders and agent files are copied unchanged from its `global/tools/`, `skills/` and `global/crew/`
folders, and `.claude-plugin/plugin.json` and `scripts/validate-plugin.mjs` are generated. Please
open issues and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-agent-ops/blob/main/LICENSE).
