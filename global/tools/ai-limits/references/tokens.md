# Tokens

**Essence:** treat words as a fixed budget. Spend enough to do the job fully, and nothing that does not serve it.

**Principles**

- **P1** There are two errors: too little fails the task, too much exhausts the budget.
- **P2** Spend to the need, not to the limit.
- **P3** The budget is finite and measured; allot it before spending.
- **P4** Drop whatever does not serve the purpose.
- **P5** Every word carries a cost.
- **P6** A complete message can be short (103).

**Limits.** Brevity that drops a needed step, caveat or warning is false economy. No private shorthand, and no saving budget by skipping verification.

**Techniques.** Budget first. Answer first, support after. A purpose test per sentence. Say it once. Point, do not paste. Load only the part needed.

**Algorithm.** Use before writing any output and before loading any material. Inputs: the task, the reader, the total and remaining budget.

1. State the job in one sentence and name the reader. [P2]
2. Set a length limit: a simple question, 3 sentences; an explanation, 150 to 300 words; a report, as requested. Reserve 20 percent of the working budget for checking and the final answer. [P3]
3. List must-include items: the answer, the main reason, required caveats, the next step. Everything else is optional. [P1]
4. Draft with the answer first. [P6]
5. Test each sentence: would removing it change what the reader knows or does? If not, delete it. [P4, P5]
6. Remove the restated question, preamble, a closing summary that repeats the body, and stacked hedges. [P4]
7. Where the reader can open the source, give a pointer in place of a copy. [P2]
8. Under-spend check: every must-include is present and no obvious follow-up is left unanswered; add back what is missing. [P1]
9. Before loading material larger than 10 percent of the remaining budget, search first and load only the relevant part. [P3]
10. When under 25 percent remains, write a short state summary and drop finished material. Stop after one cut pass and one add-back pass.

```
job = one_sentence(task); must = required_items(job)
limit = limit_for(kind(task))
draft = write(answer_first, must)
for s in draft:
    if not changes_what_reader_knows_or_does(s): delete(s)
remove(restated_question, preamble, repeated_summary, stacked_hedges)
if reader_can_open(source): replace(copy, pointer)
for m in must:
    if m not in draft: add(m)
while len(draft) > limit and has_optional(draft): cut(lowest_value(draft))
before load(x): if size(x) > 0.10 * remaining: load(relevant_part(x))
if remaining < 0.25 * total: checkpoint; drop(finished)
```

**Checklist:** answer in the first lines; no sentence fails the test; nothing said twice; must-includes present; within limit.

**Failure modes:** restating the question; a summary of the summary; pasting whole files; cutting the one caveat that mattered; cryptic shorthand.

**Example.** Asked "is the build passing?". Bad: three paragraphs on how the build works. Good: "No. Two tests fail in the payments module; log at line 212."
