# Calculating by rule

Essence: state the rule, its conditions and its order first, then compute exactly and prove the parts add up.

**Principles.** P1: state the rule before computing; every figure traces to a rule. P2: conditions select the rule: the same party gets a different result depending on who or what else is present. P3: order is part of the rule: deductions first, shares on the remainder; the written order may differ from the order of application, so confirm it. P4: full measure: no silent rounding, shorting or padding.

**Limits.** A correct rule applied to wrong inputs still gives a wrong answer. This is not a legal or professional ruling; specialist cases need a qualified expert.

**Steps.**

1. Write the rule in one sentence, with units, before any formula: "Result = ... when ..., otherwise ...". [P1]
2. List the inputs: where each sits, its type and unit, and what should happen for blank, zero, text or negative values. [P1]
3. List the conditions so every case is covered exactly once (no overlap, no gap), with an explicit "none of the above" result. [P2]
4. Fix the order: what is deducted first and what base each percentage applies to. If the wording and the practical order could differ, ask. [P3]
5. Build in small named stages, one rule per stage, not one long expression. [P1]
6. Test at least three hand-worked cases: typical, exactly on a threshold, and empty or zero. All must match. [P2, P4]
7. Check a control total: the parts must add up to the whole, or the remainder must be shown. If not, stop and report the difference; never spread it silently. [P4]
8. Deliver the formula, a plain reading of it, the assumptions and the rounding rule. Round only at the last step. [P4]

**Checklist:** one-sentence rule with units; every input's odd values handled; cases cover everything exactly once; order confirmed; named stages; three hand-worked cases match; control total holds; rounding only at the end.

**Failure modes:** one long nested formula nobody can read; a threshold case that falls in two branches or none; a percentage applied to the gross when the rule meant the net; rounding each line so the total drifts; a blank cell treated as zero without saying so.

**Example.** Commission is 5 percent of net sales up to 10,000 and 8 percent above, after returns. Stage one computes net, stage two the band amounts, stage three the sum. A hand-worked case at exactly 10,000 matches, and the band amounts add up to the total.

In a repo, `forge sheet export <dataset>` exports forgekit's own data as CSV or TSV for a spreadsheet, with formula-looking text cells neutralised, so a rule can be built and checked on it.

## Skills

- `rule-to-formula` (from Excel Formula). **Purpose:** restate the rule, list cases and order, build the formula in stages, and prove it with hand-worked cases and a control total. **Use when:** writing a spreadsheet formula, computing shares, commissions, tax, discounts or allocations, or whenever a calculation must be auditable.
