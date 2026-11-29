---
name: writing-voice
description: Writing methods for words people will read or hear. Use to humanize AI-written content or de-hype a draft in two passes (diagnose, then rebuild) with locked facts, a taboo-phrase list, an 8-criteria rubric and a validation gate, so it sounds like its author; to write a message, email, announcement, talk or presentation; to make a long text land with a reader whose attention is limited (ADHD-friendly replies, one step at a time); or to score a text's decoration, idle sentences, backing, rhythm and voice with forge humanize.
---

# writing-voice — words that match the writer and reach the reader

Three methods, one measurable design, and the reference files the humanizer reads on every
run. Pick the one row that fits, open its file, and follow its steps in order. The `[Pn]` tags
in each file point to that method's principles.

## Humanize a draft: the route

Reference files, not prompt rules: read them on every run.

1. **Read the input**: the draft, who reads it, and the facts the author stands behind.
2. **Pick a preset** from [references/rubric.md](references/rubric.md): general, blog, email,
   docs or social.
3. **Pass 1, diagnosis.** Audit before rewriting a single word: `forge humanize score` flags
   taboo phrases ([references/taboo-phrases.md](references/taboo-phrases.md)), flat or idle
   sentences, unbacked claims and the reader's missing words; `forge humanize audit` lists the
   facts to lock ([references/fact-preservation.md](references/fact-preservation.md)). Name the
   audience and what they must do.
4. **Pass 2, reconstruction.** Rewrite from the diagnosis, one move per flag from
   [references/edit-library.md](references/edit-library.md), keeping every locked fact word for
   word. `forge humanize rewrite` does this with a model proposing and code deciding.
5. **Validate.** `forge humanize check draft.md rewrite.md --preset <p> --facts facts.md` runs
   four checks: facts kept, no taboo phrase, readable rhythm, limited drift. A failure goes back
   to pass 2; stop after three rounds and say what still fails.
6. **Grow the list.** When you catch a new AI tell, `forge humanize taboo add "<phrase>"`.

| Situation | Open | In one line |
| --- | --- | --- |
| A draft reads stiff, inflated, generic or unlike its author | [references/humanizer.md](references/humanizer.md) | Keep only claims the author can back, delete idle sentences and decoration, use the reader's words, match the author's real samples. |
| You need numbers: which sentences idle, how decorated, which claims are unbacked, how far from the author's voice | [references/humanizer-maths.md](references/humanizer-maths.md) | Six measures (load, decoration, backing, meaning kept, reader fit, voice) and a constrained rewrite. |
| Writing a message, email, announcement, or a talk to give out loud | [references/message-and-talk.md](references/message-and-talk.md) | Firm core first, detail hung on it, in the audience's words, with examples, said gently and accurately. |
| The reader has limited attention, is overloaded, or keeps losing the thread | [references/focused-replies.md](references/focused-replies.md) | Only what can be held now, in order; keep the thread in writing; make the first step small. |
| Deciding whether a rewrite is "human enough" | [references/rubric.md](references/rubric.md) | Eight criteria with numbers, and the presets. |
| Choosing the edit for a flag | [references/edit-library.md](references/edit-library.md) | One before and after per move. |
| Which words and shapes give AI text away | [references/taboo-phrases.md](references/taboo-phrases.md) | The categorized list, and how to add the tells you catch. |
| What a rewrite must never change | [references/fact-preservation.md](references/fact-preservation.md) | Numbers with units, names, dates, promises, quotes, links and code stay word for word. |

## Shared rules

- **Never add a fact to make text sound better.** An unbacked claim becomes a question for the
  author, or it goes.
- **The author approves the final text.** These methods remove pretence; they are not a way to
  disguise who or what wrote something, and not a way past AI detectors.
- **Stop at clear.** Once the reader can understand and act, further polishing is the failure
  mode, not the goal.
- **Real samples outrank self-description.** When the author's words about their style and their
  actual writing disagree, follow the writing.

## Forgekit does the counting

`forge humanize` (Labs) runs the measures in
[references/humanizer-maths.md](references/humanizer-maths.md):

```console
$ forge humanize score draft.md --author a1.md a2.md --facts facts.md   # D, U, V, R, B and flagged sentences
$ forge humanize audit draft.md --facts facts.md                        # each claim: backed or a question for the author
$ forge humanize calibrate --author a1.md a2.md a3.md                   # .forge/voice-profile.json
$ forge humanize rewrite draft.md --facts facts.md --out new.md         # LLM proposes, code filters, report explains
$ forge humanize check draft.md new.md --preset blog --facts facts.md   # the four-check gate and the rubric; exit 1 on a failure
$ forge humanize taboo add "it's worth noting" --category template      # the project's own list, .forge/humanize/taboo.json
```

Use the scores as evidence for an edit, not as the goal. A good text by an honest writer can
score differently from another good text.

## Sources

The skill names follow [Viral Claude Skills (Artificial Corner)](https://artificialcorner.com/p/viral-claude-skills);
"the originals" in each file means those skills. The focused-replies rules build on
[ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd) (MIT). The methods here are
rewritten as general procedures with principles, limits and stop rules.
