# Test first

Essence: fix the proof before the work, so the result judges the work and not the reverse.

See also: [verify-before-relying](../../work-method/references/verify-before-relying.md) for
writing what "correct" means and watching it pass, and
[spec-plan-build](../../work-method/references/spec-plan-build.md) for defining "finished"
first. This file adds only what comes before the build: checks written first, a run that must
fail, the smallest-step loop, and the rule for a check that has to change.

**Principles.** P1: state the pass or fail rule before looking at the evidence. P2: write the terms at the start, with a second party. P3: a claim is neither true nor false until something anyone can read has checked it. P4: never shrink the measure to fit the result.

**Limits.** A check fixed while the problem was poorly understood can be wrong; change it only openly, and before seeing results. A passing check proves only what it checks. Skip written checks only for instant, fully reversible actions.

**Steps.**

1. Write each goal as "when done, X will be observably true". [P1]
2. For each goal, write a check with a pass and a fail condition. If no outcome could show the work wrong, rewrite the check. [P3]
3. Have the requester or a second party confirm the checks before work starts. [P2]
4. Run the checks before working. They must fail: a check that already passes is not measuring the work. [P3]
5. Do the smallest piece of work that makes one check pass. Repeat. [P1]
6. Rerun all checks. On a failure, fix the work, not the check. [P4]
7. If a check must change, stop, record why, get it confirmed again and return to step 4. [P2, P4]
8. Stop when a full run passes. `forge test-select` lists the tests the change owes; `forge verify` runs the gate. [P3]

**Checklist:** every goal has a written check; a second party agreed the checks; each check failed before the work; small steps; a full green run; any changed check has a recorded reason.

**Failure modes:** writing the test after the code and calling it test-first; a check that passed before any work; editing an assertion to match the output; one large step instead of many small ones; quietly dropping a check that keeps failing.

**Example.** A report says totals are one cent out. The check "three items at 0.10 total 0.30" is written first and fails. The rounding fix makes it pass, and the full suite still passes.

## Skills

- `test-first` (from TDD). **Purpose:** write the acceptance check, watch it fail, do the work, watch it pass. **Use when:** starting a feature or bug fix, when "done" must be provable, or when someone else will rely on the result.
