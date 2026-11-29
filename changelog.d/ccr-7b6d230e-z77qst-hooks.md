### Added

- **The hooks carry LangChain's harness changes to every host.** LangChain moved its agent from
  52.8% to 66.5% on Terminal Bench 2.0 with the model held fixed by changing only the harness:
  loop detection, a pre-completion check, local context, budget warnings and build/verify
  guidance. Each now reaches the model as context from ForgeKit's hooks, never as a new block,
  and each has its own switch.
- **Edit-loop nudge.** The capture hook counts edits per file from the session's events (Edit,
  MultiEdit, Write and NotebookEdit of one path together; shell calls never dilute the count).
  On the 4th edit of one file, then the 8th and so on, once each, the model reads: "You have
  edited <path> 4 times in this session. Consider reconsidering your approach: re-read the error
  and the task, and change approach rather than make another small variation."
  `FORGE_LOOP_THRESHOLD` sets the count (default 4; `0` turns it off).
- **Spec check in the completion gate.** When code changed, the gate's one block per session
  also quotes the request that opened the session and the anchored goal. It asks the agent to
  list the request's requirements, check each against what it actually ran (run the tests and
  read the full output), fix what falls short, then finish. The request is the session's first
  prompt that asks for something, kept in `.forge/sessions/<sid>.ask`, secret-redacted and cut
  to about 600 characters. There is still one block. `FORGE_SPEC_CHECK=0` drops the check, and
  `FORGE_STOPGATE=0` still turns off the gate.
- **Local context at session start.** The detected stack (languages, package managers, the test
  command and `forge verify`), a map of the working directory and the versions of node,
  python3, git and the test runner. The map lists top-level entries and one level below, skips
  build and VCS folders, and names about 60 entries, counting the rest. Versions come from
  `--version` with 2 s each, cached per session, and only from a PATH directory outside the
  project (a `node_modules/.bin` or `.venv/bin` that `npm run` or an activated venv puts first
  is skipped). The block ranks below the handoff snapshot and fits in the room the earlier
  blocks leave under the 12000-byte cap. A resume skips it.
  `FORGE_LOCAL_CONTEXT=0` turns it off.
- **A snapshot before compaction.** Claude Code, Codex, Cursor, Copilot and Kimi get a
  `PreCompact` hook, and Gemini CLI gets `PreCompress`. Each host's docs list that event; Devin
  and OpenCode get none. The hook writes one marked, timestamped section into `.forge/state.md`:
  the goal, the files this session edited, the last failing command, the latest decisions and,
  in Claude Code, the open todos. A handoff's own sections stay byte for byte, and the next
  `forge handoff` replaces the automatic section. SessionStart(compact) injects it again. The
  hook prints nothing (Claude Code reads that stdout as instructions for the summary) and
  never blocks. The completion gate does not count the automatic snapshot as the agent's state
  record: it compares the part of the file outside the snapshot section with what the last
  automatic write left, so any number of compactions with no agent edit still owe a record.
  The manifests, budgets (`PreCompact`: 2000 bytes), hook timeouts and the host-hooks table
  now include the event. `FORGE_COMPACT_SNAPSHOT=0` turns it off.
- **Diagnostics after an edit.** After formatting, `format-on-edit` returns the first 40 lines
  of the edited file's own findings. It runs `ruff check` (never `--fix`), `biome lint` with
  the project's Biome config, or ESLint when the project's config is data (JSON or YAML that
  loads no plugins, parser or shared configs). It also runs `tsc --noEmit -p` for the nearest
  `tsconfig.json` (10 s, this file's errors only) and `node --check`. The run takes about
  12 s in all. A missing tool or a clean file says nothing. A tool comes only from a PATH
  directory outside the project, so the project's own binaries never run.
  `FORGE_EDIT_DIAGNOSTICS=0` turns it off.
- **Session budget warnings.** `FORGE_SESSION_MINUTES` (wall clock from session start) and
  `FORGE_SESSION_TURNS` (tool calls) each warn once at 50%, 75% and 90%: "75% of this session's
  budget used (12 min left): finish the required work and head for verification." Unset, they
  are off.
- **`forge steer "<text>"` redirects a running agent from another terminal.** It queues a
  message for the project. The next tool event there (an edit's PreToolUse, or any
  PostToolUse) carries it once, labelled `[The person added while you worked]`, and clears it.
  `--list` shows the queue and `--clear` empties it. A host whose event cannot carry context
  leaves it queued for one that can. The queue lives in the per-user state directory
  (`steer/` under `FORGE_HOME` or `$XDG_STATE_HOME/forgekit`), keyed by a hash of the project's
  real path, mode 0600. A file inside the project is never read as a steering message, since a
  repository can ship one, and `--list` reports an old in-project queue as ignored. A message
  that looks like a credential or an instruction override is refused when queued and withheld
  when read. `FORGE_STEER=0` stops delivery.
- **The Workflow rules in `AGENTS.md` are now the build-and-verify loop** ("Workflow: build and
  verify"): Plan & Discover, then Build (tests if none exist, real inputs over heavy mocking),
  Verify (run the tests, read the FULL output, compare against the task spec, not your own
  code) and Fix. They add "your work will be checked by programmatic tests: follow named file
  paths, names and formats exactly". The Testing section's rules were folded in, so the default
  `AGENTS.md` stays under the 12 KiB sync budget (12146 bytes on disk for a new repo, 4 more
  than before). Two clauses went, each said elsewhere: "skip planning for one-line fixes" and
  "show the command + output" (the cognitive-substrate rules still say to show the output before
  claiming done). The section id `workflow` is kept, and a `disableSections` entry naming the
  old `testing` id, `Testing` or the old title `Workflow` still drops the section. The
  SessionStart orientation states the same loop.

### Fixed

- **The doom-loop guard's warning reaches the model.** It wrote to stderr and exited 0. A
  PreToolUse hook's stderr reaches nobody then, so the warning never reached anyone: the B8
  class of bug `cost-budget.sh` describes. It now emits `additionalContext`, once per threshold
  crossing. It also leaves edits to the per-file count and treats an edit as a fresh start, so
  edit, test, edit, test is no longer flagged. It now warns when one command runs four times
  with nothing changed in between.
- **The identical-failure check sees Claude Code's failures.** Claude Code reports a failed
  shell call only as PostToolUseFailure, which never reached the session log. The same failure
  three times therefore never raised the doom-loop advisory, and the fail-then-pass lesson
  signal never fired. The failure hook now logs the run.
