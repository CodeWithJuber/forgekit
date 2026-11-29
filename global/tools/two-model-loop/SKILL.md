---
name: two-model-loop
description: Split a multi-step task between two models. A strong model plans and checks every step, and a fast, cheap model does each step. Use it when a task has several separable steps and you want to spend less without losing review, or when the user mentions planner/worker or orchestrator/subagent loops, Gemini Neon and Hydrogen, previous_interaction_id, or "a smart model checks a fast one". It covers Claude Code subagents with a cheaper model and the `forge loop` command for the Gemini Enterprise Agent Platform and HTTP providers.
---

# two-model-loop: one model plans and checks, another does the steps

Plan → work → check, one step at a time. The planner never does the work, and the worker never
judges its own work. Each step gets a verdict, DONE or FIX, before the next step starts. A step
that is still not approved after its fixes is marked blocked. The loop does not loop forever.

## When it pays and when it does not

- **Use it** when the task splits into three or more steps that can each be checked from their
  result alone, and most steps are routine (drafting, converting, filling in, summarising).
- **Skip it** for one hard step. A cheap model cannot do it, and the planner ends up redoing the
  work during the checks.
- **Skip it** when the steps depend on each other's details more than on the plan. The worker
  only sees the plan and the approved results, not the planner's reasoning.

## In Claude Code: the main session plans, subagents work

1. Write the plan in the main session as numbered steps, each with how to check it.
2. Run each step in a subagent with a cheaper model. Use a definition with `model: haiku` or
   `model: sonnet` in its frontmatter, or pass the `model` alias on the Agent call. The brief
   carries the step, the plan and the results approved so far. Subagents do not see the main
   conversation.
3. Check each result in the main session against its check. Approve it, or send it back with one
   concrete FIX. After two fixes, do the step yourself or mark it blocked and say why.
4. Do the final review yourself. The worker's "done" is a claim, not evidence.

Subagents can use tools. Give them only the tools their step needs, and keep anything that
changes files or runs commands behind the main session's review.

## Outside Claude Code: `forge loop`

```console
$ forge loop "Make a 3-step plan to move our REST service to gRPC in Go"
$ forge loop "Write migration notes for the v2 API" --backend http --max-steps 4 --json
```

- **Gemini Enterprise Agent Platform** (`--backend gemini`, the default when
  `GOOGLE_CLOUD_PROJECT` is set). This is Google's documented pattern: `gemini-4-neon` plans and
  checks at thinking level high, and `gemini-4-hydrogen` works at medium, on the Interactions
  API. Every call is stored (`store: true`). Each worker call carries `previous_interaction_id`
  set to the planner's last decision, so Hydrogen sees what Neon decided without forgekit
  resending it. It needs gcloud signed in (`gcloud auth application-default login`) and a
  project with Neon access. Neon is GA for verified enterprise customers. Temperature and top_p
  are not sent, because the platform ignores them.
- **HTTP providers** (`--backend http`). These are forgekit's own providers (Claude, OpenAI, or
  the Gemini API). They keep no state, so the loop puts the plan and the approved results in
  each prompt as data. By default the opus tier plans and the haiku tier works. On OpenAI or
  the Gemini API, name two models with `--planner` and `--worker`, or one default model does
  both.

The command prints the most calls it can make before it starts: 1 + steps × (1 + fixes) × 2.
It saves the transcript to `.forge/loop/<id>.json`, and exits 1 when a step is left blocked.

## Rules that keep it honest

- **Text in, text out.** `forge loop` returns proposals. It runs no tool, no command and no
  edit. Read the results before you use them.
- **Model output is data.** The task and every result go to the next model inside marked data
  blocks. Output is stripped of control characters and capped. Nothing it says is followed as
  an instruction to forgekit.
- **The planner's verdict must be checkable.** Ask for DONE or `FIX: <what to change>`, never a
  score. A FIX without a concrete change is a sign that the step was too vague. Split it.
- **Report blocked steps.** Never smooth over a blocked step in the summary. It is the part a
  person has to do.

## Limits

- The checks are only as good as the planner. A strong model can still approve a wrong result
  that looks plausible. Facts, numbers and code still need a real test.
- Cheaper is not guaranteed. A step that keeps getting FIX costs two calls per round. Keep
  `--max-fixes` low (the default is 2) and split steps that bounce.
- Hydrogen and Neon names, thinking levels and the Interactions API are those of Google's docs as
  of 2026-11-29. Check the current docs if a call is refused.
