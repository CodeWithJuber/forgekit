# Spec: agentic-UX practices (wave 10)

## Requirements

### The `agentic-ux` skill

- **FR-001**: `global/tools/agentic-ux/SKILL.md` exists with `name: agentic-ux`.
  - Its description is under 600 characters and triggers on designing or reviewing an agent's UX,
    delegation, approvals, stop/undo, handoff, agent memory or agent metrics.
  - The body is at most 120 lines and holds: the control loop (align → authorize → preview → act
    → verify → close/learn, human authority over all of it, recover from any stage), the autonomy
    matrix, the P0 list, and which forgekit command checks each part.
- **FR-002**: Ten reference files under `global/tools/agentic-ux/references/`, each named in
  SKILL.md and loaded on demand:
  - `control-loop.md`: goal contract, permission dimensions, preview elements, the ten-state
    model, verify and close;
  - `authority.md`: the matrix, the delegation factors, task configurations, autonomy phases
    0–5 and rollback;
  - `oversight.md`: decision boundaries, the approval card, approval-theater tests, three kinds
    of uncertainty, explanations;
  - `stop-recovery.md`: pause/resume/stop/undo/revoke/take over/hand off, a safe-state policy,
    the recovery playbook, the failure taxonomy, the manual route;
  - `handoff.md`: the 11-field case contract and the 6-field needs-input interruption;
  - `memory.md`: Inspect/Correct/Forget, the forget receipt, separate stores, consent kept
    separate from completion;
  - `measurement.md`: the scorecard with formulas, the Glasgow scorecard, launch gates, Yocco's
    proposals labelled, studies, instrumentation;
  - `ax-mcp.md`: agents as users — namespaced tools, `response_format`, errors that name the fix,
    elicitation, server-side enforcement;
  - `anti-patterns.md`: the reports' anti-patterns, deduplicated, each with its correction;
  - `sources.md`: each source with its date and evidence class, and where the reports disagree.
- **FR-003**: Every number in the references names its source and date. Vendor or reported
  figures keep that label. The CMU 12-mode list is cited, not invented.
- **FR-004**: `global/tools/agent-controls/SKILL.md` gains one line pointing to `agentic-ux` for
  the user-facing side; no other skill changes.
- **FR-005**: `test/skills.test.js`, `test/skill_audit.test.js` and `test/intent.test.js` stay
  green.

### `forge method check ux <change>`

- **FR-006**: `checkUx(value)` in `src/method_ux.js` is pure: no I/O, no clock, never throws, and
  it does not change its input.
  - It returns `{ verdict: "pass"|"weak"|"fail", fails, weaknesses, actions: [{ name, declared,
    minimum }], notVerified }`, where `Issue = { field, message }`.
  - Non-object input fails every required field. The string scan is iterative and capped at
    `MAX_DEPTH`.
- **FR-007**: The autonomy matrix is an exported, frozen, hand-set table with a comment naming
  its source.
  - Rows run from consequence low to critical; columns from reversibility easy to irreversible:
    - low: `autonomous-audit, bounded, bounded, approve-before-commit`
    - moderate: `bounded, bounded, approve-before-commit, approve-before-commit`
    - high: `approve-before-commit, approve-before-commit, human-led, human-led`
    - critical: `human-led` in all four columns
  - Strictness order: autonomous-audit < bounded < approve-before-commit < human-led <
    do-not-automate.
  - `minimumOversight(consequence, reversibility)` returns the cell, or `null` for an unknown
    axis.
- **FR-008**: FAIL (exit 1) on any of:
  - placeholder text or a needs-clarification marker (sdlc_spec `NEEDS`) anywhere;
  - a missing `align.outcome`, `align.completionEvidence` or `align.owner`;
  - no `actions`;
  - an unknown `consequence`, `reversibility` or `oversight`, or a duplicate action name
    (ignoring case);
  - oversight below the action's matrix cell;
  - a hard-coded category (payment, delete, external-send, identity, cross-account-share,
    publish) below `approve-before-commit`;
  - an action at `approve-before-commit` or stricter enforced by nothing but `prompt` (only
    permission, sandbox, policy, denylist and approval-gate count);
  - no `stop.stop` or no `stop.pause`;
  - `states` without `blocked`, or without `stopped-with-residual-effects` or `failed`;
  - a handoff with no `receiving-owner`;
  - `memory.used` with inspect, correct or forget missing, or `offMeansOff` not exactly `true`;
  - `disclosure.aiDisclosed` not `true`.
- **FR-009**: WEAK (exit 2), only when nothing FAILs, on any of:
  - every action at `approve-before-commit` or stricter (blanket confirmation);
  - a non-`easy` action whose recovery is not `tested`;
  - an action at exactly `approve-before-commit` while the preview lacks assumptions,
    recovery-limits or omitted-safeguards;
  - an approval card missing actor, action, target, material-values or recovery-limit, or
    missing the modify, reject or stop options;
  - `stop.reportsResidualEffects` not `true`, or `stop.reachesSubagents` `false`;
  - fewer than 9 of the 11 handoff fields;
  - memory without `forgetReceipt`, or with consent bundled into completion;
  - numeric confidence with fewer than two uncertainty kinds;
  - no manual route;
  - no metrics, a metric without a threshold or rationale, or no baseline on any metric;
  - no launch gates;
  - a grant with an open-ended or missing duration, or no revocation.
