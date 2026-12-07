### Added

- **`forge atlas impact <file|symbol> [--json]`** prints the blast radius of a file or symbol
  from the graph the last `forge atlas build` wrote: where the target is defined, the files that
  use it directly, then the files that reach it through them, with the graph's completeness
  warnings (capped graph, ambiguous references, unresolved imports). `--json` prints the whole
  report. It exits 1 when the target is not in the graph. Unlike `forge impact`, it reads the
  existing index as is and adds no hazard weighting, runtime map or model pass. `forge atlas
  --help` now documents every subcommand.
- **Child packages that are also Claude Code plugins.** `scripts/children.mjs` now builds a
  package child with a `plugin` key as a plugin too (generated `.claude-plugin/plugin.json`, and
  the child's own `skills/`, `agents/` and `hooks/`), builds plugin-only children (manifest kind
  `plugin`, with skills and agents copied from forgekit and `requires: "forge"`), and has a
  `marketplace --out <dir>` command that writes the `forge-plugins` marketplace repository from
  `children/marketplace.json`. New manifest fields: `cli.bin`, `cli.commands`, `devUse`,
  `plugin` (`bin`, `dependencies`, `keywords`), `skills`, `agents` and `requires`.
- **Ten more packages and a set of plugins are built, none published:** `humanize`,
  `agent-security` (`scan`, `release-check`, `vuln-rank`), `code-atlas` (forge's `atlas`),
  `appstore-check`, `decide` (`choose`, `experiment`), `vector-search`, `ui-check` (forge's
  `uicheck`), `research-kit` (`research`, `crawl`), `note-vault` (forge's `vault`) and
  `agent-peer` (forge's `peer`, able to message it); plugins `forge-core`,
  `forge-security`, `forge-method`, `forge-research`, `forge-design`, `forge-agent-ops`,
  `forge-business`, `forge-crew` and `forge-guards`. `docs/PACKAGES.md` has the catalogue, the
  plugin install commands and the runbook; ADR 0012 has a dated amendment: building is not
  paced, publishing to npm stays at most three packages per wave.
- **Two more packages are built, not published:** `jev-memory` (forge's `memory` as
  `jev-memory status|replay|verify|forget`, with the Jev client and the layer decisions as a
  library; Jev stays opt-in and needs a TypeSafe key) and `agent-harness` (the core of
  `forge harness` as `agent-harness`, with the core runtime, config, policy, router, verifier and
  trace modules as a library; Python 3 for YAML controls and the spend ledger). Both are Claude
  Code plugins with one skill. New bundles in `children/bundles.json`: `minhash`, `util`,
  `ledger`, `workspace-state`, `skillgate`, `mathcore-sequential`, `test-fixtures` and
  `test-setup`.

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
- `forge uicheck`, `research`, `crawl`, `vault` and `peer` also print the same bytes and exit
  with the same status as before, with their handlers and registry entries in their own modules:
  - The UI checks no longer import the ledger. Minting and loading the project design claim,
    `interact --record` and the completion gate's stamp are in `src/ui_ledger.js`, which
    `forge uicheck` lends the handler: import `mintProjectFingerprint`, `loadProjectFingerprint`
    (formerly `src/uifingerprint.js`), `recordInteraction` and `verdictOutcome` (formerly
    `src/uiinteract.js`) from there. `visualGate` takes a `projectFingerprint` loader.
  - The MinHash helpers moved to the leaf `src/minhash.js` (`src/ledger.js` re-exports them), so
    research no longer loads the ledger, and peer takes `cleanText` from `src/clean_text.js`
    instead of the model loop. forge still keeps peer keys in its user state folder.
  - research's reliability file, the vault snapshot and the uicheck journey, scroll and visual
    evidence are kept in `BRAND.dir`. The crawler's User-Agent token drops an npm scope from the
    package name and falls back to the npm page when the brand names no repository; forge's is
    unchanged.

### Fixed

- The `bin.js` that `scripts/children.mjs` generates for a package prints an error's message and
  exits 1 when a command throws, instead of printing a stack trace.
- `scripts/children.mjs` never follows a symbolic link: `check` reports and `build` refuses a
  committed link in a child's files, in a copied skill folder or in the child's own folder, so a
  link to a file outside the repository cannot end up in a published package.
- Relative Markdown links in a plugin's skills and agents are checked against the built plugin
  (in `check`, `build` and the plugin's own validator). The ten method skills that link to one
  another now ship together in `forge-method`.
- A marketplace name may not equal any child's folder name, and a child's `brand.home` must be
  `~/.` followed by a kebab name, so its state folder is always a dot folder.
