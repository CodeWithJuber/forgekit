# The control loop

**Essence:** turn a request into a goal contract, grant bounded authority, preview what matters,
act with a live state people can act on, verify the real outcome, and close without bundling
memory consent into completion. Human authority sits over the loop; recovery is reachable from
any stage.

Source tags ([DEC], [SAFE], [HTML], [DEEP], [DOCX]) and dates are in [sources.md](sources.md). Every
table below is adapted from [DEC] §3 (evidence cutoff 2026-11-30) unless it names another source.

## The loop

| Stage | Settles | Leaves behind |
| --- | --- | --- |
| 1 Align | goal, constraints, success evidence | a goal contract |
| 2 Authorize | scope, duration, autonomy | bounded grants a person can read and revoke |
| 3 Preview | plan, assumptions, checkpoints | a plan treated as a hypothesis |
| 4 Act | tools, action ledger, live state | the ledger and the current state |
| 5 Verify | outcome, side effects, evidence | a verification record |
| 6 Close / learn | confirm, correct, consented memory | closure, then back to 1 for the next task |

- **Human authority** (review, redirect, pause, stop) holds decision rights over authorize, act
  and verify.
- **Recover** (undo, contain, compensate, hand off with context and an owner) is reachable from
  act and verify, and returns to align or close. See [stop-recovery.md](stop-recovery.md).
- The loop is not a mandate to show every stage on every task. Low-risk work may pass through
  align, act and verify quietly. Keep every stage reachable, and keep plan, grant and live
  status consistent: if each says something different, the experience has failed even when
  each message is clear.

## 1. Align: the goal contract

Ask the one question whose answer would change the plan, the authority or the risk. Skip the
long intake form. For low-risk work the contract can stay implicit and correctable.

| Field | Question | Decision-relevant example |
| --- | --- | --- |
| Intended outcome | What is different when this is done? | "Traveller arrives before 09:00; every booking confirmed", not "search for travel" |
| Constraints | What must not change or be violated? | budget ceiling, accessibility needs, contract terms, privacy limits |
| Trade-off authority | Which compromises may the agent make? | a longer route for a lower fare, never a different traveller |
| Completion evidence | What independently shows success? | a confirmation id plus the record read back, not "booking step finished" |
| Exception conditions | When must the agent stop and ask? | price over the ceiling, identity mismatch, conflicting records |
| Affected parties | Who else feels the effect? | recipients, account holders, customers, colleagues |
| Ownership | Who owns unresolved work? | a named queue, team or person |

- Write success as a **verified end state**, never as activity.
- When a goal is unsafe, outside authority or unsuited to automation, say so before planning
  and offer the alternative.
- Bound the request: ask for budget, deadline, who may be contacted and what is off-limits, then
  echo the goal back in plain words ([SAFE] §1).
- An informational request stays informational. In an incident reported by the CMU study
  (arXiv 2611.00291, 2026-10-30, via [SAFE]), an agent asked to *find* cheap eggs *bought* a
  dozen for about $31.
- Name the authorized context: which files, channels and systems the agent may inspect. Ask one
  high-leverage question with sensible defaults when a wrong guess would be costly, rather than
  guessing silently or interrogating (Pixelmojo, after Nielsen and NN/g, via [DOCX] §1).

## 2. Authorize: grants a person can reason about

A grant names who may do what, to which resource, for which purpose, for how long, with what
sharing, and how to revoke it.

| Dimension | Weak grant | Better delegation language | Control it needs |
| --- | --- | --- | --- |
| Actor | "This app" | "Travel agent, acting for you" | identity bound to the principal |
| Action | "Manage mail" | "Read selected messages and draft replies; never send" | read, draft, write, send, delete and administer kept separate |
| Resource | "All files" | "The three attached documents and the selected folder" | resource selection and scope view |
| Purpose | "Improve your experience" | "Compare these documents for the procurement summary" | purpose limit and change notice |
| Duration | "Always allow" | "Until this task closes" or a stated expiry | expiry, renewal, revocation |
| Sharing | "Use connected services" | "May read Calendar; may send nothing to anyone outside" | per-destination disclosure and confirmation |
| Delegation | "Use helpers" | "May start one read-only research subagent on the same folder" | inherited scope narrows; subagents visible |
| Recovery | no remedy stated | "Drafts can be deleted; sent messages cannot be unsent" | reversibility disclosure and route |

- Reauthorize when the action, resource, recipient, duration or purpose changes materially.
- Task approval never turns into standing account authority on its own. Where standing access
  helps, show all active grants in one place with expiry and revoke.
- Proactivity and authority are separate switches: an agent may suggest a cheaper hotel and
  still have no authority to book it ([HTML] §1).
- Describe a tool's real capability and risk in product words. The MCP specification
  (revision 2026-07-28) treats tool descriptions and annotations as untrusted unless they come
  from a trusted server ([DEC] §3.2).

## 3. Preview: the plan as a coordination artifact

A plan helps the person judge whether the approach fits the goal, authority and risk. It is not
evidence that execution will be safe.

| Element | Why it is in the preview | What not to imply |
| --- | --- | --- |
| Outcome and success evidence | aligns the approach with the end state | that finishing steps guarantees the outcome |
| Assumptions | opens interpretation to correction | that inferred preferences are confirmed |
| External commitments | names sends, purchases, submissions, deletions, bookings, shared changes | that one "Run" covers every later commitment |
| Data flows | shows resources and recipients | that read access permits disclosure |
| Checkpoints | states where control returns, and why | that more checkpoints mean more safety |
| Uncertainties and alternatives | supports a real trade-off | that confident wording settles missing evidence |
| Recovery limits | says what can and cannot be undone | that cancelling restores everything |
| Omitted safeguards | invites review of risks the plan leaves out | that an unlisted risk is covered |

