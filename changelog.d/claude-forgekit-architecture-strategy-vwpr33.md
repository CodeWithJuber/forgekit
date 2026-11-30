### Added

- **Slash commands for every CLI command.** A second plugin in the marketplace, `forge`,
  carries one generated skill per command plus `help`: `/forge:impact src/x.js` runs
  `forge impact src/x.js` and reports the output. Each skill is user-invoked only
  (`disable-model-invocation: true`), so none of them adds to the model's context, and none
  pre-approves a tool. The files are generated from the command registry by
  `src/command_skills.js`; `forge docs check` fails when one is stale, missing or extra, and
  `forge docs render` repairs it. Install with `/plugin install forge@forge`; the commands need
  the CLI on PATH.
- **Repo-derived test selection.** `forge test-select`, `forge develop` and `forge ship`
  classify a change with a profile of the repository they run in (`src/repo_profile.js`: source,
  test, cosmetic and high-risk patterns from the detected stack), so a Python or Go project is no
  longer judged by forgekit's own folders. Manifests, lockfiles, CI workflows and the forge
  config files are high risk in every profile.
- **Hook start-up benchmark.** `npm run bench` gains a `hooks` suite (`bench/hooks.mjs`) that
  starts each event's real hook chain in an isolated temporary environment and reports p50 and
  p95 per event against a bare `node` start.
- **Agent drivers (not wired in yet).** `src/drivers/` holds a table of vendor agent CLIs
  (Claude Code, Codex, Gemini CLI, Kimi), a parser per output stream that maps to one event
  shape, and a launcher that starts the vendor's own binary: in subscription mode the child gets
  none of the vendor's key variables, the binary and every PATH entry must lie outside the
  project, and extra arguments come only from a per-row allow-list. The Kimi row refuses to
  launch for now, because its print mode approves tool calls on its own.
- **Ratchet, layering and boundary tests.** `test/ratchet.test.js` records today's count of
  duplicate helpers, empty `catch` blocks, files that spawn git, strict commands and the largest
  file, one JSON file per metric under `test/ratchets/`, and fails when a count gets worse.
  `test/layering.test.js` freezes today's upward imports, and `test/boundary.test.js` freezes
  the files where guards and core reach into each other by relative path.
- **`intent/`**: a constitution and one intent, spec, plan and task list per change, and
  `MODERNIZATION.md` with the pre-flight scan.
- **ADR 0009**: forgekit stays one repository and one npm package; separately installable
  pieces ship as plugin entries in the marketplace.

### Changed

- `forge verify` and `forge precommit` have a usage line in `--help`.
- The cortex hook entry loads each mode's modules when that mode runs. For a payload without a
  session id the capture mode loads 21 modules instead of 89; with a session id it still loads
  75, because `src/session.js` imports `src/verify.js`.
- Run by hand inside forgekit's own repository, `forge test-select` now uses the derived
  JavaScript profile: `src/cli.js` alone is `medium`, not `high`. Forgekit's CI is unchanged; it
  passes forgekit's own patterns through `scripts/smart-test-select.mjs`.

### Fixed

- `ROADMAP.md` no longer says decision maths replaces every keyword heuristic, and the pull
  request template no longer names Node 18 or asks for edits under `[Unreleased]`.
