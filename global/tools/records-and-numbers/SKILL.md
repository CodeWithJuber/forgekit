---
name: records-and-numbers
description: Methods for records and numbers that must add up. Use to file a batch of invoices, receipts or bills, or tidy a messy folder, with a control total and a reversible move log; to turn a business rule into an auditable spreadsheet formula; to turn a plain-language data question into a precise query that invents no field; or to judge an A/B test, or a chart offered as evidence, without calling a winner early.
---

# records-and-numbers — file it, compute it, query it, compare it

Four methods for records and figures people will act on. Pick the one row that fits, open its
file, and follow its steps in order. The `[Pn]` tags in each file point to that method's
principles.

| Situation | Open | In one line | Forgekit |
| --- | --- | --- | --- |
| A batch of invoices or receipts needs filing, or a folder or drive is disordered | [references/organising-records.md](references/organising-records.md) | Count everything first, agree the scheme, mark unreadable fields unknown, move reversibly, and reconcile the count before reporting. | — |
| A formula or calculation must be right and auditable | [references/calculating-by-rule.md](references/calculating-by-rule.md) | Rule in one sentence first, every case covered once, order of application fixed, built in stages, proved by hand-worked cases and a control total. | `forge sheet` |
| Someone asks a data question in plain words, or a query needs writing or review | [references/precise-data-questions.md](references/precise-data-questions.md) | Pin the five parts of the question, map each term to a real field, add only the filters it needs, check counts, answer first. | `forge data` |
| Two options are compared, a test is about to be called early, or a chart is offered as proof | [references/comparing-options.md](references/comparing-options.md) | Fix the measure and the finishing line first, check the data is sound, compare rates with uncertainty, give one of four verdicts. | `forge decide` |

`forge sheet` and `forge data` work on forgekit's own datasets (sessions, spend, verify results,
ledger, decisions): `forge sheet` exports them for a spreadsheet with formula-looking cells
neutralised, and `forge data` keeps named views of a count, sum or average per group.

## Skills

Skill names and their "Use when" triggers are proposed; the source gives neither. Each method
file names the label every skill was drawn from.

| Skill | Method | What it does |
| --- | --- | --- |
| `invoice-intake` | [Organising records](references/organising-records.md) | Extract fixed fields from each record, file by a stated rule, flag unreadable items, reconcile counts and totals. |
| `file-organizer` | [Organising records](references/organising-records.md) | Inventory, agree a scheme, move reversibly, finish with a master index and an exceptions list. |
| `rule-to-formula` | [Calculating by rule](references/calculating-by-rule.md) | Restate the rule, list cases and order, build in stages, prove with hand-worked cases and a control total. |
| `question-to-query` | [Precise data questions](references/precise-data-questions.md) | Pin the five parts of a question, map them to real fields, write the minimal query, check it. |
| `ab-test-verdict` | [Comparing options](references/comparing-options.md) | A preset measure and stopping rule, soundness checks, rates with uncertainty, a four-way verdict. |
| `figures-explainer` | [Comparing options](references/comparing-options.md) | The base, period, change and noise of each figure, and what the display cannot tell you. Also in source-knowledge. |

## Shared rules

- **Pick one method.** If two seem to fit, take the one whose "use when" names your situation
  most exactly; the others stay closed.
- **Totals must reconcile.** Items in equal items out; parts add up to the whole. If they do
  not, stop and find the difference before reporting. Never spread it silently.
- **Unknown beats guessed.** A field you cannot read, a term no column holds, or a sample too
  small to judge is reported as such.
- **Not professional advice.** Tax, legal, accounting and medical cases need a qualified expert;
  these methods make the working checkable, not authoritative.

## Sources

The methods are rewritten as general procedures with principles, limits and stop rules.
Figures such as ten categories per level, 100 events per option and two full weeks are common
practice, not derived rules.
