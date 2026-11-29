### Added

- **`forge quota`** (Labs): every coding agent's usage limits, and a plan that finishes the work
  before they run out.
  - The meter reads what each agent writes on this machine:
    - Claude Code's 5-hour and weekly windows, from the status line's `rate_limits`;
    - limit hits, from the transcripts;
    - Fable 5.2's share of the weekly limit, estimated by price;
    - Codex's windows, from its rollouts;
    - Gemini and Kimi values recorded with `note`.
  - With two readings, each window shows its burn rate and when it runs out.
  - `plan` gives each queued task the lightest capable model or agent that fits under 85% with a
    margin. Otherwise the task waits for the reset. Room a reset would waste is called out, and
    Fable is kept for hard tasks within its weekly share. Costs are learned from finished tasks.
  - `claim` and `release` keep sessions off each other's tasks.
  - `autopilot` runs the most important approved task in its own worktree, in the agent's normal
    permission mode. It is a dry run unless `--go`, and it never pushes or merges. Approvals
    live in the user's state folder, not in the repository; it decides only on readings from the
    last 30 minutes; a failed run releases its claim; a rerun continues its branch.
- **The status line shows the usage windows** (`5h 87% 7d 41%`) and keeps each change for
  `forge quota`.
- **A `quota-watch` guard** adds one factual note per band (70, 85, 95%) as a Claude window
  fills, with the plan's rule for that level. It never blocks; `FORGE_QUOTA_WATCH=0` turns it off.
- **A `usage-windows` skill** carries the same rules to Claude Code, Codex, Gemini CLI and Kimi.
- **`forge md`** (Labs) checks the Markdown files an agent works from as one chain, and marks each
  needed or optional for this repository:
  - `AGENTS.md`: the commands it names must exist;
  - `CLAUDE.md`: short, and importing `@AGENTS.md` rather than copying it;
  - `SKILL.md`: a name that matches its folder, and a description;
  - `spec.md`, `plan.md` and `tasks.md` for each change in flight, with `forge sdlc analyze`.

  The `markdown-files` skill says what goes in each file.


### Fixed

- Session snapshots kept an edited file under a random-looking folder (a temp or cache folder)
  masked as a secret, so it could not be shown relative to the repository. A file path in the
  session log now keeps the key-format rules but not the entropy rule.
