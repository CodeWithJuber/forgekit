### Added

- **`forge guides`: earned guides with GUARD's gate** (Zhang et al., Google Cloud, arXiv 2611.23476).
  - **Propose.** A failure proposes a scoped rule, a narrower trigger, or a retirement, as a whole candidate playbook.
  - **Judge.** A round ranks at least two candidates by group-relative fitness over a buffer's pre-execution self-checks. It admits the winner only through the Soft-HURT gate: few regressions, an improvement whenever anything regressed, and a mean gain above the hurt. Admitted candidates therefore never lower the buffer score; a seeded property test checks this.
  - **Pin.** Directional regret tells a check an edit newly broke from one still unsolved. Mastered rules are pinned and cannot be rewritten or retired by automation.
  - **Ledger.** Rejected candidates are ledgered and never judged again.
  - **Render.** Admitted rules reach `AGENTS.md` as "Earned guides" on `forge sync`.
- **Trip wires in `forge harness stats`.** A one-sided CUSUM per run metric (cost, tokens, tool calls, repairs, denials, failures) against its own baseline. It fires on sustained drift, not on one spike.
- **Orphans in `forge lean`.** An import or top-level helper your change left unused is reported for you to remove. Pre-existing dead code is listed for you to mention, not delete.
- **Five working-method rules** derived from the Karpathy coding guidelines (multica-ai/andrej-karpathy-skills, MIT): state assumptions, minimum code, a surgical diff, only your own orphans, and task to test.
