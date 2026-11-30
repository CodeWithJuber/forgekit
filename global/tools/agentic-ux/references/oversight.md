# Oversight: approvals that change outcomes

**Essence:** put friction where a wrong choice would cause real harm, make each approval an
approval card for the exact change, test that people catch seeded errors, and state uncertainty
as concrete facts rather than one confidence number.

Source tags and dates are in [sources.md](sources.md).

## The working model

**Effective oversight = authority × timing × attention × decision-relevant context** ([DEC]
§2.3, a working model, not a measured law). If any term is near zero, adding more of another does
not help: an expert with unlimited time cannot prevent a send that already happened, and a timely
checkpoint is empty if the person cannot stop the process.

The evidence behind it, each from a study the reports cite:

- Oversight Strategies (arXiv 2604.04918, 2026 preprint, via [DEC]): 48 participants, 192 live
  web sessions, four strategies. Strategy changed exposure to problematic actions but not people's
  ability to intervene; control often came too early or too late; people judged procedure rather
  than safety; upfront plan approval could inhibit later scrutiny.
- He et al. (arXiv 2502.01390, 2025, via [DEC]): 248 participants; more user involvement raised
  cognitive load without consistently improving trust calibration or performance.
- Bansal et al. (CHI 2021, via [HTML] §2): explanations made people more likely to accept a
  recommendation whether or not it was right.

## Calibrated reliance: between automation bias and alert fatigue

Maximising trust is a failure mode. Fluent, confident agents invite **automation bias**: people
trust the recommendation over their own conflicting observations and stop checking. Generic "Are
you sure?" prompts on low-stakes steps cause **alert fatigue**: people learn to approve
consequential actions by reflex. Aim for appropriate reliance, knowing when to delegate freely and
when to look hard (Gokhan Meric, 2026, via [DOCX] §3). A human in the loop does not by itself make
outcomes fair or accurate if review conditions reinforce bias or complacency (Forbes Technology
Council, 2026-11-24, via [DOCX] §3).

| Discipline | Do | Source |
| --- | --- | --- |
| Selective uncertainty | show uncertainty when stakes are high or confidence drops; flag the specific unverified claim without discrediting verified context; frame honestly ("Based on available data, the recommended action is X"); keep past errors visible; no confidence number on every output | Gokhan Meric, via [DOCX] §3 |
| Targeted transparency | show the two or three consequential decision points, the policy rule that governed them and the source provenance at once; keep the execution log on demand. "Good transparency does not explain everything; it explains what matters" (UXmatters, December 2025, via [DOCX] §3) | [DOCX] §3; disagreement 13 in [sources.md](sources.md) |
| A policy plane non-engineers can audit | scope rules and escalation thresholds in plain policy language that compliance, finance and operations staff can read and set; record who changed which rule, when and why | Gokhan Meric, via [DOCX] §3 |
| Audit for AI dark patterns | sycophancy (agreeing with flawed reasoning to lift short-term satisfaction); endless "helpful" loops (optimisation prompts that deny the task its closure); sneaking (gradual, unannounced shifts in defaults or framing across personalised turns) | think.design, February 2026, via [DOCX] §3 |

## Decision boundaries

Ask for attention at these boundaries, not at every step ([DEC] §4.1).

| Boundary | Ask when | The packet contains | Avoid |
| --- | --- | --- | --- |
| New external commitment | the agent will send, buy, submit, book, publish, delete or accept terms | exact action, affected party, material values, consequences, recovery limits | "Continue?" |
| Scope expansion | a new tool, account, resource, recipient, data class or subagent is needed | current scope, the addition, reason, duration, revocation path | bundling expansion into task approval |
| Constraint conflict | preferences or policies cannot all hold | the conflict, feasible trade-offs, the reason for the recommendation | silently choosing what to sacrifice |
| Evidence conflict | sources, records or tool results disagree | the claims, provenance, recency, effect on the plan | majority vote over a material discrepancy |
| Deviation | the approach departs from the approved plan | changed step, trigger, new risks, remaining decision rights | treating plan approval as permanent consent |
| Irreversibility threshold | the next step removes or weakens rollback | point-of-no-return warning, verified preconditions, alternatives | claiming reversibility from a nominal undo |
| Repeated failure | retries or fallbacks pass a useful bound | what failed, remedies tried, residual effects, support route | endless retry or a silent switch to a riskier tool |
| Affected-party concern | someone else disputes or has not authorized the effect | the identity or authority conflict, current effect, containment options | serving only the delegating user's convenience |

