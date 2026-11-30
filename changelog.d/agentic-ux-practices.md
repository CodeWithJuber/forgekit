### Added

- **`forge method check ux <change>`**: the method pipeline's UX stage for an agentic product.
  - It reads `intent/<change>/agent-ux.json` (goal contract, grants, every action with its
    consequence, reversibility and oversight, plus preview, approval card, states, stop semantics,
    handoff, memory controls, disclosure, metrics and launch gates) and prints `FAIL`/`WEAK`/`PASS`.
  - **FAIL** when an action's oversight is looser than the consequence × reversibility matrix (a
    proposed synthesis from the December 2026 agentic-UX report, not a validated standard), when a
    payment, deletion, external send, identity change, cross-account share or publish runs below
    approve-before-commit, or when an approval-level limit is enforced only by the prompt. It also
    FAILs when stop or pause, a failure state, a handoff owner, memory inspect/correct/forget with
    "off means off", or AI disclosure is missing.
  - **WEAK** on blanket confirmation, untested recovery, a thin approval card or preview, or
    missing thresholds, baselines or launch gates.
  - It sets no universal thresholds: Yocco's proposals (2026) are printed, labelled as
    unvalidated.
  - **Rule of Two:** when a run takes untrusted input and holds sensitive data, an action marked
    `external` FAILs unless it is sandboxed or confirmed per call.
  - **More WEAKs:** agent memory needs separate scopes, labelled inferred facts, gated untrusted
    writes and a turn-level off-the-record switch. Escalation should fire early at capability or
    ambiguity limits. Failure UX needs the four error standards, and a metered run should show
    its cost before it starts.
- **`forge harness ux [--json]`**: agentic-UX numbers from the harness's own records.
  - Approval acceptance, denial and expiry rates, median and p90 time to a decision, approvals
    per run, the end states a person sees (done, needs input, partial, stopped, failed), and the
    interruption and reversion rates.
  - Every rate shows its numerator and denominator.
  - Limits under `ux` in `.forge/controls.json` exit 2 when exceeded; a limit never trips below
    20 samples.
- **`forge harness revert <run> --reason R`**: records that a person undid a run's effect, so the
  reversion rate counts it.
- **`agentic-ux` skill**: the agentic-UX control loop (align → authorize → preview → act → verify
  → close/learn, with human authority over all of it and recovery from any stage), the autonomy
  matrix, the approval card, the state model, stop and recovery, the handoff case contract, memory
  controls, measurement, tool design for agents, and anti-patterns. Sources are dated and their
  disagreements stated. `agent-controls` points to it for the user-facing side.
- **`FORGE_RECALL=0`** (or `false`/`off`/`no`): turns recalled memory off at SessionStart. Neither
  the durable recall index nor the learned lessons are injected; the repo's handoff, goal and
  history still load.

### Changed

- The orientation block's off line now names both switches: `FORGE_ORIENT=0, FORGE_RECALL=0`.
