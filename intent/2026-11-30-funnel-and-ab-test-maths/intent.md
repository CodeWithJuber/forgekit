---
title: Funnel and A/B test maths
source: idea
status: draft
date: 2026-11-30
---

# Funnel and A/B test maths

## Problem
A marketer who plans or reads an A/B test asks the agent "how many visitors do I need", "is the
split broken", "did B win" and "where does the funnel leak". Today the agent answers from memory:
it picks a formula it half-remembers, computes a normal quantile in its head, peeks at a running
test with a fixed-sample p-value (which inflates false wins), and never checks that the traffic
split matches the plan. UTM links with "Facebook" in one place and "facebook" in another split
the reports, and nobody notices until the campaign is over. Nothing in the repository does this
maths; `src/mathcore/stats.js` and `src/mathcore/sequential.js` hold the building blocks
(log-gamma, Clopper–Pearson bounds, anytime-valid bounds) but no experiment-level functions.

## Proposed outcome
A pure module, `src/experiment.js`, that a later CLI command calls. It gives: visitors per arm for
a two-sided two-proportion test (`sampleSize`); a sample-ratio-mismatch chi-square test (`srm`);
a comparison of two arms with a confidence interval for the difference and the relative lift, a
p-value, and a second verdict that stays valid when the test is checked every day (`compare`);
step and overall funnel conversion with exact intervals and the biggest drop-off (`funnel`); and a
linter for UTM-tagged links (`lintUtm`). It is measured by `test/experiment.test.js`: published
worked examples (R `power.prop.test`, Stata `power twoproportions`, scipy chi-square results on the
SRM checker FAQ, Zou and Donner's risk-ratio example, Zou, Huang and Zhang's linear-contrast
table), closed forms (chi-square with 1, 2 and 4 degrees of freedom), and normal quantiles
computed independently to 40 digits.

## Affected users and systems
Marketers and founders who run experiments, through a future command the coordinator wires.
Code: `src/experiment.js` and `test/experiment.test.js` (both new). It imports
`src/mathcore/stats.js` and `src/mathcore/sequential.js` and does not change them.

## Constraints
- Zero runtime dependencies; Node built-ins only; no network, file system, clock or global random.
- Every threshold, limit and weight is a named, exported constant labelled hand-set.
- Every outside fact (formula, threshold convention, GA4 parameter list) cites the page that was
  read, with the date 2026-11-30.
- Inputs are untrusted: counts are checked as non-negative safe integers, probabilities as being
  in (0, 1); URLs are parsed with `new URL`, and their number and length are capped.
- `src/mathcore/*` is read-only for this unit; the regularized incomplete gamma lives in the new
  module, next to the import of `logGamma`.

## Open questions
none
