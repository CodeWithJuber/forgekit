### Added

- **`forge sprint`, a three-agent app harness** (after Anthropic's "Harness design for long-running application development").
  - **Three new crew agents:** `app-planner` turns 1-4 sentences into a product spec split into sprints. `app-generator` builds one sprint against a contract that `app-evaluator` agreed. `app-evaluator` tests the running app with Playwright and grades it.
  - **The gate between them refuses:**
    - a spec that names files, code or the stack;
    - code before both roles sign the same contract version, or a contract edited after signing;
    - a hand-off that is not a new, clean commit;
    - a grade that is not the evaluator's, is for another commit or contract, skips a criterion, or fails one without a bug at a real `file:line`;
    - any grade after the code changed since the hand-off.
  - **Hard thresholds:** a sprint passes only when every criterion passes and depth, functionality, design and code all reach `--bar`. Otherwise `feedback.md` goes back to the generator.
  - **Budget:** `next` drives the loop and stops at `--budget-hours`, at `--budget-usd` (estimated from this project's Claude Code logs since `init`), or after `--max-attempts` failed grades.
  - **The `app-harness` skill** gives the lead the loop.
- **`estimateSpendFromLogs` takes `since` and `project`** to count one run's spend in one project.
