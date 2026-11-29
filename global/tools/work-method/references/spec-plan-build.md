# Spec, plan, build: define, plan, then build in checked stages

Essence: settle what the work is for, what "finished" means and what the worst stretch will demand before touching it; then build in small stages, each checked, with a reserve held back.

### Principles

- **P1** Define the need, the full time span and "finished" before touching the work.
- **P2** Work to a written specification with explicit measures and tolerances.
- **P3** Split the work into small ordered stages, each resting on the last.
- **P4** Involve those affected, then decide and commit.
- **P5** Test the result against the original need, including attempts to defeat it.
- **P6** Spend sparingly and hold a reserve for the hard stretch.
- **P7** State what the plan cannot guarantee.

### Limits

- Over-planning: a good plan can be three sentences. Plan only deep enough to start the next stage.
- Planning instead of acting: resolve follows consultation directly, and the building continues under ridicule.
- Outside control: a precaution stopped one harm and not another; a tested barrier still has an end date.

### Generic method

**Use when** a job spans more than one sitting, has several parts, or a mistake is costly. Skip for small reversible tasks; [process-sizing.md](process-sizing.md) has a sizing table for how much of this process each size of work needs.

**Inputs:** the person who wants the result; known limits (time, money, tools, people); three files: SPEC, PLAN, LOG.

**Phase A: Define (writes SPEC)**

1. Write the need and who has it in one sentence. [P1]
2. Write 3 to 7 yes/no acceptance checks for "finished". [P1, P5]
3. Ask what happens at the worst point: peak load, bad input, a missing resource. Write each edge case with its expected behaviour. [P1, P6]
4. Write measures and tolerances: numbers, formats, upper and lower limits. [P2]
5. Write out-of-scope items, assumptions, and things outside your control. [P7]
6. Read it back and get a clear yes. Keep asking only while an answer would change the design or a check is untestable. Two question rounds at most; leftovers go under "unconfirmed assumptions". [P4]

**Phase B: Plan (writes PLAN)**

1. List the resources needed and who supplies each; request them now. [P4]
2. Break the spec into tasks finishable in one sitting, each with an outcome, a proving check and its dependencies. [P3, P5]
3. Order them: foundations first, biggest unknown early, irreversible steps late and flagged. [P3]
4. Leave 20 to 30 percent of time and budget unallocated; mark which tasks can be dropped. [P6]
5. Add a final task: run all acceptance checks plus one deliberate attempt to break the result. [P5]
6. Get approval, then freeze the plan. [P4]

**Phase C: Build (writes LOG)**

1. Take only the first unchecked task. [P3]
2. Do exactly what the spec says; add nothing extra. [P2]
3. Run its check. Pass: tick it and log one line (done, result, lesson). Fail: fix and re-check. [P5]
4. Stop and ask when a check fails twice, an assumption proves false, the reserve is gone, a task doubles in size, or an irreversible step is next. Log it, propose the change, and update SPEC or PLAN after approval. [P7, P4]
5. Resuming: read the three files, re-run the last passed check, continue. Never undo checked work without a logged reason. [P3]
6. Finish: run step 11 and report results with known limits and when to revisit. [P5, P7]

**Checklist:** every check testable; every edge case has an expected behaviour; every task has a check; a reserve exists; limits are written; LOG lets a stranger resume.

**Failure modes:** vague "finished"; tasks too big to check; skipped checks; scope added mid-build; endless questioning; reserve spent early; hiding limits.

**Example.** A shop moves 600 prices to a new till. SPEC: 20 sample items scan correctly; edge cases are no barcode and till offline; loyalty cards out of scope. PLAN: export, remove duplicates (count is 600), load 10, load the rest, offline test, staff trial; one spare evening. BUILD: the 10-item check fails (prices shifted one row), is fixed and passes. The offline test shows old prices, so work stops, the owner approves an added task, and the final report lists 20 of 20 plus the offline limit.

**What this adds over the original.** A worst-point question, written tolerances, a reserve, a cap on questioning, a break-it test against the original need, explicit stop conditions, a no-undo rule on resume, and a closing statement of limits.
