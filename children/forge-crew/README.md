# forge-crew

Eight Claude Code subagents and the app-harness skill: scout, verifier, independent reviewer,
doc-sync, frontend verifier and the planner/generator/evaluator app harness.

A Claude Code plugin with 1 skill and 8 subagents from
[forgekit](https://github.com/CodeWithJuber/forgekit). It has no command line of its own: the skills
and agents are Markdown that Claude reads (a skill may carry reference files or a helper script),
and the ones that run `forge` get it from the `forge-core` plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `app-harness`: planner, generator and evaluator agents build an app sprint by sprint.

Subagents (Claude delegates to one in its own context):

- `scout`: explores the codebase in its own context and reports back.
- `verifier`: checks a diff independently before it is called done.
- `independent-reviewer`: reviews a change without the author's context.
- `doc-sync`: finds and fixes documentation a change made stale.
- `frontend-verifier`: checks a UI change in a browser.
- `app-planner`: writes the app harness's spec and sprint contracts.
- `app-generator`: builds one sprint at a time against the contract.
- `app-evaluator`: tests each sprint against the contract and grades it.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-crew@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `app-harness` is built around a `forge` command or forgekit's MCP tools and does little without
  them.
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

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-crew/blob/main/LICENSE).
