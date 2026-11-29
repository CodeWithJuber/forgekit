---
name: forge-ship
description: Take finished work to a green pull request. Use when a change is done and should become a PR whose CI passes — `forge ship` branches off the default branch, gates, commits, pushes, opens a draft PR, reviews it, watches CI and can attempt a fix, resuming where it stopped. On Claude Code 2.1.330+ the built-in /ship can do the same, with the steward file keeping forge's gates in its watch.
---

# forge-ship — from a working tree to a green PR

One command, resumable: preflight → gate → commit → push → pr → review → ci → fix. Each stage
records done, skipped, blocked, failed, needs-fix or waiting in `.forge/ship/state.json`.

## When
- The change is complete and its tests pass locally, and it should land as a pull request.
- A ship stopped earlier (a failing check, CI still running, no `gh`): run it again to resume.
- Only when the user asked for a pull request, a push or green CI: a pushed branch and an
  open PR are visible to other people.

## Claude Code 2.1.330 or later

Claude Code's own `/ship` commits, pushes, opens the PR, reviews it and then watches it. Its
watch pushes with git hooks turned off, so the repository's commit gates don't run on their
own. `forge sync` writes `.claude/skills/steward/SKILL.md`, which tells the watch to run
`forge verify` and `forge precommit` before each push. Tell the user to type `/ship`; this
skill can't start it for them. On any other host, or when the user wants forge's stages, use
`forge ship` below.

## Do
1. Look first: `forge ship --dry-run` prints what every stage would do and changes nothing.
2. Run it with a commit message (it never commits without one):

   ```bash
   forge ship --commit "feat(parser): keep quoted commas"   # or --commit-auto
   ```

   Add `--fix` to hand a CI failure to `forge harness run`, `--ready` for a non-draft PR.
3. Read the stopped stage, fix that, run `forge ship` again:
   - gate failed: the squeezed evidence is printed; full log in `.forge/ship/logs/`.
   - push blocked: origin has commits you lack — merge them; never force-push.
   - pr blocked (no `gh`): run the printed `gh pr create …` command, then ship again.
   - review blocked: `.forge/ship/review.md`. ci failed: `.forge/ship/ci-failure.md`.
   - needs-fix: `.forge/ship/fix-brief.md` is the task and its acceptance command.
   - waiting: CI is still running; `forge ship` again keeps watching.
4. `forge ship status` shows the stages; `--json` gives the state to a script.

## Rules
- Never get CI green by skipping, disabling or deleting a test, or removing assertions; the
  fix stage refuses such a diff, and so should you.
- Never ship a secret: the gate refuses one in any commit of the branch, not only the last.
- Never force-push and never merge: the user merges.
- Stop after two failed fix rounds for the same check; report what you tried and learned.
- Configure the checks in `.forge/forge.config.json` (`ship.checks`) when detection guesses
  wrong; each runs without a shell.
