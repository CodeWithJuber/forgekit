### Added

- **Plan review gate.** When Claude Code leaves plan mode (`ExitPlanMode`), forgekit reviews the plan.
  - **Review.** It parses the plan into steps. Each step gets a risk class, its consequence ×
    reversibility cell and a Rule of Two check. Steps it cannot read or classify are never treated as
    safe.
  - **Card.** When a step needs approval, the hook denies once with a short review card in the chat:
    risky steps first, then what was not checked.
  - **Approving.** The person replies `approve`, or `approve: <notes>`, which carries the notes to the
    agent. The approval:
    - is bound to the plan's SHA-256 and the session;
    - is used once and expires after `FORGE_PLAN_APPROVAL_MINUTES` (default 30);
    - is revoked by a later reject.
  - **Approval comes from the person.** Only a typed chat reply approves through the hook; nothing
    the agent prints can produce one. The terminal commands refuse a detected agent session, and
    the dashboard needs its write token. An agent with a shell running as the same OS user could
    still get past those two and the records file; the limits are printed by `plan status`.
  - **Policy.** `FORGE_PLAN_REVIEW` selects `risky` (default), `always`, `native` (keep Claude Code's
    own dialog) or `off`.
  - **Codex.** Codex gets the same card for a `<proposed_plan>` through its Stop hook.
  - **Hook timeout.** `forge hooks on` writes a 30 s timeout for the new hook.
- `forge harness plan check <file> [--json]`: reviews any Markdown plan. It exits 0 (nothing needs
  approval), 2 (a step needs approval or part was not checked) or 1 (unreadable).
- `forge harness plan status|approve|reject`: pending reviews and recent decisions. Approving or
  rejecting from a terminal is refused inside a detected agent session (an environment check).
- `forge dash`: a Plans panel in the Runs view lists pending reviews, with Approve and Reject behind the
  existing write token.
- `forge harness ux` reports plan metrics, each with its numerator and denominator:
  - plans reviewed, plan acceptance and overrides;
  - revisions before approval;
  - median time to decide.
- **Known limit:** the review is a word-list heuristic, calibrated on 24 hand-labelled plans. Its
  records belong to the same OS user as the agent.
