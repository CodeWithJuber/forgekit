### Added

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
