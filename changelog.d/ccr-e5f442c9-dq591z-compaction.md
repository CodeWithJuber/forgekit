### Added

- **Long supervised runs keep a flat context window that still remembers.** This implements six parts:
  - **State to disk.** Every tool result is written once to the run's `steps/<n>.json`, with its inputs, output and digests. The new built-in `read_step` tool pages a step back into the window.
  - **A flat window.** Checkpoints fold older history into one-line run notes. The notes and summary take at most 15% of the window, and each model turn logs a `context.window` event with the tokens it sent.
  - **Checkpoint and reset.** Every `compactEvery` turns (a new optional budget key, default 5, at most 3 for high-risk work), the record drops the folded payloads.
  - **Cheap recap.** The checkpoint step returns a running `summary` that the coding step only reads. Route the checkpoint step to a small model with `"steps": ["checkpoint"]`.
  - **Step log.** `forge harness steps RUN_ID [n]` lists the log or shows one step. Resume never repeats a completed effect, and `forge harness prune` removes step payloads.
  - **Skills.** A verified run may propose `skillProposals`. An operator reviews them with `forge harness skills show` and approves by SHA-256 digest. Approved skills become `skill_<name>` tools that the profile tool table must allow. Each call runs in a `node --permission` child that reads only its own folder, cannot write or start processes, has an empty environment, and is capped at 5 s, 128 MB and 64 KB of output. Network access is not confined on Node 20/22.
- **Measured on a scripted 40-step run:** the window stayed at 1,278–1,748 tokens, and all 40 facts read were still visible at the last step. Before, 2 of 40 were visible.

### Fixed

- **Old turns no longer lose all their content.** A compacted turn's one-line summary used its tool label ("Untrusted tool data (read_file):") instead of its content, so it carried no information. JSON tool results now give their informative field, not their path and hash.
- **Older history no longer vanishes.** History that did not fit its slice was dropped silently below the 70% compaction mark. It now shrinks to a line.
