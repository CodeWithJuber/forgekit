# Spec: One package-manager resolver, and Go suites that run

## Sources (read 2026-11-30)
- Bun lockfile, https://bun.sh/docs/install/lockfile: "`bun install` creates a lockfile called
  `bun.lock`." "Bun v1.2 changed the default lockfile format to the text-based `bun.lock`."
  Older projects keep the binary `bun.lockb` until migrated by hand.
- Bun scripts, https://bun.sh/docs/cli/run: "Use `bun run <script>` to execute these scripts."
  "If a built-in `bun` command has the same name, the built-in command takes precedence; use the
  explicit `bun run <script>` to run your package script instead."
- Bun test, https://bun.sh/docs/cli/test: "Bun ships with a fast, built-in, Jest-compatible test
  runner." `bun test` is that runner, not the package's `test` script.
- Corepack README, https://raw.githubusercontent.com/nodejs/corepack/main/README.md: the
  `packageManager` field holds `<name>@<version>` with an optional `+sha224.<hash>`;
  "Permitted values for the package manager are `yarn`, `npm`, and `pnpm`." Bun is not a
  Corepack manager; a `bun@…` value is read by other tools.
- Turborepo configuration, https://turborepo.dev/docs/reference/configuration: "we use the
  package manager declaration in your root `package.json`"; "We recommend
  `devEngines.packageManager`; the legacy top-level `packageManager` field is also supported."
- go command, https://pkg.go.dev/cmd/go: "go test prints a summary line showing the test status
  ('ok' or 'FAIL'), package name, and elapsed time." "The idiomatic way to disable test caching
  explicitly is to use -count=1." "If a package test fails, go test prints the full test output."
- go test source, https://raw.githubusercontent.com/golang/go/master/src/cmd/go/internal/test/test.go:
  the format strings `"ok  \t%s\t%s%s%s\n"`, `"%sFAIL\t%s\t%s\n"`, `"FAIL\t%s [build failed]\n"`,
  `"FAIL\t%s [setup failed]\n"` and `"?   \t%s\t[no test files]\n"`; `base.SetExitStatus(1)` on a
  failed test, build or setup; `base.Fatalf("no packages to test")` when `./...` matches nothing.
- testing source, https://raw.githubusercontent.com/golang/go/master/src/testing/testing.go:
  result lines use `"--- %s: %s (%s)\n"`; a subtest's lines are indented four spaces per level;
  without `-v` only FAIL lines are printed.
- The web-fetch tool summarised these pages; the quotes above are the ones it returned verbatim.

## Requirements

### D — one package-manager resolver
- FR-001: `resolvePackageManager(root)` is exported from `src/stack.js` and returns
  `{name, source, lockfiles, kinds, ambiguous}`: the manager to run (`npm`, `pnpm`, `yarn`,
  `bun` or null), where it came from (`"packageManager"`, `"lockfile"` or null), the lockfiles
  present, the distinct managers they belong to, and whether the choice was a tie-break.
- FR-002: A string `packageManager` field in `package.json` that starts with `npm@`, `pnpm@`,
  `yarn@` or `bun@` decides the name (source `"packageManager"`), whatever lockfiles exist. A
  field that names another tool, or is not a string, is ignored.
- FR-003: Without a declaration the lockfiles decide: `pnpm-lock.yaml` is pnpm, `yarn.lock` is
  yarn, `bun.lock` and `bun.lockb` are bun, `package-lock.json` and `npm-shrinkwrap.json` are
  npm. One kind present gives that name (source `"lockfile"`).
- FR-004: Several kinds and no declaration: the name is the first kind in the tie-break order
  pnpm, yarn, bun, npm (the order the separate detectors used, so mixed projects run what they
  ran) and `ambiguous` is true. `detectStack` adds a note naming the kinds and the one used. The
  workspace analysis treats an ambiguous manager as unknown, as before.
- FR-005: No declaration and no lockfile: name and source are null. The inventory lists no
  package manager; the test command and the ship checks use npm, as before.
- FR-006: `detectStack(root).packageManagers` lists the resolved name for a Node project.
- FR-007: A declared `scripts.test` runs through the resolved manager; for bun it is
  `bun run test` (bin `bun`, args `["run", "test"]`), never Bun's own `bun test`.
- FR-008: The workspace analysis (which workspace list turbo, nx and lerna follow) uses the
  resolver.
