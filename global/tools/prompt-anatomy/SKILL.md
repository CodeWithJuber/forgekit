---
name: prompt-anatomy
description: Write a strong prompt for a deliverable other people will read, such as a memo, contract, report, proposal, landing page or post. It uses eight parts: the task and what success means, the context files to read first, a reference with its patterns written as Always/Never rules, a success brief, the rules, questions before execution, a plan, and alignment before work. Use it when the user asks for a better prompt, a brief for Claude or another model, "how do I get Claude to write X like Y", or when a first draft missed because the ask was vague. It writes the brief with `forge brief new` and checks it with `forge brief check`.
---

# prompt-anatomy: say what done looks like before asking for it

A vague ask gets a generic draft. Each part below removes one guess the model would otherwise
make. Use the full structure for a deliverable that other people will read or act on. For a
quick question, a lookup or a small edit, one clear line is better: the structure costs more
than it saves.

## The eight parts

1. **Task.** "I want to [task] so that [success criteria]." Name the outcome someone can observe,
   not the activity.
2. **Context files.** List each file the model must read completely before it answers, with one
   line on what each holds. Facts belong in files, not in the prompt's adjectives.
3. **Reference.** Attach or paste one example of what good looks like, then turn what makes it
   work into rules: "Always…" for a pattern to keep, "Never…" for what it avoids. A blueprint
   beats "make it like this".
4. **Success brief.** Four answers:
   - the type of output and its length;
   - the reaction the reader should have;
   - what it must not sound like (generic AI, too casual, too formal, jargon-heavy);
   - what success means: they sign, approve, reply or act.
5. **Rules.** Point to the context file that holds the standards, constraints, landmines and
   audience. Ask the model to stop and say so before it breaks one.
6. **Conversation.** "Do not start executing yet. Ask me clarifying questions first." In Claude
   Code the questions come through AskUserQuestion. Answer them before anything is written.
7. **Plan.** "List the 3 rules from my context file that matter most for this task, then give me
   your execution plan, 5 steps at most." Reading the three rules back shows whether it
   understood.
8. **Alignment.** "Begin work only once we have aligned."

## Steps

1. `forge brief new "<task>" --files context.md,numbers.md --reference ref.md` writes
   `brief.md` with every part and a `<fill: …>` for each answer. It never overwrites a file.
2. Fill each `<fill: …>`. Take the Always/Never rules from the reference itself, not from taste.
3. `forge brief check brief.md` exits 1 and lists what is missing:
   - a part that is absent or empty;
   - a task with no "so that";
   - a reference with no Always or Never rule;
   - a success-brief question left unanswered;
   - a plan longer than 5 steps;
   - any placeholder left.
4. Give the brief to the model. Answer its questions, check its three rules and its plan, and
   only then let it write.

## Related

- `writing-voice` and `forge humanize`: check that the draft does not read as generic AI once
  it is written.
- `ai-os-designer`: the same discipline for a whole team of agents rather than one deliverable.
- `build-method`: contract first, for code rather than prose.

## Limits

- The check proves the brief is complete, not that it is right. A wrong success criterion
  passes as easily as a good one.
- The rules file is only as good as what is in it. Keep it short, current and specific to the
  audience.
- Long briefs cost tokens on every turn that carries them. Use the structure where a miss would
  cost more than the prompt.
