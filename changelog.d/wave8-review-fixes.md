### Added

- **`forge vet --timeout <ms>`** and **`forge memory … --timeout <ms>`** set how long each registry,
  advisory or Jev lookup may take (vet default 10000, memory default 15000; the PreToolUse guard
  keeps 2500 and hooks keep 800). A lookup that runs out is reported as unknown or leaves the
  rubric's answer, with the budget it had.
- **`forge verify` runs Go test suites.** A module with `go.mod` is tested with
  `go test -count=1 ./...`; the exit code decides pass or fail, and without `go` on PATH the suite
  stays INCOMPLETE rather than being silently skipped.

### Fixed

- **Release merges are detected by their pull request, not the merge commit's second parent.** When
  master had been merged into a `release/*` branch the old check missed the release and skipped
  tagging and publishing. Detection and the finalize guard now share one tested function
  (`scripts/release_detect.mjs`) that reads the merged PR.
- **The text runner reaches OpenRouter** when OpenRouter is the selected provider and no Anthropic
  credential is set; a model vote that falls back to the deterministic result now records the
  reason in `route --json` provenance. With no Anthropic key and both `OPENAI_API_KEY` and
  `OPENROUTER_API_KEY` set, the runner now uses OpenRouter.
- **A fenced JSON reply keeps its memory proposal.** A code-step reply wrapped in a ```` ```json ````
  fence is unwrapped before parsing, so the proposal is no longer lost.
- **One package-manager resolver** decides the manager for inventory, test selection, workspace
  analysis and ship, so a Bun project (including a modern `bun.lock`) is recognised and runs
  `bun run test` instead of defaulting to npm.
- **`npm run bench` refuses an empty atlas** and excludes the benchmark and `node_modules`
  directories by path, so a checkout whose own folder is named `bench` no longer indexes zero
  files and exits 0.
- **An interrupted `forge skills add` can be resumed.** The lock is written after each skill, and a
  retry adopts a finished folder whose files match the pinned source byte for byte, instead of
  refusing it as unmanaged.
- **`confident()` treats a probability of exactly 0.20 or 0.80 as a confident answer** in the Jev
  memory layers, matching the documented threshold.
- **`forge doctor` reports whether a sandbox runtime is installed**, and an unconfined
  `forge imagine --run` prints a prominent warning and records `sandbox: "unconfined"` in its JSON.

### Security

- **Replay argument reconstruction no longer pollutes `Object.prototype`:** `__proto__`,
  `constructor` and `prototype` path keys are kept as own data properties.
- **`forge crawl` and `forge mail-audit` pin each connection to the address they validated**, closing
  the DNS-rebinding race between the private-address check and the fetch. When a proxy is configured
  they refuse with a clear message, since DNS pinning cannot apply through a proxy.
- **The harness resolves `git` and `python` by their PATH name**, so an `argv[0]`-dispatching git
  wrapper no longer breaks source-scope and spend checks.
- **`forge dash` refuses a non-loopback bind** unless the caller opts in with `allowRemote`, and the
  OpenRouter API key is sent only to `openrouter.ai` or a loopback host, never to a base URL a
  cloned repository could redirect.
- **GitHub Actions are pinned to commit SHAs** with version comments (Dependabot keeps them
  current), and CI expressions pass through `env:` instead of being interpolated into shell scripts.
