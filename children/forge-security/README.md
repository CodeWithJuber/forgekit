# forge-security

Security skills for AI-assisted work: fixing a vulnerability without breaking legitimate users,
rules for an agent people can trust and human-in-the-loop controls. The hook guards are in
`forge-guards`; the `change-safety` (changes that can hurt someone) and `ai-limits` (the limits of AI
assistants) method packs are in `forge-method`, with the method packs they link to.

A Claude Code plugin with 3 skills from [forgekit](https://github.com/CodeWithJuber/forgekit). It
has no command line of its own: the skills are Markdown that Claude reads (a skill may carry
reference files or a helper script), and the ones that run `forge` get it from the `forge-core`
plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `secure-fix`: fix a vulnerability without breaking legitimate users.
- `trust-principles`: nine working rules for an agent people can rely on.
- `agent-controls`: human-in-the-loop controls for agents at scale.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-security@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `agent-controls` describes a method and uses `forge` for some steps.
- `secure-fix`, `trust-principles` work without `forge`; any command they name is optional.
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

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-security/blob/main/LICENSE).
