---
name: spec-driven
description: Build a change spec-first instead of prompt-first. Write the intent, then a spec with numbered requirements, clarify what is vague, then a plan, then tasks, check that every requirement has a task and a test and that every constitution rule is answered, then implement and converge. Use it for any feature or change bigger than a quick fix, when someone says "spec first", "plan before coding", "spec-driven" or "Spec Kit", or when vibe-coded work keeps breaking. A person approves each gate. It runs `forge sdlc` and calls no model.
---

# spec-driven: write down what done means before writing code

Vague prompts produce plausible code that solves a slightly different problem. Each artifact
below is a place where a person can catch that before it costs a rewrite. The files live in
`intent/<date>-<slug>/`, are committed and reviewed, and `forge sdlc` checks them by code.

## Once per repository

`forge sdlc constitution` writes `intent/constitution.md`. Fill in the rules every change must
follow, one line each, starting with MUST, MUST NOT, SHOULD or SHOULD NOT. Examples: "MUST ship a
test that fails without the change", "MUST NOT log personal data". Keep it short: ten rules people
mean beat fifty nobody reads.

## Per change

1. **Intent.** Run `forge sdlc intent "<title>"`, and fill in the problem, the outcome, who and
   what is affected, the constraints and the open questions. `forge sdlc check` must pass.
   **Gate:** a person agrees this is the right problem.
2. **Spec.** Run `forge sdlc spec <change>`. Number every requirement (`FR-001`) and make each one
   testable: what is true, for whom, and measured how. Mark anything undecided with
   `[NEEDS CLARIFICATION: the question]` rather than guessing.
3. **Clarify.** `forge sdlc clarify <change>` lists the marks, unanswered open questions, and vague
   words with no measure ("fast", "secure", "easy"). Use the `spec-clarify` skill: ask the person
   at most five questions, then write the answers under `## Clarifications` and into the
   requirements. Run it again until it is clean. **Gate:** a person approves the spec.
4. **Plan.** Run `forge sdlc plan <change>`:
   - the files that change, in backticks;
   - numbered steps, each naming the requirement it serves (`FR-001`);
   - a test for every requirement;
   - a line per constitution rule: `pass because …` or `waived: <reason>`.
5. **Tasks.** `forge sdlc tasks <change>` writes `tasks.md`: one task per step and per test
   (`T001`…). `[P]` marks a task that shares no file with another, so it can run in parallel
   (`forge batch`, or separate sessions).
6. **Analyze.** Run `forge sdlc analyze <change>` and fix every CRITICAL finding before coding:
   - a requirement with no task;
   - an unanswered MUST rule;
   - a spec or plan that is still a template.

   Fix the HIGH ones too: a requirement with no test, or an unresolved mark. **Gate:** a person
   approves the plan.
7. **Implement.** Work the tasks in order, tick each one when it is done, and write the test before
   the code (`test-and-review`).
8. **Converge.** `forge sdlc converge <change> --base <ref>` compares the diff with the tasks:
   - open tasks whose files are untouched;
   - changed files no task names, requirements no task serves, unchecked items in spec.md, and
     requirements that name a file the diff deletes. It adds a task for each.

   Account for every one: do it, or explain it in the plan. Then `forge verify`. **Gate:** a person
   reviews the pull request.

## Bugs

`forge sdlc bug "<symptom>"` writes `intent/bugs/<date>-<slug>/bug.md`. Fill in the reproduction,
the root cause with its file and line, and the fix. Record the test run before and after the fix
(`before: FAIL`, `after: PASS`). `forge sdlc bug check <bug.md> --run "<test command>"` says
verified only when all of that is there and the test passes now.

## Issues

`forge sdlc issues <change>` shows the open tasks as GitHub issues. `--create` files them with
`gh` and writes each issue number onto its task, so a second run files nothing twice. Ask the
person before using `--create`: it posts to GitHub.

## Limits

- The checks prove the artifacts are complete and consistent. They cannot prove the requirements
  are the right ones; that is what the gates are for.
- A constitution rule is "answered" when the plan says pass or waived. Whether the claim is true is
  for the reviewer, and for `forge verify` where a rule is about tests.
- For a one-line fix, this is overhead. Use `forge sdlc bug` alone, or skip it.
