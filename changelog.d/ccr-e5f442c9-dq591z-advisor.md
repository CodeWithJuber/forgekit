### Added

- **Advisor-executor for supervised runs: a cheap executor runs the loop, and a strong advisor
  is consulted at the moments that matter, within a budget.** Off unless `harness/policy.yaml`
  has `"advisor": {model, provider?, maxCalls, maxTokens, triggers}` (defaults: `maxCalls` 3,
  `maxTokens` 12000, all five triggers). The model must be served by a route that takes the
  `advisor` step. Loading the controls refuses an unknown key, a value out of range, an
  ambiguous route or an ineligible one. There are five triggers. With `ask`, the executor calls the
  internal `ask_advisor` tool with `{question, context?}`; the loop answers it without the
  gate's executor path, and a step records it with `via: "advisor"`. Once `maxCalls` are used,
  the tool returns a clear refusal. `failure` fires when the same tool fails twice in a row.
  `loop` fires on the third identical call (tool and argument digest), before the fourth
  stops the run. `checkpoint` fires on a `correct` verdict. `final` reviews a draft answer
  before verification. Its `revise` sends fixes back for another round, and its `accept` only
  passes the draft to the verifier, which still decides. The advisor reads a compact brief:
  the task, criteria, summary, last 12 step notes, trigger reason and question or draft, and
  never a full tool output. It answers `{assessment, nextSteps[], risks[], stop?}` or
  `{verdict, reasons[], fixes[]}`. The answer is validated, repaired if almost-JSON, retried
  once if malformed, then dropped and logged. Advice reaches the executor as a labelled,
  untrusted message that grants nothing. A test shows that advice claiming to allow a tool
  changes no gate decision. Advisor spend is counted in the run totals and in
  `usage.advisorCalls`, `usage.advisorTokens` and `usage.advisorCostUsd`, and stays within the
  run's budget. Each consultation logs `advisor.consulted` with trigger, outcome, tokens, cost
  and ms. `forge harness stats` adds `advisorCalls`, `advisorTokens`, `advisorCostUsd`,
  `advisorCostShare`, `advisorTriggers` and `advisorFinal`, and `forge harness status` shows
  `advisor`. With no advisor configured, runs are unchanged, and a test pins an existing
  scenario's event sequence.
