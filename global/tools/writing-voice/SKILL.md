---
name: writing-voice
description: Writing methods for words people will read or hear. Use to humanize or de-hype a draft so it sounds like its author (only backed claims, no decoration, the reader's words), to write a message, email, announcement, talk or presentation, to make a long text land with a reader whose attention is limited (ADHD-friendly replies, one step at a time), or to score a text's decoration, idle sentences, backing and voice with forge humanize.
---

# writing-voice — words that match the writer and reach the reader

Three methods and one measurable design. Pick the one row that fits, open its file, and follow
its steps in order. The `[Pn]` tags in each file point to that method's principles.

| Situation | Open | In one line |
| --- | --- | --- |
| A draft reads stiff, inflated, generic or unlike its author | [references/humanizer.md](references/humanizer.md) | Keep only claims the author can back, delete idle sentences and decoration, use the reader's words, match the author's real samples. |
| You need numbers: which sentences idle, how decorated, which claims are unbacked, how far from the author's voice | [references/humanizer-maths.md](references/humanizer-maths.md) | Six measures (load, decoration, backing, meaning kept, reader fit, voice) and a constrained rewrite. |
| Writing a message, email, announcement, or a talk to give out loud | [references/message-and-talk.md](references/message-and-talk.md) | Firm core first, detail hung on it, in the audience's words, with examples, said gently and accurately. |
| The reader has limited attention, is overloaded, or keeps losing the thread | [references/focused-replies.md](references/focused-replies.md) | Only what can be held now, in order; keep the thread in writing; make the first step small. |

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
```

Use the scores as evidence for an edit, not as the goal. A good text by an honest writer can
score differently from another good text.

## Sources

The skill names follow [Viral Claude Skills (Artificial Corner)](https://artificialcorner.com/p/viral-claude-skills);
"the originals" in each file means those skills. The focused-replies rules build on
[ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd) (MIT). The methods here are
rewritten as general procedures with principles, limits and stop rules.
