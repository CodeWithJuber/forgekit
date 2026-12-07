### Changed

- No forgekit command changes for users: `forge memory`, `forge remember` and the
  `forge_memory_decide` and `forge_remember` MCP tools print exactly what they printed before.
  Internally, the Jev memory library and its `memory` command were separated from the rest of
  forge, so they can later ship as a package of their own (no package is generated yet):
  - Three helpers moved to leaf modules: the working-tree lookup (`src/workspace_root.js`), the
    intent tokenizer (`src/intent_grams.js`) and the chars/3.6 token estimate
    (`src/context_tokens.js`). `src/jev.js` now loads 8 files instead of 16.
  - `BRAND.dir` names the state folder a command keeps inside a project (`.forge` here). The
    repo ledger, its `.gitattributes` merge rule, the Jev journal, the learned-skill record and
    the brain store are built from it.
  - Storing a fact after the semantic check moved to `src/remember_verified.js`; the library
    keeps only the fact-file path its floor reads. `src/jev_memory.js` now loads 16 files
    instead of 30.
  - `memoryDryRun` takes the working layer's assembler as an option. forge passes its context
    assembler, the learned skills and its `discover setup` hint from `src/jev_memory_forge.js`;
    without an assembler the working layer reports that it has none.
  - The `memory` command's handler imports only the brand, the formatter and a new
    `src/cli/heading.js` (the `--verbose` title line), and its standalone registry entry is
    `src/commands_memory.js`. The command's import closure went from 68 files to 35.
