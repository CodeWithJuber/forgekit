# Plan
1. `src/sandbox.js`: export `SANDBOX_INSTALL`, `SANDBOX_INSTALL_NOTE`, `unconfinedWarning`.
2. `src/imagine.js`: `onUnconfined` hook, `sandbox`/`sandboxReason` result fields.
3. `src/cli/verification.js`: pass the stderr hook in human mode.
4. `src/doctor.js`: `sandboxRow`, `OPENROUTER_API_KEY`.
5. `src/dash.js`: `allowRemote` guard, warning, comments.
Tests in `test/trust_defaults.test.js`. Rollback: revert the commit.
