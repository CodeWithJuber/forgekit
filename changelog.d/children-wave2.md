### Added

- **`forge atlas impact <file|symbol> [--json]`** prints the blast radius of a file or symbol
  from the graph the last `forge atlas build` wrote: where the target is defined, the files that
  use it directly, then the files that reach it through them, with the graph's completeness
  warnings (capped graph, ambiguous references, unresolved imports). `--json` prints the whole
  report. It exits 1 when the target is not in the graph. Unlike `forge impact`, it reads the
  existing index as is and adds no hazard weighting, runtime map or model pass. `forge atlas
  --help` now documents every subcommand.

### Changed

- No other command changes for users: `forge humanize`, `scan`, `release-check`, `vuln-rank`,
  `appstore`, `choose` and `experiment` print the same bytes and exit with the same status as
  before. Internally, each now has its handler in `src/cli/<name>.js` and its registry entry in
  `src/commands_<name>.js`, so it can later ship as a standalone package:
  - The model pass of the impact search moved from `src/atlas.js` to `src/atlas_llm.js`.
    `impact()` takes a `propose` hook instead of `llm` and `run`; `llmProposer({llm, run})`
    builds the old behaviour. `src/atlas.js` no longer loads the model client.
  - The humanize library takes its embedding backend and the CLI handler its model client from
    the caller, so neither is in their import closure; `forge humanize` passes both as before.
  - `parseJsonc`, `cleanText`, `toPosix` and the CSV reader moved to the leaf modules
    `src/jsonc.js`, `src/clean_text.js`, `src/posix_path.js` and `src/csv.js`; their old
    modules re-export them.
  - The atlas index and the humanize voice profile and taboo list are kept in the brand's state
    folder (`BRAND.dir`, the last segment of the brand's home folder: `.forge` here).
