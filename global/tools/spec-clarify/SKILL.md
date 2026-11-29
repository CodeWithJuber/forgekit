---
name: spec-clarify
description: Turn a vague spec into a testable one by asking the person at most five sharp questions and writing the answers back into the spec. Use it after `forge sdlc spec`, when `forge sdlc clarify` lists items, when requirements use words like fast, secure, easy or scalable, or when a spec has [NEEDS CLARIFICATION] marks. Part of the spec-driven flow.
---

# spec-clarify: five questions, then the spec says exactly what is meant

1. Run `forge sdlc clarify <change>`. It lists three kinds of gap:
   - `[NEEDS CLARIFICATION]` marks;
   - open questions in the intent that have no answer yet;
   - requirements with a vague word and no number.
2. Pick the questions whose answers change the most. Rank them by what would be rebuilt if the
   guess were wrong: scope first, then data and security, then the user experience, then
   performance.
3. Ask at most five questions, one at a time (AskUserQuestion when you have it). Each question
   offers two to four concrete options, with the one you recommend first and the reason, so the
   person can answer in a word. Never ask what the code or the intent already answers.
4. After each answer, write it into the spec at once, so nothing is lost if the session ends:
   - a dated line under `## Clarifications`: `- 2026-11-29: Q: … → A: …`;
   - the requirement itself, made measurable. "Fast" becomes "under 2 s at the 95th percentile";
     "secure" becomes the specific control.
   - the `[NEEDS CLARIFICATION]` mark it resolves, removed.
5. Run `forge sdlc clarify <change>` again. When it reports nothing left to clarify, run
   `forge sdlc check` on the spec and hand it to the person for approval.

If more than five things are unclear, ask the five that matter most. Leave the rest marked
`[NEEDS CLARIFICATION]`, and say which ones are left and why. `forge sdlc analyze` reports them as
HIGH until they are answered.
