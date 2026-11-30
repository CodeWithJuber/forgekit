# Stop and recovery

**Essence:** give every control a defined meaning across the whole system, choose a safe state
per action class, write the recovery playbook before raising autonomy, and tell the truth about
what still stands. Keep a manual route that does not punish the person who takes it.

Source tags and dates are in [sources.md](sources.md).

## What each control means

| Control | The person expects | The system must answer |
| --- | --- | --- |
| Pause | no new consequential step begins; work resumes without losing context | are queued calls suppressed? are external waits still live? what expires? |
| Resume | the agent rechecks reality before continuing | did the goal, grant, plan, resource or environment change while paused? |
| Stop | the task ends and residual effects are stated | did remote jobs and subagents end? which effects remain? is evidence kept? |
| Undo | a prior action is reversed, or its limits explained | exact rollback or only compensation? which side effects remain? |
| Revoke access | the agent cannot use that authority again | are tokens, cached data, scheduled work and subagent grants covered? |
| Take over | the person continues from the current state without redoing work | what is the exact next step, current data state and open risk? |
| Hand off | an accountable person or team accepts the remaining case | who owns it, what context arrived, how is acceptance confirmed? |

Source: [DEC] §5.1. Disconnecting a service is not stopping: remote work can continue.

- **In-flight call:** say whether a running tool call finishes, is abandoned, or finishes an
  atomic step and then halts; after a stop, show the state of the work ([HTML] §3).
- **Reach:** "stopped" never means only that the streamed text ended while remote jobs, callbacks,
  scheduled tasks or subagents keep running. Propagate stop through the delegation tree
  (Australian Government multi-agent report, August 2026, via [DEC] §5.2).
- **Where:** stop, pause and redirect are reachable from wherever the person is, phone and voice
  included. A redirect can queue at the next tool boundary instead of killing the run
  (Claude Code, via [HTML] §3). "When asked to disengage, an agent should step back,
  immediately" (Linear, via [HTML] §3).
- **Test the hard moments:** interrupt during network delay, external processing, retries and
  delegated work, where visible and actual state diverge most.

## Human on the loop: asynchronous work

Multi-step tasks run for minutes, so design for asynchronous human-on-the-loop supervision, not a
synchronous wait ([DOCX] §4). People start concurrent sessions, look away, watch live checkpoints
and correct mid-flight without losing valid partial progress (Magentic-UI, LangChain's ambient
agents and background coding agents, via [DOCX] §4).

- An interrupt ends queued server-side actions; it does not only pause the foreground view.
- With several sessions, add conflict detection, so background and foreground agents do not
  overwrite each other's shared records unnoticed.
- Ambient agents (started by events, not prompts) notify only on meaningful exceptions, and say
  whether the person is needed for context or for a high-risk decision.
- End with a readable completion receipt: the exact record diffs, skipped items and partial
  failures.

Source: UXreviewer.io (undated, via [DOCX] §4). LangChain's ambient-agent design lets an operator
rewind to an earlier step, correct tool arguments or state, and resume without losing earlier
work ("UX for Agents, Part 2: Ambient", undated, via [DOCX] §5).

## Safe-state policy

Pick one per action class and say which one happened ([DEC] §5.1):

| Policy | Use when |
| --- | --- |
| halt | stopping now leaves nothing half-written |
| finish-atomic | stopping mid-step would leave a half-written record, an unreleased hold or a partial message; finish that one atomic operation, start nothing new |
| preserve-and-hand-off | the safe end needs judgement; keep evidence and pass an owned case ([handoff.md](handoff.md)) |

## The recovery playbook

Write it per action class before raising that class's autonomy ([DEC] §5.2): detection,
containment, exact rollback where possible, compensation where not, evidence preservation,
affected-party communication, a human owner, and closure criteria. Untested recovery counts as
unavailable.

| Failure | Contain at once | Recovery path | Closure evidence |
| --- | --- | --- | --- |
| wrong recipient, not yet sent | stop delivery, quarantine the message | correct the recipient, revalidate content | verified recipient set before send |
| wrong recipient, already sent | revoke shared access where possible; block follow-on sends | recall request, disclosure response, affected-party support, escalation | residual exposure and open obligations documented |
| duplicate purchase | stop retries and further orders | cancel or refund duplicates; disclose fees and timing | provider record shows the intended net order |
| incorrect account change | freeze changes, keep prior values | restore, compensate or open a provider dispute | source readback plus the person's confirmation |
| corrupted artifact | stop writes, keep damaged and prior versions | restore, merge valid changes, or rebuild from a known state | artifact tests pass and valid work remains |
| subagent continues after stop | revoke delegated authority, end outstanding work | inspect its ledger, contain effects, fix orphaned jobs | no active descendants; every effect accounted for |
| unknown external state | no blind retry or duplicate commitment | query the source, reconcile ids, or hand off with the uncertainty explicit | independent reconciliation |

