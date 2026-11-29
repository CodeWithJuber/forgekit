---
name: test-and-review
description: Methods for proving work before anyone relies on it. Use to write the checks before building (test first), to pick a small case set that still covers every pair of inputs and to run whole user journeys, to keep standards with a standing review gate, safe auto-fixes and fair graded findings, to run parallel streams of work in isolated workspaces and join and close them cleanly, or to trial a new tool, dependency, prompt or workflow in a contained space before trusting it.
---

# test-and-review — prove it, cover it, review it, join it, trial it

Five methods for checking work before anyone relies on it. Pick the one row that fits, open its
file, and follow its steps in order. The `[Pn]` tags in each file point to that method's
principles.

| Situation | Open | In one line | Forgekit |
| --- | --- | --- | --- |
| Starting a feature or fix where "done" must be provable | [references/test-first.md](references/test-first.md) | Write the checks first, watch them fail, build in small steps until they pass; fix the work, never the check. | `forge test-select`, `forge verify` |
| Many inputs interact, or a multi-step flow must work end to end | [references/cover-the-cases.md](references/cover-the-cases.md) | One check per way of failing, every pair of values, a whole journey with one blocked path, then say what was not covered. | `forge test-select`, `forge verify` |
| Rules keep being argued, review gets skipped under pressure, or a diff needs a second reading | [references/standing-review.md](references/standing-review.md) | A standing checker on every change: agreed must and should rules, auto-fix only the mechanical, graded findings, the same judgement for everyone. | `forge verify`, `forge precommit` |
| Two or more lines of work or agents run at once | [references/parallel-streams.md](references/parallel-streams.md) | Each stream in its own workspace, joined only at a defined point and on the merits, then closed or declared abandoned. | `forge batch`, `forge collide` |
| Trying a new tool, dependency, prompt or workflow before relying on it | [references/safe-experiments.md](references/safe-experiments.md) | One question, a veto on any trial whose worst outcome cannot be undone, a contained and capped run, adoption in stages. | `forge vet`, `forge scan`, `forge decide` |

## Skills

Skill names and their "Use when" triggers are proposed; the source gives neither. Each method
file names the label every skill was drawn from.

| Skill | Method | What it does |
| --- | --- | --- |
| `test-first` | [Test first](references/test-first.md) | Write the acceptance check, watch it fail, do the work, watch it pass. |
| `pairwise-cases` | [Cover the cases](references/cover-the-cases.md) | A small case set in which every pair of factor values occurs. |
| `journey-test` | [Cover the cases](references/cover-the-cases.md) | Act as the real user from the first step to the end result, with one path blocked midway. |
| `quality-gate` | [Standing review](references/standing-review.md) | Every piece of work passes the agreed checklist before acceptance. |
| `safe-autofix` | [Standing review](references/standing-review.md) | Fix only mechanical, reversible slips at once; report everything else. |
| `fair-review` | [Standing review](references/standing-review.md) | A second reading tied to written rules, graded by seriousness, about the work only. |
| `isolated-workspaces` | [Parallel streams](references/parallel-streams.md) | Each line of work in its own bounded workspace with a defined joining point. |
| `finish-and-merge` | [Parallel streams](references/parallel-streams.md) | Verify, join fairly, verify again, tidy away, record. |
| `trial-bench` | [Safe experiments](references/safe-experiments.md) | Run a new method contained, with a question, caps and an expiry; adopt only after an observed pass. |

## Skills whose method lives elsewhere

These four are named in the source, but their method is already in another pack or skill. Use
that one.

| Skill | Go to |
| --- | --- |
| `ordered-work` | work-method, [spec-plan-build](../work-method/references/spec-plan-build.md): define the need, plan small steps, build and check each stage. |
| `root-cause-debug` | the `debug-method` skill, with work-method's [debugging](../work-method/references/debugging.md) as the longer method. |
| `authorised-probe` | change-safety, [security-issues](../change-safety/references/security-issues.md): probe only systems you own or may test, entry points first. |
| `layered-defense` | change-safety, [security-issues](../change-safety/references/security-issues.md): at least two independent layers for each thing worth protecting. |

## Shared rules

- **Pick one method.** If two seem to fit, take the one whose "use when" names your situation
  most exactly; the others stay closed.
- **Fix the proof before the work.** Checks, pass marks and stop rules are written before
  anyone looks at results, and they change only openly, with the reason recorded.
- **Say what was not covered.** "None found" always travels with the list of what was not tried.
- **The forgekit command does the mechanical part.** The method decides what to check; the
  command checks it. A command's verdict is evidence, and `INCOMPLETE` is not a pass.
- **Existing skills stay in charge of their ground.** `parallel-build` holds the worktree
  protocol behind `forge batch`, `debug-method` holds debugging, and work-method's
  verify-before-relying holds checking work you did not watch pass.

## Sources

The methods are rewritten as general procedures with principles, limits and stop rules.
Figures such as the 50-case threshold, three open streams and the three-repeat rule are common
practice, not derived rules.
