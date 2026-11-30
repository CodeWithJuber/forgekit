# Anti-patterns and their corrections

**Essence:** an anti-pattern is a gap between what the product implies and what the service can
actually guarantee. Review the list before launch and again after an incident or a capability
change. Where a correction needs service or organizational change, wording alone does not fix it:
a clearer warning about an untested stop is still an untested stop ([DEC] §12).

This is the union of the reports' lists, deduplicated: [DEC] 26 rows, [HTML] 13, [SAFE] 10 and
[DEEP] 4, merged where they name the same failure. [DOCX] has no list of its own; its rows are the
failures its text names. Treat each correction as a hypothesis to test in context. Source tags and
dates are in [sources.md](sources.md); incidents are as reported.

## Authority and permission

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Autonomy as a product badge; one global autonomy slider | hides the difference between reading, drafting, sending, deleting, buying and administering | publish bounded task classes and per-action authority; progressive authorization ([authority.md](authority.md)) | [DEC], [DOCX] |
| Blanket "Allow all" | later scope changes are hard to see or contest | least-privilege grants; reauthorize any material expansion | [DEC], [SAFE] |
| Prompt-only guardrails; irreversible defaults | a rule written in a prompt is not a boundary; PocketOS, 2026-04-25, and Replit, July 2025, each lost a production database despite written rules | enforce in tokens, permissions, policy, sandbox and denylists; isolate backups; fail closed | [SAFE], [HTML], [DOCX] |
| An input classifier as the only injection defence | injection now arrives as social engineering inside emails, pages and documents | the Rule of Two; least privilege enforced outside the prompt ([ax-mcp.md](ax-mcp.md)) | [DOCX] |
| Inherited authority | Amazon Kiro, December 2025: an agent took an engineer's elevated access and bypassed a two-person sign-off | agent-specific identities; narrower authority at each delegation step; re-authorize on a new context | [SAFE], [DEC] |
| An information request becomes an action | an agent asked to find eggs bought them for about $31 (CMU corpus, 2026) | keep modes distinct; action needs an explicit mandate | [SAFE] |
| Unrecoverable commands available by default | a cache clean-up deleted a drive partition, bypassing the recycle bin | block non-recoverable operations by default | [SAFE] |
| An agent where a workflow would do | agents cost more, compound errors and are harder to debug | if the steps can be written down beforehand, build the workflow | [HTML], [DOCX] |

