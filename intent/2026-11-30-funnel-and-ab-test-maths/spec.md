# Spec: Funnel and A/B test maths

## Requirements

- **FR-001**: `normalQuantile(p)` returns the standard normal quantile by Wichura's AS 241 (PPND16). At p = 0.5, 0.975, 0.95, 0.9, 0.8, 0.999, 0.999999, 0.3, 0.0749, 0.0751, 1e-4, 1e-10, 1e-20, 1e-100 and 1e-300 it is within 1e-9 of the value computed with mpmath 1.3.0 at 40 to 60 digits (relative error for |z| > 1); `normalQuantile(1 - p) === -normalQuantile(p)` within 1e-14 for p a power of two (so 1 - p is exact); a `p` outside (0, 1) or NaN throws a RangeError, and a `p` that is not a number throws a TypeError.
- **FR-002**: `gammaP(a, x)` and `gammaQ(a, x)` are the regularized lower and upper incomplete gamma functions (DLMF 8.2.4), computed by the series (DLMF 8.7.1) when x < a + 1 and by the continued fraction (DLMF 8.9.2, even contraction, modified Lentz) otherwise. `chiSquareUpper(x, df)` is `gammaQ(df / 2, x / 2)`. For df = 2 it equals `exp(-x/2)` and for df = 4 `exp(-x/2)(1 + x/2)`, within 1e-12 relative, for x in {0.01, 1, 5.99, 20, 80}; for df = 1 at x = z^2 with z = `normalQuantile(1 - q/2)` it equals q within 1e-12 relative for q in {0.5, 0.05, 1e-3, 1e-8}; at 14 (df, x) points it is within 1e-10 relative of mpmath; `gammaP + gammaQ = 1` within 1e-14. `a` not finite and above 0, or `x` not finite and at least 0, throws.
- **FR-003**: `sampleSize({ baseline, mde, relative = true, alpha = 0.05, power = 0.8, ratio = 1 })` returns visitors per arm for a two-sided two-proportion z test (normal approximation, no continuity correction): with R = nB/nA, w1 = 1/(1+R), w2 = R/(1+R), p̄ = w1 pA + w2 pB, total N = (z(1-α/2) √(p̄(1-p̄)) + z(power) √(w2 pA(1-pA) + w1 pB(1-pB)))² / (w1 w2 (pB - pA)²), exact nA = N w1, nB = N w2, each rounded up. pB = baseline (1 + mde) when `relative`, else baseline + mde. It reproduces R's `power.prop.test` examples (pA 0.5, pB 0.75, power 0.9: exact n = 76.7 to one decimal; pA 0.5, pB 0.501, α 0.001, power 0.9: n rounds to 10451937) and Stata's `power twoproportions` example 1 (pA 0.015, pB 0.001: 635 per group), and is within 1 of Stata example 5 (R = 2: N1 412, N2 824). n falls as |mde| grows and rises as power rises or α falls. A baseline, α or power outside (0, 1), a zero or non-finite mde, a pB outside (0, 1), a ratio that is not finite and above 0, or a computed size that is not finite and above 0 throws.
- **FR-004**: `srm({ observed, expected, threshold })` returns `{ statistic, df, pValue, mismatch, threshold, expectedCounts, total, warnings }` for Pearson's chi-square goodness-of-fit test: statistic Σ (O - E)² / E with E = total × w / Σw, df = arms - 1, pValue = `chiSquareUpper(statistic, df)`. It matches the scipy results on the SRM checker FAQ ([502, 498] vs [500, 500]: p = 0.8993431885613663; [600, 400]: p = 2.5396285894708634e-10) within 1e-9 relative. `mismatch` is `pValue < threshold`, threshold defaulting to `SRM_P_THRESHOLD` = 0.001 (hand-set; the value Harness FME and Kameleoon document). `expected` defaults to equal weights. A warning is added when any expected count is below `MIN_EXPECTED_COUNT` = 5 (hand-set). Fewer than 2 or more than `MAX_ARMS` = 100 arms, unequal lengths, a count that is not a safe integer in [0, `MAX_COUNT`], a weight that is not finite and above 0, or a total of 0 throws.
- **FR-005**: `compare({ a, b, alpha = 0.05 })` (each arm `{ conversions, visitors }`) returns the rates, `difference` = pB - pA with a 1 - α interval by MOVER with Wilson limits (Newcombe's 1998 hybrid score interval), `relativeLift` = pB/pA - 1 with a 1 - α interval by MOVER on the log scale with Wilson limits (Zou and Donner 2008, §3.1; `null` with a note when either arm has 0 conversions), the two-sided p-value of the pooled two-proportion z test, and `verdict` "b-better", "a-better" or "no-difference" from the difference interval. `wilsonInterval(k, n, alpha)` and `moverInterval(terms)` are exported; they reproduce Zou, Huang and Zhang's Table 3 (diet–tumour study, three contrasts) to 1e-4 and Zou and Donner's risk-ratio example (6/22 vs 112/841: 0.97 to 3.71) to 0.005.
- **FR-006**: `compare` also returns `anytime: { lower, upper, verdict, alpha }`: an anytime-valid 1 - α confidence sequence for pB - pA from per-arm bounds `anytimeLower` / `anytimeUpper` of `src/mathcore/sequential.js`, each at α/4, with the hand-set mix `CONVERSION_MIX` (bet fractions 2^0 … 2^-15, equal weights). `verdict` is "b-better" when lower > 0, "a-better" when upper < 0, else "keep-running". In a seeded simulation of 100 A/A tests (p = 0.1, 300 visitors per arm per day, 12 daily looks), the anytime verdict is wrong in at most 5% of tests, while the fixed-sample verdict read at every look is wrong in more than 10%. A gap that the fixed-sample interval calls on one look (500/10000 against 600/10000) is "keep-running" for the anytime verdict.
- **FR-007**: `funnel(steps, { alpha = 0.05 })` takes `[{ name, count }]` and returns, per step after the first, the step conversion (count / previous count) and the conversion from the first step, each with a two-sided 1 - α Clopper–Pearson interval (`cpLower` and `cpUpper` at α/2), the people lost, and `overall`; `biggestDrop` names the step with the lowest step conversion (the earliest on a tie), or `null` when no step loses anyone. Fewer than 2 or more than `MAX_FUNNEL_STEPS` = 50 steps, a name that is not a non-empty string of at most `MAX_NAME_LENGTH` = 200 characters, a count that is not a safe integer in [0, `MAX_COUNT`], a first count of 0, or a count higher than the step before throws, naming the step.
- **FR-008**: `lintUtm(urls)` checks marketing links. Per URL: not a string, longer than `MAX_URL_LENGTH` = 4096 (hand-set), not parsable by `new URL`, or not http/https is an error; a missing `utm_source`, `utm_medium` or `utm_campaign` is an error (GA4: "you should always use" them); an empty value, a repeated utm key, a `utm_*` key outside GA4's nine documented names, a key that matches a documented name only when lower-cased, whitespace in a decoded value, a raw value character outside RFC 3986 query characters, or a broken percent escape is a warning. Across URLs: values of one key that are equal ignoring case but spelled differently are a warning (GA4: values are case sensitive); one `utm_campaign` value used with more than one `utm_source` is info. More than `MAX_URLS` = 10000 URLs, or a non-array input, throws. No user string is compiled as a RegExp; keys such as `__proto__` are ordinary keys.
- **FR-009**: Every count is checked as a safe integer in [0, `MAX_COUNT` = 1e9] (hand-set), conversions as at most visitors, visitors as above 0, and every probability (baseline, alpha, power, threshold) as a number in (0, 1); a failure throws a TypeError or RangeError whose message names the field. Non-number inputs such as strings, `NaN`, `Infinity`, `null` and objects are refused, never coerced.
- **FR-010**: `src/experiment.js` imports only `./mathcore/stats.js` and `./mathcore/sequential.js` (no `node:` module), and two calls with the same input return deep-equal output.

## Design

One pure module, `src/experiment.js`, in the feature layer; it imports two core modules and no I/O.

**Normal quantile.** Wichura, "Algorithm AS 241: The Percentage Points of the Normal Distribution",
Applied Statistics 37(3), 1988, 477–484. Three rational approximations: |p - 0.5| ≤ 0.425 uses
r = 0.180625 - q²; otherwise r = √(-ln min(p, 1 - p)), with one set for r ≤ 5 (shift 1.6) and one
beyond (shift 5). The coefficients are transcribed from the StatLib listing
(http://lib.stat.cmu.edu/apstat/241, read 2026-11-30), whose header states accuracy of about 1 part
in 10^16, and cross-checked digit for digit against CPython 3.12's `statistics._normal_dist_inv_cdf`,
which implements the same algorithm. Chosen over Acklam's algorithm because the stated accuracy
of AS 241 is far inside the 1e-9 target with no refinement step (Acklam's own page could not be
read, so its accuracy is not claimed here).

**Incomplete gamma.** P(a, x) = γ(a, x)/Γ(a), Q = 1 - P (DLMF 8.2.4–8.2.5,
https://dlmf.nist.gov/8.2, read 2026-11-30). Series from DLMF 8.7.1 (https://dlmf.nist.gov/8.7):
P(a, x) = x^a e^-x / Γ(a + 1) × Σ x^k / ((a + 1)…(a + k)). Continued fraction from DLMF 8.9.2
(https://dlmf.nist.gov/8.9), in the even-contracted form evaluated by the modified Lentz method.
The switch at x = a + 1 follows Press, Teukolsky, Vetterling and Flannery, Numerical Recipes in C,
2nd edition, §6.2 (the rule as stated in the RSI IDL 5.0 `IGAMMA.PRO` header, which is built on
that section, read 2026-11-30). `logGamma` comes from `src/mathcore/stats.js`. The chi-square
upper tail is Q(ν/2, x/2) (NIST/SEMATECH e-Handbook §1.3.6.6.6,
https://www.itl.nist.gov/div898/handbook/eda/section3/eda3666.htm, read 2026-11-30).

**Sample size.** The pooled-variance normal-approximation formula for a two-sided test of two
independent proportions with allocation ratio R, as printed in Stata's "power twoproportions"
manual, Methods and formulas, equation (2), which states it is based on Fleiss, Levin and Paik,
Statistical Methods for Rates and Proportions, 3rd ed., 2003
(https://www.stata.com/manuals/pss-2powertwoproportions.pdf, read 2026-11-30), with z(1-α/2) in
place of z(1-α) for the two-sided test. With R = 1 it is exactly R's `power.prop.test` with
`strict = FALSE`, whose power expression uses `sqrt((p1 + p2) * (1 - (p1 + p2)/2))` for the pooled
term (`src/library/stats/R/power.R` in r-source, read 2026-11-30). Like both, it ignores rejection
in the wrong direction, which changes n by less than one visitor unless the effect is tiny. The
group named `baseline` is A (control); `ratio` is nB/nA.

**SRM.** Pearson chi-square goodness of fit against the planned weights. The flag threshold
0.001 is hand-set; it matches the documented threshold of Harness FME ("If the resulting p-value is
less than 0.001, we flag a sample ratio mismatch",
https://developer.harness.io/feature-management-experimentation/use-fme/experimentation/experiment-results/analyzing-experiment-results/sample-ratio-check)
and Kameleoon (https://docs.kameleoon.com/user-manual/experiment-analytics/statistical-methods/sample-ratio-mismatch.md),
both read 2026-11-30. Others differ: Microsoft's Experimentation Platform uses p < 0.0005
(https://www.microsoft.com/en-us/research/articles/diagnosing-sample-ratio-mismatch-in-a-b-testing/,
14 Sep 2020) and Lukas Vermeer's SRM checker used 0.01 (https://lukasvermeer.nl/srm/docs/faq/).
A caller can pass its own `threshold`.

**Fixed-sample comparison.** Wilson's score interval for each arm, as written in Zou, Huang and
Zhang, "A note on confidence interval estimation for a linear function of binomial proportions",
Computational Statistics and Data Analysis 53, 2009, 1080–1085, equation for (l_i, u_i). The
difference uses the MOVER limits L = θ̂ - √Σ(c θ̂ - min(c l, c u))², U = θ̂ + √Σ(c θ̂ - max(c l, c u))²
(their equation 2); for c = (1, -1) this is the interval "applied by Newcombe (1998a)", in Zou,
Huang and Zhang's words: the "computationally simple hybrid procedure based on the Wilson (1927)
score method" that Newcombe recommended, in Donner and Zou's (Biometrics 58, 2002) summary in the
same compilation. Newcombe's paper (Statistics in Medicine 17, 873–890) itself could not be read. The relative lift uses the same construction on log pB and
log pA (Zou and Donner, "Construction of confidence limits about effect measures: a general
approach", Statistics in Medicine 27, 2008, 1693–1702, §3.1), then subtracts 1. Both papers were
read in the compilation at https://publish.uwo.ca/~gzou2/10MOVERs.pdf (2026-11-30). The p-value
is the pooled z test (Stata manual, same page as above), computed as the chi-square upper tail of
z² with one degree of freedom, so no separate normal CDF is needed. The verdict comes from the
interval, not the p-value; the two can disagree when an effect sits on the edge.

**Anytime-valid comparison.** `src/mathcore/sequential.js` gives, for one 0/1 stream, bounds
that hold at every time at once (Ville's inequality). Its `CanaryTest` needs matched pairs in
arrival order; aggregate counts do not say which A visitor pairs with which B visitor, and a
pairing chosen anew at each look would not be one process, so it does not fit. Instead each arm
is its own stream: with lower and upper bounds for each arm at α/4, all four hold at every time
with probability at least 1 - α (union bound), so [L_B - U_A, U_B - L_A] is an anytime-valid
interval for pB - pA. The wealth after s successes and f failures depends only on the counts, so a
daily look at cumulative counts reads the same process. `DEFAULT_MIX` bets at least a quarter of
the range, which makes the lower bound for a 5% rate useless (about 0.001 after 10000 visitors), so
the module passes its own fixed `CONVERSION_MIX`: bet fractions 2^-k for k = 0 … 15 with weight
1/16 each. Hand-set; in a probe on 2026-11-30, its half-width at α/4 was 1.66 to 1.71 times the
fixed-sample z half-width for rates 0.002 to 0.9 and 10^3 to 10^7 visitors.

**Funnel.** Step conversion k_i / k_{i-1} and conversion from the first step k_i / k_0, each with a
two-sided Clopper–Pearson interval from `cpLower(k, n, α/2)` and `cpUpper(k, n, α/2)`. A funnel
whose count rises is refused: it means the steps do not count the same people.

**UTM lint.** The documented parameter names and the "always use" rule come from Google Analytics
Help, "URL builders: Collect campaign data with custom URLs"
(https://support.google.com/analytics/answer/10917952, read 2026-11-30): utm_id, utm_source,
utm_medium, utm_campaign, utm_source_platform, utm_term, utm_content, utm_creative_format,
utm_marketing_tactic; "you should always use utm_source, utm_medium, and utm_campaign"; "Parameter
values are case sensitive, e.g. utm_source=google is different from utm_source=Google". The raw
query is split by hand from the input string (after `new URL` accepts it), because `new URL`
re-encodes spaces and would hide them. Allowed raw characters in a value are RFC 3986 query
characters (§3.4 `query`, §3.3 `pchar`, §2.2 `sub-delims`, §2.3 `unreserved`,
https://www.rfc-editor.org/rfc/rfc3986, read 2026-11-30); `&` cannot appear in a value because it
separates the pairs, and `%` is checked as an escape on its own. `+` decodes to a space, as in
form encoding.

**Output shapes.**
- `sampleSize` → `{ pA, pB, difference, relativeDifference, alpha, power, ratio, perArm: { a, b }, total, exact: { a, b }, method }`
- `srm` → `{ statistic, df, pValue, mismatch, threshold, expectedCounts, total, warnings }`
- `compare` → `{ a: { conversions, visitors, rate }, b: {…}, alpha, difference: { estimate, lower, upper }, relativeLift: { estimate, lower, upper } | null, notes, pValue, verdict, anytime: { lower, upper, verdict, alpha }, method }`
- `funnel` → `{ alpha, steps: [{ name, count, lost, fromPrevious: { rate, lower, upper } | null, fromStart: { rate, lower, upper } }], overall: { rate, lower, upper }, biggestDrop: { index, name, rate, lost } | null }`
- `lintUtm` → `{ urls: [{ index, issues: [{ code, severity, key?, value?, message }] }], findings: [{ code, severity, key, values?, sources?, campaign?, indexes, message }], counts: { error, warn, info }, ok }`

## Areas of concern

- **Normal approximation in the sample size.** For a very low baseline (under 1%) with a small
  absolute effect the approximation is rough; the result says which formula was used. A
  continuity correction or an exact test would need more visitors; neither is applied.
- **Conversion lag breaks the anytime guarantee in practice.** The guarantee assumes each counted
  visitor's outcome is known when the visitor is counted. Visitors who convert days later make
  early looks undercount; the caller should count only visitors whose conversion window has
  closed. Stated in the module comment.
- **Changing rates.** Both fixed and anytime intervals assume a constant rate per arm. A novelty
  effect or a weekday cycle breaks that; the anytime bound is then about the average so far only
  in a loose sense.
- **Union bound is conservative.** The anytime interval uses α/4 per bound and adds the two
  arms' half-widths instead of combining them in quadrature, so it is about 2.7 times as wide as
  the fixed-sample interval for the difference (2.70 to 2.73 at 10^3 to 10^5 visitors per arm,
  probe 2026-11-30). In the A/A simulation it was never wrong (0 of 100), against 29 of 100 for
  the fixed-sample verdict read daily. That is the price of daily peeking.
- **SRM threshold is a convention.** 0.001 is hand-set; vendors use 0.0005 to 0.01. A caller can
  pass its own.
- **UTM rules are partly judgement.** A campaign that runs on several sources is often intended;
  that finding is "info", not a warning. Key-name case is flagged because GA4 documents the names
  in lower case; the page does not say whether upper-case keys are read.
- **incomplete gamma placement.** `gammaP`/`gammaQ` belong next to `logGamma` in
  `src/mathcore/stats.js`, which this unit may not edit; the coordinator may move them later.
- **Clopper–Pearson limit.** The bisection in `src/mathcore/stats.js` stops converging between
  4e9 and 1e12 trials (probe, 2026-11-30); `MAX_COUNT` = 1e9 keeps every count well inside it.

## Clarifications

- 2026-11-30: Q which arm is the baseline in `sampleSize` → A arm A (control); `ratio` is nB/nA, the same as Stata's `nratio` with group 1 as control.
- 2026-11-30: Q what is the "biggest drop-off" → A the step with the lowest step conversion (largest share of people lost), the earliest on a tie; `lost` per step gives the absolute numbers.
- 2026-11-30: Q can `sequential.js` give a two-sample verdict → A yes, by per-arm confidence sequences joined with a union bound; `CanaryTest` is not used because aggregate counts carry no pairing.
- 2026-11-30: Q is the incomplete gamma placed in mathcore → A no, `src/mathcore/*` is read-only for this unit; it lives in `src/experiment.js` and imports `logGamma`.
- 2026-11-30: Q the PDF text of Zou, Huang and Zhang's Table 3 drops some minus signs → A the contrasts are (1, -1, -1, 1) for the interaction and the Fiber upper limit is -0.0375; both follow from the printed estimates and the other limits.
