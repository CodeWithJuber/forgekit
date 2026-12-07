### Changed

- No forgekit command changes for users. Internally, three small helpers moved to leaf modules
  so the Jev memory library loads far fewer files: the working-tree lookup
  (`src/workspace_root.js`), the intent tokenizer (`src/intent_grams.js`) and the chars/3.6
  token estimate (`src/context_tokens.js`). `src/jev.js` now loads 8 files instead of 16.