- **FR-010**: Every run prints the six not-verified lines verbatim: approval-card comprehension,
  real enforcement, stop reaching remote jobs and subagents, recovery against real dependencies,
  thresholds fitting the domain, and accessibility of the supervised journey.
- **FR-011**: The CLI `forge method check ux <change> [--json]` lives in `src/cli/method.js`.
  - It resolves the change, handles a missing file and invalid JSON, and uses the same exit codes
    as `check value`.
  - The human report shows each action's declared and minimum oversight, and Yocco's proposals
    labelled "proposed (Yocco 2026), not validated".
  - `check value` keeps its behaviour.

### `forge harness ux` and `forge harness revert`

- **FR-012**: `src/harness_ux.js` exports a pure `uxReport({ runs, approvals, reverts, paused,
  thresholds })` and a thin `harnessUx(root)`. `harnessUx` reads the recorded runs, the approval
  store with its decision rows, the pause record and the revert log; there is no other new store.
- **FR-013**: A frozen `END_STATES` maps every terminal harness status to the state a person sees:
  - `done` → done;
  - `approval_pending` → needs input;
  - `budget_exhausted`, `recovered` and `interrupted` → partial;
  - `approval_denied`, `approval_timeout` and `killed` → stopped;
  - every other terminal status → failed;
  - `running` → running.

  An unknown status maps to failed and is named in the report. A drift-guard test fails when the
  loop gains a status without an entry.
- **FR-014**: Each metric is reported as `{ num, den, value }`, and a zero denominator gives
  `null`, never 0. The metrics:
  - approval acceptance, denial and expiry rates;
  - median and p90 time to a decision;
  - approvals per run;
  - the end-state distribution;
  - the interruption rate;
  - the reversion rate: distinct reverted runs that ended done ÷ runs that ended done.
- **FR-015**: `.forge/controls.json` may set `ux: { reversionMax, denialMax, needsInputMax }` as
  fractions.
  - Exceeding a limit exits 2 and names the fix.
  - Below 20 decided samples a limit reports "too few samples" and never trips.
  - An unknown key or a non-fraction value exits 1.
  - With no limits set, it exits 0 and prints Yocco's proposals as unvalidated.
- **FR-016**: `forge harness revert <runId> --reason "<why>" [--by <name>]` appends
  `{ runId, reason, by, at }` to `reverts.jsonl` beside the approval store.
  - An unknown run or an empty reason exits 1 with the fix.
  - A run is recorded once.
  - The reason is redacted and capped.

### Memory off means off

- **FR-017**: With `FORGE_RECALL=0` (or `false`/`off`/`no`, any case):
  - `global/guards/recall-load.sh` prints nothing;
  - the SessionStart hook leaves out the learned-lessons block;
  - the repo's handoff, goal and history still load;
  - the orientation's off line names both switches and stays under its 900-byte cap.

### The fifth report ("Best Practices for Agentic UX as of December 2026", .docx)

- **FR-018**: The skill's references carry the fifth report's principles under the source tag
  `[DOCX]`. Each original citation (arXiv id, publisher, date) is kept and labelled "via
  [DOCX]" unless it was read first-hand. The principles, by reference file:
  - `authority.md`:
    - progressive authorization (read / draft / execute) with its four tiers: manual/advisory,
      supervised co-planning, bounded autonomy, full/ambient;
    - interaction cadence: Nielsen's turn-taking / task agents / always-on, and web.dev's
      background / constrained / open-ended;
    - agent initiative and social prominence: roundtable / peripheral / breakout;
    - delegation regret;
  - `control-loop.md`: co-planning with 3–7 outcome steps in domain terms, and decisions
    separated from actions through an inspectable intention queue;
  - `oversight.md`:
    - automation bias against alert fatigue;
    - selective uncertainty and targeted transparency;
    - a policy plane that non-engineers can audit (who changed which rule, when, why);
    - the AI dark patterns: sycophancy, endless "helpful" loops, sneaking;
    - exact executable parameters at approval, never a model summary;
  - `stop-recovery.md`:
    - asynchronous human-on-the-loop work: an interrupt ends queued server-side actions;
      conflict detection across concurrent sessions; ambient agents notify only on exceptions;
      completion receipts list diffs, skipped items and partial failures;
    - cost disclosed before an expensive run, no dead-end limit block, a degraded fallback mode;
    - three-tier reversibility with precision rollback, a delayed undo window and a compensating
      workflow;
    - state drift; aligned context-plus-environment checkpoints (AgentRewind);
    - rollback drills and chaos tests;
    - the four error-UX standards: name the failed step, keep partial work, tell non-events from
      executed errors, give a next path;
    - cognitive debt: provenance attribution, risk-ranked review, learning prompts;
  - `handoff.md`: escalate early at capability or ambiguity limits, before emotional friction (the
    Alibaba field experiment, arXiv 2605.14830, reported figures);
  - `ax-mcp.md`:
    - the Rule of Two: untrusted input, sensitive data and an external state change are never
      together in one run without isolation or per-action confirmation;
    - "a prompt can be argued with, a permission cannot";
    - assistive-technology independence;
  - `memory.md`: the four scopes (session, project/workspace, personal, shared organisational),
    never promoted silently; the six-question memory contract; declared vs inferred; gated writes
    from untrusted sources; turn-level off-the-record; pause vs wipe;
  - `measurement.md`:
    - the new metrics: approval-to-execution ratio, human correction rate, rollback frequency,
      blocked-task rate, delegation regret, post-completion confidence, the
      early-technical-to-late-emotional escalation ratio, verification and recovery on injected
      failures;
    - why engagement metrics mislead;
    - the encoding loop: each production failure becomes a deterministic rule;
    - UX distress signals;
    - NN/g's intent-first team workflow;
  - `sources.md`: the fifth report as a source, its dated citations, and where it disagrees with
    the others.
