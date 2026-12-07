# forge-design

Design and UX skills: pick one visual direction, keep DESIGN.md, build UI that looks intentional,
scroll stories, agent UX and media generation. The `persuasion-design` method pack (honest
persuasion and visual design) is in `forge-method`, with the method packs it links to.

A Claude Code plugin with 6 skills from [forgekit](https://github.com/CodeWithJuber/forgekit). It
has no command line of its own: the skills are Markdown that Claude reads (a skill may carry
reference files or a helper script), and the ones that run `forge` get it from the `forge-core`
plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `taste`: pick one visual direction.
- `design-md`: a per-project DESIGN.md.
- `ui-workflow`: UI that looks intentional.
- `scroll-story`: websites where scrolling tells the story.
- `agentic-ux`: how people delegate to an agent and stay in control.
- `gemini-media`: images, speech, music, video and Deep Research through the Gemini API.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-design@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `gemini-media` is built around a `forge` command or forgekit's MCP tools and does little without
  them.
- `taste`, `design-md`, `ui-workflow`, `scroll-story`, `agentic-ux` describe a method and use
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

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-design/blob/main/LICENSE).
