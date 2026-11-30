# Spec: Choose decision engine

## Requirements

- **FR-001**: `mulberry32(seed)` in `src/mathcore/sample.js` returns a generator of draws in [0, 1) whose first 1000 draws equal those of the existing copies (`test/_prng.js`, `src/ladder.js`) for seeds 0, 1 and 42; a seed that is not a finite number throws.
- **FR-002**: `gammaSample(shape, random)` draws from Gamma(shape, 1) by Marsaglia and Tsang (2000), with their boost for shape < 1; over 20000 draws the mean and the variance are each within 5 standard errors of `shape`, for shapes 0.3, 1, 2.5 and 9. A shape that is not a finite number above 0, or a `random` that is not a function, throws.
- **FR-003**: `dirichletSample(alphas, random)` returns a vector whose entries are at least 0 and sum to 1 within 1e-12; over 20000 draws each entry's mean is within 5 standard errors of `alpha_i / sum(alpha)`. An empty or non-array `alphas`, or an entry that is not a finite number above 0, throws.
- **FR-004**: `resolveDecision(decision, catalog?)` returns `{ options, criteria }`. Answers map through `catalog.questions`; a criterion named by several answers takes the highest stated weight and is a must if any answer says so; an entry with no weight gets 3 (hand-set, the middle of 1 to 5). An entry in `decision.criteria` replaces the answer-derived entry for that id. An unknown option, question, answer or criterion id, a rating for an unknown option, or a weight outside 1 to 5 throws an error whose message names the id. Every lookup by id reads own properties only, so an id such as `__proto__`, `constructor` or `toString` is an ordinary id: it never picks up a rating, fact or definition from `Object.prototype`.
- **FR-005**: A must on a boolean criterion removes every option whose value is not the good one (true, or false when `higherIsBetter` is false). A must whose fact is missing removes the option with reason `"unknown"`. A must on a number criterion removes an option only when its fact is missing. Each failure is one `eliminated` entry `{ option, criterion, value, source, reason }`.
- **FR-006**: For the options still in play, a boolean is 1 or 0 (swapped when `higherIsBetter` is false); a number is min–max scaled across those options (0.5 when all known values are equal; reversed when `higherIsBetter` is false); a missing fact gives 0 and is listed in `unknown`. The score is `sum(w_i * x_i) / sum(w_i)`, in [0, 1], and the `contributions` of an option sum to its score within 1e-12.
- **FR-007**: `robustness.flips` lists, for each criterion where one exists, the smallest signed weight change, keeping the weight within 1 to 5, past which another option scores above the leader, computed in closed form from the linear score; on a 3-option, 3-criterion case it equals a brute-force scan with step 0.001 to within 0.001, and names the same overtaking option.
- **FR-008**: `robustness.winShare` gives, for each option in play, the share of `samples` weight vectors drawn from Dirichlet(4 * w) (concentration 4, hand-set) in which it ranks first, with a tie at the top split equally; the shares sum to 1 within 1e-9.
- **FR-009**: `verdict` is `"none"` when no option is left, `"single"` when one is, `"clear"` when the leader's win share is at least 0.8 (hand-set), and `"close"` otherwise; `unknownInLeader` lists the leader's criteria that have no fact (an empty list when no option is left), so a verdict that rests partly on missing facts says so; `trial` is the catalog's `trial` string, or null.
- **FR-010**: `decision.ratings[option][criterion]` (a number, the person's own score) replaces that option's fact for the criterion, makes a criterion with no catalog definition a number criterion where higher is better, and is listed in the option's ranking entry under `own`. A rating for a criterion that has no weight in the decision throws.
- **FR-011**: Two calls of `choose()` with the same decision, catalog, `samples` and `seed` return deep-equal output, and `src/choose.js` and `src/mathcore/sample.js` import no `node:fs`, `node:net`, `node:http`, `node:https` or `node:child_process` module (a test reads their import lines).

## Design

Two modules, both pure (no I/O, no clock, no global random):

- `src/mathcore/sample.js` — the sampler. `mulberry32` is the same generator as the three copies
  already in the code, so it can replace them later. `gammaSample` is Marsaglia–Tsang (ACM TOMS
  26(3), 2000): for shape `a >= 1`, `d = a - 1/3`, `c = 1/sqrt(9d)`, draw a standard normal `x`
  (Box–Muller, 1958), `v = (1 + c x)^3`, accept by the squeeze `u < 1 - 0.0331 x^4` or by
  `log u < x^2/2 + d(1 - v + log v)`. For `a < 1` it uses the paper's boost
  `Gamma(a) = Gamma(a + 1) * U^(1/a)`. Internally the draw is kept as a logarithm, so
  `dirichletSample` (normalised gamma draws) cannot divide by zero when a tiny shape underflows.
- `src/choose.js` — the engine. Exports `resolveDecision`, `choose` and the hand-set constants
  `DEFAULT_WEIGHT` (3), `CONCENTRATION` (4) and `CLEAR_SHARE` (0.8).

**Resolving.** Options come from `decision.options` (catalog ids, or inline `{ id, name, facts }`), or
all catalog options when the decision lists none. Criteria come from the answers, then
`decision.criteria`, in that order, an explicit entry keeping the position of the answer entry it
replaces. A criterion's type comes from `catalog.criteria`; without a definition, a rated criterion
is a number where higher is better, and an inline-only criterion takes the type of its values
(booleans or numbers; a mix throws) with higher better. A fact whose `value` is `null` is missing.
A fact whose value does not match the criterion's type throws, naming option and criterion.

**Scoring.** `x_ik` is the scaled value of option i on criterion k (see FR-006); weights `w_k` are the
resolved 1-to-5 weights. `S_i = sum_k w_k x_ik`, `W = sum_k w_k`, score `S_i / W`. The ranking sorts
by score, highest first, and keeps input order on a tie; the leader L is the first entry.

**Flips, in closed form.** Change one weight `w_k` by `d`. Option o's score becomes
`(S_o + d x_ok) / (W + d)` and `W + d > 0`, so o is above L exactly when
`(S_o - S_L) + d (x_ok - x_Lk) > 0`. With `D = S_L - S_o >= 0` and `g = x_ok - x_Lk`, that is
`d > D/g` when `g > 0` and `d < D/g` when `g < 0`; `g = 0` never flips. The threshold `D/g` is
feasible when the open side of it meets `[1 - w_k, 5 - w_k]`. For each criterion the entry is the
feasible threshold of smallest size over all other options; when two options share it, the one
that rises faster past it (larger `x_ok` when raising, smaller when lowering) is `to`, then input
order. `weightChange` is that threshold: at it the two tie, and any change past it puts `to`
above `from`. Entries are sorted by `|weightChange|`, smallest first, then criterion order.

**Win share.** Each of `samples` draws is a weight vector from Dirichlet(`CONCENTRATION * w`), from
`mulberry32(seed)`. Its mean is the stated weights; `CONCENTRATION` is hand-set to 4 so that a
sampled weight share moves by about one point of the 1-to-5 scale (one standard deviation of a
share p is `sqrt(p(1-p)/(4W + 1))`, within 10% of `(1 - p)/W`, the move of one scale point, for 3
to 5 criteria all weighted 3). The scaled values stay fixed. The option with the highest sampled score wins
the draw; options within 1e-12 of the top split it equally. The draws are taken in criterion order
(answers first, then explicit criteria), so listing the same criteria in another order gives
another Monte Carlo stream and slightly different shares; one input in one order always gives the
same shares for a seed.

**Output.**
`{ eliminated, ranking: [{ option, score, contributions, unknown, own }], robustness: { flips, winShare, samples, seed }, verdict, unknownInLeader, trial }`.
`own` lists the criteria whose value is the person's rating, so the command can say so.
`unknownInLeader` is the leader's `unknown` list, repeated beside the verdict. The verdict
cannot account for these: filling in a missing number can move the min–max range and change
other options' scaled values too, so the command shows them next to the verdict rather than
treating a "clear" pick with unknowns as settled.

## Areas of concern

- **Weights are ordinal numbers used as ratios.** A 4 is treated as twice a 2. The flips and the win
  share exist to show how much the pick depends on that; the verdict is "close" when it does.
- **Scaling depends on the set.** Min–max scaling across the options in play means adding or
  removing an option can change the order of two others (rank reversal). Stated in the spec; the
  catalog fixes the set for a category.
- **A missing fact scores 0.** That favours options with known facts. Each ranking entry lists its
  unknowns so the person can fill them; the engine never guesses a value.
- **A number must has no threshold.** The contract has no bound for a number, so a number must
  only asks that the fact be known.
- **Win share covers the weights, not the facts.** A wrong or stale fact is not sampled; each fact
  keeps its `source` and `checked` date, and the command shows them.
- **Hand-set constants.** `DEFAULT_WEIGHT` 3, `CONCENTRATION` 4 and `CLEAR_SHARE` 0.8 are hand-set,
  not calibrated; each is labelled so in the code.

## Clarifications

- 2026-11-30: Q what does a must on a number criterion check → A only that the fact is known; the contract has no threshold for numbers, and an invented one would be a hidden rule.
- 2026-11-30: Q a criterion named by two answers with different weights → A the highest stated weight, and must if either says must; the stricter reading of what the person said.
- 2026-11-30: Q how is "smallest weight change" reported when the change must go past a tie → A as the tie point itself, signed (positive raises the weight); any change past it flips. Brute force agrees within the scan step.
- 2026-11-30: Q where is a rating shown as the person's own → A a ranking entry's `own` list; the eliminated entries never hold a rating, because a rating is always a known number.
