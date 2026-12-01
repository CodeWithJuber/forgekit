---
name: research-method
description: Method for new research and finding ideas others miss — start from what you do not know, question inherited assumptions, look at the real system, rule out hypotheses one at a time, borrow mechanisms from other fields, and prove a small version before scaling. Use when the task is to investigate, compare approaches, find a better way, explore an unfamiliar area, or pick a research or product direction.
---

# Research method

Research stops the moment you assume you already have the full picture. This method keeps an
agent curious, grounded in observation and honest about what is proven. Match depth to the
question: a quick comparison needs steps 1, 3 and 10, not the whole drill.

## The steps

1. **Start from what you do not know.** Write two lists: what you know with proof, and what
   you only assume. Every item on the second list is a hypothesis, not a premise. Expect new
   unknowns with every answer; that is progress, not failure.
2. **Question what everyone takes for granted.** For each inherited assumption ask whether
   anyone measured it here. Respect earlier work without copying its flaws. "We always did
   it this way" is a reason to check, never a reason to keep.
3. **Look at the real thing.** Read the code, run it, measure it, open the data. Do not infer
   behaviour from names, docs or memory alone.
   - `forge evidence "<topic>"` finds existing code and cached sources first.
   - `forge ledger query "<topic>"` and `forge deja "<task>"` show what this team already
     learned and solved.
4. **Find the smallest case that preserves the problem.** Strip the question until one tiny
   case still shows it. Then add a second case that changes exactly one feature. Predictions
   that differ between the two cases are what you test.
5. **Ask what result would change your mind.** Before testing, write the observation that
   would drop each hypothesis, and the one that would confirm it. Rule candidates out one at
   a time; keep what survives every attempt to break it.
6. **Draft before you search prior work.** Write your own answer to the neutral question and
   save it. Only then look at what others did. State the exact overlap and the exact
   difference. If the search was partial, say what it covered and leave priority open.
7. **Treat established work fairly.** Run the standard method on cases it handles well and
   report where it wins or ties. Give both sides the same evidence threshold; a rival that
   loses on your case may still be right elsewhere.
8. **For stalled work, split documented from inferred.** Record the last step someone
   verified, and why it stopped. Mark a reason as documented only if a source says so; if
   there is no record, write "unknown". An inferred obstacle is a hypothesis, not a fact.
9. **Borrow from other fields.** Find a mechanism that works elsewhere and test whether its
   structure fits. Name the point where the analogy breaks.
10. **Preregister, then prove it small.** Fix the decision rule (the measure, the threshold,
    and what each outcome means) before looking at results. Run the smallest test today. If it
    fails, drop the idea without ego; if it works, measure precisely and record the numbers
    with the procedure.

When the obvious angles repeat, vary one thing per turn. Targets: the question, the
representation, the scale or time, an assumption, the measurement or observer, the mechanism.
Operations: invert it, re-express it, take an extreme case, remove or weaken a condition,
measure it another way, borrow a mechanism. Pick a pair, record which prediction now differs
and how you would see it. If the wording changed but the test did not, the angle is a
duplicate. Run a decisive test as soon as one appears.

## Make the blocker the current question

When you cannot decide something, that blocker becomes the question, with the same method.

1. Before any result, write the original question's scope, assumptions and criteria, and the
   evidence that would satisfy or count against each.
2. Write "I cannot decide ___ because ___". Save the parent question, its unfinished test and
   its evidence.
3. Give the blocker an id, its parent, a local scope, rival explanations and criteria; run the
   steps above on it. A child may open a further child. Reuse verified work with its source.
4. Each rotation changes one thing and names the changed prediction and the observation that
   separates the rivals. For interacting factors, fix the combinations in advance.
5. Rejoin the parent and re-run its saved test. A child's success alone never closes the parent.
6. The same question with the same assumptions, evidence and test is reused, not repeated. For
   a blocked branch, record the exact condition that lets it resume, and continue other branches.

