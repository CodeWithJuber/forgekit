---
name: work-method
description: Working methods for how a piece of work is defined, built, checked and handed on. Use when a request has gaps worth asking about, when work passes to another person or session (handover), to write a spec and plan before building, to explain a black box from evidence (reverse engineering), before relying on output you did not watch pass, for debugging after a quick fix failed, for technical debt and shortcuts, when requirements change mid-work, for missing documentation, for scope creep and slipped dates, or when a process feels too heavy or too light.
---

# work-method — define, build, check and hand on

Eleven methods for the work itself. Pick the one row that fits, open its file, and follow its
steps in order. The `[Pn]` tags in each file point to that method's principles.

| Situation | Open | In one line | Forgekit |
| --- | --- | --- | --- |
| A request has gaps and a wrong guess would cost more than a question | [references/clarify-before-building.md](references/clarify-before-building.md) | Write the assumptions down, ask only what would change the work, then commit. Over-asking is a failure too. | `forge preflight "<task>"` |
| Work moves to another person, session, machine or tool, or something is deferred | [references/handover.md](references/handover.md) | Assume forgetting: state the work in writing with boundaries and dates; the receiver says it back. | `forge handoff "<done>"`, `forge decide` |
| A job spans several sittings or parts, or a mistake is costly | [references/spec-plan-build.md](references/spec-plan-build.md) | Settle purpose, "finished" and the worst stretch first; build in checked stages with a reserve. | `forge spec`, `forge substrate "<task>"` |
| You can see what something does but not how | [references/reverse-engineer.md](references/reverse-engineer.md) | Fix the test before you look, let the evidence decide, try to break your answer, enter only with permission. | `forge evidence "<task>"` |
| About to merge, ship, forward or build on work you did not watch pass | [references/verify-before-relying.md](references/verify-before-relying.md) | Looking right is not being right: write what "correct" means first, then watch it pass. | `forge verify` |
| Something that should work does not, especially after one failed fix | [references/debugging.md](references/debugging.md) | Say what each explanation predicts, change one thing at a time, prove the cause turns the fault on and off. | `forge diagnose "<error>"`, `debug-method` skill |
| Shortcuts pile up, or something load-bearing is shaky | [references/technical-debt.md](references/technical-debt.md) | Record every shortcut with a pay-back date; repair what bears load before it shows symptoms. | `forge impact <symbol>` |
| The request changed after work began | [references/changing-requirements.md](references/changing-requirements.md) | Explain the change, keep earlier work valid, make the replacement no worse, add nothing unless something leaves. | `forge anchor`, `forge decide` |
| Only one person can explain something, or a question keeps coming back | [references/documentation.md](references/documentation.md) | Write it when it happens, exactly, in the reader's words, and test it on someone who did not do the work. | `forge docs sync` |
| Dates slip, the backlog outgrows shipping, no user has touched it lately | [references/scope-creep.md](references/scope-creep.md) | The simplest thing that meets the stated need is enough. Fix the date, flex the scope. | `forge lean "<task>"`, `lean` skill |
| Deciding how much process a job deserves | [references/process-sizing.md](references/process-sizing.md) | The weight of the record follows the duration and risk of what it protects. Lighter never means unprotected. | — |

## Shared rules

- **Pick one method.** If two seem to fit, take the one whose "use when" names your situation
  most exactly; the others stay closed.
- **Respect the Limits section.** Each file says where the method stops applying and what it
  must not be used for.
- **Use the stop rules.** Every method ends in a decision. Do not loop on a step past its stop
  rule; record what you learned and move on or escalate.
- **The forgekit command does the mechanical part.** The method decides what to check; the
  command checks it. A command's verdict is evidence, and `INCOMPLETE` is not a pass.
- **Existing skills stay in charge of their ground.** `debug-method`, `handoff`, `lean` and
  `explore-plan-code` hold the short protocol; these files are the longer method behind them.

## Sources

Several skill names follow [Viral Claude Skills (Artificial Corner)](https://artificialcorner.com/p/viral-claude-skills);
"the original" in a file means that article's skill. The methods are rewritten as general
procedures with principles, limits and stop rules.
