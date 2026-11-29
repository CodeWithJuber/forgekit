# Verify before you rely: "almost right" output

Essence: looking right is not being right. Write what "correct" means before reading the work, then watch it pass.

**Principles.** P1: an unchecked claim plus possible harm means check before acting. P2: do not build on what you have not established. P3: test by an observable experiment, not by asking the claimant again. P4: believing it works differs from having watched it work. P5: fix the measure before weighing, and never shave it.

**Limits.** Scale checking to the cost of being wrong. Once observed true, stop re-checking.

**Steps.** Use when about to merge, ship, forward or build on work you did not watch succeed, your own included.

1. Before reading the work, write 3 to 7 checkable statements of what "correct" means, including one edge case and one "must never happen". [P5]
2. Rate the cost of being wrong. Low (reversible, affects only you): one quick check, then go. Medium: steps 3 to 6. High (hard to undo, affects others): all steps plus a second reviewer. [P1]
3. List the claims the work makes or implies. Mark each observed, inferred or assumed. [P2]
4. For every non-observed claim that matters, run something whose result you can see: execute it, feed it real input, open the cited source. [P3, P4]
5. Try to break it: one boundary input, one malformed, one large. [P3]
6. Decide. All criteria observed passing: accept. Any failure: return it with the exact failing case. Untestable claim: label it "unverified" or do not rely on it. [P2]
7. Stop when every criterion at the chosen risk level has an observed result. If three fix rounds still fail, discard the approach and restart. [P1, P5]
8. Record what was checked and what was not. [P2]

**Failure modes:** reading for plausibility instead of running; writing criteria after seeing the output; happy-path only; lowering the bar when late.

**Example.** A generated date parser is "tested and working". Criteria: leap day, empty string, timezone offset. Leap day fails when run, so it goes back with that case.
