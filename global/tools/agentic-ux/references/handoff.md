# Handoff: an owned case, not a transcript

**Essence:** a handoff succeeds only when someone with the needed authority accepts the
unresolved goal and gets enough context to act on it. Pass the case contract when work moves to a
person or team; pass the six-field needs-input card when the agent only needs one decision.

Source tags and dates are in [sources.md](sources.md). This is the agent-to-human handoff of a
delegated task; `forge handoff` (a session snapshot for the next coding session) is a different
thing.

## The case contract: eleven fields

Source: [DEC] §8.1 (evidence cutoff 2026-11-30).

| Field | Required content | Failure it prevents |
| --- | --- | --- |
| goal | the outcome still needed, in the person's words | solving the last message instead of the case |
| verified-facts | identity or account facts and records, with source and recency | generated assumptions treated as truth |
| constraints | access needs, deadlines, policies, communication preferences | repeated questions, broken known needs |
| action-ledger | actions attempted, completed, failed, reversed, awaiting external state | duplicate transactions, contradictory remedies |
| current-state | what is paused, committed, unverified or still exposed | unsafe resume, wrong ownership decisions |
| escalation-reason | ambiguity, risk, permission, repeated failure, user request or policy trigger | generic "AI could not help" routing |
| evidence | documents, error ids, confirmations, provenance | the recipient rebuilding the investigation |
| residual-risk | data exposure, money owed, time pressure, affected parties | late containment |
| next-decision | the exact judgement, authorization or skill needed | handing off to a role that cannot act |
| receiving-owner | a named person, team or queue, with its acceptance state | orphaned cases, false closure |
| user-communication | what the person was told, the next update, the contact route | uncertainty, abandonment, repeated status requests |

**Rules**

- Keep verified facts apart from agent inference, and completed actions apart from attempted ones.
- Transfer only authorized, relevant context, not every memory the agent holds.
- The recipient can accept, redirect or reject the case. Until someone accepts, it stays open:
  escalation is not resolution.
- People can ask for a human without proving the agent failed, repeating a phrase or crossing a
  maze. Set honest expectations about availability, role, wait and authority: "a specialist"
  that is an unmonitored inbox is a false promise.
- While a human review is pending, the agent does no consequential work unless that was
  explicitly authorized.
- After transfer, keep one shared case state so agents and people do not repeat or contradict
  actions. A human's correction goes back into the case and, with governance, into future
  behaviour. The person can return to self-service without losing the human's remedy.
- Vendor guidance (Twilio, Salesforce, via [DEC] §8.1) is useful for implementation patterns; its
  customer-performance claims are not independent evidence.

## Escalate early, before frustration

When to hand off matters as much as what the case carries. In a randomized field experiment on
Alibaba's Taobao customer service (Wang, Zhu, Feng, Lu and Jia, arXiv 2605.14830, v1 2026-05-14;
abstract read 2026-11-30), workers supervised an agentic AI that handled AI-eligible chats. Human
intervention preserved service quality for technical escalations (an issue beyond the AI's
capability) but helped less for emotional ones (frustration already built up), after which
workers also put in less effort; early intervention sustained that effort.

Figures from [DOCX] §4, not in the abstract: average chat time fell 3.2% overall, 16.8% on
AI-eligible chats and 1.8% on manual chats (a spillover); retrials barely changed; satisfaction on
AI-eligible chats fell by 0.412 points. Human-initiated escalations headed off steep rating drops.

- Escalate early at capability or ambiguity limits, before emotional friction builds up.
- Pass all of the verified identity, prior context and staged work, so the human adds judgement
  and the person does not repeat themselves ([DOCX] §4).
- An organisational trade-off (via [DOCX] §4): specialised supervisory roles protect routine
  quality but risk emotional depletion and skill erosion; integrated roles help complex manual
  work but stay exposed to late emotional escalations.

## The needs-input card: six fields

When the agent needs one decision and keeps the task, it sends this instead of the full case
([HTML] §4).

| Field | Carries |
| --- | --- |
| Decision | the smallest question that unblocks the task |
| Reason | why the system cannot safely choose alone |
| Evidence | files, logs, diff, policy, preview: what the decision rests on |
| Consequence | what each choice permits or changes |
| Expiry | when the answer goes stale or the task stops |
| Recovery | what happens if the person declines, delays or lacks permission |

- Style a low-risk question differently from a production approval.
- The notification is a pointer: "Task needs input: Refactor authentication / Decision: choose
  target branch / Waiting since: 14:32 / Open task". No repository content, patches, credentials
  or approve button on a lock screen.
- On open, recheck account, role, task version and whether the decision is still live. Resume
  the same task from its checkpoint; never start a second one.

## Takeover: the person finishes it

When the person takes over ([HTML] §6), pass a trigger plus a context package: the original
task; what completed (do not redo); what failed or is uncertain (why you are here); what is
pending; the decision log; and the state itself. The agent did most of the work; the person does
the part that needed authority the agent did not have.

- Both directions count. Agent to human: package state, attempts, why it stopped, the exact
  decision. Human to agent: the agent confirms what changed before it continues ([SAFE] §2.9).
- Credentials are a common reason: 12% of agent-initiated stops in Anthropic's data were requests
  for missing credentials or access (Anthropic, 2026-02-18, vendor data, read 2026-11-30). Let the
  person type secrets themselves, as in OpenAI's takeover mode, where no screenshots are captured
  ([HTML] §3); never route a secret through the model ([ax-mcp.md](ax-mcp.md)).
- A takeover that breaks the person's tools is a failure: NN/g describes an agent asking someone
  to log into an airline inside an embedded browser where their password manager does not work
  (NN/g, October 2026, via [HTML] §1).

## Measure resolution, not containment

Containment (the share of interactions kept inside automation) rewards delayed escalation and
early closure. Use these instead ([DEC] §8.3); segment by escalation reason and user group.

| Metric | Definition |
| --- | --- |
| ownership acceptance rate | handoffs explicitly accepted by an authorized recipient ÷ all handoffs |
| context completeness | handoffs with every required field holding verified values ÷ all handoffs |
| repeated-explanation rate | people asked to restate information already available and authorized ÷ handed-off people |
| time to accepted owner | escalation trigger → accountable acceptance |
| post-handoff resolution | verified goals resolved after transfer ÷ handed-off goals |
| handoff abandonment | people who leave before ownership or resolution ÷ all handoffs |
| recontact for the same issue | later contacts tied to the unresolved goal (separate from planned follow-up) |
| agent–human action conflict | cases where actors duplicate, reverse or contradict each other unintentionally |

## forgekit

- `forge method check ux <change>` fails when `handoff.fields` lacks `receiving-owner`, and warns
  when fewer than 9 of the 11 fields are declared.
- The `agent-controls` skill's escalation tiers (`escalation` with owners in
  `.forge/controls.json`) say who receives a case; this file says what the case carries.
- `forge harness ux` counts runs that ended `approval_pending` as "needs input"; with
  `ux.needsInputMax` set it trips when that share is too high.
- `forge method check ux` warns when `handoff.escalatesOn` is missing or names neither
  `capability` nor `ambiguity`. `forge diagnose` escalates when one failure signature repeats
  three times: a late, repeated-failure trigger, not an early capability one.
