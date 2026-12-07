# forge-research

Research and knowledge skills: evidence-weighed research, parallel research teams, recent-news
digests, developer signal, a self-organizing second brain and prompt anatomy. The `source-knowledge`,
`writing-voice` (de-AI writing voice) and `signals-and-story` method packs are in `forge-method`,
with the method packs they link to.

A Claude Code plugin with 6 skills from [forgekit](https://github.com/CodeWithJuber/forgekit). It
has no command line of its own: the skills are Markdown that Claude reads (a skill may carry
reference files or a helper script), and the ones that run `forge` get it from the `forge-core`
plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `research-method`: research that finds what others miss.
- `research-team`: a research question as parallel subagents.
- `recent-research`: what happened on a topic lately, weighed by evidence.
- `dev-radar`: current software-development signal for your stack.
- `second-brain`: a personal knowledge base that organizes itself.
- `prompt-anatomy`: strong prompts for deliverables people read.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-research@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `second-brain` is built around a `forge` command or forgekit's MCP tools and does little without
  them.
- `research-team`, `recent-research` describe a method and use `forge` for some steps.
- `research-method`, `dev-radar`, `prompt-anatomy` work without `forge`; any command they name is
  optional.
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

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-research/blob/main/LICENSE).
