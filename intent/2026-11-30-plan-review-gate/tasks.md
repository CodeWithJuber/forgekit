# Tasks: plan review gate (wave 11)

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [ ] T001 [P] Build the pure core test-first on fixture plans: parse, classify, review, card (FR-001, FR-002, FR-003, FR-004) — `src/plan_review.js`
- [ ] T002 [P] Build the gate decision and the prompt-reply handshake test-first, including the self-approval refusal (FR-005, FR-006, FR-007, FR-008) — `src/plan_gate.js`
- [ ] T003 [P] Register the hook for Claude Code and wire Codex's Stop hook (FR-013, FR-014) — `hooks/hooks.json`
- [ ] T004 [P] Add the CLI and the plan metrics (FR-009, FR-010, FR-011) — `src/cli/harness.js`
- [ ] T005 [P] Add the dash plan view behind the existing write token (FR-012) — `src/dash.js`
- [ ] T006 [P] Registry, docs, changelog; render and check the docs (FR-009, FR-014) — `src/commands.js`
- [ ] T007 Test: Fixture plans: numbered, bulleted, headed, nested, empty, oversized, non-string input; stable hash across trailing whitespace (FR-001) — `test/plan_review.test.js`
- [ ] T008 Test: Each risk word list maps to its class, modifiers move consequence and reversibility, unmatched steps stay unclassified, Rule of Two flags (FR-002, FR-003) — `test/plan_review.test.js`
- [ ] T009 Test: The card puts risky steps first, prints "Not checked" and the reply line, and stays within maxLines (FR-004) — `test/plan_review.test.js`
- [ ] T010 Test: Deny with the card on a risky plan; allow once on a matching fresh approval; never allow on a mismatched hash or session or an expired or used approval; no decision under off, native and non-risky risky (FR-005, FR-008) — `test/plan_gate.test.js`
- [ ] T011 Test: `approve` and `approve: notes` record an approval only while a review is pending; any other prompt does not; the agent-session CLI refusal (FR-006, FR-007) — `test/plan_gate.test.js`
- [ ] T012 [P] Test: The hook manifest declares PermissionRequest/ExitPlanMode and the plugin validates (FR-014) — `test/hook_manifests.test.js`
- [ ] T013 Test: Codex Stop: a `<proposed_plan>` block is reviewed, `stop_hook_active` is honoured (FR-013) — `test/plan_gate.test.js`
- [ ] T014 [P] Test: `harness plan check` exit codes, `status`, `approve`/`reject` (FR-009, FR-010) — `test/harness_plan_cli.test.js`
- [ ] T015 [P] Test: Plan metrics with num/den and null on zero (FR-011) — `test/harness_ux.test.js`
- [ ] T016 [P] Test: The dash plan view refuses writes without the token and from a non-loopback host (FR-012) — `test/dash_plan.test.js`
