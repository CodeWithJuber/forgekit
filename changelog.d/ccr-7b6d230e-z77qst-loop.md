### Added

- **Budget notes in `forge harness run`.** At 50%, 75% and 90% of a run's step budget (`turns`)
  and of its time budget (`milliseconds`), the next coding turn reads one note, once per
  threshold: `6 steps / 4 min left: finish the required work and verify.` A jump past two
  thresholds says only the higher one, a run given no budget gets none, and each note logs
  `budget.warned`. This is the loop's share of LangChain's harness changes ("Improving Deep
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
  replaced by the once-each 50/75/90% step and time notes above.
