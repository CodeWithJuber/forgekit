# Technical debt: keep the foundations sound

Essence: what a thing stands on decides how long it stands. Record every shortcut with a pay-back date, and repair what bears load before it shows symptoms.

**Principles.** P1: a surface can look solid over hollow ground. P2: do not undo your own sound work for convenience. P3: repair the weak wall before it falls, because of what it protects. P4: record every debt with a due date. P5: regularly inspect what you are handing to tomorrow.

**Limits.** Recorded, dated shortcuts are legitimate; keep the register light. Repair what bears load; polishing everything is waste.

**Steps.** Use at project start, each time you take a shortcut, and at a fixed interval.

1. Name the 3 to 7 load-bearing parts everything rests on: data, access control, backups, release path, billing. [P1]
2. Probe each below the surface: restore a backup, build from clean, read the error logs. "Looks fine" does not count. [P1]
3. When taking a shortcut, record it at once: what, why, what could break, what depends on it, owner, pay-back date or trigger. [P4]
4. Allow a shortcut only if it is recorded, reversible and outside a load-bearing part. Otherwise do it properly now. [P1, P4]
5. At each review, score every entry: chance of failure times value of what depends on it. [P3, P5]
6. Repair the top scores first, before symptoms, using a fixed share of each cycle, 15 to 20 percent. [P3]
7. Before any change, confirm it does not undo earlier sound work: run existing checks; never delete a safeguard to meet a date. [P2]
8. Stop repairing an item when it passes its probe and has a guard. If the register grows three reviews running, freeze new shortcuts. If patching a foundation costs more than replacing it, plan replacement in stages. [P1, P5]

**Failure modes:** unrecorded "temporary" fixes; a list with no dates; fixing the visible instead of the load-bearing; all-at-once rewrites.

**Example.** A hard-coded tax rate ships for launch, logged "fix before second country". At review it scores high because it touches billing, and is fixed next cycle.