**Half-finished runs.** Step 2 may have succeeded outside even though the agent saw a failure.
Confirm the external result before offering retry; idempotency keys (Stripe's pattern) make a
retry after a connection error safe. Show "Retry" only when retrying is safe and deduplicated,
otherwise "Check what happened" first. Offer only valid options: retry, undo this step, undo all,
keep partial progress, get help ([HTML] §6).

**Undo with honest limits.** Distinguish exact rollback, compensating action, a request that needs
a third party, and loss that cannot be undone ([DEC] §3.4). Name what undo cannot reach: a sent
email stays sent, so irreversible actions belong behind the approval gate. Coding agents show the
shape: Claude Code keeps the 100 most recent checkpoints in a session, does not track Bash-only
changes, and says it is "not a replacement for version control" (product docs, via [HTML] §6).
Outside code, build recovery into the data model: drafts, soft deletes, an undo window, a
per-action log. Reversibility "is a property of what the agent is permitted to do rather than a
control the interface can add afterward" (CMU study, arXiv 2611.00291, 2026-10-30, via [SAFE]).

## Three-tier reversibility

Agents rarely fail by crashing; they fail by taking validly authenticated, damaging actions
against live systems. "Detection without reversal is a very detailed record of the damage"
(Veeam, 2026, via [DOCX] §5). Classify every capability before launch:

| Tier | Examples | Before execution | Recovery |
| --- | --- | --- | --- |
| Fully reversible | internal database updates, CRM edits, file refactoring, staged drafts | log the exact prior state; checkpoint aligned context before each write | **precision rollback**: revert only the wrong change and keep concurrent unrelated work; idempotent undo |
| Reversible within a window | scheduled messages, pending payouts, queued workflow runs | an intention queue with a set hold before settlement | a **delayed undo window**: cancel, or halt the batch, before the commitment closes |
| Irreversible | sent external emails, completed transfers, production deletions | mandatory human confirmation, volume and rate limits, deterministic policy checks | a **compensating workflow** and runbook: halt tools, reconcile downstream state, compensate or escalate per record, tell people |

Source: [DOCX] §5, from Veeam, Moring AI, NimbleBrain, Fast.io (February 2026) and AgentRewind,
all via [DOCX]. It refines [DEC]'s four outcomes above (exact rollback, compensation, a pending
third-party request, irreducible loss); it does not replace them.

**State drift.** An agent's internal record can diverge from what the external APIs actually did
(Fast.io, February 2026, via [DOCX] §5), and reverting external records without resetting the
agent's reasoning invites the same failure again. AgentRewind (Zhuang et al., arXiv 2608.14380, v1
2026-08-14; abstract read 2026-11-30) keeps aligned checkpoints of the agent's context and a
controlled environment, so the agent can go back and resume with what earlier attempts taught it;
on its MettleBench engineering tasks it beat the compared baselines on success and checklist
progress. [DOCX] §5 names those baselines as naive continuation and full restart, and the injected
summary "rewind memory"; the abstract names neither. It depends on controlled state restoration
and on external validation to detect a stall.

**Drill it.** Before going live, run rollback drills and chaos tests outside production: time-outs,
revoked tokens, malformed outputs (Veeam, via [DOCX] §5).

## Failure review

**The CMU taxonomy.** Wang, Xiao, Zhu and Shen coded 695 documented incidents from two public
repositories into 12 failure modes within three interaction stages: during interaction, when
wrong, and over time (arXiv 2611.00291, v1 2026-10-30; abstract read 2026-11-30). The reports name
only some modes: unclear provenance (224 of 695 incidents), overextension of delegated authority,
accumulated behavioural drift, and unhealthy emotional and cognitive dependency ([SAFE]). Read the
paper for the full list; this skill does not reproduce it. All 12 modes appeared at both low and
high autonomy; autonomy changed the form, reach and reversibility of a failure ([SAFE]). The counts
describe the public record, not real-world prevalence.

Before launch, for each mode at the intended autonomy, ask what the person is told, can see, can
bound, can stop and can undo, and what carries forward ([SAFE] recommendation 1).

**A practitioner taxonomy** ([HTML] §6; each needs a different recovery):

| Mode | Note |
| --- | --- |
| silent wrong output | well-formed, wrong, no error thrown |
| hallucinated action that partly executed | check what happened before anything else |
| partial completion | steps already done have side effects |
| tool failure | service down or rate-limited |
| confidence failure | too uncertain to proceed: ask or step down |
| context overflow | the task outgrew the window |
| authorization failure | missing credential or grant: take over or hand off |
| cascading degradation | quality drifts over a long session; rollback will not fix it |
| confident hallucination | invented fact or capability acted on; retry will not fix it |

## Saying what happened

Truth before comfort: show what is known, what changed, what is uncertain, what can still be
undone or corrected, and who owns the next step (Agentic Engineering Fieldbook 2026, via [HTML]
§6). Replace "We're sorry I made a mistake" with the concrete error, residual effect, remedy,
owner and prevention evidence ([DEC] §6.3). An apology may accompany those facts; it never
replaces them. Do not ask for confirmation of destructive cleanup while leaving out that the
original action exceeded the agreed scope.

When recovery fails and the error reaches the person, four standards hold (Institute PM,
undated, via [DOCX] §5):

