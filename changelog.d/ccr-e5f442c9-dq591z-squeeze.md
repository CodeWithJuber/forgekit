### Added

- **`forge squeeze`** compresses command output for an agent with deterministic rules and no
  model: `forge squeeze [--budget <tokens>] [--json] -- <command> [args…]` runs the command
  without a shell, captures stdout and stderr in arrival order (capped at 20 MB, keeping the
  start and the most recent output), prints the squeezed text and a one-line stats footer, and
  exits with the command's own status (127 when it cannot be started). `--stdin` squeezes piped
  output instead. The rules: ANSI escapes stripped, `\r` redraws resolved to their final state,
  spinner and progress-bar lines dropped; identical lines folded to `line  (×N)`; lines equal
  once numbers, hashes, durations, timestamps, URLs and paths are masked kept as first and last
  with `(… N similar)`; error, failure, panic, traceback and assertion lines kept with their
  indented report, ±2 context lines and at most 6 stack frames; failing tests kept whole and
  passing tests folded to a count for node:test/TAP, jest, vitest, pytest, go test, cargo test
  and mocha; JSON pruned structurally and kept valid; a shared directory prefix folded to `…/`
  with one legend line. With `--budget`, lines are kept by priority (errors, then summaries,
  warnings, head and tail) in their original order, with `[… N lines omitted]` in each gap; the
  last line and the exit-status line are never dropped. Measured on the test fixtures (tokens
  estimated as ceil(bytes / 4)): an npm install log 8,178 → 474 tokens (94%), a node:test TAP
  run with 2 failures in 202 tests 7,205 → 511 (93%), a pytest -v run with a traceback
  3,554 → 627 (82%), a cargo build with `error[E0308]` 1,694 → 320 (81%), a 120-item JSON API
  response 35,695 → 472 (99%), and a 5,000-line service log with 3 errors 94,459 → 565 (99%).
  The core is `src/squeeze.js` (`squeeze`, plus `stripAnsi`, `collapseRuns`,
  `templateCollapse`, `extractEvidence`, `pruneJson` and `foldPaths`).
