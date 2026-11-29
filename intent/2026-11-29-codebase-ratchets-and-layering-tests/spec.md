# Spec: Codebase ratchets and layering tests

## Requirements

- **FR-001**: `test/layering.test.js` reads `test/ratchets/layers.json`, which maps path globs to the layers core, engine, feature, host, cli, in that order. It fails when a module imports a higher layer, unless that pair is on an allow-list that can only shrink. `src/test_select.js` importing `src/cli/shared.js` is on the allow-list today. The globs are given under Clarifications.
- **FR-002**: `test/ratchet.test.js` fails when a count rises above its recorded value for: `readJson` definitions (about 12 today), files that spawn git (28 today), directory walkers, and token estimators. Each recorded value is the count the test measures on the unchanged tree.
- **FR-003**: The count of empty `catch {}` blocks outside hook entry points is a ratchet that can only fall. The hook entry points are named under Clarifications, and the recorded value is the count the test measures on the unchanged tree.
- **FR-004**: The count of commands with strict argument specs is a ratchet that can only rise (26 today).
- **FR-005**: The line count of the largest file under `src/` is a ratchet that can only fall (2,426 today).
- **FR-006**: Each ratchet value lives in its own JSON file under `test/ratchets/`, so parallel changes do not conflict.

## Design

Wave 1 records today's values and changes no source file. Two new test files hold the checks:
`test/layering.test.js` for the layer rule and `test/ratchet.test.js` for the counts.

`test/ratchets/layers.json` maps path globs to the five layers, in order: core, engine, feature, host, cli. The
layering test reads it and treats an import to a later layer from an earlier one as an upward import.
Upward imports that exist today sit in an allow-list inside the test. The list can only shrink.

The ratchet test reads one JSON file per metric from `test/ratchets/`. Each file holds the recorded value.
A count above its value fails. For the metrics that can only rise (strict argument specs), a count below
its value fails. For the metrics that can only fall (empty catches, largest file), a count above its value
fails. The test writes nothing; a changed value is a reviewed edit to a JSON file.

Later waves (not requirements here): shared helpers in `src/core/`, strict argument specs per command
group, a strict-types island, folder moves, and splitting the two largest files.

## Areas of concern

- The baseline is recorded from the tree as it is on 2026-11-29. A ratchet value that is wrong on day one
  hides a real regression. Mitigation: each value is recounted from the source before its JSON file is
  written, and the recount is shown in the review.
- The layer globs decide which imports count as upward. A wrong glob can hide a real upward import or
  flag a correct one. Mitigation: the glob map is reviewed against the plan before the test is written
  (see the open question in intent.md).
- A value that is not in the plan (directory walkers, token estimators, empty catches) cannot be recorded
  by guessing. Mitigation: each stays an open point, listed in intent.md, until it is counted.
- Ratchet files are separate so two changes that move different counts do not conflict in review.

## Clarifications

- 2026-11-29: Q which path globs belong to each layer → A core: `src/util.js`, `src/brand.js`, `src/fmt.js`, `src/math.js`, `src/secrets.js`, `src/mathcore/**`, `src/commands.js`. engine: `src/atlas.js`, `src/scope.js`, `src/ledger*.js`, `src/retrieval.js`, `src/reuse.js`, `src/embed.js`, `src/hnsw.js`, `src/router/**`. host: `src/emit/**`, `src/hosts.js`, `src/harness_hosts.js`, `src/sync.js`. cli: `src/cli.js`, `src/cli/**`, `src/help.js`. feature: every other file under `src/`. The first matching layer wins, in the order core, engine, host, cli, feature.
- 2026-11-29: Q what are today's counts → A each ratchet file records the value its counting rule measures on the unchanged tree; the counting rule is written next to the value. The figures in this spec that came from the plan are approximate and the measured value wins.
- 2026-11-29: Q which files are hook entry points → A `src/cortex_hook_main.js`, `src/cortex_hook.js` and `src/hosts.js`. Empty `catch {}` blocks in those files are not counted, because hooks fail open by design.
- 2026-11-29: Q does the git ratchet count files or call sites → A files under `src/` that start a git process.
- 2026-11-29: Q where do the frozen lists and the allow-list live → A in JSON files under `test/ratchets/`, not inside the test files, so a change to a list is a one-line reviewed diff.
- 2026-11-29: Q why is `src/commands.js` in the core layer → A it is the command registry as pure data and imports nothing. Placing it in the cli layer made every reader of the registry an upward import; in core, three allow-listed pairs disappear and the allow-list holds 38 pairs.
- 2026-11-29: Q what did the independent review change → A the empty-catch rule also counts a catch holding only comments (236 today, measured), the git rule also counts a shell-style `git …` exec, and the tests skip only when the folder is not a git repository.
