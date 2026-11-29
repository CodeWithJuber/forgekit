# Turning records into teaching

Essence: understand it, then say it in their language so they can do it.

See also: [documentation](../../work-method/references/documentation.md) for writing in the
reader's language, defining terms, one worked example and the fresh-reader test, and
[message-and-talk](../../writing-voice/references/message-and-talk.md) for core first. This file
adds four things: study the record itself, not a description of it; turn it into "when X, do Y;
never Z" rules; let the record outrank the explanation; and date each statement for re-checking.

**Principles.** P1: understand it yourself before explaining it. P2: expand what is terse and clarify what is obscure. P3: use the learner's language, not the record's. P4: teaching aims at action: what to do and what to avoid.

**Limits.** The explanation never outranks the record; where they differ, the record wins. Explain only what you verified; never document guessed behaviour or expose secrets and private material.

**Steps.**

1. Name the learner and the task they must be able to do afterwards. If unknown, ask before writing. [P3, P4]
2. Study the record itself: run the code, read the data definitions, open the meeting file. If you cannot explain a part in one plain sentence, investigate or ask. [P1]
3. Find the core: three to seven things the learner must know, with the details under each. [P2]
4. Make the implicit explicit: assumptions, prerequisites, units, defaults, order and failure cases. [P2]
5. Rewrite in the learner's words, defining each unavoidable term once, with one worked example per core point (as documentation describes). [P3]
6. Convert to actions: "when X, do Y; never Z; stop and ask if W". [P4]
7. Test: a fresh reader attempts the task using only your text. Fix the text after any failure or question, and repeat until one clean pass. [P1, P3]
8. Link each statement to its place in the record and date it for re-checking. [P1]

`forge meeting import <file>` turns a meeting's decisions and action items into ledger claims that cite the file, line and speaker, so a procedure built from that meeting can link to them. `forge docs sync` flags docs that have drifted from the code.

**Checklist:** learner and task named; the record itself studied; three to seven core points; hidden assumptions written out; learner's words; action rules; one clean pass by a fresh reader; every statement linked and dated.

**Failure modes:** documenting what the code was meant to do instead of what it does; copying the record's jargon; a tour of features with no "do this"; an explanation that quietly contradicts the record; no date, so nobody knows when it went stale.

**Example.** A dashboard shows "active users 12,400, up 8 percent". The explainer states the base (signed in within 28 days), the period, that a holiday falls in the comparison week, and the action: wait one more week before acting.

## Skills

- `record-to-procedure` (from Skill Seekers). **Purpose:** convert a record (docs, code, notes) into tested, action-ready instructions linked back to the source. **Use when:** turning documentation into a skill, runbook or how-to, or onboarding someone to a task.
- `verified-api-docs` (from API Doc Generator). **Purpose:** document only verified code behaviour: inputs, outputs, errors and examples. **Use when:** documenting an API, module, library or command-line tool.
- `figures-explainer` (from Dashboard Insight). **Purpose:** state what each number means, how it is computed, what changed, what it does not show and what to do next. **Use when:** reading a dashboard, report or chart for a decision, or explaining metrics to a non-specialist. It also serves [comparing options](../../records-and-numbers/references/comparing-options.md).
