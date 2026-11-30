# Agentic-UX practices in forgekit's tools and skills

## Problem

The owner handed over four December-2026 agentic-UX reports and two diagrams (the control loop,
and the consequence × reversibility autonomy matrix) and asked for all of it to live in
forgekit's tools and skills. A coverage map of the repo (2026-11-30) found the harness side
strong: kill switch, approval gates with dual control, irreversibility risk classes per trust
stage, replay, fail-closed pause and injection scanning. But nine practices had no surface:

- intent preview and the approval-card layout;
- per-action authority on the product side;
- user-facing end states (the harness ends in technical statuses such as `hook_veto`);
- UX metrics and the reversion tripwire;
- AI disclosure;
- a failure-taxonomy review;
- `response_format` on MCP tools;
- anti-sludge rules;
- a UX evaluation scorecard.

`agent-controls` already said "watch approval times and denial rates", but no command computed
them. Nothing let a person turn recalled memory off ("off means off").

## Proposed outcome

Three pieces, each ranked first and unblocked by Jev (`hikmah decide`, 2026-11-30):

1. **An `agentic-ux` skill.** A short SKILL.md plus ten reference files loaded on demand (0.423,
   against 0.273 for folding into agent-controls and 0.245 for spreading across skills).
2. **`forge method check ux <change>`.** A deterministic gate over `intent/<change>/agent-ux.json`
   and the method pipeline's UX stage (0.421, against 0.267 for extending `harness controls` and
   0.229 for a new top-level command).
3. **`forge harness ux` and `forge harness revert`.** A report over the harness's own approval
   store and run records (0.461, against 0.206 for changing the loop's terminal states and 0.131
   for `response_format` on every MCP tool).

The build also added `FORGE_RECALL=0`, which turns recalled memory off at SessionStart. Each
check prints what it cannot verify, and a PASS means only "no deterministic objection".

## Affected users and systems

- **A builder designing any agentic product with forgekit**: the method pipeline's UX stage.
- **A person supervising forgekit's own harness runs**: the report and the revert log.
- **The coding agent itself**, when asked to design or review an agent's UX: the skill.
- **Files touched**: `src/method_ux.js`, `src/cli/method.js`, `src/harness_ux.js`,
  `src/cli/harness.js`, `src/orient.js`, `src/cortex_hook_main.js`,
  `global/guards/recall-load.sh`, `global/tools/agentic-ux/**`, the
  `global/tools/agent-controls/SKILL.md` pointer, the registry, docs and Mintlify.

## Constraints

- **Code:** zero runtime dependencies, pure functions with the I/O at the CLI edge, and every
  ratchet at or under its record. `src/commands.js` is two lines under its size cap, so registry
  edits are made in place.
- **No universal thresholds.** The fourth report deliberately invents none, while the first
  proposes Yocco's (reversion above 5%, plan acceptance below 85%, override above 10%). A team
  declares its own, with a rationale; Yocco's figures are printed only as labelled suggestions.
- **Sources stay honest.** Every number keeps its source and date. The CMU study's 12 modes
  (arXiv 2611.00291) are cited, not invented: the reports name only four.
- **The harness loop's terminal statuses do not change.** The report maps them.
- **Out of scope here:** `response_format` and elicitation on forgekit's own MCP tools (lowest
  ranked; the skill documents the practice), and visual design (`frontend-design`/`unslop` own it).

## Open questions

- **Stage-5 spend and write-external.** The dogfood check of forgekit's own harness FAILs: at
  stage 5, `spend` and `write-external` commit after one exact-call approval, while the matrix
  minimum for high consequence with difficult or irreversible reversibility is human-led. Jev
  tied prepare-only-by-default (0.318) with dual-by-default (0.317); report-only scored 0.194.
  Changing the default affects existing stage-5 profiles, so it is the owner's call (D-0002).
- **Per-user state on a shared `FORGE_HOME`.** On a runner where several OS users share one
  `FORGE_HOME`, `$FORGE_HOME/discovery` is created owner-only (mode 0700), so other users cannot
  save workspace Jev settings. The harness's private workspace files may hit the same issue.
  Reported, not fixed here.
