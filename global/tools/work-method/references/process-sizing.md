# Process sizing: when the process feels too heavy

Essence: the weight of a record follows the duration and risk of what it protects. Long-lived and risky work gets written and witnessed; work settled on the spot does not. Lighter never means unprotected.

**Principles.** P1: record weight follows duration and risk. P2: a record has specific jobs: prevent dispute, forgetting and doubt; if none can occur, it has no job. P3: when the full procedure is impractical, use a lighter substitute that protects the same thing; never drop to zero. P4: do not over-specify a simple task. P5: lighten a standing rule openly, with reasons; a heavy self-imposed rule that is not kept is worse than a light one that is.

**Limits.** "It is small" is not the test: anything deferred, irreversible or relied on by others still needs a record. One safeguard always stays.

**Steps.** Use before starting any piece of work.

1. Answer in one minute: hours of effort? time to undo? who is affected? does it touch money, personal data, security or a promise to outsiders? how long will it live? [P1, P2]
2. Assign a tier from the table. Any trigger in the Large row lifts the work to Medium or above, regardless of hours. [P1]

| Tier | Test | Written artefact | Approval | Check |
|---|---|---|---|---|
| Tiny | Under 1 hour, undo in minutes, affects only you | One-line change note | None | Run once |
| Small | Up to 1 day, undo under 1 hour, one team, prototypes, internal tools | 3 to 5 lines: goal, done-when, not touched | None before; self-review after | One test of done-when |
| Medium | 2 to 10 days, shared code, others depend on it | One-page plan: goal, approach, tasks, risks, rollback | One gate on the plan, one review of the result | Automated tests on the main path |
| Large | Over 10 days, or irreversible, or money, personal data, security, public interface | Full spec, plan, task list, decision record | Gates at spec, plan and release; a named second person | Tests plus a rollback rehearsal |

3. Break-even rule: keep a step only if its cost in minutes is below the chance of getting it wrong times the minutes to redo. Shortcut: if spec plus review exceeds about 20 percent of build time and no trigger applies, drop one tier. Example: a 2-hour change with a 20 percent miss chance gives 24 minutes of expected rework; a 45-minute spec loses, a 5-minute note wins. [P2]
4. Substitutes: an acceptance test instead of a spec; a 5-minute spoken walk-through instead of a plan review; a feature switch plus rollback instead of a gate; a time limit plus a "throwaway" label for prototypes. [P3]
5. At most 3 clarifying questions on Tiny and Small; then build the simplest literal version and show it. [P4]
6. Re-tier if effort passes twice the estimate or a trigger appears. [P1]
7. Monthly: a gate that caught nothing ten times running is demoted with a written reason; an escaped incident promotes that kind of work. [P5]

**Failure modes:** tiering by habit; a prototype quietly going live; gates kept for comfort.

**Example.** Renaming a report column is Tiny. Changing how invoices are totalled is Large even if it takes an hour.
