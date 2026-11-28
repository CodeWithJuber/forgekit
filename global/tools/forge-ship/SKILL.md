---
name: forge-ship
description: Get a finished branch to a pull request with green checks. Use when the user asks to ship, open a PR, or get CI green. On Claude Code 2.1.330+ it runs forge verify and then the built-in /ship; elsewhere it drives `forge ship --watch` and fixes failing checks, stopping after two failed rounds.
---

# forge-ship — from a finished branch to a green pull request

Use this only when the user asked for a pull request, a push, or green CI. Opening a PR and
pushing are visible to other people.

## 1. Check the change first

Run `forge verify`. Continue only on **PASS**. INCOMPLETE and NOT_CONFIGURED are not a pass:
report them and stop.

## 2. Claude Code 2.1.330 or later: use the built-in `/ship`

Claude Code's own `/ship` commits, pushes, opens the PR, reviews it and then watches it. Its
watch pushes with git hooks turned off, so the repository's commit gates don't run on their
own. `forge sync` writes `.claude/skills/steward/SKILL.md`, which tells the watch to run
`forge verify` and `forge precommit` before each push. Tell the user to type `/ship`; this skill
can't start it for them.

## 3. Any other host: `forge ship`

1. Commit the work on a branch other than the default branch. `forge ship` never commits.
2. `forge ship --dry-run` shows what it would do and every reason it would refuse: the base
   branch, uncommitted changes, a possible secret in the diff, or a verify that is not PASS.
3. `forge ship --watch` pushes without force, opens or reuses the PR, and waits for the checks.
   Exit 0 means every check passed; 1 means a check failed; 2 means the checks were still
   running at `--timeout` (default 30m).
4. On a failure, read `.forge/ship/pr-<n>.md` for the failing log tails. Fix the cause, run
   `forge verify`, commit, and run `forge ship --watch` again.
5. Stop after two failed rounds for the same check. Report what you tried and what you learned.

Never weaken, skip or delete a test to turn a check green. Never force-push. Never merge: the
user merges.
