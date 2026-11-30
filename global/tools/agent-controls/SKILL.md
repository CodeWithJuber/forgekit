---
name: agent-controls
description: Keep people in control of AI agents as they scale. It covers eight human-in-the-loop controls (approval gate, confidence routing, sampled review, exception queue, escalation path, dual control, audit replay, kill switch), each matched to a risk tier. Use it when designing or reviewing an agent that touches payments, contracts, customers, regulated decisions or production, when someone asks how much autonomy to give an agent, or after an incident. It runs `forge harness controls` and fixes the gaps.
---

# agent-controls: autonomy is earned, not granted

Match the control to the risk tier, not to the technology. Every production agent gets a kill
switch. The higher the tier, the more people stand between a proposal and its effect.

For the user-facing side (approval card, states, handoff, metrics), use the `agentic-ux` skill.

## The eight controls

| Control | How it works | Best for | Watch for | forgekit |
| --- | --- | --- | --- | --- |
| Approval gate | the agent proposes; a person approves before anything runs; every decision is logged | payments, contracts, customer-facing messages | approval fatigue turning review into rubber-stamping | `forge harness approvals`; mark tools `approval` in a profile |
| Confidence routing | only low-confidence outputs reach a person; the rest flow through and are logged | high-volume triage (claims, tickets, invoices) | scores never calibrated against real outcomes | `confidence.threshold` and `calibrated` in `.forge/controls.json` |
| Sampled review | everything runs; a random slice is checked each week and fixes go back into evals and prompts | mature, low-risk, stable flows | samples too small to catch rare, costly errors | `forge harness sample --rate 5` |
| Exception queue | rules catch what the agent cannot handle (missing data, policy flags) and park it for a person | rules-heavy operations (KYC, invoices, onboarding) | backlogs that quietly breach the SLA | `forge harness approvals list`; `exceptions.slaHours` |
| Escalation path | clear triggers hand the case up a ladder of people, with full context | customer service, complaints, disputes | handoffs that make the customer repeat everything | `escalation` tiers with owners |
| Dual control | two different people must sign off before a high-risk action runs | payments above a limit, regulated decisions | slowness: keep it for the top risk tier only | `dual: [<tool>]` in the harness profile; `approvals grant <id> --by <name>` |
| Audit replay | every step is recorded (prompt, data, tools, output) and can be replayed after the fact | regulated decisions and post-incident reviews | gaps in logging tool calls and retrieved data | `forge harness run` records; `forge harness replay` and `audit` |
| Kill switch | hard limits on cost, errors and drift pause the agent and hand work back to people | every production agent, without exception | a switch nobody has tested | `forge harness pause` and `resume --rehearsal`; trip it from `forge sdlc band` |

## Steps

1. List the agent's actions and give each a risk tier in `.forge/controls.json`, with the
   controls each tier needs:

   ```json
   {"tiers": {"high": {"controls": ["approval", "dual", "replay", "kill"]},
              "medium": {"controls": ["approval", "replay", "kill"]},
              "low": {"controls": ["sampled", "kill"]}},
    "actions": [{"name": "refunds over 500", "tier": "high"}, {"name": "ticket replies", "tier": "medium"}],
    "sampling": {"rate": 5, "lastReview": "2026-11-27"},
    "confidence": {"threshold": 0.8, "calibrated": "2026-11-20"},
    "exceptions": {"slaHours": 24},
    "escalation": [{"owner": "Operations"}, {"owner": "Specialist"}, {"owner": "Risk owner"}],
    "killSwitch": {"limits": {"costUsd": 50, "errorRate": 0.2, "drift": "3 sigma"}}}
   ```

2. Run `forge harness controls`. It reports all eight against the config and the harness policy,
   names each gap with its fix, and lists every action whose tier needs a control that is
   missing. It exits 1 while a gap remains.
3. Put dual control in the harness policy, not only in the config. A profile's `dual` list makes
   those tools' approvals need two different `--by` names. The policy is reviewed and trusted
   (`forge harness trust`), so an agent cannot quietly drop it.
4. Rehearse the kill switch: `forge harness pause --reason drill` stops supervised runs at their
   next step, and `forge harness resume --rehearsal` records the drill. Wire the limits to a
   monitor, for example a `forge sdlc band` job that runs `forge harness pause` on exit 2.
5. Review the sample each week (`forge harness sample`), and record `sampling.lastReview`.
   Turn what you find into evals or prompt fixes.

## Limits

- `--by` names are not authenticated: one person typing two names gets both grants. Dual control
  proves two names, not two people, unless approvals come through a channel that knows who is
  acting.
- The pause stops a supervised run at its next step. A tool already running finishes, and its
  effects land. Anyone who can run `forge harness resume` can lift a pause, so keep that command
  out of the agents' own tools.

- The report checks that controls are configured and recent, not that people use them well. An
  approval queue that is always clicked through is a gate in name only. Watch approval times
  and denial rates.
- Confidence scores are only as good as their calibration. Compare them against real outcomes
  before you trust a threshold.