Record per level, one line each: id and parent; local question and scope; criterion; rival
predictions; method and test; actual evidence; result; parent test to re-run or the resume
condition.

**Completion rule.** "All agreed criteria passed" needs evidence per criterion and the actual
parent test. A verified counterexample fully answers a false root claim. A theorem needs its
assumptions and a proof, or an exhaustive check over a stated finite domain. Empirical work
reports the effect, the uncertainty and the tested conditions. A checklist percentage measures
coverage, not the truth of an open claim. For the obstacle-to-method table, see `research-team`.

## Report shape

1. Question and scope.
2. Competing explanations.
3. The test and its result.
4. Verdict, in calibrated words (established, probable, possible, unlikely, ruled out).
5. Originality, with what the prior-work search covered.
6. A reusable note: what to try or skip next time.

Label each consequential claim `[ESTABLISHED]`, `[CONTESTED]`, `[INFERENCE]`,
`[NOVEL HYPOTHESIS]`, `[NEGATIVE RESULT]` or `[UNVERIFIED]`. Mark each test `DESIGNED`,
`EXECUTED` or `BLOCKED`; a planned or simulated test is never reported as a measurement.
Record the result with `forge remember <name> "<finding>"`, or a choice with `forge decide`.

For a genuinely open question, or one that needs guidance beyond evidence, the full method
lives in the owner's companion plugins: the `universal-frontier-research` skill (evidence
ledger, prior-art checks, kill tests, the faith-based guidance step) and `generic-deep-thinking`. Use
them when installed. For a team of specialists, see `research-team`.

## Searching, alone or as a team

- **Start wide, then narrow.** Long, specific queries return little. Begin with short, broad
  queries, read what exists, then go specific. Prefer primary sources (the project's own
  docs, the paper, the standard, the code) over pages written to rank. Drop a lead that keeps
  finding nothing.
- **Decide whether a team pays.** Split the question only if it has independent angles that
  together exceed one context window. A single fact is one agent and a few searches; a
  comparison is two to four sub-agents; deep work gets more. Never more agents than angles.
- **Brief each angle fully.** Objective, output format, tools and sources to use, and what is
  out of bounds. Start the sub-agents together.
- **Files, not retelling.** Each sub-agent writes its findings, with sources, to
  `research/<angle>.md` and hands back only the path. The lead reads the files, ties every
  claim to its source, then writes the answer, and reports what the team spent.

## Breakthrough drill (five minutes, any crowded problem)

Use this when the obvious approaches are taken and you want the one nobody is looking at.

1. **Blind spot.** Write down the annoying step, slow script, manual workaround or noisy
   artifact everyone in the field calls "just part of the job". That friction is often the
   uncrowded opportunity.
2. **Delete the biggest assumption.** List the three assumptions every current tool or paper
   makes, and cross out the biggest one. Example: "agents need a vector database to remember
   a codebase" — what if plain files and search do better with no infrastructure?
3. **Ask the opposite question.** Flip the main goal. "How do we generate code faster?"
   becomes "How do we delete most of the code so bugs have nowhere to hide?" "How do we catch
   a wrong output?" becomes "How do we make the wrong output impossible to produce?"
4. **Use what already exists.** Ask what in your environment solves most of this for free if
   you stop fighting it: the compiler, the type checker, database constraints, the test
   suite, the platform's own limits.
5. **Two-hour proof.** Shrink the idea to a toy you can run in under two hours on ten
   examples. Fail fast and drop it, or keep a reproducible result before anyone else asked
   the question.

## Habits

- Treat nothing as ordinary: ask how it started and why it works the way it does.
- Keep the two lists (proven, guessed) current as you go.
- Measure exact proportions and variables; a vague result cannot be built on.
- Filter topics by lasting benefit to the people who will use the result, not by novelty or
  hype. Flashy ideas fade quickly; useful ones remain.

## What this skill does not do

It does not replace a literature review or domain expertise, and a toy proof is not a field
result. Say which one you have.
