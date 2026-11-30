### Fixed

- **`forge cloud` push and status survive a reset pooled connection.** A keep-alive connection
  could be reused after the server's idle timer had already closed it, failing with `ECONNRESET`
  (seen on Windows CI).
  - A request is now sent once more, but only when all of these hold: it failed before any
    response; the error is `ECONNRESET`, `EPIPE` or `UND_ERR_SOCKET`; it was not a timeout; and
    it is idempotent (GET, or `POST /sync`, which the store replays by change id).
  - `DELETE` is never resent.
- **The hook bench waits for `cortex.sh stop`'s detached job before it cleans up.**
  - The Stop hook's background job kept its working directory inside the bench's temp tree. On
    Windows that folder could not be removed while the job ran.
  - With `FORGE_HOOK_BUSY_MARKER=1`, which the bench sets, `cortex.sh` keeps a busy marker in
    `$TMPDIR` until its detached job exits. The marker is created with `mktemp`, so a planted
    symlink is never followed.
  - The bench waits for that marker, and on POSIX for the job's process group, before the next
    run and before cleanup.
  - Real Stop hooks write no marker. The hook still returns at once and prints nothing.
- **`forge verify` no longer passes a Go module that tested nothing.** When every package
  reports `[no test files]`, the Go suite is `INCOMPLETE` ("no tests ran") and its module stays
  uncovered. A module with at least one package that ran tests still passes.
