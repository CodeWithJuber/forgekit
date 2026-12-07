### Changed

- No `forge harness` output changes. Internally the supervised harness now has a core that runs
  without forge's memory store, code index, private sources, verify gate, extensions or skills,
  which come in as adapters: `src/harness_runtime_core.js` is the only module that calls the
  loop (a test keeps it so), and `src/cli/harness_core.js` serves `init`, `trust`, `status`,
  `routes`, `verifier`, `run`, `resume`, `show`, `steps`, `replay`, `audit`, `recover`, `expect`,
  `stats`, `prune` and `approvals` without the full CLI. The registry entry moved to
  `src/commands_harness.js`, and the harness's messages name the command with `commandLine()`.
- The harness verifier takes the verify gate as an argument. Without it, receipt mode and
  operator file assertions fail closed (no receipt can be checked and project suites cannot be
  ruled out); forge always passes it.
- New leaf modules, moved verbatim: `src/workspace_read.js` (the bounded, race-checked workspace
  read), `src/test_files.js` (`isTestFile`), `src/harness_profiles.js` (model profiles and step
  effort), `src/harness_context.js` (the step window), `src/harness_receipt.js` (forge's receipt
  check) and `src/harness_sandbox.js` (the permission-model process for skills and Code Mode).
  `src/test_integrity.js` loads 5 modules instead of 72, `src/harness_verify.js` 14 instead of 79.
- `harness replay --rerun`, parallel worktree jobs, eval attempts and worktree receipt
  verification go through the same seams, with no output change: a rerun reaches the loop only
  through the core's `rerunHarnessLoop`, which takes an in-memory run record and nothing else;
  the core command line serves `replay --rerun` with the built-in tools (forge adds its approved
  skill tools); the core passes a run's `workdir` on; and the project's receipt vouches for a
  worktree through the receipt adapter's `check(root, project)`, so a core without one still
  fails closed there.
