# Rubric: what "human enough" means, as numbers

Essence: "write like a human" means nothing to a model. Eight criteria with thresholds do. Code checks six of them; you judge the last two.

**Limits.** Passing the rubric does not prove a person wrote the text, and it is not a way past AI detectors. It shows the text keeps its facts, carries no stock phrases, reads with a varied rhythm, and stays close to what the author meant. The thresholds are defaults that worked on short business prose; set a preset, or calibrate on the author's own writing, before trusting them on other genres.

**Steps.**

1. Pick a preset for the kind of text (table below).
2. Write the rewrite, by hand or with `forge humanize rewrite`.
3. Run `forge humanize check draft.md rewrite.md --preset <p> --facts facts.md`. It scores items 1–6 and prints 7–8 for you to judge.
4. Fix every failing item using [edit-library.md](edit-library.md), and run `check` again. Stop when it passes, or after three rounds; then say what still fails and why.

## The eight criteria

| # | Criterion | Threshold | Checked by |
|---|---|---|---|
| 1 | Locked facts intact | every number with its unit, name and date of the draft is still stated (with a facts file, every backed one), and none is added | `check` (facts) |
| 2 | No taboo phrases | 0 hits from [taboo-phrases.md](taboo-phrases.md) plus the project's list | `check` (banned) |
| 3 | Natural rhythm | score above the preset's minimum (4 for most) | `check` (readability) |
| 4 | Sentence length | at least 80% of sentences inside the preset's range (8–25 words for most) | `check` (readability) |
| 5 | No idle sentences | U = 0: no sentence that repeats another and adds nothing | `check` rubric |
| 6 | Backed, in the reader's words | B = 1 with a facts file; at most half the content words outside the reader's own text when one is given | `check` rubric |
| 7 | The point comes first | the first sentence says what the reader must know or do | you |
| 8 | The author would sign it | the author recognises it as theirs and would send it | you |

**Natural rhythm score**: the spread of sentence lengths divided by their mean (the coefficient of variation), scaled so that a spread of half the mean or more scores 10. Eight sentences of 15 words score 0. Lengths of 10, 20, 12, 22 and 9 words score about 8; lengths of 8, 22, 12, 25 and 9 score 10. Under three sentences there is no rhythm to measure, and the item reads n/a.

**Drift** (a gate check, not a rubric item): the share of the draft's content words that are gone from the rewrite. Too much drift means the rewrite says something else.

## Presets

| Preset | Sentence range | Rhythm above | Drift at most |
|---|---|---|---|
| general | 8–25 words | 4 | 60% |
| blog | 8–25 words | 4 | 60% |
| email | 6–22 words | 3.5 | 50% |
| docs | 8–25 words | 3 | 50% |
| social | 5–20 words | 4 | 70% |
