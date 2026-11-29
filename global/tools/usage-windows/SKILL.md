---
name: usage-windows
description: Keep coding agents inside their plan limits without leaving work half done. Use it when a session is long or heavy, when the person mentions the 5-hour limit, weekly limit, Fable usage, "running out", rate limits or usage credits, when choosing a model or agent for a task, when several sessions share a task list, or when the person wants work to continue on its own. It reads `forge quota` and follows its plan; it works the same for Claude Code, Codex, Gemini CLI and Kimi.
---

# usage-windows: finish work before the limits do

Every plan has windows: Claude Code a 5-hour and a weekly one (Fable 5.2 draws from the weekly
one, up to half of it, on Max and Ultra), Codex a 5-hour and a weekly one, Gemini a daily
request count, Kimi a 5-hour one. `forge quota` reads what each agent writes on this machine and
says how full each window is, when it resets, and when it runs out at the current pace.

## Before you start a task

1. Run `forge quota` and read the windows of the agent you are in. Numbers marked "estimate" or
   "reported" are less exact than "status line" or "rollout".
2. Run `forge quota plan`. It names, for every queued task, the lightest model that is strong
   enough and still finishes before the limit, or the agent with room, or "after the reset".
   Follow it. If the task you are asked to do is not in the queue, judge by the same rules:
   - start a task only if it fits under 85% of every window with a margin;
   - give room that a reset would throw away to small tasks first;
   - use Fable only for hard tasks that matter, within its weekly share.
3. Claim a queued task before you work on it: `forge quota claim <id> --by <your session>`.
   A task another session holds is not yours; pick the next one.

## While you work

- When `forge quota` (or its note in your context) says a window is at **85%**: finish the
  step in hand, commit what works, and write what is left with `forge handoff`. Start nothing
  large.
- At **95%**: stop starting work. Commit, `forge handoff`, and
  `forge quota release <id>`, so another session or agent can pick it up.
- Commit in small steps the whole time, so stopping early loses little.

## When the work is done

- `forge quota release <id> --done`. The plan learns what tasks of that size really cost.
- Gemini and Kimi only show their quota inside the CLI. After `/stats` (Gemini) or `/usage`
  (Kimi), record it with the reset time it shows: `forge quota note gemini day 62 --resets +5h`.

## When the person wants work to go on without them

`forge quota autopilot` picks the most important approved task that fits and runs it on the
agent with room. It is a dry run unless `--go`. Tell the person how it stays safe, and let them
decide:

- only tasks they approved run (`forge quota queue approve <id>`);
- each run is in its own git worktree and branch, in the agent's normal permission mode;
- it never pushes, merges or deploys; the branch waits for their review;
- they can run it on a schedule (cron, or a scheduled task) and it exits when nothing fits.

Never approve tasks for the person, and never run the autopilot with `--go` unless they asked.
