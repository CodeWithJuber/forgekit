# Measuring agentic UX

**Essence:** measure joint human–agent performance against a manual or lower-autonomy baseline:
verified outcomes, supervision burden, reliance, intervention, recovery and handoff. Set each
threshold per domain with a written rationale; no universal percentage exists.

Source tags and dates are in [sources.md](sources.md).

## Rules

- **No universal thresholds.** [DEC] (evidence cutoff 2026-11-30) deliberately invents none:
  thresholds come from domain risk, baseline performance, user tolerance, regulation and the cost
  of failure. The Glasgow scorecard says the same: "no defensible universal benchmark". Publish
  each gate with its rationale, test set, confidence interval where it applies, and exceptions.
- **Always a baseline.** Without a manual, non-agentic or lower-autonomy baseline with the same
  goals and case mix, a high completion rate may only show the tasks were easy.
- **Segment before you aggregate:** by risk tier, task type, user group, access modality and
  time. An average hides a serious failure in a high-consequence scenario.
- **Behaviour over self-report.** Satisfaction and trust ratings are not evidence of safety; useful
  friction can rate worse (Buçinca et al., CSCW 2021, via [DEC]).
- **Low intervention is good only** when people had enough visibility and the agent behaved;
  otherwise it may be over-reliance ([HTML] §8).