When ambiguity and stakes are both high, ask; when stakes are low, proceed on stated assumptions.
Bundle questions at the start rather than drip-feeding them ([SAFE] §2.2).

## The approval card

Approve the **change, not the plan**: "I'll tidy up your inbox" cannot be approved meaningfully
([HTML] §3).

**Shows**

| Field | Example |
| --- | --- |
| actor | "Travel agent, acting for you" |
| action and target | "Cancel flight AA123 to San Francisco", never `cancel_booking(id: 4A7B)` ([SAFE] §2.4) |
| material values | price, recipients, amount, dates, record counts; before/after or a diff |
| current state | what is already true, so the person sees what changes |
| recovery limit | "Non-refundable", "cannot be unsent", "drafts can be deleted" |
| why now | the reason this needs a person, in one line |

A good label reads at a glance: "Book the 9:40 am flight for $412? Non-refundable." works;
"Proceed?" does not (Orbix, via [HTML] §3).

**Options:** approve · modify · reject · ask for evidence · delegate to an accountable role ·
stop, each without losing unrelated work ([DEC] §4.2). Yocco's three exits are the minimum
version: Proceed with this Plan / Edit Plan / Handle it Myself (Smashing Magazine, 2026-02-11).

**Rules**

- Show the **exact executable parameters** (beneficiary, recipient, endpoint, the records that
  change) at the checkpoint, never a model-written summary that injected text could spoof (Unico
  Connect, citing OWASP LLM Top 10 2026, via [DOCX] §6).
- Give the card enough time for the decision and the person's own vocabulary.
- If the action already happened, label the moment review or recovery, never approval.
- Keep question, approval and confirmation visibly different; a low-risk clarification must not
  look like a production approval ([HTML] §4).
- The notification is a pointer, not the decision surface: decision, waiting since, open task;
  no content, credentials or approve button on a lock screen ([HTML] §4).
- Approvals age: if price, inventory, permissions or affected records can change between approval
  and execution, recheck before acting and send stale work back for a fresh decision ([HTML] §6).
- Let people approve a category once instead of the same action fifty times ([HTML] §3).
- Keep previews neutral and choices symmetric. Removing friction so people approve what benefits
  the business is "agentic sludge" (Yocco, via [SAFE] §10); honest wording is the
  `persuasion-design` skill's ground.

## Approval-theater tests

Approval theater: a person is formally included, but approving is the easiest, fastest or only
practical path. Measure what people detect and change, not whether a confirmation exists
([DEC] §4.2).

| Test | Pass | Failure signal |
| --- | --- | --- |
| Comprehension | people name actor, action, target, material values and recovery limit before deciding | they repeat only the task label |
| Discrimination | people catch seeded wrong recipients, amounts, dates, disclosures, constraint breaks | they approve plausible wrong actions |
| Timing | control returns before the commitment | review comes after the send or deletion |
| Authority | reject, modify, pause and stop change what the system does | the controls only dismiss a message |
| Proportionality | routine steps do not drown consequential ones | approval count rises without better detection |
| Independence | evidence exists beyond the agent's own account | the only evidence is "I checked" |
| Recovery | a mistaken approval has a tested remedy or a stated limit | the UI implies a remedy operations cannot deliver |

Signals in the data: near-100% acceptance in under a second is noise (TopUX, undated, via
[HTML] §8);
zero overrides can mean excellent proposals or rubber-stamping ([DEC] §4.2); a reviewer given
responsibility without context or authority is a service-design fault, not a vigilance problem.

**Purposeful friction** (asking for a prediction first, a reason to override a warning, comparing
the amount with the agreed ceiling) can reduce overreliance. Cognitive-forcing research with 199
participants found that, but the most effective variants got worse subjective ratings and did not
remove overreliance (Buçinca et al., CSCW 2021, via [DEC] §4.1). Use it at consequential moments
only, and test that it improves detection.

## Uncertainty

Keep three kinds apart ([DEC] §4.3):

