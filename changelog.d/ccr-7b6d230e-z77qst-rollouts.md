### Added

- **`forge eval`: rollout evals of the supervised harness.** Each task of a suite
  (`.forge/evals/suite.json`) runs several times as harness runs. Each run is decided by the
  harness's own verification.
  - **Independent attempts.** Each attempt works in a fresh git worktree of `HEAD`
    (`.forge/worktrees/evals/<uuid>`), so no repeat starts from an earlier attempt's edits. The
    worktree and its branch are thrown away afterwards, even when the run fails.
  - **pass@k and pass^k.** `forge eval run --repeats N --k K` reports both, per task and over the
    suite. pass@k uses Chen et al.'s unbiased estimator 1 − C(n−c, k)/C(n, k), and pass^k is
    C(c, k)/C(n, k).
  - **A frozen lite set.** `forge eval freeze --ids a,b` pins a lite set in the repository
    (`<suite>.lite.json`) by each task's SHA-256. `--lite` runs only those tasks. When a lite
    task's content changed or left the suite, the run is refused and names the task, until
    `--refreeze` accepts the change.
  - **Regression tasks from failures.** `forge eval add-failure RUN_ID` turns a failed recorded
    harness run into a regression task:
    - every string passes the secret redactor;
    - the run id is validated, so it cannot name a path outside the run store;
    - a passed or unfinished run is refused.
  - **Harness A/B.** `forge eval ab --a PROFILE --b PROFILE [--route ROUTE]` runs two harness
    profiles on the same model route. It reports each arm's pass@k and pass^k, and grades the
    second against the first on the equal-budget ladder.
  - **Library.** `passAllN` (pass^k) and `LADDER_LEVELS` are exported from the ladder module.
- **`forge harness jobs work --parallel N [--keep-failed]`** runs up to N queued jobs at once
  (1 to 16).
  - **Worktrees.** Each job runs in its own git worktree, `.forge/worktrees/jobs/<job-id>`, on
    the branch `forge/jobs/<job-id>`. Lanes claim jobs through the store's lease, so no job runs
    twice.
  - **Cleanup.** A finished job's worktree is removed when it holds no uncommitted changes, and
    the branch is always kept. A job that will resume keeps its worktree. `--keep-failed` keeps
    failed ones for inspection.
  - **Where a run works.** A harness run can take a `workdir`, an absolute path where its tools
    and verifier work, while its record, approvals and trust stay with the project.
  - **Receipts in a worktree.** The default `receipt` verifier checks a worktree run against the
    project checkout's signed receipt, and passes it only while the worktree is the same commit
    with no edits, so the receipt never vouches for a worktree's edits. Tasks that edit need a
    `container` verifier, as in the checkout. `forge eval run` and `ab` print a caution under the
    receipt verifier.
  - **Programs come from outside the project too.** A worktree run's verifier resolves `git`,
    `docker` and `podman`, and builds its child `PATH`, outside the project checkout as well as
    outside the worktree. npm puts `<project>/node_modules/.bin` first on `PATH`, so a program of
    that name tracked there would otherwise have run as the user before the container's limits.
  - **Leftover branches and failed worktrees.** A job whose folder was deleted, or whose
    worktree was removed through git, resumes on its kept branch, with its commits. A worktree
    that cannot be prepared is reported as the job's result with its cause, not as "Runner
    unavailable". When git creates a worktree on the wrong commit, it is removed again; the new
    branch is deleted only if it has no commit beyond the base.