- FR-009: `detectChecks` in `src/ship.js` uses the resolver for `<pm> run check|lint|typecheck`;
  its own lockfile list is removed.
- FR-010: `src/repo_profile.js` takes its lockfile names from the resolver's table, so a
  lockfile kind the resolver knows is always a high-risk manifest.
- FR-011: npm (`package-lock.json`), pnpm, yarn, pnpm plus npm, and yarn plus npm projects give
  the same inventory, test command and ship checks as master 9dc5603.

### G — Go suites run
- FR-012: The Go runner is bin `go`, args `["test", "-count=1", "./..."]`, label
  `go test -count=1 ./...`. `forge verify` executes it (shell-free, with the same timeout and
  output buffer as the other suites) in a directory that holds `go.mod`, the module root.
- FR-013: Exit code 0 is PASS and a non-zero exit code is FAIL. When `go` is not on PATH the
  suite is INCOMPLETE ("executor unavailable (go not on PATH)"), so the verdict stays
  INCOMPLETE. A timeout is INCOMPLETE as for every suite.
- FR-014: `observedGoResult(stdout)` is exported from `src/verify.js` and is pure. It reads Go's
  own per-package lines (`ok  \t<pkg>\t…` is PASS, `FAIL\t<pkg>\t…`, `FAIL\t<pkg> [build
  failed]` and `[setup failed]` are FAIL, `?   \t<pkg>\t[no test files]` is NO-TESTS) into
  `modules`, and the `--- FAIL: <name> (<duration>)` lines, indented or not, into
  `failedTests: {count, names}` with at most `GO_FAILED_TEST_NAMES_CAP` names. Lines in any
  other shape count for nothing. It returns null when nothing matched and never throws. It runs
  in time linear in the output.
- FR-015: A Go suite's `reportedCounts` is null: without `-v` Go prints no total, and a partial
  count would read as complete.
- FR-016: A `package.json` test script that masks failure does not stop the Go suite in the same
  directory: it is not the Go suite.

## Design
- `src/stack.js`: `LOCKFILE_MANAGERS` (exported table in tie-break order) and
  `resolvePackageManager`. `detectNode`, `pmRun`, `scriptArgs` and `packageManagerOf` call it.
  `detectGo` emits the `-count=1` descriptor.
- `src/ship.js`: `packageManager()` is removed; `detectChecks` calls `resolvePackageManager`.
- `src/repo_profile.js`: the six lockfile names come from `LOCKFILE_MANAGERS`.
- `src/verify.js`: `go` joins `EXECUTORS`; `isExecutable` requires `go.mod`; `suiteReport`
  reads Go output through `observedGoResult`; the masked-script check skips Go like pytest.

## Areas of concern
- A module with no Go packages: `go test ./...` exits non-zero ("no packages to test"), so
  verify reports FAIL with that text. The exit code decides, as the finding asks.
- A declaration that disagrees with the lockfile (`pnpm@9` beside `package-lock.json`) runs the
  declared manager. That is what Corepack and Turborepo honour.
- `packageManager: "deno@…"` (or another unknown name) used to make the workspace analysis
  trust package.json `workspaces`; it is now ignored and the lockfiles decide. With no lockfile
  both workspace lists must agree, which is the stricter side.
- `devEngines.packageManager` (npm's newer field, which Turborepo recommends) is not read. A
  project that uses only that field falls back to its lockfiles.
- The ship gate now runs `go test -count=1 ./...` instead of `go test ./...`: no cached result.
- The inventory note for several lockfile kinds is new output in `detectStack().notes`.
- Windows: `go.exe` spawns without a shell, so the executor works there; the fake-`go` tests
  are POSIX shell scripts and skip on Windows with that reason.
- Go's root `./...` does not enter nested modules; each nested `go.mod` is already planned as
  its own suite by `planSuites`.

## Clarifications
- Tie-break order and `GO_FAILED_TEST_NAMES_CAP` (50) are hand-set, not calibrated.
- `test/verify.test.js` is read-only for this unit. Two of its tests assert the bug ("go test
  is detected but never executed by forge", and the go suite listed under `notExecuted`). They
  must change at integration: the go suite now runs, so with a fake `go` that exits 0 the
  go-only repo is PASS and the polyglot repo is PASS with both suites executed. The coordinator
  applies the edit given in the unit report.
- `src/rule_compile.js` maps bun to `bun.lockb` only; it is read-only here and the edit is in
  the unit report.
