# Handover: the written handover

Essence: assume forgetting. At every point of transfer, the one who holds the work states it in writing, with boundaries and exact dates, and the receiver says it back before acting.

### Principles

- **P1** Assume forgetting; memory is not a storage plan.
- **P2** Write at the point of transfer, small items included, with exact dates.
- **P3** The one who carries the obligation states it; the writer adds and removes nothing.
- **P4** Hand over a mandate with boundaries: the role, what to keep right, what not to do.
- **P5** The receiver states it back in their own words before the giver leaves.
- **P6** Transfer understanding, not just data, and keep a second holder to cover lapses.
- **P7** Record what was done and what it leaves behind.

### Limits

- No guess written as fact.
- No harm to writer or witness: no secrets, credentials, blame or exposing remarks about named people.
- A note alone is not proof: check it against the actual state.
- No handover needed for finished work with nothing pending, as on-the-spot dealings need no writing.
- Do not bury the essentials in detail.

### Generic method

**Use when** work moves to another person, session, machine or tool; a session is long enough that you are re-deriving earlier decisions; before any absence; or anything is deferred (a promise, a deadline, a job left running).

**Inputs:** the original goal, the current state (files, links, versions), decisions with reasons, open items with dates, things left running, and who the receiver is.

1. **The current holder states the content.** If someone else drafts, they record only what was stated. [P3]
2. **Write it now,** before the transfer, not later from memory. [P1, P2]
3. **Open with the goal** in one sentence and the receiver's mandate: what they own, what they may decide alone, and what they must not change. [P4]
4. **Sort the state** into: done and checked (say how), done but unchecked, in progress, not started. [P3]
5. **List decisions with reasons,** including rejected options, so they are not reopened. [P6]
6. **List open obligations,** each with an owner and an exact date. "Soon" is not a date; write "no date set" if none. [P2]
7. **List leftovers:** running jobs, temporary changes, side effects, things to undo. [P7]
8. **Mark every unverified item ASSUMED.** If unsure which it is, it is assumed. [P3]
9. **Point to full material** (paths, links, IDs) instead of pasting it. Keep the note to one page and end with one concrete first action. [P6]
10. **Remove passwords, secrets and personal remarks;** say where access is granted instead.
11. **Store a copy in a second place,** or with a second person the receiver can reach. [P6]
12. **Read-back.** The receiver restates the goal, the boundaries and the first action in their own words, and the giver corrects until they match. A fresh automated session must restate before acting. [P5]
13. **Spot check.** The receiver checks one claim against reality (open the file, run the test). If they differ, reality wins and the note is corrected. [P6]

**Decision rules:** include a small item if it is deferred or would surprise the receiver. If something is remembered after handing over, send a dated addendum at once. If the giver is unavailable, continue inside the mandate and do not set a new direction.

**Stop conditions:** complete when the read-back matches and one spot check passes. Do not start work if the goal or boundaries cannot be restated.

**Checklist:** goal and mandate in the first three lines; every open item has an owner and a date; known and assumed are separated; leftovers listed; no secrets; one page; a first action named; read-back done; second copy stored.

**Failure modes:** written from memory days later; a transcript instead of a summary; reasons omitted, so decisions get reopened; guesses stated as facts; "almost done" with no check behind it; no boundaries, so the receiver redesigns the work; no read-back; running jobs forgotten.

**Example.**

```
HANDOVER: invoice export, 29 Nov, Sam to Priya
Goal: the monthly export imports into the accountant's software without manual fixes.
You own: the export script and its tests. Decide alone: code changes.
Do not: change the file format (agreed 20 Nov) or run on live data before 5 Dec.
State: date bug fixed and checked (12 tests pass today). Rounding fixed, unchecked. Tax column not started.
Decisions: kept the comma-separated format; the accountant's software rejects others. Rejected a rewrite: no time.
Open: test rounding, Priya, 2 Dec. Send sample file, Priya, 3 Dec. First live run, 5 Dec.
Leftovers: test database copy on the shared server, delete after 5 Dec. Verbose logging is on; turn it off.
ASSUMED: negative amounts are accepted.
Where: /exports/invoice/, ticket 412 (copy of this note filed there).
First action: run tests/rounding.
Read-back: Priya restated the goal, limits and first action; Sam confirmed.
```

**What this adds over the original.** The original produces a one-way summary to paste into a new chat. This version adds a mandate with boundaries, separation of known from assumed, exact dates, a list of leftovers, a second copy, a read-back by the receiver and one spot check against reality.
