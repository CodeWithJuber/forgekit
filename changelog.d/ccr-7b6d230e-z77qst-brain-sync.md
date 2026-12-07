### Fixed

- **`forge sync` no longer drops the project memory from `AGENTS.md` in a fresh clone.** The
  "Project memory (Forge brain)" block was read from `.forge/brain/AGENTS.brain.md`, a generated
  index that repositories ignore while they commit `.forge/brain/facts/`. A clone therefore had
  the facts and no index, and `forge sync` removed the whole block. A fact edited by hand also
  stayed out of `AGENTS.md` until the next `forge remember`. `brainBlock` now rebuilds the
  index from the facts and the repo ledger every time it is read, and returns nothing and
  writes nothing when there is no fact.