- Scale depth to consequence and familiarity. Skip the preview for a simple low-risk task.
- Make the plan editable in place: numbered steps, what each step touches, side-effect flags,
  delete or reorder without rewriting the request ([HTML] P0).
- Show what the agent assumed apart from what it did: an assumption is cheapest to correct before
  work starts ([HTML] §2).
- When the environment changes mid-run, treat the plan as stale and return to the decision.

**Co-planning** lowers the cost of supervision: before it calls an external tool, the agent turns
the intent into a short plan the person can edit. Keep it to 3–7 outcome steps in domain terms,
never internal API or tool names (UXreviewer.io, undated, via [DOCX] §2). Microsoft Research's
Magentic-UI (2025 report and CHI 2026, via [DOCX] §2) works this way and names the trade-off: a
plan in plain language is legible and editable, but less flexible than opaque internal planning.

**Separate decisions from actions.** The agent writes each intended external action as structured
data to an inspectable intention queue instead of calling the API mid-reasoning, so cancelling a
flawed plan leaves no side effect (February 2026 systems-engineering guidance cited to MVA India,
via [DOCX] §2). The queue is also where a delayed undo window lives
([stop-recovery.md](stop-recovery.md)).

## 4. Act: state people can act on

At any moment the person can answer six questions: what is it trying to achieve now, what has
already changed, what is happening now, what is blocked or uncertain, what comes next that
matters, and what can I still do.

**The ten states**

| State | Minimum meaning | Next actions |
| --- | --- | --- |
| proposed | nothing external is committed | edit goal, constraints, plan or authority |
| authorized | a bounded action may proceed under stated scope | inspect scope, revoke, proceed |
| running | named steps are active; finished effects stay visible | pause, redirect, stop |
| blocked | a missing decision, permission, dependency or inconsistency stops progress | resolve, skip safely, change approach, hand off |
| awaiting-external | a third party has not confirmed the effect | refresh evidence, cancel if possible, escalate |
| committed-unverified | an external action was requested; evidence is incomplete | verify independently; never label complete |
| verified | the agreed evidence confirms the end state | close, fix residual issues, save approved learning |
| paused | no new action begins; outstanding effects are explicit | resume, revise, stop, recover |
| stopped-with-residual-effects | execution halted; some changes or obligations remain | inspect, contain, compensate, hand off |
| reversed | exact rollback or a compensating remedy is verified | confirm closure, record unresolved loss |

- "Completed" means the agreed verification passed, never that a tool returned without error.
- "Stopped" says which of paused, cancellation requested, safely halted, or halted with
  unresolved effects happened.
- Status outlives the conversation, so a person or support agent can rebuild what was committed
  without scrolling.
- Smaller vocabularies map onto these ten: Linear's minimum (thinking / waiting for input /
  executing / finished, via [HTML] §2) and four end states (finished / partial / needs input /
  failed, Microsoft via [SAFE] §2.7). Whatever the vocabulary, "waiting for input" must look
  different from "busy".
- Plain-language status with details on demand: "Searching flights (step 1 of 4)", not a tool
  call with parameters ([HTML] §2).
- A correction is a state change, not a chat append: show what changed, what it supersedes, which
  pending actions, approvals, memories and assumptions it invalidates, and what happens next
  ([HTML] §6).

**Long waits** ([HTML] §4, after Nielsen 1993 and NN/g): design four moments.

| Moment | Do |
| --- | --- |
| Kickoff | confirm the plan and set expectations before the expensive part |
| Live progress | real steps and findings so far; completed and remaining steps instead of a fake percent bar; retries shown, never silent |
| Away | keep working; notify only when done, stuck or a decision is needed |
| Return | a reviewable receipt of what happened; assume the person remembers nothing |

Nielsen's rule (1993, via [HTML] §4): past about 10 seconds people turn to other things and need a
progress indicator and a clear way to interrupt. A long tool call returns a task handle at once
and keeps durable state, so a restart resumes the same task.

## 5–6. Verify, close and learn

Define the verification method before acting on consequential work, so the agent cannot pick a
convenient success test afterwards.

| Closing question | Evidence or control | Failure avoided |
| --- | --- | --- |
| Was the outcome achieved? | source-system readback, artifact test, recipient confirmation, explicit acceptance | activity mistaken for success |
| Were there side effects? | the ledger reconciled against commitments and recipients | hidden notices, duplicates, unintended sharing |
| Is anything pending? | named dependency, owner and next review | premature closure, orphaned work |
| Can the person still remedy it? | working undo, compensation, correction, dispute or support route | dead-end completion |
| What will be remembered? | a specific memory proposal with purpose, duration and controls | consent bundled into completion |
| Will behaviour change next time? | notice plus accept, modify or disable | silent personalisation drift |

Keep three statements apart: "the task finished", "I approved the outcome", and "I permit the
system to remember or repeat this". See [memory.md](memory.md).

## forgekit

- `forge method check ux <change>` reads `intent/<change>/agent-ux.json`: it fails without
  `align.outcome`, `align.completionEvidence` and `align.owner`, without a `blocked` state or a
  failure/stop state, and warns when a grant has no expiry or revocation.
- `forge harness ux` maps every harness end status to a user-facing state (done, needs input,
  partial, stopped, failed, running) and names any status it does not know.
- For coding work, `forge sdlc intent "<title>"`, `forge sdlc spec <change>` and
  `forge sdlc plan <change>` give a reviewable intent, spec and plan before any code.
- `forge harness approvals list` is the nearest thing to an intention queue: a call the policy
  gates waits there with its exact tool name and arguments, and the run ends needing input until
  a person decides. Calls the policy allows run at once; there is no queue for them.
