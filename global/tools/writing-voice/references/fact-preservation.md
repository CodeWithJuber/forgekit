# Fact preservation: what a rewrite never changes

Essence: style is open to change; facts are not. Lock every fact before rewriting, keep each one word for word, and add none.

**Limits.** The automatic fact check is lexical. It locks numbers (with their unit), capitalised names, and dates and times. It cannot see a fact stated in plain words ("the tool encrypts data"), and it treats a paraphrase as a loss. Read the rewrite against the draft yourself for those. Locking a fact does not make it true: an unbacked number in the draft becomes a question for the author, not a fact to protect.

**Steps.**

1. **Lock.** Before pass two, list the draft's facts: `forge humanize audit draft.md --facts facts.md` shows each number, name, date, promise and feeling, backed or not.
2. **Decide the unbacked ones.** Ask the author about each unbacked claim. A confirmed one goes into the facts file; an unconfirmed one is cut, never softened into something vaguer.
3. **Rewrite around the locks.** Move a fact, shorten the sentence around it, put it first; never change the fact itself.
4. **Check.** `forge humanize check draft.md rewrite.md --facts facts.md` fails if a locked fact is missing or a new one appears.

## What is locked

| Kind | Examples | Rule |
|---|---|---|
| Numbers with units | 40 staff, $5, 5%, 2 clicks, "forty" | keep the value and the unit; "$5" is not "5 March" |
| Names | Priya Shah, Stripe, Berlin, an API or product name | keep the spelling; never add a name the draft or facts do not have |
| Dates and times | 2026-11-29, 5 March 2026, Friday, 10:30 am | keep the exact form |
| Promises | "we will refund by Friday" | keep the commitment and its deadline |
| Quotes | anything in quotation marks attributed to a person | keep it word for word, or cut it whole |
| Links, code, commands | URLs, `forge humanize check`, file paths | never reword |

## What may change

Order, sentence boundaries, connective words, the reader's vocabulary for the same thing, and deletion of decoration or of a claim nobody can back.

## Locking extra facts

Put the facts the author stands behind in a facts file, one per line. With `--facts`, only backed facts are locked, and an unbacked claim may be cut; without it, every number, name and date in the draft is locked.