- **FR-019**: `test/agentic_ux_skill.test.js`:
  - every reference SKILL.md names exists, and every reference file is named in SKILL.md;
  - the SKILL.md body stays at or under 120 lines and the description under 600 characters;
  - every paragraph in `references/` that states a percentage carries a source tag
    (`[DEC]`, `[SAFE]`, `[HTML]`, `[DEEP]`, `[DOCX]`), a URL or an arXiv id.

  This test also proves FR-001 to FR-003.
- **FR-020**: Rule of Two in `checkUx`. When `exposure.untrustedInput` and
  `exposure.sensitiveData` are both `true`, an action with `external: true` FAILs unless its
  oversight is at least `approve-before-commit` or `enforcedBy` includes `sandbox`.
- **FR-021**: New WEAKs in `checkUx`, each its own weakness and only when nothing FAILs:
  - `memory.used` with `memory.scopes` not naming `session` plus at least one durable scope
    (`project`, `personal`, `shared`);
  - `memory.inferredLabelled` not `true`;
  - `memory.untrustedWritesGated` not `true`;
  - `memory.offTheRecord` not `true`;
  - `handoff.escalatesOn` naming neither `capability` nor `ambiguity`;
  - `failureUx` missing any of `failed-step`, `partial-work`, `non-events`, `next-path`;
  - `cost.metered` `true` without `cost.disclosedBeforeRun` `true`.

  Absent sections stay WEAK, never FAIL, so files written for FR-006 to FR-011 keep their verdict
  unless they omit these.
- **FR-022**: The dogfood `agent-ux.json` declares the new fields honestly for forgekit's own
  harness.

## Design

- **Two pure modules, I/O at the edge.** `checkUx` and `uxReport` take plain data; the CLI
  supplies files, the approval store and the clock. This mirrors `src/method_value.js`, so both
  gates share one honesty stance: confidence is never raised, PASS means "no deterministic
  objection", and every run says what it cannot verify.
- **One matrix, three surfaces.**
  - The matrix and strictness order are frozen constants in `src/method_ux.js`.
  - The skill prints the same table.
  - The dogfood `agent-ux.json` describes forgekit's own harness against it.
- **Registry edits in place.** `src/commands.js` holds 2721 of its 2723 lines, so the method usage
  line becomes `check value|ux` and the harness usage gains `ux|revert` without new lines.
- **Off switch reuse.** `recallDisabled(env)` sits beside `orientDisabled` in `src/orient.js` with
  the same vocabulary (`0|false|off|no`). The shell guard uses a lowercase `case` that also works
  in macOS bash 3.2.

## Areas of concern

- **The matrix is a proposed synthesis**, not a validated scoring standard. A team may be stricter
  than a cell, never looser, and the skill and gate say so.
- **The gate grades a declared design.** Comprehension, real enforcement, stop propagation,
  recovery and accessibility need studies and drills; `notVerified` names them on every run.
- **Dwell time is a proxy.** A granted approval may not have been read.
- **Only `harness revert` counts as an undo.** Undo done outside forgekit is invisible; the
  report says so.
- **The revert log is check-then-append.** Two racing reverts of one run can both land; the
  report counts distinct runs, so the metric is unaffected.

## Clarifications

- **Id mapping.** Worker commits and briefs used the unit-letter ids: FR-A1–A5 are FR-001–005,
  FR-B1–B6 are FR-006–011 and FR-C1–C6 are FR-012–016. FR-017 was added during integration.
- **`approval_timeout` is stopped, not failed.** An approval nobody answered in time is a person
  not proceeding, not the agent failing. Changed at integration, with the test changed first.
- **The CLI prints `check value` and `check ux` usage on two lines**, because an existing
  `check value` test pins the single-gate usage line.
- **The dogfood FAIL stands** (see the intent's open questions). It is not hidden by softening the
  declared consequence.
