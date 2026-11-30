# Intent: One package-manager resolver, and Go suites that run

Two findings from the 2026-11-30 external reviews.

## Why
- D: `src/stack.js` worked out the package manager in several places, each with its own list.
  The inventory and the test runner knew only the binary `bun.lockb`; the workspace analysis
  read the `packageManager` field and both Bun lockfiles; `src/ship.js` had a fourth copy. Bun
  1.2 and later write the text `bun.lock` (https://bun.sh/docs/install/lockfile, read
  2026-11-30), so on two Elysia projects with a root `bun.lock` forge listed no package manager
  and selected `npm test` for a Bun project.
- G: `forge verify` detected `go.mod` but had no executor for Go, so on google/uuid it returned
  INCOMPLETE with `go test ./...` listed as not executed, while the real
  `go test -count=1 ./...` passed.

## Success
- One exported resolver decides the package manager for the inventory, the test command, the
  workspace analysis and the ship gate: the `packageManager` declaration first, then the
  lockfiles. A project with `bun.lock`, `bun.lockb` or `packageManager: "bun@1.x"` lists `bun`
  and selects `bun run test`. npm, pnpm and yarn projects select exactly what they selected
  before.
- `forge verify` runs `go test -count=1 ./...` in each Go module root, takes PASS or FAIL from
  the exit code, and reports per-package results and failed test names. Without `go` on PATH
  the suite gets no verdict and the result stays INCOMPLETE.
