### Fixed

- **The hook bench no longer fails on macOS when a detached job's process group answers
  `EPERM`.** Darwin answers `kill(-pgid, 0)` with `EPERM` for a group whose member has exited
  but is not yet reaped. The bench's drain treated every error but `ESRCH` as fatal, so
  `runHookBench` threw `kill EPERM` (seen in CI's macOS install smoke). `signalGroup` in
  `bench/hooks.mjs` now reads `EPERM` as "still there": the drain keeps waiting within its
  deadline, and a `SIGKILL` at the deadline counts the run as stopped instead of throwing.
