# Plan: One package-manager resolver, and Go suites that run

## Files that change

`src/stack.js`, `src/ship.js`, `src/repo_profile.js`, `src/verify.js`, `test/stack.test.js`,
`test/repo_profile.test.js`, `test/package_manager.test.js` (new), `test/verify_go.test.js`
(new).

## Order of the work

1. Characterisation tests first (`test/package_manager.test.js`): npm, pnpm, yarn, pnpm plus
   npm and yarn plus npm projects — inventory, test runner, ship checks — pass on master as
   they are (FR-011).
2. Bun and resolver tests in the same file: `bun.lock`, `bun.lockb`, `packageManager:
   "bun@1.x"`, a declaration over a lockfile, an unknown declaration, several kinds with no
   declaration, no lockfile at all, and the workspace analysis (FR-001..FR-010). They fail on
   master.
3. Go tests (`test/verify_go.test.js`): the parser on Go's own line shapes, and `verify` with a
   fake `go` on a temporary PATH — passing module, failing module with its package and test
   named, `go` missing (FR-012..FR-016). They fail on master (no executor, no parser).
4. `src/stack.js`: `LOCKFILE_MANAGERS`, `resolvePackageManager`; route `detectNode`, `pmRun`,
   `scriptArgs`, `packageManagerOf` through it; Go descriptor with `-count=1`.
5. `src/ship.js` and `src/repo_profile.js` take the resolver and its table.
6. `src/verify.js`: the Go executor, `observedGoResult`, the masked-script exemption.
7. Update `test/stack.test.js` for the Go descriptor (FR-012 changes its args and label).
8. Run the unit check, Biome on the touched files, and the typecheck.

## Tests that prove it

- `test/package_manager.test.js`: characterisation, green before and after (FR-011), and the
  Bun and resolver cases, red before and green after (FR-001, FR-002, FR-003, FR-004, FR-005,
  FR-006, FR-007, FR-008, FR-009).
- `test/verify_go.test.js`: parser and end-to-end Go cases, red before and green after
  (FR-012, FR-013, FR-014, FR-015, FR-016).
- `test/repo_profile.test.js`: every resolver lockfile is high risk (FR-010).
- `test/verify.test.js` (read-only here) holds two tests that assert the Go bug; the
  coordinator changes them as the report says.

Risk: the Go label changes from `go test ./...` to `go test -count=1 ./...`, which other
readers of `testCommands` print. Rollback: revert the commit; nothing else stores the label.

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because nothing is added; the parser and resolver use Node built-ins.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the Bun, resolver and Go tests fail on master and pass with the change.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, env var or MCP tool changes; the changelog fragment is the coordinator's at integration.
- C5 (MUST take brand strings from `src/brand.js`.): pass because no new text names the tool.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because only local manifests and a local `go` run are read.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the tie-break order and GO_FAILED_TEST_NAMES_CAP are labelled hand-set in code and spec.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is used.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one resolver, one executor and their tests.
