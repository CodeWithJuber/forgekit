# Spec: Parameter registry

## Requirements

- **FR-001**: `source/params.json` holds each parameter as `{"value", "desc", "scope": "repo" | "user", "check", "provenance": {"status": "uncalibrated", "by": "hand-set"}}`; a calibrated entry carries `date`, `dataset` and `metric` instead of `by`. `src/params.js` exports `getParam(id, root)`, which returns the effective value for a repository root, and `paramsReport(root)`, which lists every parameter with its effective value, the layer it came from (`default`, `global` or `project`) and its provenance. An unknown id throws. A layered value that fails its check is ignored and recorded in the entry's `ignored` list. Tested in `test/params.test.js`: defaults, a valid repository override, an invalid override ignored, the report shape, an unknown id.
- **FR-002**: A parameter with `scope: "user"` (one whose loosening would weaken a safety check) ignores the repository layer entirely and records a warning, so a cloned repository cannot loosen it; the user's global layer may still set it. Tested in `test/params.test.js`.
- **FR-003**: Three existing constants move into the registry with today's values as defaults and are read through the getter where they are used: the blast-radius escalation threshold in `src/test_select.js` (`testSelect.blastRadiusEscalation` = 10, scope `repo`), the ask threshold τ = 0.6 of the completeness gate in `src/preflight.js` (`preflight.askThreshold`, scope `user`) and `TIER_CUTOFFS` in `src/route.js` (`route.tierCutoffs` = haiku 0.25, sonnet 0.55, opus 0.8, scope `repo`). `test/params.test.js` asserts each registry default equals today's value, and the existing tests of the three modules pass unchanged.
- **FR-004**: `forge doctor --params` prints every parameter with its effective value, layer, scope and provenance, then the number of uncalibrated parameters; plain `forge doctor` behaves exactly as before. The flag is in the `doctor` entry of `src/commands.js`, and the rendered docs are regenerated. Tested in `test/doctor.test.js`.
- **FR-005**: The getter is cheap on the hook path: `src/params.js` imports only Node built-ins, `src/brand.js` and `src/repo_config.js` (where the layer readers already live), and parses `source/params.json` once per process. Tested in `test/params.test.js` by reading the module's import lines.

## Design

`source/params.json` is `{"version": 1, "params": {"<id>": entry}}`. Ids are `<module>.<name>`.
A `check` is one of:

- `{"type": "integer" | "number", "min", "max"}` — a number in the closed range;
- `{"type": "enum", "values": [...]}` — one of the allowed values;
- `{"type": "ascending", "keys": [...], "min", "max", "minGap"}` — an object with exactly those
  numeric keys, each in the range and each at least `minGap` above the one before.

Layered values live in the files the routing policy already reads, under a new `params` key:
the user's `<userStateDir>/forge.config.json` (the global layer, `readUserConfig`) and the
repository's `.forge/forge.config.json` (the project layer, `readForgeConfig`), both from
`src/repo_config.js`. Precedence is default < global < project, as in `resolveRoutePolicy`
(`src/orchestration.js`), and the same injectable `layers` argument serves the tests.

`resolveParam(id, root, layers)` returns `{id, value, default, layer, scope, desc, check,
provenance, ignored, warnings}`; `getParam` returns its `value`; `paramsReport` maps every id.
`paramDefault(id)` returns the shipped default without reading any config, for module-level
constants. Default values are frozen so a caller cannot change the cached registry.

Point of use for each migrated constant:

- `src/test_select.js` `selectTests` reads `testSelect.blastRadiusEscalation` for its `root`.
- `src/preflight.js` `assessTask` reads `preflight.askThreshold` when the caller passes no
  threshold; `preflightRepo` no longer supplies its own 0.6.
- `src/route.js` `routeTask` reads `route.tierCutoffs` for its `root` and passes it to
  `rubricComplexity`, `reconcileRoute`, `recommend` and the top-tier check. `TIER_CUTOFFS`
  stays exported as the shipped default (`paramDefault`), and `BANDS`/`bandOf` use it unless a
  caller passes cutoffs.

`src/doctor.js` adds `doctorParams(root)` (the report plus the uncalibrated count) and
`renderDoctorParams(result)` (the text lines). `doctor()` itself is unchanged.

## Areas of concern

- Behaviour drift. Each default equals today's constant (asserted), and the existing tests of
  `test_select`, `preflight` and `route` run unchanged.
- A cloned repository loosening a safety threshold. `scope: "user"` makes the project layer
  invisible for that parameter; the attempt is recorded as a warning, never applied.
- Bad config. A value of the wrong type, outside its range, or with missing or unordered keys
  is ignored and recorded; a corrupt config file is already reported by `src/repo_config.js`.
- Hook latency. `src/params.js` parses the registry once per process and reads the two config
  files the routing policy already reads; it imports no feature module.
- `src/substrate.js` passes its own `askThreshold = 0.6` to `preflightRepo`, so the substrate
  path keeps 0.6 until that default is removed; that file is outside this change's files and
  the gap is reported.
- `forge doctor`'s argument handling lives in `src/cli.js`, outside this change's files; the
  two-line wiring of `--params` is reported for integration.

## Clarifications

- 2026-11-30: Q does `source/substrate.json` `defaults.askThreshold` already override τ → A no. No code reads `defaults` in that file (`src/substrate.js` reads only its `llm` block), so the constant has no existing override; `docs/GUIDE.md` pointed at the dead key and now points at the registry.
- 2026-11-30: Q do the blast-radius threshold or `TIER_CUTOFFS` have an override → A no. Neither appears in any config file; the routing policy layers `raiseConfidence`, `midConfidence` and the gates, not the cutoffs.
- 2026-11-30: Q which layer names → A `default`, `global` and `project`, the names `resolveRoutePolicy` already reports.
- 2026-11-30: Q may a layer set only some keys of `route.tierCutoffs` → A no. A layered value replaces the whole object and must pass the check, so the three cutoffs are always read as one consistent set.
