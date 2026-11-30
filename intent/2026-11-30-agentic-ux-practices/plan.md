# Plan: agentic-UX practices (wave 10)

## Files that change

- `global/tools/agentic-ux/SKILL.md` and `global/tools/agentic-ux/references/*.md`: new — the skill and its ten on-demand references (unit u38).
- `global/tools/agent-controls/SKILL.md`: one pointer line to `agentic-ux` (u38).
- `src/method_ux.js`, `test/method_ux.test.js`: new — the pure agentic-UX gate and its tests (u39).
- `src/cli/method.js`: `check ux` beside `check value` (u39).
- `src/harness_ux.js`, `test/harness_ux.test.js`: new — the pure report, END_STATES and the revert log (u40).
- `src/cli/harness.js`: `harness ux` and `harness revert` (u40).
- `src/orient.js`, `src/cortex_hook_main.js`, `global/guards/recall-load.sh`, `test/cortex_hook_main.test.js`, `test/hook_budget.test.js`: the `FORGE_RECALL` off switch (coordinator).
- `src/commands.js`, `README.md`, `ARCHITECTURE.md`, `docs/GUIDE.md`, `mintlify/cli/labs.mdx`, `mintlify/guides/supervised-runs.mdx`, `mintlify/concepts/cross-session-memory.mdx`, `global/commands/skills/*/SKILL.md`, `changelog.d/agentic-ux-practices.md`: registry edits in place, docs and rendered blocks (coordinator).
- `intent/2026-11-30-agentic-ux-practices/agent-ux.json`: the dogfood description of forgekit's own harness (coordinator).

## Order of the work

1. Write the tests for the off switch and see them fail, then add `recallDisabled` and the guard check (FR-017) — `test/cortex_hook_main.test.js`
2. Build the gate test-first: one test per FAIL and WEAK trigger, the 16 matrix cells, the CLI exit codes (FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `src/method_ux.js`
3. Build the report test-first: fixtures for every rate, the zero-denominator rule, the tripwire and the revert log (FR-012, FR-013, FR-014, FR-015, FR-016) — `src/harness_ux.js`
4. Write the skill and references from the four reports, with every number sourced (FR-001, FR-002, FR-003, FR-004) — `global/tools/agentic-ux/SKILL.md`
5. Wire the registry in place, render the docs and write the changelog (FR-011, FR-016) — `src/commands.js`
6. Run the gate on the dogfood file and report its result (FR-008) — `intent/2026-11-30-agentic-ux-practices/agent-ux.json`
7. Add the fifth report's principles to the references and write the skill test first (FR-002, FR-003, FR-018, FR-019) — `test/agentic_ux_skill.test.js`
8. Add the Rule of Two FAIL and the new WEAKs to the gate, test-first (FR-020, FR-021) — `src/method_ux.js`
9. Declare the new fields in the dogfood file and run the gate again (FR-022) — `intent/2026-11-30-agentic-ux-practices/agent-ux.json`

## Tests that prove it

- Each FAIL trigger, each WEAK trigger, every matrix cell, deep input and non-object input (FR-006, FR-007, FR-008, FR-009) — `test/method_ux.test.js`
- The CLI: missing file, invalid JSON, unknown subcommand, and PASS, WEAK and FAIL exit codes; `check value` unchanged (FR-010, FR-011) — `test/method_ux.test.js`
- END_STATES for every status, plus a drift guard over the loop's statuses (FR-013) — `test/harness_ux.test.js`
- Rates with num/den, null on a zero denominator, the tripwire below and above 20 samples, invalid limits, and idempotent revert (FR-012, FR-014, FR-015, FR-016) — `test/harness_ux.test.js`
- `FORGE_RECALL=0/false/off/NO` drops the lessons and keeps the orientation (FR-017) — `test/cortex_hook_main.test.js`
- `recall-load.sh` prints nothing with `FORGE_RECALL=0` and the index otherwise (FR-017) — `test/hook_budget.test.js`
- The skill passes the skill and intent suites (FR-001, FR-004, FR-005) — `test/skills.test.js`
- Every reference is linked and exists, SKILL.md stays within its size limits, every percentage paragraph carries a source, and each fifth-report principle has its anchor phrase in its reference (FR-001, FR-002, FR-003, FR-018, FR-019) — `test/agentic_ux_skill.test.js`
- The Rule of Two FAIL and each new WEAK fire alone, and a file without the new sections keeps its verdict (FR-020, FR-021) — `test/method_ux.test.js`
- The dogfood file runs through the gate in a test, and its verdict and named findings are pinned (FR-022) — `test/method_ux.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because every new module uses Node built-ins only and `package.json` is untouched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added; everything is pure JS.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/method_ux.test.js` and `test/harness_ux.test.js` failed before their modules existed (module not found), and the two `FORGE_RECALL` tests failed before the switch was added.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the registry, README table, GUIDE harness table and env-var row, three Mintlify pages, the rendered slash commands and the changelog are updated; `forge docs check` reports agreement.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the CLI output uses `BRAND.cli`/`BRAND.brand` as the existing handlers do.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the gate reads one JSON file and the report reads forgekit's own records; revert reasons are passed through `redactSecrets`.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the coverage map of 2026-11-30 found nine practices no existing skill covers, and Jev ranked a new skill with references first (0.423 vs 0.273 and 0.245); the description is 508 characters and the detail loads on demand.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the matrix is labelled a proposed synthesis (December 2026 report), the 20-sample floor and the `HANDOFF_MIN` of 9 are hand-set in comments, and Yocco's figures are printed as unvalidated proposals, never applied.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; every rule is a fixed, readable check.
- C10 (SHOULD keep each change small enough to review alone.): pass because each unit is reviewable alone (u38 docs only, u39 three files, u40 three files) and the coordinator commits are separate.
