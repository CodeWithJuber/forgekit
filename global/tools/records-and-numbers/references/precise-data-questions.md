# Asking a precise question of data

Essence: narrow the question until it has a definite answer, answer exactly that, and say plainly where the data stops.

See also: [clarify-before-building](../../work-method/references/clarify-before-building.md) for
stating assumptions, asking only questions whose answers change the work, and capping them. This
file adds the five-part question, mapping every term to a real field, minimal filters, row-count
and known-total checks, and giving the answer first.

**Principles.** P1: answer in terms of what the asker needs to do with the answer. P2: split a compound question and answer each part. P3: add no specification beyond need; each extra condition narrows the result and can make the task harder. P4: say where knowledge stops, and wait instead of guessing.

**Limits.** The source states no separate limits for this method. One limit is plain all the same: a query can only answer from the data that exists, so a precise question asked of incomplete or wrongly recorded data still gets a wrong answer, however clean the query. Telling a needless question from a needed clarification also stays a judgement call.

**Steps.**

1. Restate the question in one sentence naming five things: the measure, the population, the time window, the grouping, and the form of the answer (one number, a list, a table). [P1]
2. Mark each of the five as given, assumed or missing. If a missing one would change the answer, ask one short question (three at most); otherwise state the assumption and continue. [P4]
3. Map every term to actual fields and define loose words ("active", "customer", "revenue"). If no field holds it, say the data cannot answer it and offer the nearest answerable question. Never invent a field. [P4]
4. Split compound questions into separate queries. [P2]
5. Write the query with only the filters the question requires. List every filter and join in plain words; add nothing "to be safe". [P3]
6. Check row counts before and after joins, blanks, date boundaries, and the total against a known figure. [P4]
7. If the result is empty or more than ten times off a known figure, do not present it; go back to steps 3 and 5. [P4]
8. Give the answer first, in the form asked, then the assumptions, then at most one adjacent fact if it changes the decision. [P1]

For forgekit's own datasets, `forge data add <name> --dataset <d> --group <field> --metric <m>` saves a named count, sum or average per group, and `forge data run <name>` computes it.

**Checklist:** five parts named; each given, assumed or missing; every term mapped to a field; compound questions split; filters listed in plain words; counts and a known total checked; answer first.

**Failure modes:** a guessed column name; "customers" counted as accounts in one place and people in another; a join that silently doubles rows; a "to be safe" filter that drops a third of the data; a long preamble before the number.

**Example.** "How many active customers did we have last quarter?" becomes: count of distinct accounts, with a paid invoice, in the calendar quarter just ended, no grouping, one number. "Active" is mapped to "paid invoice in the window", stated as an assumption, and the total is checked against the finance report.

## Skills

- `question-to-query` (from SQL Generator). **Purpose:** pin the five parts of a question, map them to real fields, write the minimal query, check it, and never invent a field. **Use when:** someone asks a data question in plain language, or a database query or report filter needs writing or review.
