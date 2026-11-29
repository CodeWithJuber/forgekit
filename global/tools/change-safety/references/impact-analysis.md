# Impact analysis

**Essence:** before you act, name everyone the act will reach, directly, through others' reactions and through lasting traces. Proceed only if the honestly weighed benefit exceeds the harm and the harm is one you could repair.

**Principles**

- **P1** Name each affected party and what happens to them with and without the act.
- **P2** List benefit and harm honestly and compare their size; avoiding harm comes first.
- **P3** Trace other people's reactions, not only direct effects.
- **P4** Harm spreads through whatever is shared.
- **P5** Count what persists afterwards, down to small traces.
- **P6** Look ahead before committing, then review what you sent.

**Limits.** Foresight is partial: treat predictions as estimates and never justify serious, irreversible harm to someone on a forecast. Avoiding side effects does not cancel essential obligations; find another way to meet them.

**Techniques.** T1 affected-party table, with and without. T2 two-column ledger with size, likelihood and reversibility. T3 reaction tracing: "then what will they do?" T4 shared-hull check. T5 trace audit of what persists. T6 smallest repairable step.

**Algorithm.** Use before any change that others depend on. Inputs: the change, a dependency map, the list of owners and users, a time horizon.

1. State the change and its purpose in one sentence. If unclear, stop.
2. List what is directly touched. [P1]
3. Find dependents of each item, and repeat outward until nothing new appears or depth 3 is reached. Record unknowns. [P1, P5]
4. Add everyone who shares a resource with a touched item. [P4]
5. For each party, ask how they will react, and add those effects. [P3]
6. Add what persists: stored data, copies, habits, precedents. [P5]
7. For each party, write the outcome with and without the change, with size, likelihood and reversibility. [P1, P2]
8. Decide. Severe and irreversible harm: redesign or obtain consent. Unknowns on a critical path: investigate first. Harm equal to or above benefit: do not proceed. Otherwise take the smallest reversible step with mitigations. [P2, P6]
9. Afterwards, compare actual with predicted effects and record the misses. [P6]

```
impact(change, graph, horizon, max_depth=3):
  if not clear(change.purpose): return STOP
  affected, frontier, unknowns = {}, touched(change), []
  for d in 1..max_depth:                                   # [P1][P5]
    nxt = dependents(frontier, graph) + sharers(frontier)  # [P4]
    nxt += reactions(frontier)                             # [P3]
    unknowns += unmapped(frontier)
    if not (nxt - affected): break
    affected |= nxt; frontier = nxt
  affected |= lasting_traces(change, horizon)              # [P5]
  ledger = [(p, with(p), without(p), size, likelihood, reversible) for p in affected]
  if any_severe_irreversible(ledger): return REDESIGN_OR_CONSENT   # [P2]
  if critical(unknowns): return INVESTIGATE
  if harm(ledger) >= benefit(ledger): return DO_NOT_PROCEED
  return PROCEED(smallest_reversible_step(change), mitigations(ledger))  # [P6]
```

**Checklist:** purpose stated; dependents traced to depth 3; sharers added; reactions asked; traces listed; both columns filled; irreversible harms flagged; follow-up review scheduled.

**Failure modes:** listing only direct effects; counting benefits and skipping harms; treating unknowns as "no impact"; ignoring how people will react; never comparing forecast with outcome.

**Example.** Renaming a database column. The trace finds a nightly report, a partner export and a cached dashboard reading it, so the new name is added alongside the old instead of replacing it.
