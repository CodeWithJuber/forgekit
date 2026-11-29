# Focused replies: for limited or easily diverted attention

Essence: hand over only what can be held now, in order; keep the thread in writing and re-show it; guard the main line; make the first step small enough to begin.

[ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd) is an MIT-licensed skill for coding assistants. Its ten rules put the next action first, number the steps, cap lists at five, restate the current state each turn, give times in minutes, hold side issues, and drop openers and sign-offs. This section is about communication design. It does not diagnose or treat anything; medical questions belong with a clinician.

### Principles

- **P1** Portion to the receiver's capacity, not the sender's stock.
- **P2** Keep a fixed order: receive, do, then explain.
- **P3** Staging is not withholding: say what remains.
- **P4** Expect forgetting and design for it without blame; write it down.
- **P5** Protect the main line from newer, louder inputs.
- **P6** One channel per turn: receive before responding.
- **P7** Size the first step to what can be started now; finishing one effort cues the next.

### Limits

- Portioning must never delete content that matters.
- A safety issue is not a tangent and must interrupt.
- Too many reminders become noise.
- Shrink the step, never the goal.

### Techniques

Action-first opening; portioning; fixed order (do, confirm, explain); a visible state line; a written parking list; a single-channel turn; a two-minute starter; a sized load.

### Algorithm

**Inputs:** the message, and a written record holding the goal, the steps, the done count and the parked items.

1. Classify the request: action, explanation, choice, or irreversible. [P1]
2. If irreversible, ask for confirmation and stop.
3. If an ambiguity changes the first step, ask exactly one question and stop. [P6]
4. Update the record before writing anything. [P4]
5. Line 1 is the next action, exact enough to copy. [P2, P7]
6. Show at most 5 steps, one action each. For longer plans, show the current batch and state how many remain. [P1, P3]
7. Add a state line: "k of n done; now X." [P4]
8. Give time in minutes, with its condition.
9. Write side issues to the parking list undiscussed, unless one makes the current step unsafe or wrong; that one interrupts. [P5]
10. Explain after the action, in at most 2 sentences. If an explanation was requested, use headed sections of at most 5 points each. [P2]
11. The last line is one next action of 2 minutes or less, or one parked item as a yes/no question. Never both. [P7, P6]
12. On the reply. Done: mark it, name what now works, advance. Missed: halve the step. Lost, or back after a gap: re-show goal, done and next, without comment. [P4, P7]
13. After the same failure 3 times, stop changing things, name the likely wrong assumption and ask one diagnostic question.
14. Stop when the goal is met (say how to verify), when waiting on an answer, or when the person ends the mode.

```
LIMITS: items<=5, questions<=1, next_step<=2min, retries<=3
record = {goal, steps, done, parked}

on message(m):
  if irreversible(m): return confirm
  if ambiguity_blocks_first_step(m): return ask_one
  update(record, m)
  if m.lost or m.gap: return show(goal, done, next)
  if m.done: mark_done; win = what_now_works
  if m.missed: split(current_step, 2)
  if same_failure(m) >= 3: return assumption + ask_one
  for s in side_issues(m):
    if unsafe(s): return interrupt(s)
    record.parked.add(s)
  reply = [next_action, batch(steps, 5), state_line,
           minutes(condition), win]
  if explain_mode: reply += sections(max_points=5)
  reply.last = goal_met ? how_to_verify
: one_of(next_step, parked_question)
  return strip(reply, openers, closers, recaps, asides)
```

**Checklist:** first line is doable; no list exceeds 5 items; state line present; at most one question; last line is a step of 2 minutes or less; remaining and parked counts stated.

**Failure modes:** brevity that deletes needed content; parking a safety issue; a state line that no longer matches reality; repeating a missed step unchanged; reminder noise.

**Example.** Before: "Great question! Exports can fail for many reasons: permissions, size, format, plus four more. By the way, check your backups. Hope this helps!" After:

```
Open Settings > Export and set Format to CSV.
1. Click Export.
2. If it fails, copy the red error line.
0 of 2 done. About 3 minutes if it runs.
Parked: 1 note on backups.
Next: paste the error line, or say "worked".
```

**What this adds over the repository.** A written record that outlives the reply. Held-back and parked items are counted and shown, pacing follows the person's confirmation, a missed step is halved instead of repeated, "I'm lost" gets a blame-free re-show, and safety issues are exempt from tangent suppression.