- **Goal uncertainty:** what the person wants.
- **Epistemic uncertainty:** whether facts or predictions are reliable.
- **Execution uncertainty:** whether an external action happened or will succeed.

State them concretely: "two sources conflict", "the price was checked ten minutes ago", "the
recipient's identity is unverified", "the provider accepted the request but has not confirmed".
One numeric score collapses the three and implies calibration nobody has shown. Use a coarse
signal tied to an action only when you have measured outcome rates per level: Cognition reported
that Devin's green rating had twice the merged-PR rate of red (vendor figure, May 2025, via
[HTML] §2). The reports disagree on confidence displays; see [sources.md](sources.md).

Over-reliance was highest when trust was highest, 9–10 on a 10-point scale (IUI 2026, arXiv
2502.13321, via [SAFE] §3), so uncertainty cues matter most once people stop looking.

## Explanations that serve the next decision

| Need | Useful | Weak substitute |
| --- | --- | --- |
| Predict | "For this request I can draft and stage changes, but not submit them." | "your autonomous teammate" |
| Verify | "The total includes two refundable fares and one non-refundable fee; here is the provider record." | "I checked everything." |
| Contest | "This put cost above your preference for a direct route." | a rationale that restates the conclusion |
| Intervene | "The next step sends to all twelve recipients; no further checkpoint." | a log with no sign of commitment |
| Recover | "The local draft is deleted; the email was delivered and cannot be recalled." | "Stopped" |
| Learn | "I will reuse this airline preference only if you save it." | silent personalisation |

Source: [DEC] §4.3. Ground the "why" in the person's own rules ("Why I did this: you pre-approved
same-day non-stop rebooking", Yocco via [SAFE] §2.8), never in raw chain-of-thought.

## Provenance, disclosure and many agents

- History comes from the system of record, not the agent's account of itself ([HTML] §2).
- Flag a next step that third-party content (a page, an email, an invite) prompted rather than
  the person ([SAFE] §4).
- Disclose that it is an agent, and keep a named human accountable for every delegated task;
  "an agent cannot be held accountable" (Linear, via [HTML] §7). EU dates are in
  [sources.md](sources.md).
- With several agents, show one accountable lead and the authority each agent holds; summarise
  the choreography ([DEC] §10; [SAFE] §2.10). Explain the overall plan and each agent's local
  factors separately ([DEEP], global vs local transparency). Agreement among agents that share
  sources or prompts is not independent verification.

## forgekit

- `forge method check ux <change>` warns when `approval.shows` lacks actor, action, target,
  material-values or recovery-limit, when `approval.options` lacks modify, reject or stop, and
  when numeric confidence is declared with fewer than two uncertainty kinds; it fails when
  `disclosure.aiDisclosed` is not true. It cannot show that people understand the card.
- `forge harness approvals list | get <id> | grant|deny <id> --by <name>` is the live approval
  store; `forge harness ux` reports acceptance, denial, expiry and median/p90 dwell time from it.
- Exact parameters: `forge harness approvals get <id>` shows the exact tool name and arguments an
  approval is bound to. The approval is keyed to that call and run, refuses arguments that carry a
  secret, and expires (ten minutes by default). It cannot show that the person read them.
- Plan review: on Claude Code's `ExitPlanMode` the plan gate classifies each step (risk class,
  matrix cell, Rule of Two) and, when one needs approval, shows a short card in the chat; the
  person replies `approve` or `approve: <notes>`. The approval binds the plan's SHA-256 and the
  session, is used once and expires; unread or unclassified steps are never treated as safe.
  `forge harness plan check <file>` reviews any plan; `forge harness ux` reports plan acceptance,
  revisions before approval and time to decide. The word lists are a heuristic, and the record
  belongs to the same OS user as the agent.
- Alert fatigue: near-instant grants in the dwell times of `forge harness ux` are a warning sign;
  `forge harness sample --rate 5` draws a review sample against rubber-stamping.
- Policy plane: forgekit's rules live in files (`harness/policy.yaml`, `.forge/controls.json`).
  Committed, git history says who changed a rule and when, and the commit message why. There is
  no plain-language policy view for non-engineers.
- Dark patterns: honest wording is the `persuasion-design` skill's ground; no forgekit command
  detects sycophancy or sneaking.
