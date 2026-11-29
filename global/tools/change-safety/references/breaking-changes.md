# Breaking changes: apply without breaking

**Essence:** change what others rely on in announced stages. Give the reason, have the replacement ready, keep the old path open for a counted period, honour past work, and keep a way back until the period ends.

**Principles**

- **P1** Stage the change: signal, restrict, enforce.
- **P2** Announce it, give the reason, and answer the predictable objection in advance.
- **P3** Replace with something better or equal; never remove into a void.
- **P4** No penalty for what was done under the old rule, and comply from now on.
- **P5** Give relief and an alternate path to those who cannot comply yet.
- **P6** Keep a counted window for reversal, with a limit on reversals.

**Limits.** Only the method is borrowed; the source rulings are settled. Gradual does not mean never: urgent harm shortens the stages, and the last stage must arrive.

**Techniques.** T1 dependents census. T2 signal, restrict, enforce. T3 announce with reasons and pre-answered objections. T4 replacement first, old and new side by side. T5 honour the past: old data stays valid. T6 counted reversal window with a lightening rule.

**Algorithm.** Use when changing any behaviour, format or rule that others depend on. Inputs: old and new behaviour, dependents, usage data, thresholds, an end date.

1. **Detect.** Compare old and new from the outside. If nothing a dependent can observe changes, ship normally. If unsure, treat it as breaking.
2. List dependents and how each uses the old behaviour.
3. Prefer adding the new beside the old. Confirm the replacement is equal or better for dependents; if not, stop and fix it. [P3]
4. **Signal.** Announce what, why, when and how to move, with answers to expected objections. Mark the old path discouraged. [P1, P2]
5. **Restrict.** Make the new path the default for a small share, then more. If harm exceeds the threshold, roll back, lighten or extend. After two rollbacks, stop and redesign. [P1, P5, P6]
6. Offer an alternate path with an end date to those who cannot move. [P5]
7. Keep old data readable and apply no penalty for past use. [P4]
8. **Enforce.** Remove the old path only when its usage is below threshold, or the end date has passed and remaining users were contacted. Keep rollback for a fixed window, then finalise. [P1, P6]
9. Review what broke anyway.

```
change_safely(old, new, dependents, T):
  if not observable_difference(old, new): return SHIP
  if not equal_or_better(new, dependents): return STOP          # [P3]
  add(new); keep(old)
  announce(what, why, dates, how_to_move, objections_answered)  # [P2] signal
  mark(old, DISCOURAGED); reversals = 0
  for share in (small, medium, all_new):                        # [P1] restrict
    default_to(new, share)
    if harm > T.harm:
      roll_back; reversals += 1; lighten_or_extend          # [P5][P6]
      if reversals >= 2: return STOP_AND_REDESIGN
  offer_alternate_path(unable, until=T.end)                     # [P5]
  keep_valid(old_data)                                          # [P4]
  wait_until(usage(old) < T.usage or (now >= T.end and contacted(remaining)))
  remove(old); keep_rollback(T.window)                          # [P1][P6] enforce
  after(T.window): finalise; review
```

**Checklist:** difference detected; dependents listed; replacement live first; reason and date announced; old path still works; alternate path offered; old data valid; removal gated on usage; rollback window set.

**Failure modes:** removing before the replacement exists; announcing without a reason or date; breaking stored data; a transition with no end; removing while many still depend on the old path.

**Example.** Splitting an API field `name` into `first` and `last`. Add the new fields, announce the reason and date, and keep `name` working with a warning. Remove it only when usage is minimal and the remaining callers have been contacted.