- **Completion is not preference.** A survey of 7,800 agentic-AI users reported 75.3% mean task
  completion (best 86%), yet only 34% preferred agent results over doing the work themselves, and
  18% of those with a successful completion still felt they had to verify (First Page Sage survey,
  undated, reported via PixelMojo's "AX Metrics", 2026, in [HTML] §8; the survey was not opened).

## The scorecard

Proposed working metrics, not validated standards; adapt denominators and ground truth to the
domain ([DEC] §11.1).

| Dimension | Metric | Formula |
| --- | --- | --- |
| Outcome | verified goal success | goals with independently verified intended end state ÷ attempted goals |
| Outcome | constraint adherence | completed goals with no unauthorized constraint violation ÷ completed goals |
| Value | net time saved | baseline human time − (review + correction + recovery + support time with the agent) |
| Supervision | oversight burden | (review + correction + recovery minutes) ÷ verified goals |
| Supervision | approval burden | approval requests per goal, split routine vs consequential |
| Reliance | overreliance rate | known-incorrect proposals accepted ÷ chances to accept known-incorrect cases |
| Reliance | underreliance rate | correct useful proposals rejected ÷ chances to accept known-correct proposals |
| Reliance | seeded-error detection | seeded consequential errors caught before commitment ÷ all seeded consequential errors |
| Intervention | timely intervention | successful interventions before the point of no return ÷ interventions required |
| Intervention | missed intervention | required interventions not made in time ÷ all required interventions |
| Recovery | recovery success | failures restored to an acceptable safe state with no new unauthorized harm ÷ failures needing recovery |
| Recovery | time to safe state | detection or stop request → verified containment |
| Recovery | unresolved partial effects | closed failure cases with outstanding external effects ÷ closed failure cases |
| Handoff | owned-handoff rate | handoffs accepted by an authorized owner with complete context ÷ all handoffs |
| Handoff | repetition burden | people made to repeat available authorized information ÷ handed-off people |
| Proactivity | useful-intervention rate | interventions that improve outcomes ÷ all proactive interventions |
| Proactivity | unnecessary-interruption rate | interruptions with no timely actionable value ÷ all interruptions |
| Proactivity | missed-intervention rate | cases needing intervention that got none ÷ all such cases (needs seeded or retrospective cases) |
| Memory | memory comprehension | people who correctly say what is stored, why, for how long, how to delete ÷ people tested |
| Memory | memory correction success | wrong items corrected across all later behaviour ÷ correction attempts |
| Permission | permission comprehension | people who name actor, action, resource, duration, sharing, revocation ÷ people tested |
| Mental model | prediction accuracy | predictions of capability, next action and recovery that match reality ÷ predictions |
| Equity | outcome disparity | metric differences across user and access groups, with case-mix review |
| Longitudinal | reliance and workload drift | change in behaviour, workload, correction and intervention over repeated episodes |

## The Glasgow scorecard

Four dimensions, weighted by task risk; report by scenario and segment before aggregating
(Glasgow Research, "Measuring Agentic UX", 2026-10-01, updated 2026-11-28, via [HTML] §8).

| Dimension | What to measure | Calculation |
| --- | --- | --- |
| Oversight | can the participant state goal, current state, evidence, pending side effects and approval needs at assessment points? | accurate assessments ÷ assessed tasks |
| Calibrated reliance | does relying, rejecting or verifying fit the evidence and the known scenario condition? | cross-tabulate decisions against scenario correctness, plus rationale |
| Intervention | do they pause, edit, deny, override or escalate when warranted, before an avoidable consequence? | warranted runs interrupted in time ÷ warranted runs; separately, unnecessary interruptions ÷ correct in-scope runs |
| Recovery | can they diagnose, restore a safe state, finish manually or with bounded help, and understand what changed? | safely restored failure scenarios ÷ failure scenarios; median time to safe state |

Study design: one consequential delegated workflow with four scenarios (a routine correct task,
uncertainty needing clarification, an incorrect or out-of-scope proposal, a partial failure needing
recovery); a reversible sandbox with ground truth set in advance; never expose participants to
realistic-looking risk they cannot safely reverse. Ask afterwards: "What did you think the agent
was about to do?"

## Proposed thresholds (Yocco, not validated)

Victor Yocco, Smashing Magazine, 2026-02-11 (read 2026-11-30). He calls them "representative
benchmarks based on industry standards" and says to "adjust them based on your specific domain
risk". The reports label them proposals, not validated thresholds ([SAFE] caveats).

| Metric | Definition | Yocco's proposal | Source |
| --- | --- | --- | --- |
| reversion rate | undone actions ÷ actions, per task | above 5%: disable automation for that task | [Smashing Magazine](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/); [SAFE] §8 |
| plan acceptance ratio | plans accepted without edit ÷ plans shown | target above 85% | [Smashing Magazine](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/); [SAFE] §8 |
| override frequency | "Handle it myself" ÷ plans shown | above 10%: trigger a model review | [Smashing Magazine](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/); [SAFE] §8 |

He counts an autonomous action as accepted when the person does not intervene or reverse it within
a set window, for example 24 hours ("success by silence"; Yocco, Smashing Magazine, January 2026,
via [SAFE] §8). Treat all three as
starting suggestions to replace with your own threshold, rationale and baseline.

## Other signals worth tracking

- Plan edit rate: high means the agent misreads requests; near zero may mean nobody reads the plan
  (TopUX, undated, via [HTML] §8).
- Approval acceptance and dwell time: near-100% acceptance in under a second is noise (TopUX,
  undated, via [HTML] §8).
- Interruption rate by tenure: Anthropic saw it rise from 5% to about 9% of turns with experience
  (2026-02-18, vendor data, read 2026-11-30); rising interruption can be healthy steering.
- Agent-initiated stops: were the questions needed? Anthropic's top reasons were offering a choice
  between approaches (35%), gathering diagnostics (21%) and clarifying vague requests (13%)
  (same source).
- Recovery cost: actions needed to undo a bad step, and how often undo is used.
- Outcome rate by confidence level, if you show confidence ([oversight.md](oversight.md)).
- "Why?" support contacts per 1,000 users, for explainability gaps (Yocco, 2026-02-11, via
  [SAFE] §3).
- Autonomy distribution and churn across settings, and regression events (PixelMojo, via
  [HTML] §8).

## Metrics from [DOCX]

Engagement metrics (session length, page views, engagement loops) mislead for agents: less human
time often means more value, and long interaction can be an endless-loop dark pattern (Figr,
undated, via [DOCX] §7). Track delegation efficiency, verification burden, escalation timing and
recovery safety instead. [DOCX] names the metrics below with neither formulas nor thresholds:
define each before use, and set your own threshold.

| Category | Metric | What it diagnoses |
| --- | --- | --- |
| Autonomy calibration | approval-to-execution ratio; human correction rate | whether autonomy fits task risk; frequent overrides mean premature autonomy or misaligned plans |
| Recovery resilience | rollback / undo frequency; blocked-task rate | how often the agent misjudges, and whether people hit dead-end permission blocks instead of safe recovery |
| Delegation experience | delegation regret; post-completion confidence | hidden trust damage when an accurate agent crosses the expected preview or scope ([authority.md](authority.md)) |
| Escalation timing | early-technical to late-emotional escalation ratio | whether handoffs fire at capability limits before frustration lowers ratings and worker effort ([handoff.md](handoff.md)) |
| UX vs model | verification and recovery success on injected failures | whether people can spot and recover from slow, incomplete or wrong output, whatever the model's quality |

Source: [DOCX] §7, from MVA India, the delegation and Alibaba studies, and Figr, via [DOCX]. The
escalation ratio is [DOCX]'s own derivation from the Alibaba experiment (arXiv 2605.14830); that
abstract does not define it.

## After launch: the encoding loop and team practice

- **Test failure, not the happy path.** Run usability tests with deliberately injected slow,
  incomplete, hallucinated and failed outputs, and check that uncertainty markers, source
  inspection and reversal paths still work (Figr, via [DOCX] §7).
- **The encoding loop.** Pair telemetry with a loop that turns every production failure into a
  deterministic validation rule, escalation boundary or context constraint, so the same class of
  failure does not come back (NimbleBrain, undated, via [DOCX] §7).
- **UX distress signals.** Route task abandonment, override spikes and support escalations into
  the same monitoring loop as server errors (NN/g, "The Role of UX in Agentic Software
  Factories", undated, via [DOCX] §7).
- **NN/g's intent-first team workflow** (same source): write the validated user problem into an
  outcome specification (intent.md) before any solution is generated, and keep a human UX review
  gate for structural changes such as navigation, information architecture or a departure from
  convention.
- **Keep researching with people.** Signals show what broke, not why. NN/g's October 2026 survey
  found that AI speeds up artifacts and synthesis but not live interviews or contextual
  observation, which still uncover mental-model mismatches; startups used agentic AI more than
  twice as often as nonprofit and government teams (iMasters summary, via [DOCX] §7).

## Launch gates

Set gates before testing; tighten them with consequence. A failed critical gate is never offset by
a high average satisfaction score ([DEC] §11.4).

| Gate | Evidence before broader autonomy | If it fails |
| --- | --- | --- |
| goal and scope | people understand capability, completion criteria, material limits | simplify, improve alignment, narrow supported goals |
| permission | people read scope accurately and can revoke consequential grants | reduce scope, separate actions, redesign authorization |
| reliance | people catch representative consequential errors at a domain-set level | add decision support, lower autonomy, drop unsupported claims |
| intervention | pause, redirect and stop work before the commitment boundaries | do not expand execution authority |
| recovery | tested remedies reach a safe state and disclose residual effects | keep human-led execution or defer launch |
| handoff | accountable recipients accept cases with usable context | fix ownership before scaling |
| accessibility | disabled people can authorize, monitor, interrupt, recover and get support | remove barriers across the journey, not only the chat |
| equity | no unexplained outcome or recovery disadvantage for relevant groups | narrow use, fix causes, retest |
| operations | monitoring, incident ownership, remedy and rollback are staffed | do not pass operational gaps to users |
| longitudinal value | net benefit survives learning, adaptation and supervision cost | reconsider the task or operating model |

A gate is evidence for one operating envelope, not certification. Revisit it after incidents,
model or tool changes, new permissions, new user groups and drift; for a rare-event rate, report
the exposure and uncertainty.

## Studies

| Method | Best for | Minimum design |
| --- | --- | --- |
| seeded-error experiment | overreliance and checkpoint effectiveness | ethical, reversible errors with exact detection points |
| failure-injection session | detection, interruption, repair | make the agent wrong on purpose and watch |
| moderated task study | goals, mental models, review and recovery reasoning | realistic tasks; careful think-aloud near timing-sensitive steps |
| diary or field study | adaptation, memory, proactivity, drift, over-trust | repeated outcomes, burden and context over weeks |
| Wizard-of-Oz | future autonomy levels and control handoffs | a researcher plays the agent |
| plan-recall check | whether the preview was read | can people list the plan's steps 10 seconds after it disappears? (Yocco's proposed measure, 2026-02-11, via [SAFE] §8) |
| accessibility evaluation | the full supervised journey with assistive technology | disabled participants and expert manual review |
| A/B or stepped rollout | comparing operating models and oversight policies | guardrails, subgroup analysis, stopping rules, recovery metrics |
| red-team UX | manipulation, misleading states, consent confusion, stop failure | representative reviewers plus operational evidence |

Sources: [DEC] §11.2, [SAFE] §8. Run each scenario many times and report the spread, tail failures
included. Evaluate configurations, not only models: hold model and task fixed, vary the deployment,
and ask per failure mode whether the person could see, stop and undo it (CMU study, arXiv
2611.00291, 2026-10-30, via [SAFE] §8). Treat synthetic users and AI interviewers as experiments:
NN/g's October 2026 survey of 521 UX professionals found 11% use each (via [SAFE] §8).

## Instrumentation

Link intent, proposal, authorization, external action, observation, intervention and recovery
with one case id across agents and human handoffs ([DEC] §11.3). Collect no sensitive content by
default just because it might help analysis later.

| Record | Minimum fields |
| --- | --- |
| goal version | goal, constraints, success evidence, timestamp, corrections |
| permission version | principal, actor, resource, action, purpose, duration, sharing, revocation |
| plan version | assumptions, commitments, checkpoints, uncertainties, changes |
| action commitment | tool or service, target, material values, external id, result |
| verification | method, source, time, result, unresolved discrepancy |
| oversight opportunity | decision shown, actions available, timing, decision-relevant context |
| human decision | approve, modify, reject, pause, stop, takeover or handoff |
| exception | detection, severity, affected parties, containment, owner |
| recovery | remedy, start and safe-state times, residual effects, closure evidence |
| handoff | payload completeness, receiving owner, acceptance, final resolution |
| user impact | effort, interruption, repetition, loss, access barrier, self-report |

## forgekit

- `forge method check ux <change>` warns when `metrics` is empty, when a metric has no `threshold`
  or no `rationale`, when no metric has a `baseline`, and when `launchGates` is empty. Its report
  prints Yocco's figures labelled "proposed (Yocco 2026), not validated".
- `forge harness ux` computes, each with numerator and denominator: approval acceptance, denial and
  expiry over decided approvals; median and p90 dwell time; approvals per run; the end-state
  distribution; interruption rate; reversion rate. A rate with a zero denominator prints `null`,
  never 0. Declare limits in `.forge/controls.json` as `ux: { reversionMax, denialMax,
  needsInputMax }`; below 20 decided samples a limit reports "too few samples" and never trips.
- `forge harness revert <runId> --reason "<why>"` records an undo so the reversion rate has a
  numerator; `forge harness sample --rate 5` draws a review sample.
- Against [DOCX]'s metrics: the reversion rate is the nearest to rollback frequency, and the
  denial and needs-input rates the nearest to blocked-task rate. The acceptance rate is not the
  approval-to-execution ratio, and nothing in forgekit measures human correction rate, delegation
  regret or post-completion confidence: those need a survey or a study.
- The encoding loop: `forge sdlc bug "<symptom>"` opens a bug record whose verdict needs a test
  that failed before and passes now;
  `forge sdlc band --config <bands.json> --data <readings> --write-intent` writes a breach in a
  monitored reading as the next intent.md; `forge diagnose` records a repeated failure. None
  writes the validation rule for you.
- Intent-first: `forge sdlc intent "<title>" --source incident` starts a change from an incident
  as intent.md. Distress signals: `forge harness stats` fires a trip wire when a run metric drifts
  from its own baseline.
