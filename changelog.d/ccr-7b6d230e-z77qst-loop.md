### Added

- **Budget notes in `forge harness run`.** At 50%, 75% and 90% of each budget a run was given
  (steps, time, tokens, tool calls and cost), the next coding turn reads a note naming what is
  left of it, once per threshold: `6 steps left: finish the required work and verify.` Budgets
  that cross on the same turn share one note (`4 min / 1200 tokens left: …`), a jump past two
  thresholds says only the higher one, a budget the run was not given gets none, and each
  crossing logs `budget.warned` with its `budgetName` and `threshold`. This is the loop's share of LangChain's harness changes ("Improving Deep
  Agents with harness engineering", 17 Feb 2026: 52.8% to 66.5% on Terminal Bench 2.0 with the
  model held fixed); the host hooks got theirs earlier.
- **Effort per step (the reasoning sandwich).** `"effort"` in `harness/policy.yaml` sets the
  base level (`low`, `medium`, `high`, `xhigh` or `max`). The opening planning turn, every
  checkpoint and the turn after a failed verification run one level higher; coding and tool
  turns run at the base; an advisor's final review counts as a verify step. LangChain's
  xhigh/high/xhigh sandwich scored 66.5%, against 63.6% for high only. The router sends
  `output_config.effort` to Claude models on `api.anthropic.com` and `reasoning_effort` to
  OpenAI reasoning models on `api.openai.com`, clamped to the levels each model takes, and
  nothing to any other route or model unless the route declares
  `"effort": {"field", "levels"}` (or refuses it with `false`). Each model call's level and
  step kind is in the trace (`provider.started`, `provider.completed`, `advisor.consulted`) and
  survives retention; `forge harness routes` shows each route's `effort`.
- **Per-model harness profiles.** Built-in `claude`, `openai` and `default` profiles, keyed by
  model-id pattern, first match wins. Each may set a prompt addendum, a tool `allow`/`deny`
  list that only narrows, `budgetWarnings`, `sandwich` and explicit `levels`. Override or add
  them with `modelProfiles` in `harness/policy.yaml`; loading refuses unknown keys and wrong
  types. The run's profile is chosen by the model its coding steps go to first, and its name and
  digest go into `run.planned`, `run.resumed` and the run summary as `modelProfile`.
  `forge harness status` lists `effort` and the profiles in match order.

### Changed

- **The loop's budget warning.** The note that every turn repeated from 70% of any budget is
  replaced by the once-each 50/75/90% notes above, which cover the same budgets (steps, time,
  tokens, tool calls and cost) but only those the run was given.
