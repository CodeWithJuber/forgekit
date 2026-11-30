# Plan: plan review gate (wave 11)

## Files that change

- `src/plan_review.js`, `test/plan_review.test.js`: new — pure plan parsing, step classification, review and the chat card (unit u45, the contract every other unit imports).
- `src/plan_gate.js`, `test/plan_gate.test.js`: new — the PermissionRequest decision, the prompt-reply handshake and the record store (u46).
- `hooks/hooks.json`, `src/hosts.js`, `src/cortex_hook_main.js`, `test/hook_manifests.test.js`: the `PermissionRequest` entry for `ExitPlanMode` and the prompt-reply hook (u46).
- `src/cli/harness.js`, `src/harness_ux.js`, `test/harness_ux.test.js`, `test/harness_plan_cli.test.js`: `forge harness plan check|status|approve|reject` and the plan metrics (u47).
- `src/dash.js`, `src/dash.html`, `test/dash_plan.test.js`: the loopback plan view (u48).
- `src/commands.js`, `README.md`, `docs/GUIDE.md`, `mintlify/guides/supervised-runs.mdx`, `global/commands/skills/harness/SKILL.md`, `global/tools/agentic-ux/references/oversight.md`, `changelog.d/plan-review-gate.md`: the registry usage line in place, and docs (coordinator).

## Order of the work

1. Build the pure core test-first on fixture plans: parse, classify, review, card (FR-001, FR-002, FR-003, FR-004) — `src/plan_review.js`
2. Build the gate decision and the prompt-reply handshake test-first, including the self-approval refusal (FR-005, FR-006, FR-007, FR-008) — `src/plan_gate.js`
3. Register the hook for Claude Code and wire Codex's Stop hook (FR-013, FR-014) — `hooks/hooks.json`
4. Add the CLI and the plan metrics (FR-009, FR-010, FR-011) — `src/cli/harness.js`
5. Add the dash plan view behind the existing write token (FR-012) — `src/dash.js`
6. Registry, docs, changelog; render and check the docs (FR-009, FR-014) — `src/commands.js`

## Tests that prove it

- Fixture plans: numbered, bulleted, headed, nested, empty, oversized, non-string input; stable hash across trailing whitespace (FR-001) — `test/plan_review.test.js`
- Each risk word list maps to its class, modifiers move consequence and reversibility, unmatched steps stay unclassified, Rule of Two flags (FR-002, FR-003) — `test/plan_review.test.js`
- The card puts risky steps first, prints "Not checked" and the reply line, and stays within maxLines (FR-004) — `test/plan_review.test.js`
- Deny with the card on a risky plan; allow once on a matching fresh approval; never allow on a mismatched hash or session or an expired or used approval; no decision under off, native and non-risky risky (FR-005, FR-008) — `test/plan_gate.test.js`
- `approve` and `approve: notes` record an approval only while a review is pending; any other prompt does not; the agent-session CLI refusal (FR-006, FR-007) — `test/plan_gate.test.js`
- The hook manifest declares PermissionRequest/ExitPlanMode and the plugin validates (FR-014) — `test/hook_manifests.test.js`
- Codex Stop: a `<proposed_plan>` block is reviewed, `stop_hook_active` is honoured (FR-013) — `test/plan_gate.test.js`
- `harness plan check` exit codes, `status`, `approve`/`reject` (FR-009, FR-010) — `test/harness_plan_cli.test.js`
- Plan metrics with num/den and null on zero (FR-011) — `test/harness_ux.test.js`
- The dash plan view refuses writes without the token and from a non-loopback host (FR-012) — `test/dash_plan.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because every module uses Node built-ins only.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because nothing native is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each unit writes its tests first and runs them red before the code exists.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the registry usage line, GUIDE, Mintlify, the slash command, the agentic-ux reference and a changelog entry change with it, and `forge docs check` must agree.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the card and CLI output use `BRAND`.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the gate reads only the hook event and forgekit's own private records; notes pass through `redactSecrets`.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no new skill is added; the card appears only when a plan is gated, and the existing agentic-ux reference gains a short section.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the word lists, `PLAN_MAX_BYTES`, the 30-minute approval lifetime and `maxLines` are exported constants with a hand-set comment.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; classification is fixed word lists.
- C10 (SHOULD keep each change small enough to review alone.): pass because the four units each own their own files and are reviewed separately.
