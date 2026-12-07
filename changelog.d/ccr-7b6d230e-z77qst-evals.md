### Added

- **`forge traces analyze`: learn from failures across sessions.** At every Stop the hook now
  keeps one compact, redacted summary of the session in `.forge/trace/sessions.jsonl` after it
  clears the raw event log. The summary holds the failed commands (a failed test run counts as a
  verification failure), the edits per file and any correcting message. The completion gate adds
  a line when it blocks. `forge traces analyze` reads those summaries, every harness run and
  Claude Code's transcripts of this project. It clusters five failure signals by kind and
  normalized key, with counts and examples: tool errors, a file edited 3 or more times in one
  session, stop-gate blocks, failed verification and human corrections (including denied
  approvals and `forge harness revert`). It then proposes a rule or lesson for each cluster seen
  at least `--min` times. Proposals are printed and saved to `.forge/trace/proposals.json`, each
  with the `forge remember` command that accepts it. Nothing is applied by the analysis.
- **`forge harness replay --rerun RUN_ID`: rerun a recorded run against the current harness.**
  The model's recorded turns are played back, and every tool output and verification verdict is
  served from the trace. The current policy, gate, validators, budgets and model profile decide
  what happens. The rerun writes no file, runs no command and calls no model, and its own record
  stays in memory. It prints both outcomes, lists where they differ and exits 1 when they do. It
  also lists what the trace could not supply (cut arguments, failed drafts, advisor
  consultations, extensions). It reads `harness/` as it stands, so a harness edit can be tried on
  old runs before `forge harness trust`.

### Changed

- `forge harness map` suggests `forge harness replay --rerun` for the replays row.

### Fixed

- `forge traces analyze` no longer keeps a credential found in a failed command, a tool error or a
  file path. Before this fix it could store such a value as a cluster key and then propose it.
  Every key and example now passes the secret redactor where it is made and again when it is
  clustered, and a matched span reads `[redacted]` in `sessions.jsonl`, `proposals.json`, the
  printed report and each accept command. Transcript reads are bounded: the 50 most recently
  written files, the last 5 MB of each, never a link.
- The Stop hook and `forge traces analyze` no longer write through a link. A checkout could commit
  `.forge`, `.forge/trace` or `sessions.jsonl` as a symlink, and the hook would then have appended
  the session's command lines to any file the user can write, such as a shell startup file. Each
  part of the path must now be a plain directory or a single-linked regular file, opened without
  following a link; a link is refused and the summary is skipped. The folder is made `0700` and
  the files `0600`, and `proposals.json` is written to a new file and moved into place.
