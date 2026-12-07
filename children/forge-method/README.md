# forge-method

Method skills: spec-first building, debugging, review and test discipline, reuse, code-graph lookup
and shipping a green PR, plus forgekit's ten linked method packs (work, tests, safe changes, AI
limits, sources, writing, records, founders, signals and persuasion).

A Claude Code plugin with 29 skills from [forgekit](https://github.com/CodeWithJuber/forgekit). It
has no command line of its own: the skills are Markdown that Claude reads (a skill may carry
reference files or a helper script), and the ones that run `forge` get it from the `forge-core`
plugin.

## What it holds

Skills (Claude uses one when your request matches its description):

- `ai-native-sdlc`: an AI-native development loop, one committed artifact per stage.
- `build-method`: contract first, narrow roles, a clear definition of done.
- `debug-method`: find the cause instead of guessing.
- `explore-plan-code`: explore, plan, implement, verify.
- `lean`: the smallest change that works.
- `parallel-build`: one large change as parallel workers in git worktrees.
- `reuse-first`: reuse before building, follow existing patterns.
- `spec-clarify`: at most five sharp questions to make a spec testable.
- `spec-driven`: intent, spec, clarify, plan, then build.
- `sync-docs`: find documentation a change made stale.
- `test-and-review`: checks before building, small case sets, independent review.
- `tech-selector`: pick a library or tool from current sources.
- `work-method`: how work is defined, built, checked and handed on.
- `problem-solver`: problem-solving frameworks for an open problem.
- `issue-review`: read a GitHub issue, find the code, plan before changing.
- `forge-ship`: take finished work to a green pull request.
- `code-modernization`: modernize legacy code step by step.
- `markdown-files`: the Markdown files that instruct coding agents.
- `atlas`: the code graph: where a symbol is, whether it exists.
- `forge-impact`: blast radius before touching code.
- `forge-verify`: forgekit's verification gates before commit and push.

forgekit's ten method packs link to one another's reference files, so all ten ship in this plugin:
`work-method` and `test-and-review` above, and these eight:

- `writing-voice`: de-hype and humanize writing.
- `change-safety`: protection design, vulnerability reports, choosing scanners.
- `ai-limits`: hallucination, memory and other limits of AI assistants.
- `founder-methods`: role fit, pricing and context switching.
- `source-knowledge`: summaries and notes that keep what the source says.
- `records-and-numbers`: records and numbers that add up.
- `signals-and-story`: alerts that reach the right person, and stories.
- `persuasion-design`: honest persuasion and visual design.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-method@forge-plugins
```

It declares `forge-core` as a dependency, so Claude Code installs `forge-core` with it from the same
marketplace. It is for Claude Code: `forge-core` has a `bin/` folder, which claude.ai and Cowork do
not install, so there this plugin cannot get its dependency.

Install either the full `forgekit` plugin, or `forge-core` plus the theme plugins you want, not
both. The full plugin already holds these skills, so with both installed they load twice.

## What it needs

- `forge-ship`, `atlas`, `forge-impact`, `forge-verify` are built around a `forge` command or
  forgekit's MCP tools and do little without them.
- `ai-native-sdlc`, `parallel-build`, `reuse-first`, `spec-driven`, `issue-review`, `markdown-files`,
  `writing-voice`, `source-knowledge`, `records-and-numbers`, `persuasion-design` describe a method
  and use `forge` for some steps.
- `build-method`, `debug-method`, `explore-plan-code`, `lean`, `spec-clarify`, `sync-docs`,
  `test-and-review`, `tech-selector`, `work-method`, `problem-solver`, `code-modernization`,
  `change-safety`, `ai-limits`, `founder-methods`, `signals-and-story` work without `forge`; any
  command they name is optional.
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

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-method/blob/main/LICENSE).
