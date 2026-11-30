---
name: app-harness
description: Three-agent app harness — a planner writes the spec, a generator builds one sprint at a time against a contract the evaluator agreed, and an evaluator clicks through the running app with Playwright and fails anything under the quality bar. No agent grades its own work; `forge sprint` gates every hand-off and tracks time and spend against a budget. Use when asked to build a whole app from a short description, or to run a planner/generator/evaluator loop.
---

# App harness: three agents around one prompt

Based on Anthropic's "Harness design for long-running application development". Asked to
grade their own work, agents praise it. So three agents split the job, and a deterministic gate
(`forge sprint`) sits between them: the planner writes the spec, the generator builds, the
evaluator grades, and nobody grades their own work.

You are the lead. You run the loop and never build or grade yourself. Delegate to the crew:
`app-planner`, `app-generator`, `app-evaluator`.

## Fill the three blanks

```sh
forge sprint init "<APP IN 1-4 SENTENCES>" --stack "<STACK>" --bar <1-10> \
  [--budget-usd <n>] [--budget-hours <n>] [--max-attempts <n>]
```

The bar applies to four scores: depth, functionality, design and code. Any score under it fails
the sprint.

## The loop

Run `forge sprint next` and do exactly what it says, until it says `done` or `stop`:

| next | who | then |
|---|---|---|
| `plan` | app-planner writes `.forge/app/spec.md` | `forge sprint spec` (fix what it reports) |
| `contract N` | app-generator drafts, app-evaluator tightens; both sign the same version | `forge sprint contract N` |
| `build N` | app-generator builds sprint N on the stack, self-checks, commits | `forge sprint built N` |
| `grade N` | app-evaluator runs the app and returns its JSON report | save it, then `forge sprint grade N report.json` |
| `fix N` | app-generator fixes `.forge/app/sprints/N/feedback.md`, commits | `forge sprint built N` |
| `stop` | over the time/spend budget, or a sprint failed `--max-attempts` times | report to the user and stop |
| `done` | every feature passed | report `forge sprint status` (cost and time) |

Rules the gate enforces, so do not try to route around them:
- No code before a contract that both roles signed at the same version, and the contract cannot
  change afterwards without both signing again.
- A hand-off is a new, clean commit since the contract.
- A grade must come from the evaluator (`"role": "evaluator"`), for the handed-off commit and
  the agreed contract. It must grade every criterion, and file each failed criterion as a bug at
  a real `file:line`. The code must not change between hand-off and grade.
- Pass needs every criterion and all four scores at the bar. Otherwise the feedback goes back.

Give the evaluator the contract hash and commit from `forge sprint status --json`. Pass the
evaluator's JSON to the gate unchanged: you relay it, you do not edit it.

For a UI sprint, run the grade step for each persona you choose: give the evaluator each block
from `forge sprint persona show <id>` (`forge sprint persona list` names them; check your own
with `forge sprint persona check <file>`). It plays them in turn and returns one report, since
the gate takes one grade per hand-off. Personas are fictional prompt data, never a real, named
person.

## Track the use limit

`forge sprint status` shows elapsed hours and the estimated spend from this project's Claude
Code logs since `init`, against `--budget-usd` / `--budget-hours`. `next` returns `stop` once
either budget is used up. In the source post, solo took 20 min and $9 and the game was broken;
the harness took 6 hours and $200 and it was playable. Choose the budget knowingly.
