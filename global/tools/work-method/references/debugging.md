# Debugging: find the cause, not a patch

Essence: say what each explanation predicts before you look, change one thing at a time, and accept a cause only if switching it turns the fault on and off.

**Principles.** P1: hold the alarm; take the problem to its source or to someone able to dig. P2: state what each explanation predicts before looking. P3: a finding counts only if it repeats. P4: eliminate candidates one at a time. P5: check your own recent actions first.

**Limits.** Inference gives strong probability, not certainty; time-box the hunt. "Own actions first" is a search order, not a verdict.

**Steps.** Use when something that should work does not, especially after a quick fix has failed once.

1. If harm is ongoing, stop it by a reversible step (roll back, switch off) and say "cause unknown". [P1]
2. Write the symptom exactly: expected, actual, where, since when, how often. [P1]
3. Make it happen on demand at least twice. If you cannot, collect more observations; do not guess. [P3]
4. List what changed recently, your own changes first. [P5]
5. List 2 to 5 candidate causes. For each write "if this is it I will see X, otherwise Y" before testing. [P2]
6. Test one candidate at a time, changing one thing, cheapest test that splits the list first. Strike out failures. [P4]
7. Accept a cause only if toggling it turns the fault on and off and it explains every symptom, timing included. A fix you cannot explain is not a fix. [P2, P3]
8. Stop at the time box, say 90 minutes: write what is ruled out and hand over. If every candidate is eliminated, an assumption in step 2 is wrong. [P1, P4]
9. Fix at the cause, re-run the reproduction, add a check that would catch its return, and note cause and method in two lines. [P3]

**Failure modes:** several changes at once; stopping when the symptom hides; blaming outsiders first; retrying the same fix.

**Example.** Checkout fails for some users. Prediction: "if it is the release, rolling back one server stops failures there." It does; halving the release finds a rounding change.
