---
name: agentic-ux
description: Design or review how people delegate to an AI agent and stay in control. Covers the control loop (align, authorize, preview, act, verify, close, recover), the consequence × reversibility autonomy matrix, the approval card, the ten-state model, stop and undo, the handoff case, agent memory controls, agent UX metrics, and tools for agents as users. Use when designing or reviewing an agent's UX, delegation or autonomy level, an approval prompt, stop or undo, a human handoff, agent memory, or agent metrics.
---

# agentic-ux: design delegation, not conversation

People no longer operate the software step by step; they delegate work under bounded authority
and supervise it. Design that relationship: what the agent may do, what the person sees and can
change while it runs, and what can still be undone. This skill is the user-facing side;
`agent-controls` owns the operator's controls, `trust-principles` the agent's own conduct and
`persuasion-design` honest wording.

## Steps

1. **Inventory the action classes** (read, draft, write, send, buy, delete, administer,
   schedule, delegate, remember) and name the task's owner and completion evidence.
2. **Place every action in the matrix.** Declare oversight at or above its cell, apply the
   hard-coded floor, and name what enforces it outside the model.
3. **Write `intent/<change>/agent-ux.json`** and run `forge method check ux <change>`. Fix every
   FAIL; report every WEAK.
4. **Design each part** from the reference that holds it (table below).
5. **Declare metrics and launch gates** with your own thresholds, a rationale and a baseline.
6. **After launch**, run `forge harness ux` and `forge harness controls`, drill the stop, and
   record every undo with `forge harness revert`.

Done when every action's oversight is at or above its cell, `forge method check ux` shows no FAIL
and each WEAK is reported, and every item it lists as not verified has a named study or drill.

## The control loop

| Stage | Settles |
| --- | --- |
| 1 Align | goal, constraints, success evidence |
| 2 Authorize | scope, duration, autonomy |
| 3 Preview | plan, assumptions, checkpoints |
| 4 Act | tools, action ledger, live state |
| 5 Verify | outcome, side effects, evidence |
| 6 Close / learn | confirm, correct, consented memory; then back to 1 |

**Human authority** (review, redirect, pause, stop) holds decision rights over authorize, act and
verify. **Recover** (undo, contain, compensate, hand off with context and an owner) is reachable
from act and verify and returns to align or close. Keep every stage reachable and consistent;
show only what the task's risk needs.

## The autonomy matrix

| Consequence ↓ / reversibility → | easy | costly | difficult | irreversible |
| --- | --- | --- | --- | --- |
| low | autonomous-audit | bounded | bounded | approve-before-commit |
| moderate | bounded | bounded | approve-before-commit | approve-before-commit |
| high | approve-before-commit | approve-before-commit | human-led | human-led |
| critical | human-led | human-led | human-led | human-led |

*Oversight is a starting default, not a safety guarantee. Approval must include
decision-relevant context and effective stop/recovery rights.* A proposed synthesis, not a
validated standard: stricter than the cell is allowed, looser is not, and `do-not-automate` sits
above `human-led`. **Hard-coded floor:** payment, delete, external send, identity change,
cross-account share and publish are `approve-before-commit` or stricter in every cell.

## P0: before any autonomous action

1. One named task, one owner, one completion evidence. Steps you can write down in advance make a
   workflow, so build the workflow.
2. Authority per action: matrix cell, hard-coded floor, `do-not-automate` where safe oversight is
   impossible.
3. Enforcement outside the model (permission, sandbox, policy, denylist, approval gate). An
   instruction to the agent is not a permission; the UI promises only what that layer enforces.
4. A preview before consequential work: assumptions, external commitments, recovery limits,
   omitted safeguards; editable in place.
5. An approval card for the change, not the plan: actor, action, target, material values, current
   state, recovery limit; approve, modify, reject, ask for evidence, delegate, stop.
6. States people can act on, including blocked, committed-unverified, paused and
   stopped-with-residual-effects; "done" only after verification.
7. Stop, pause and redirect always reachable, with defined in-flight behaviour, residual effects
   reported, and reach into subagents and scheduled work.
8. An action ledger from the system of record, and undo with honest limits (exact rollback,
   compensation or none), each tested.
9. The agent is disclosed, a named human is accountable, and a manual route exists.
10. If the agent remembers: inspect, correct, forget, a forget receipt, and off means off.

## Which check covers which part

| Part | forgekit | It cannot show |
| --- | --- | --- |
| the declared design, P0 1–10 | `forge method check ux <change>` | that people understand the card, or that enforcement enforces |
| operator controls by risk tier | `forge harness controls` | that people use them well |
| live approvals, dual control | `forge harness approvals list`, `forge harness approvals grant <id> --by <name>` | that a granted approval was read |
| stop drill | `forge harness pause --reason drill`, `forge harness resume --rehearsal` | that stop reaches remote jobs (a running tool finishes) |
| action ledger | `forge harness replay`, `forge harness audit` | effects outside the harness |
| end states, UX metrics, reversion tripwire | `forge harness ux`, `forge harness revert <runId> --reason "<why>"` | undo done outside forgekit |
| forgekit's own memory | `forge recall list`, `forge harness memory review`, `forge memory forget`; `FORGE_RECALL=0` turns it off | that forgetting reaches derived copies |
| injected instructions | the `injection-watch` guard, `forge crawl`, `forge scan` | that the agent ignored them |
| keyboard reach of controls | `forge uicheck interact <file-or-url>` | screen-reader, voice or switch use |

A PASS means no deterministic objection. Comprehension, real enforcement, stop reaching subagents,
recovery against real dependencies, domain-fit thresholds and accessibility need studies and drills.

## References

| Open | When |
| --- | --- |
| [references/control-loop.md](references/control-loop.md) | writing the goal contract, grants, preview, the ten states, verify and close |
| [references/authority.md](references/authority.md) | placing actions in the matrix, choosing a task configuration, planning autonomy phases and rollback |
| [references/oversight.md](references/oversight.md) | an approval card or checkpoint, approval-theater tests, uncertainty, explanations, disclosure |
| [references/stop-recovery.md](references/stop-recovery.md) | pause, stop, undo, revoke, take over; a safe-state policy, recovery playbook, failure review, manual route |
| [references/handoff.md](references/handoff.md) | escalating to a person, or asking the person for one decision mid-task |
| [references/memory.md](references/memory.md) | the agent keeps anything about people past the task |
| [references/measurement.md](references/measurement.md) | metrics, thresholds, launch gates, studies, instrumentation |
| [references/ax-mcp.md](references/ax-mcp.md) | the user is another agent: tools, MCP servers, elicitation, mandates |
| [references/anti-patterns.md](references/anti-patterns.md) | reviewing a design or an incident |
| [references/sources.md](references/sources.md) | checking a number, a date, an evidence class, or where the reports disagree |

## Rules

- **Thresholds are yours to set**, each with a rationale and a baseline; no universal percentage
  exists. Yocco's (reversion above 5%, plan acceptance below 85%, override above 10%; Smashing
  Magazine, 2026-02-11) are proposals, not validated.
- **Evaluate joint performance** against a manual baseline: verified outcomes, supervision burden,
  seeded-error detection, recovery. Satisfaction is not safety, and every number keeps its source.
- **Rule of Two:** untrusted input, sensitive data and an external state change never meet in one
  run without isolation or approval before commit ([ax-mcp.md](references/ax-mcp.md)).
