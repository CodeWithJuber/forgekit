### Added

- **Run notes in supervised harness runs.** At each interval checkpoint, a run folds its older history into one-line notes: the tool, its target, and the result's first informative line.
  - **Flat window and record.** The notes fill a fixed 15% slice of the context window, and the record drops the folded payloads, so both stay flat on a long run.
  - **No model call.** The notes are written deterministically, so the recap costs nothing and cannot invent a step.
  - **Measured on a scripted 40-step run:** the window stayed at 1,205–1,633 tokens, and all 40 facts read were still visible at the last step.

### Fixed

- **Old turns no longer lose all their content.** A compacted turn's one-line summary used its tool label ("Untrusted tool data (read_file):") instead of its content, so it carried no information. JSON tool results now give their informative field, not their path and hash.
- **Older history no longer vanishes.** History that did not fit its slice was dropped silently below the 70% compaction mark. It now shrinks to a line.
