# Parallel streams, joined and closed

Essence: keep parallel work apart so neither spoils the other, join it on the merits, and leave nothing half-done.

**Principles.** P1: give each stream its own bounded space, meeting others only at a defined point. P2: the boundary protects the qualities of both sides. P3: join on the merits with each side represented, not by whoever came last. P4: finish what was begun, and do not unpick what was made sound.

**Limits.** Streams kept apart too long drift, and too many open streams exceed the capacity to finish them. A fair join is not splitting the difference; sometimes one side is simply right.

**Steps.**

1. Give each line of work its own workspace, a name, and one line stating its purpose and what it may touch. [P1]
2. No stream alters another's material; shared items change only at the joining point. [P1, P2]
3. Cap open streams, for example three per worker. Open a new one only after closing one. [P4]
4. Refresh each stream from the shared base after every finished unit, or at least daily. [P2]
5. Before joining, the stream must pass its own checks alone. [P2]
6. Where streams differ, establish each one's intent and decide against the stated goal with someone who knows each side. Keep both where they are compatible, never silently discard one, and record the decision. [P3]
7. Rerun the full checks on the combined result. On a failure, fix it or back the join out completely. [P3, P4]
8. Close: remove the workspace and temporary items, update the record, and declare any abandoned stream as abandoned. [P4]

`forge batch` does the mechanical part for a large change: units with exclusive file ownership, one git worktree and branch each, a check per unit, and a trial merge in a throwaway worktree. `forge collide` shows who else touched the files you are about to edit.

**Checklist:** one workspace and one purpose line per stream; no cross-stream edits; open streams under the cap; each stream green alone; differences decided on intent and recorded; combined result green; workspaces removed; abandoned streams named.

**Failure modes:** a branch that drifts for weeks; five half-finished workspaces; conflicts settled by "take mine"; a dead branch left looking alive; temporary files left behind after the join.

**Example.** Two agents work in separate worktrees, one on the parser and one on the help text. Each passes its own tests. The trial merge fails because both renamed the same flag. The owners keep the parser's name, which matches the stated goal, record why, rerun the checks and remove both worktrees.

## Skills

- `isolated-workspaces` (from Git Worktrees). **Purpose:** give each line of work its own bounded workspace with a defined joining point. **Use when:** running two or more lines of work or agents at once, or when an experiment must not disturb the main work.
- `finish-and-merge` (from Finish Branch). **Purpose:** a join-and-close routine: verify, join fairly, verify again, tidy away, record. **Use when:** a line of work is done and ready to join, or a branch or stream is being closed or abandoned.
