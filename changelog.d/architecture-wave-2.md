### Added

- **Parameter registry.** Tunable values now live in `source/params.json`, each with a scope,
  a range check and its provenance ("uncalibrated, hand-set" until a calibration records a
  dataset, date and metric). `src/params.js` resolves the effective value from the defaults, the
  user's `forge.config.json` `params` and the repository's `.forge/forge.config.json` `params`.
  A parameter with scope `user` (one whose loosening would weaken a safety check) ignores the
  repository layer and records a warning, so a cloned repository cannot loosen it. The first
  three entries keep today's values: the test-selection blast-radius escalation (10), the ask
  threshold of the completeness gate (0.6) and the routing tier cut-offs.
- **`forge doctor --params`** lists every parameter with its effective value, the layer it came
  from, its scope and provenance, then the number of uncalibrated parameters. `--json` prints
  the same as JSON. Plain `forge doctor` is unchanged.

### Changed

- **Faster atlas freshness checks.** `forge atlas build` and the staleness check skip reading a
  file whose size, modification time, change time (ctime) and inode all equal the ones the last
  build recorded, unless the file changed within 2 seconds of that build. On this repository
  (1,240 files) `isStale()` took about 30 ms, against about 280 ms when it read every file
  (`node bench/atlas_stale.mjs`, measured on a loaded machine). Limit: a file system that
  reports stale or constant times (some NFS attribute caching, some FUSE mounts), or a Windows
  program that sets the NTFS change time back after an edit, can hide an edit until the file
  changes again. Recovery: delete `.forge/atlas.cache.json` to force a full re-read. The first
  build after upgrading re-reads every file once.
- **The capture hook no longer loads the verifier.** Recording the session trail on each tool
  call used to pull in `src/verify.js` and through it the substrate and the atlas (75 modules).
  `computeCodeState` and `evidenceMac` moved to `src/code_state.js` and `src/evidence_mac.js`;
  `src/verify.js` re-exports them, so existing imports keep working. A real hook payload now
  loads at most 30 modules.

### Fixed

- **No advisory on a bare slash command.** A prompt that is only a slash command (`/forge:help`,
  or its expanded `<command-name>` form) no longer gets the substrate advisory, the evidence
  block or a déjà vu line; a slash command with arguments is advised on its arguments only. The
  list of wrapper tags that UserPromptSubmit hooks skip now lives in one module,
  `src/prompt_wrappers.js`, instead of two lists that had drifted apart.
