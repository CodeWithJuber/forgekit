# Scope creep

Essence: the simplest thing that meets the stated need is enough, and each added specification raises the cost. Fix the date, flex the scope.

**Principles.** P1: the simplest thing that meets the need is enough. P2: a fixed budget, neither starving the work nor spending without limit. P3: piling up for rivalry distracts from the purpose. P4: finish and release one thing before the next.

**Limits.** Narrow is not careless: what you ship must fully do its one job. This is not a ban on clarifying questions.

**Steps.** Use when the release date slipped twice, the backlog grows faster than you ship, or no user has touched the product in four or more weeks.

1. Write one sentence: "For [one kind of person], do [one job] so that [one result]." [P1]
2. Define done as a user test: that person completes the job end to end in one sitting. List the 3 to 7 steps on that path. [P1]
3. Fix a date 2 to 6 weeks out. Date fixed, scope flexible. [P2]
4. Sort every item: Must (job impossible without it), Later, Never. Musts must sit on the step-2 path and fit in 60 to 70 percent of the time. [P1, P2]
5. New ideas go to a dated parking list. One enters only by replacing a Must of equal size. [P2, P3]
6. Ask of each addition: "Which real user hit this wall?" Build it only if 3 or more separate users did, or one will pay for it. "A competitor has it" does not count. [P3]
7. At half-time, if under half the Musts are done, cut scope, not the date. [P2]
8. Ship, watch 5 users, then pick one next item from the parking list. [P4]
9. Stop polishing when the step-2 test passes with no blocking defect. Do not cut anything that makes the main job fail or lose data. [P2]

**Failure modes:** answering your own "what if" with features; cutting so far the core job fails; reopening finished work without user evidence.

**Example.** An invoicing tool for freelance translators ships create, send and mark-paid in 3 weeks; multi-currency waits until 4 users ask.
