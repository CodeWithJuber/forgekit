# Memory

**Essence:** because memory fails, write down what matters when it is settled, with source and date, find it by the cue that needs it, and replace it openly once it stops being true.

**Principles**

- **P1** Expect forgetting and partial recall; do not trust unaided memory.
- **P2** Write it when agreed, exactly, with terms and date, adding and omitting nothing.
- **P3** A record needs support: who said it, where, when.
- **P4** Recall comes from cues; store things under the situation that will need them.
- **P5** Correct a lapse when it is discovered.
- **P6** Replace openly with something better or equal; keep the history.

**Limits.** Not everything deserves a record. Private details about people should not be stored unless needed and agreed. A stored note is evidence, not proof, and yields to what is observed now.

**Techniques.** Record at the moment of decision. A four-field entry: what, why, source, date. Cue-indexed storage. Recall, then verify. Supersede with a link. Review-by dates and pruning.

**Algorithm.** Use at session start, whenever something is decided or corrected, and at session end. Inputs: the event, the memory store, current observations.

1. Detect a recordable event: a decision, a stated preference, a correction, a hard-won finding, a dated commitment. [P1]
2. Record only if it will matter in a later session and would cost more than about a minute to rediscover. [P2]
3. Exclude secrets, private personal details not needed for the work, and temporary state. [P3]
4. Write one fact per entry, at most 3 lines: statement, reason, source, date, scope, cue tags, review-by date. [P2, P3, P4]
5. If the entry was inferred and not stated, confirm before saving. [P3]
6. At each new task, look up entries by cue: topic, file, person, task type. [P4]
7. If an entry is past its review date or concerns something fast-changing, verify it against the current state before use. [P1]
8. If memory and current observation conflict, current observation wins; say so. [P5]
9. On contradiction, save the new entry and mark the old one superseded with a link and date; never overwrite silently. [P6]
10. At review: merge duplicates, drop stale unverifiable entries, and delete anything the owner asks to forget.

```
on event e:
    if matters_later(e) and costly_to_rediscover(e) and not private(e):
        m = {fact, reason, source, date, scope, cues, review_by}
        if inferred(e): confirm(m)
        store(m)
on task t:
    for m in lookup(cues(t)):
        if past(m.review_by) or volatile(m): m = verify_now(m)
        if conflicts(m, observed): use(observed); supersede(m, observed)
        else: use(m)
on contradiction(new, old): store(new); mark(old, superseded_by=new)
on review: merge_duplicates; drop(stale_unverifiable); delete(owner_requested)
```

**Checklist:** source and date present; one fact per entry; cues set; review date set; nothing private; old entry linked, not erased.

**Failure modes:** saving everything; saving a guess as fact; trusting an old note over present evidence; silent overwrite; notes nobody can find.

**Example.** The user says "we deploy from the release branch only". Save it with reason, source, date and the cue "deploy". Next month, before deploying, look up "deploy", confirm the branch still exists, then act.
