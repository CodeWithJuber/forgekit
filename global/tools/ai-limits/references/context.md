# Context

**Essence:** keep a small fixed core always in view, and bring in each further piece only when the step at hand needs it, in an order the receiver can absorb.

**Principles**

- **P1** Deliver in stages tied to the need of the moment.
- **P2** Keep a small core of unambiguous anchors and read everything else in their light.
- **P3** Take in fully and in order before acting: gather, restate, then interpret.
- **P4** Select the best of what is available; do not carry all of it.
- **P5** Route raw information to whoever can interpret it.
- **P6** Leave out detail the task does not need.

**Limits.** Staging must never hold back what is needed now: goal, constraints and safety rules go first, in full. Selection must not become cherry-picking: say what was left out and where it can be found.

**Techniques.** Core first, detail on demand. Pinned anchors, restated at intervals. Just-in-time loading. Gather, restate, then act. Best-of selection with pointers. Checkpoint and reset.

**Algorithm.** Use at task start, when briefing someone else, at each new step, and periodically in long sessions. Inputs: the task, the available material, the capacity.

1. Write the core in 10 lines or fewer: goal, constraints, definition of done, decisions made. Pin it. [P2]
2. For the current step, list the questions it must answer. [P1]
3. Sort each candidate item: needed now, include; possibly useful, keep a pointer only; not needed, exclude. [P4, P6]
4. Sufficiency test: could a capable newcomer do this step with only the core plus what is included? If not, fetch the missing piece or ask. [P1]
5. Overload test: if the included material is more than about 3 times what the step will use, keep the top-ranked items and turn the rest into pointers. [P4]
6. Order it: core, current task, supporting material, pointers. If the material is long, repeat the instruction after it. [P2, P3]
7. Before acting, restate the request and constraints in your own words. Resolve ambiguity by the core; if the core does not settle it, ask. [P3]
8. Pass raw findings to the party able to interpret them; pass conclusions with pointers to everyone else. [P5]
9. Every 10 steps, or when capacity is over 60 percent used, re-read the core, write a checkpoint summary, and drop finished detail. [P2]
10. Stop preparing when the step passes both tests; then act. On handover give the core, the state, and what was excluded and where it is.

```
core = pin(goal, constraints, done_definition, decisions)
for step in task:
    needs = questions(step)
    ctx = [core] + [i for i in candidates if answers(i, needs)]
    pointers = [ref(i) for i in candidates if maybe_useful(i)]
    if not newcomer_could_do(step, ctx): ctx += fetch_or_ask(missing(step, ctx))
    if size(ctx) > 3 * expected_use(step): ctx = [core] + top_ranked(ctx)
    order(ctx)          # core, task, support, pointers; repeat instruction if long
    restate(request, constraints)
    if ambiguous: resolve_by(core) or ask
    act(step)
    if steps_since_checkpoint >= 10 or used > 0.60: reread(core); checkpoint; drop(done_detail)
```

**Checklist:** core written and visible; step questions listed; both tests passed; instruction restated; exclusions noted with pointers.

**Failure modes:** dumping everything "just in case"; briefing with no goal or done-definition; acting before reading to the end; an early constraint forgotten by step 30; selective context that hides a problem.

**Example.** Delegating a bug fix. Bad: forward the whole 200-message thread. Good: send the goal, the constraints, the failing test, the two relevant files, and a pointer to the thread.