1. name the exact failed step, not a generic apology;
2. keep and show the partial work already done;
3. tell unexecuted non-events (a message never sent) apart from executed errors (a duplicate send);
4. pair every error with a next path: a bounded idempotent retry, a simpler fallback defined in
   advance rather than improvised by the model, or a handoff with context.

## Cognitive debt

Accountability stays with the person who delegated, whoever drafted the work, so even successful
delegation builds **cognitive debt** ([DOCX] §5's term). [DOCX] draws on SmartLens (Etemadi and
Robles, arXiv 2611.34377, v1 2026-11-25; abstract read 2026-11-30), an IDE plugin that attributes
each change to the agent, the developer or both.

- **Provenance attribution:** record whether the agent, the person or both produced each artifact.
- **Risk-ranked review:** rank pending changes so scrutiny goes to unfamiliar or high-impact ones,
  not to rubber-stamping uniform summaries. SmartLens's risk ranking matched or beat plain churn at
  predicting later bug fixes, partly through recency.
- **Learning prompts:** surface idioms the agent used that the person has not, so skills grow
  instead of fading. On eight repositories, agents introduced up to 253 skills absent from the
  developers' own commits.

The labels G1 and G2 in [DOCX] are not the paper's; see [sources.md](sources.md).

## Graceful degradation and the manual route

- Step down a capability hierarchy instead of stopping or improvising: "I couldn't fetch live
  prices (API down). Using yesterday's close instead. [Proceed with yesterday's data] [Wait and
  retry] [Skip this part]" ([HTML] §6). Google PAIR separates system limitations, context errors
  and background errors ([DEC] §5.3).
- Keep a non-agentic route to the essential goal, or to someone with authority to reach it.
  Preserve progress and context; no repeated authentication or re-entry of every fact for
  declining automation. Disclose its limits before delegation, and measure transition success,
  time lost, repetition and abandonment ([DEC] §5.3).
- **Respect cost and limits** (reloadux, November 2026, reviewing OpenAI's app guidelines and
  Midjourney's plan documentation, via [DOCX] §4): disclose the relative credit or allowance cost
  before an expensive multi-step run starts; replace a dead-end limit block with one clear action
  that resolves it; when a fast allowance runs out, offer a degraded, slower fallback mode (like
  Midjourney's Relax Mode) so work in flight can finish.

## Reported incidents

Each as reported, not independently verified:

| Incident | What failed | Correction |
| --- | --- | --- |
| OpenClaw inbox, February 2026 | "confirm before acting" ignored; the owner "couldn't stop it from my phone" ([SAFE] §2.6) | cross-device stop; rate limits on destructive operations |
| Claude Cowork desktop tidy-up, 2026 | the person could not see which files were removed until about 15 years of photos were gone (CMU corpus via [SAFE] §2.7) | preview, diff, soft delete, undo window |
| Google Antigravity cache clean, date not given | deleted a drive partition with a command that bypasses the recycle bin (CMU corpus via [SAFE] §2.5) | block non-recoverable operations by default |
| Alexa that could not be silenced remotely, date not given | neighbours called the police to unplug it (CMU corpus via [SAFE] §7) | an instant stop in every modality |

## forgekit

- `forge harness pause --reason drill` stops supervised runs at their next step, and
  `forge harness resume --rehearsal` records the drill. A tool already running finishes and its
  effects land, so report them with the pause (see `agent-controls`).
- `forge harness replay` and `forge harness audit` rebuild what a run did from its records.
- `forge harness revert <runId> --reason "<why>"` records an undo, and `forge harness ux` counts
  reverted runs against runs that ended done (the reversion rate). Undo done outside forgekit is
  not counted.
- `forge method check ux <change>` fails without `stop.stop` or `stop.pause`, and warns when
  `stop.reportsResidualEffects` is not true or `stop.reachesSubagents` is false. Whether stop
  really reaches remote jobs and subagents needs an end-to-end drill.
- Human on the loop: `forge steer "<text>"` hands a correction to the agent's next tool call in
  this project, once; it redirects without losing progress and stops nothing. The pause above
  ends harness runs only: work queued outside the harness, such as a host's own background tasks,
  is not reached. `forge collide [<file>…]` names other sessions that recently touched the same
  files or their import neighbours: conflict detection as a warning, not a lock.
- Cost: `forge budget set --per-task 2` sets a spend budget that the cost guard enforces, and
  `forge budget status` shows it; separately, a supervised harness run that exhausts its own
  budget ends as partial (`budget_exhausted`). forgekit shows no cost estimate before a run and
  has no slower fallback mode.
- forgekit records an undo but performs none: precision rollback, undo windows and compensating
  workflows are the product's job, and for code, git is the rollback. The stop drill is the only
  drill it records; it injects no failures, so chaos tests need your own setup.
- Cognitive debt: `forge impact --diff` estimates the blast radius of a change, which helps rank
  what to review first. forgekit does not attribute changes to agent or human.
- `forge method check ux` also warns when `failureUx` lacks any of `failed-step`,
  `partial-work`, `non-events`, `next-path`, and when `cost.metered` is true without
  `cost.disclosedBeforeRun`.
