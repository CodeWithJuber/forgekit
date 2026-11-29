### Added

- **`forge recap`: a month of agent work, counted from the records on disk.** Nothing is estimated by a model.
  - **Sources, each through its existing reader:**
    - spend and sessions from this folder's Claude Code logs;
    - commits, files and lines from `git log` of the current branch;
    - PASS/FAIL/INCOMPLETE verdicts from `.forge/verify-events.jsonl`;
    - harness runs, their cost and the trip wires that first fired;
    - sprint grades;
    - lessons and ledger claims added;
    - earned guides admitted or pinned.
  - **Window:** the last full calendar month in local time by default. `--month YYYY-MM` names a month. `--month this` is month-to-date, compared with the same days of the month before. `--since`/`--until` give any window, compared with the window of the same length just before it.
  - **Comparison:** every metric shows its change from the earlier window. When that window has no record of a source, the change is `n/a`, never 0.
  - **Output:** a source with no record in the window is left out. The footer lists the sources read and the ones absent. `--json` prints `{window, previous, metrics, sources}`. `--out <file.md>` also writes the Markdown page and overwrites only an earlier recap. Nothing else is written.
- **`estimateSpendFromLogs` takes `until`** and reports `activeSessions`: the sessions with a response counted in the window.
- **`forge guides` dates its rules.** An admitted rule carries `admittedAt` and a newly pinned rule carries `pinnedAt`. Neither date changes the playbook hash.