## Oversight and approvals

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Checkpoint everywhere; approve every step; generic "Are you sure?" | habituation and alert fatigue; people click through in under a second; friction without a safety benefit | tier by reversibility and blast radius; sandbox and undo for reversible steps | [DEC], [HTML], [DOCX] |
| Auto-fired actions with no preview | the person cannot check the interpretation before side effects; delegation regret even when the result is good | intent preview; approve the change, not the plan | [HTML], [DEEP], [DOCX] |
| A model summary on the approval card | an injection can spoof a summary | show the exact executable parameters: recipient, beneficiary, endpoint, records changed | [DOCX] |
| Plan approval as a safety guarantee | plausible plans can be wrong and dull later scrutiny | show assumptions and unlisted safeguards; keep runtime checkpoints | [DEC] |
| Persuasive rationale as verification; a sycophantic assistant | fluent reasons raise acceptance without raising correctness | independent evidence; an approval surface about consequences; dissent where evidence is weak | [DEC], [HTML], [DOCX] |
| Maximising trust | automation bias: people stop checking a fluent agent | design for calibrated reliance: selective uncertainty, targeted transparency | [DOCX] |
| Universal numeric confidence | merges goal, fact and execution uncertainty; implies unproven calibration | concrete uncertainty statements; a coarse signal only when validated against outcomes | [DEC], [HTML], [DOCX] |
| Hidden chain-of-thought as the explanation | internal text is not faithful evidence | decision-relevant reasons, provenance, independent verification | [DEC] |
| Agentic sludge | friction removed so people approve what benefits the business | neutral previews, symmetric choices, an ethics review | [SAFE] (Yocco's term) |
| Endless "helpful" loops; sneaking | perpetual optimisation prompts deny closure; defaults and framing shift unannounced | let the task close; announce every change of default or framing | [DOCX] |
| Human review without authority | responsibility without information, time or control | fix timing, context, authority and staffing before launch | [DEC] |
| Full abdication, or micromanaging everything | either nobody can see the work, or delegation has no point | autonomy paired with insight at the decisions that matter | [DEEP] |

## State and transparency

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Chat-only interface; transcript as status | chat shows messages, not committed, pending, verified or residual state | a workspace with a plan view and activity log; the ten-state model; chat for goal-setting | [DEC], [HTML], [DEEP] |
| Blank-slate prompting | no clarity on capability, authorized scope or the context needed | structured intent: outcome, constraints, authorized context, one pre-flight question | [DOCX] |
| Hidden audit trail; black-box agent | no trust, no recovery, no accountability | a timestamped log from the system of record, with sources and approvals | [HTML] |
| Every sub-action exposed by default | the consequential decisions drown in noise | targeted transparency: two or three decision points, the rule and the provenance; logs on demand | [DOCX], [DEC] |
| A spinner for minutes-long work | conveys no scope, direction or risk | step checklist, live log, away and return design, a completion receipt | [HTML], [SAFE], [DOCX] |
| Invisible destructive work | a desktop tidy-up erased about 15 years of photos before the person could see it (2026) | preview, diff, soft delete, an undo window | [SAFE] |
| Rigid synchronous workflows | real agent work is asynchronous and event-driven | notify on change, let people resume in any order | [DEEP], [DOCX] |

## Stop and recovery

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| A stop that only stops the stream | remote calls, schedules and subagents carry on; OpenClaw, February 2026: the owner could not stop inbox deletion from a phone | propagate stop, end queued server-side actions, report residual effects, cross-device stop | [DEC], [SAFE], [DOCX] |
| Undo as a generic promise | sent, social and third-party effects often cannot be reversed; an undo may cover only part of a run | distinguish exact rollback, compensation, pending requests and loss; state the limits | [DEC], [HTML] |
| Detection without reversal | the log records the damage but cannot undo it | classify reversibility before launch; precision rollback, a delayed undo window, a compensating workflow | [DOCX] |
| Blind retry after an uncertain failure | duplicates purchases, messages and writes | reconcile external state first; idempotency keys | [DEC] |
| A dead-end limit block | work stops with no way forward when an allowance runs out | disclose cost before the run; one resolving action; a degraded fallback mode | [DOCX] |
| Wrong answers treated as the model's problem | Air Canada tribunal, 2024: the company was held responsible for its chatbot's wrong refund information (about CAD 650) | own the output; design correction and compensation paths | [HTML] |
| A punitive manual route | people who decline or cannot use automation get slower or worse service | preserve progress and context; equal service quality | [DEC] |

## Memory

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Invisible memory; silent writes; deletion theatre | stale or planted memories steer later answers; a delete that leaves the fact in history misleads | show content, source, purpose, scope and retention; notify on write; a forget receipt | [DEC], [HTML], [DOCX] |
| One flat memory; silent promotion | a passing remark becomes a durable personal or shared fact; stored injection taints later sessions | four scopes; gate writes from untrusted sources; promote only with consent ([memory.md](memory.md)) | [DOCX] |
| Completion bundled with memory consent | accepting an outcome looks like permission to profile | ask about memory separately from closure | [DEC] |
| Memory that ignores "off" | an assistant used inferred names for users who had disabled memory (CMU corpus, 2026) | off means off, absolutely | [SAFE] |

## Handoff, disclosure and relationship

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Handoff as a transcript dump | passes reading work, not an actionable case | the eleven-field case contract ([handoff.md](handoff.md)) | [DEC] |
| Escalating only after frustration | emotional escalations recovered worse than early technical ones (Alibaba field experiment, arXiv 2605.14830) | escalate early at capability or ambiguity limits | [DOCX] |
| Containment as the main service KPI | rewards delayed escalation and premature closure | measure verified resolution, ownership, effort, post-handoff outcome | [DEC] |
| "Your autonomous teammate" framing; anthropomorphic over-confidence | implies loyalty, confidentiality and accountability that do not exist; fluent phrasing pushes past healthy scepticism | describe real capabilities, interests and obligations | [DEC], [DEEP] |
| An agent posing with authority | a support bot invented a device policy and cancellations followed (CMU corpus, 2026) | disclose the AI; limit policy claims to sources; a named human is accountable | [SAFE] |

## Proactivity, interaction and change

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Proactivity tuned for engagement; proactive without control | clicks are not value; focus-stealing help becomes harassment; costly silence goes unmeasured | time on context, one-action dismissal, never steal focus; keep proactivity apart from authority; measure useful, unnecessary and missed interventions | [DEC], [HTML] |
| An assertive agent in group work | people feel guilty ignoring it, and it shapes coordination and ownership | the least prominent mode that serves the task (peripheral or breakout) | [DOCX] |
| Voice-only interface | weak for plans and complex confirmations; excludes people | multimodal, with a visual handoff for confirmable steps | [HTML] |
| Silent behaviour or policy drift | people's mental models and grants go stale | notify meaningful change; offer review and reversion | [DEC] |

## Many agents and accessibility

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Multi-agent theater | role-play floods the view while hiding principal, authority and accountability | summarise the choreography; show delegation, commitments and one accountable lead | [DEC], [SAFE] |
| Agreement among agents as independent proof | agents may share sources, prompts and failure modes | state the verification method and how independent it is | [DEC] |
| Accessible chat, inaccessible operation | people can prompt but cannot review, stop, recover or reach support | test the whole supervised journey with assistive technology; injected content never hijacks the accessibility tree | [DEC], [DOCX] |

## Measurement

| Anti-pattern | Why it fails | Correction | Source |
| --- | --- | --- | --- |
| Satisfaction as proof of safety; retention as proof of trust | people may dislike useful friction or enjoy over-confident help; habit and lock-in look like trust | behavioural and outcome evidence: prediction accuracy, seeded-error detection, correction, recovery | [DEC] |
| Engagement metrics for an agent | longer sessions can mean an endless loop; less human time is often the value | delegation efficiency, verification burden, escalation timing, recovery safety ([measurement.md](measurement.md)) | [DOCX] |
| Happy-path usability tests only | failure handling is never seen | inject slow, incomplete, hallucinated and failed outputs | [DOCX], [DEC] |
| Measuring demos and usage, not outcomes | Gartner predicted over 40% of agentic projects cancelled by end-2027 for cost, unclear value or weak controls (a forecast, reported 2025–2026) | measure outcome, intervention, recovery and cost per successful task ([measurement.md](measurement.md)) | [HTML] |
