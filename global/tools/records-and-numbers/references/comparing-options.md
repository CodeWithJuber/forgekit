# Comparing two options on evidence

Essence: fix the measure and the finishing line in advance, wait for complete evidence, and call better only what the checked results show.

See also: [validation](../../founder-methods/references/validation.md) for writing pass or fail
before testing, never moving the line afterwards, and deciding by the written rule. This file adds
a planned sample and stopping rule, no early winner, checks that the data is sound, rates per
participant with their uncertainty, and a four-way verdict.

**Principles.** P1: better means better on the measure that matters, not more. P2: popularity and display are not evidence. P3: judge at the outcome, weighing gains against harms. P4: check the source before acting where a wrong call would hurt.

**Limits.** A test result is a probability, never final proof. The thresholds in step 2 are a common rule of thumb, not a law. More observations do strengthen evidence; the warning is only against confusing "bigger" with "better".

**Steps.**

1. Before looking at results, write down the one main measure, the smallest difference worth acting on, the planned duration and the planned number of participants per option. [P1]
2. Give no verdict until each option reaches the planned number. With no plan, require at least 100 outcome events per option and two full weeks; below that, the only verdict is "not enough data". [P4]
3. Never declare a winner because one option is ahead part-way. Stop early only for clear harm past a limit set in advance. [P3]
4. Check the data is sound: same period, same kind of audience, tracking working, no double counting. Treat a visibly uneven planned split as a broken test until explained. [P4]
5. Compare rates per participant, not totals, with the range of uncertainty. If that range includes zero difference, the result is "no clear difference". [P1]
6. Weigh gains on the main measure against costs elsewhere: refunds, complaints, speed, later drop-off. [P3]
7. Do not judge by which chart looks bigger: check the axis scale, the size of the base, and whether the result holds in the main groups. Do not hunt through groups for a win. [P2]
8. State one of four verdicts (A better, B better, no clear difference, not enough data), with the numbers and what would change the conclusion. Record it with `forge decide`. [P1, P4]

**Checklist:** measure, smallest difference, duration and sample written first; planned sample reached; no early call; data soundness checked; per-participant rates with uncertainty; costs weighed; chart axes checked; one of four verdicts with numbers.

**Failure modes:** calling it on day three; comparing raw totals from unequal groups; a truncated axis that makes 2 percent look like double; slicing by country until one slice wins; a "winner" that raised refunds.

**Example.** A new checkout page shows 4.1 percent conversion against 3.8 percent after 9 days, with 61 and 57 purchases. The plan said 100 events and two weeks, so the verdict is "not enough data", and the test runs on.

## Skills

- `ab-test-verdict` (from A/B Testing Analyzer). **Purpose:** judge two options with a preset measure and stopping rule, data soundness checks, rate comparison with uncertainty, and a four-way verdict. **Use when:** comparing two variants of a page, email, price, prompt or feature, or when someone wants to call a test early.
- `figures-explainer` (from Dashboard Insight). **Purpose here:** when reading a chart, state the base and period of each figure, what changed and by how much, what is noise, and what the display cannot tell you. **Use when:** a chart or dashboard is offered as evidence for a choice. It also serves [records into teaching](../../source-knowledge/references/records-into-teaching.md).
